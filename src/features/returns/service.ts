import 'server-only';

import { randomUUID } from 'node:crypto';

import type { OrderInternalStatus, Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { nextDocumentNumber } from '@/lib/documents';
import { dec, money } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import { applyStockMovements } from '@/features/inventory/service';
import { createOrder, rederiveOrderStatus, splitOrderLine } from '@/features/orders/service';
import { statusHoldsReservation } from '@/features/orders/status';
import { registerExchangeCompletionHook } from '@/features/orders/exchange-hooks';
import type {
  CreateReturnInput,
  LinkExchangeInput,
  MarkReturnedInput,
  ReceiveExchangeGoodsInput,
  RecordRefundInput,
} from '@/features/returns/schemas';

/**
 * Returns, exchanges and refunds.
 *
 * The money and goods move independently:
 *
 *   - A return entry records expected quantities only. When goods arrive, one
 *     receipt action records the actual quantity and immediately dispositions it
 *     to SELLABLE or DAMAGED stock at an authorized store.
 *   - A refund is a separate document against collected money. It can be recorded
 *     before or after goods arrive, and is capped at what was collected unless an
 *     administrator overrides with a reason.
 *   - An exchange links delivered units to a replacement order. The replacement
 *     is a normal order with its own reservation and collectable; original-goods
 *     receipt is tracked separately and also dispositions stock immediately.
 *
 * All stock writes use the canonical movement service; courier tracking remains
 * independent from this back-office process.
 */

/*
 * House rule (reviewer, 2026-12): only an order that has physically left the
 * building can come back. Dispatch and everything downstream of it is
 * returnable; anything still in the shop (pending, pre-order, on hold,
 * confirmed, ready to dispatch) is not. This used to also list DELIVERED-only
 * states, which silently blocked a return on an order the courier already had.
 */
const RETURN_HOME_STATUSES: OrderInternalStatus[] = ['DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'MIXED'];
/* Exchange selection is allowed only in the delivered/exchange tail, never in transit or return-only states. */
const EXCHANGEABLE_ORDER_STATUSES: OrderInternalStatus[] = ['DELIVERED', 'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'MIXED'];
const REFUNDABLE_ORDER_STATUSES: OrderInternalStatus[] = ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGED', 'PARTIALLY_EXCHANGED', 'MIXED'];

type TxLike = Tx;

type ReturnProgressSource = {
  quantity: number;
  status: string;
  receivedQuantity: number;
  receivedAt: Date | null;
  restockedQuantity: number;
  damagedQuantity: number;
};

/** Normalize old inspection-based rows without confusing their receipt with disposition. */
function returnReceiptProgress(entry: ReturnProgressSource) {
  const legacyReceived = Boolean(
    entry.receivedAt &&
      entry.receivedQuantity === 0 &&
      ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED', 'INSPECTED', 'DAMAGED'].includes(entry.status),
  );
  const received = entry.receivedQuantity > 0
    ? Math.min(entry.quantity, entry.receivedQuantity)
    : legacyReceived
      ? entry.quantity
      : 0;
  const dispositioned = Math.min(entry.quantity, entry.restockedQuantity + entry.damagedQuantity);
  const legacyDispositionPending = legacyReceived && ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED'].includes(entry.status);
  return {
    received,
    outstanding: Math.max(0, entry.quantity - received),
    dispositionOutstanding: legacyDispositionPending
      ? Math.max(0, entry.quantity - dispositioned)
      : legacyReceived
        ? 0
        : Math.max(0, received - dispositioned),
    legacyReceived,
  };
}

async function syncLineReturnTotals(
  tx: TxLike,
  orderLineId: string,
  user: SessionUser,
  reason: string,
): Promise<{ fullyReturned: boolean; outstanding: number }> {
  const line = await tx.orderLine.findUniqueOrThrow({
    where: { id: orderLineId },
    select: {
      id: true,
      orderId: true,
      status: true,
      quantity: true,
      exchangedQuantity: true,
      returnEntries: {
        select: { quantity: true, receivedQuantity: true, receivedAt: true, restockedQuantity: true, damagedQuantity: true, status: true },
      },
    },
  });
  const open = line.returnEntries.filter((entry) => entry.status !== 'CANCELLED');
  const expectedReturn = open.reduce((total, entry) => total + entry.quantity, 0);
  const progress = open.map((entry) => returnReceiptProgress(entry));
  const returned = Math.min(expectedReturn, line.quantity);
  const outstanding = progress.reduce((total, entry) => total + entry.outstanding, 0);
  const dispositionOutstanding = progress.reduce((total, entry) => total + entry.dispositionOutstanding, 0);
  const pending = outstanding + dispositionOutstanding;
  const fullyReturned = returned + line.exchangedQuantity >= line.quantity;
  const allDamaged = open.length > 0 && open.every((entry) => entry.status === 'DAMAGED' || entry.damagedQuantity >= entry.quantity);
  const nextStatus = expectedReturn === 0
    ? 'DELIVERED'
    : pending > 0
      ? 'RETURN_PROCESSING'
      : allDamaged
        ? 'DAMAGED'
        : 'RETURNED';

  await tx.orderLine.update({
    where: { id: line.id },
    data: { returnedQuantity: returned, status: nextStatus },
  });
  if (line.status !== nextStatus) {
    await tx.orderStatusHistory.create({
      data: {
        orderId: line.orderId,
        fromStatus: line.status,
        toStatus: nextStatus,
        scope: 'LINE',
        reason,
        actorId: user.id,
        actorName: user.name,
      },
    });
  }
  return { fullyReturned, outstanding };
}

/** Starts a return by recording expected quantities only; receipt is a separate, combined receive-and-disposition action. */
export async function createReturn(user: SessionUser, input: CreateReturnInput): Promise<{ id: string; code: string; entryIds: string[] }> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'return.create');
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        internalStatus: true,
        lines: {
          select: {
            id: true,
            quantity: true,
            returnedQuantity: true,
            exchangedQuantity: true,
            stockItemId: true,
            productTitle: true,
            status: true,
          },
        },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    if (new Set(input.lines.map((line) => line.orderLineId)).size !== input.lines.length) {
      throw new ValidationError('The same order line appears more than once.');
    }
    if (!RETURN_HOME_STATUSES.includes(order.internalStatus)) {
      throw new DomainError('A return can only be recorded once the order has been dispatched.', 'ORDER_NOT_DELIVERED');
    }

    for (const requested of input.lines) {
      const line = order.lines.find((candidate) => candidate.id === requested.orderLineId);
      if (!line) throw new ValidationError('That line is not part of this order.');
      const available = line.quantity - line.returnedQuantity - line.exchangedQuantity;
      if (requested.quantity > available) {
        throw new DomainError(
          `${line.productTitle}: only ${Math.max(available, 0)} unit(s) can still be returned.`,
          'RETURN_EXCEEDS_QUANTITY',
        );
      }
    }

    const created: Array<{ id: string }> = [];
    let units = 0;
    for (const requested of input.lines) {
      const sourceLine = order.lines.find((candidate) => candidate.id === requested.orderLineId)!;
      let returnLineId = sourceLine.id;
      if (requested.quantity < sourceLine.quantity) {
        const split = await splitOrderLine(tx, {
          lineId: sourceLine.id,
          quantity: requested.quantity,
          status: sourceLine.status,
          label: `Return of ${requested.quantity} unit(s)`,
        });
        if (!split) throw new ConflictError('Could not separate the requested return quantity.');
        returnLineId = split.newLineId;
      }

      const code = await nextDocumentNumber(tx, 'RETURN');
      const entry = await tx.returnEntry.create({
        data: {
          code,
          orderId: order.id,
          orderLineId: returnLineId,
          quantity: requested.quantity,
          reasonKind: input.reasonKind,
          note: input.note,
          status: 'RETURN_PROCESSING',
          actorId: user.id,
          actorName: user.name,
        },
        select: { id: true },
      });
      created.push(entry);
      units += requested.quantity;
      await syncLineReturnTotals(tx, returnLineId, user, `Return processing started · ${requested.quantity} expected unit(s)`);
    }

    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: 'RETURN_STARTED',
        detail: `${input.reasonKind.replaceAll('_', ' ').toLowerCase()} · ${units} expected unit(s)`,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'returns',
      action: 'RETURN_CREATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reasonKind,
      afterData: { lines: input.lines, expected: units },
    });
    await rederiveOrderStatus(tx, order.id, { user, reason: `Return processing started for ${units} unit(s)` });

    return { id: created[0]?.id ?? '', code: order.code, entryIds: created.map((entry) => entry.id) };
  });
}

/** Receives selected expected quantities and records their stock disposition atomically. */
export async function markReturned(
  user: SessionUser,
  input: MarkReturnedInput,
): Promise<{ orderId: string; units: number; storeName: string; entries: string[] }> {
  if (!canAccessStore(user, input.storeId)) throw new ForbiddenError('You do not have access to the selected return store.');
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'return.receive');
    const store = await tx.store.findFirst({
      where: { id: input.storeId, isActive: true },
      select: { id: true, name: true },
    });
    if (!store) throw new ValidationError('Choose an active return store.');

    const requestedIds = input.receipts.map((receipt) => receipt.returnEntryId);
    const entries = await tx.returnEntry.findMany({
      where: { id: { in: requestedIds } },
      select: {
        id: true,
        code: true,
        quantity: true,
        receivedQuantity: true,
        status: true,
        receivedAt: true,
        restockedQuantity: true,
        damagedQuantity: true,
        orderLineId: true,
        order: { select: { id: true, code: true, storeId: true } },
        orderLine: { select: { stockItemId: true } },
      },
    });
    if (entries.length !== input.receipts.length) throw new NotFoundError('Return');
    const orderIds = new Set(entries.map((entry) => entry.order.id));
    if (orderIds.size !== 1) throw new ValidationError('Receive expected returns from one order at a time.');
    if (!canAccessStore(user, entries[0]!.order.storeId)) throw new ForbiddenError('You do not have access to the return order.');

    for (const receipt of input.receipts) {
      const entry = entries.find((candidate) => candidate.id === receipt.returnEntryId)!;
      if (entry.status === 'CANCELLED') throw new ConflictError(`${entry.code} was cancelled.`);
      // Older records used `receivedAt` and pending-inspection stock before the
      // combined receipt model existed. Their outstanding amount is the quantity
      // still needing a disposition, not another physical receipt.
      const legacyPending = Boolean(
        entry.receivedAt && entry.receivedQuantity === 0 && ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED'].includes(entry.status),
      );
      const alreadyDispositioned = entry.status === 'PARTIALLY_INSPECTED'
        ? entry.restockedQuantity + entry.damagedQuantity
        : 0;
      const outstanding = legacyPending
        ? Math.max(0, entry.quantity - alreadyDispositioned)
        : entry.receivedAt && entry.receivedQuantity === 0 && ['INSPECTED', 'DAMAGED'].includes(entry.status)
          ? 0
          : entry.quantity - entry.receivedQuantity;
      if (legacyPending && receipt.quantity !== outstanding) {
        throw new ValidationError(`${entry.code} is a legacy pending-inspection receipt; disposition its remaining ${outstanding} unit(s) together.`);
      }
      if (receipt.quantity > outstanding) {
        throw new DomainError(`${entry.code}: only ${Math.max(outstanding, 0)} unit(s) remain outstanding.`, 'RETURN_EXCEEDS_QUANTITY');
      }
    }

    const receivedAt = input.receivedDate ? parseBusinessDate(input.receivedDate) : new Date();
    const orderId = entries[0]!.order.id;
    const orderCode = entries[0]!.order.code;
    let units = 0;
    const entryCodes: string[] = [];

    for (const receipt of input.receipts) {
      const entry = entries.find((candidate) => candidate.id === receipt.returnEntryId)!;
      const legacyPending = Boolean(
        entry.receivedAt && entry.receivedQuantity === 0 && ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED'].includes(entry.status),
      );
      const restocked = receipt.disposition === 'RESTOCKED' ? receipt.quantity : 0;
      const damaged = receipt.disposition === 'DAMAGED' ? receipt.quantity : 0;
      const updated = await tx.returnEntry.updateMany({
        where: {
          id: entry.id,
          status: legacyPending ? { in: ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED'] } : { not: 'CANCELLED' },
          receivedQuantity: legacyPending ? 0 : { lte: entry.quantity - receipt.quantity },
        },
        data: {
          receivedQuantity: legacyPending ? { set: entry.quantity } : { increment: receipt.quantity },
          restockedQuantity: { increment: restocked },
          damagedQuantity: { increment: damaged },
          receivedAt: entry.receivedAt ?? receivedAt,
        },
      });
      if (updated.count !== 1) throw new ConflictError(`${entry.code} was received by another clerk or no longer has that many units outstanding.`);

      await tx.returnReceipt.create({
        data: {
          returnEntryId: entry.id,
          storeId: store.id,
          quantity: receipt.quantity,
          disposition: receipt.disposition,
          note: input.note ?? null,
          receivedAt,
          receivedById: user.id,
          receivedByName: user.name,
        },
      });
      await applyStockMovements(
        tx,
        [
          ...(legacyPending ? [{
            stockItemId: entry.orderLine.stockItemId,
            storeId: entry.order.storeId,
            bucket: 'PENDING_INSPECTION' as const,
            quantity: -receipt.quantity,
            type: 'RETURN_RECEIPT' as const,
            referenceType: 'ReturnEntry',
            referenceId: entry.id,
            referenceNumber: entry.code,
            note: 'Legacy pending receipt moved to its recorded disposition',
          }] : []),
          {
            stockItemId: entry.orderLine.stockItemId,
            storeId: store.id,
            bucket: receipt.disposition === 'RESTOCKED' ? 'SELLABLE' as const : 'DAMAGED' as const,
            quantity: receipt.quantity,
            type: 'RETURN_RECEIPT' as const,
            referenceType: 'ReturnEntry',
            referenceId: entry.id,
            referenceNumber: entry.code,
            note: input.note ?? `${receipt.disposition === 'RESTOCKED' ? 'Returned to sellable stock' : 'Received as damaged'} · ${orderCode}`,
          },
        ],
        { actorId: user.id, actorName: user.name, referenceLabel: orderCode },
      );
      await tx.orderLine.update({
        where: { id: entry.orderLineId },
        data: {
          ...(legacyPending ? { pendingInspectionQuantity: { decrement: receipt.quantity } } : {}),
          ...(restocked > 0 ? { restockedQuantity: { increment: restocked } } : {}),
          ...(damaged > 0 ? { damagedQuantity: { increment: damaged } } : {}),
        },
      });

      const current = await tx.returnEntry.findUniqueOrThrow({
        where: { id: entry.id },
        select: { quantity: true, receivedQuantity: true, restockedQuantity: true, damagedQuantity: true },
      });
      const status = current.receivedQuantity < current.quantity
        ? 'PARTIALLY_RECEIVED'
        : current.damagedQuantity === current.quantity
          ? 'DAMAGED'
          : current.restockedQuantity === current.quantity
            ? 'RESTOCKED'
            : 'RECEIVED';
      await tx.returnEntry.update({ where: { id: entry.id }, data: { status } });
      units += receipt.quantity;
      entryCodes.push(entry.code);
    }

    const lineIds = [...new Set(input.receipts.map((receipt) => entries.find((entry) => entry.id === receipt.returnEntryId)!.orderLineId))];
    for (const lineId of lineIds) await syncLineReturnTotals(tx, lineId, user, `${units} unit(s) received and dispositioned`);

    // Only a homogeneous line outcome (or another explicitly mapped mixture)
    // drives the internal header. Mixed delivery/return states keep the current
    // status instead of making a global guess from a partial receipt.
    await rederiveOrderStatus(tx, orderId, { user, reason: `${units} unit(s) received and dispositioned` });

    await tx.orderDeliveryLog.create({
      data: {
        orderId,
        event: 'RETURN_RECEIVED_AND_DISPOSITIONED',
        detail: `${units} unit(s) · ${entryCodes.join(', ')} · ${store.name}`,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'returns',
      action: 'RETURN_RECEIVED_AND_DISPOSITIONED',
      entityType: 'Order',
      entityId: orderId,
      entityRef: orderCode,
      storeId: store.id,
      reason: input.note ?? null,
      afterData: {
        units,
        entries: input.receipts.map((receipt) => ({ code: entries.find((entry) => entry.id === receipt.returnEntryId)!.code, ...receipt })),
      },
    });
    await tx.idempotencyKey.updateMany({
      where: { key: input.idempotencyKey, scope: 'return.receive' },
      data: { resultRef: orderId },
    });
    return { orderId, units, storeName: store.name, entries: entryCodes };
  });
}

/**
 * Records a refund against an order.
 *
 * Capped at what the customer actually paid, minus refunds already given — unless
 * the actor holds `refunds.override` and supplies a reason, which is recorded on
 * the document and in the activity log.
 */
export async function recordRefund(
  user: SessionUser,
  input: RecordRefundInput,
  options: { canOverride: boolean },
): Promise<{ id: string; code: string; amount: string; refundedTotal: string }> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'refund.record');
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        internalStatus: true,
        customerCollectable: true,
        collectedAmount: true,
        amountPaid: true,
        refundedAmount: true,
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    if (!REFUNDABLE_ORDER_STATUSES.includes(order.internalStatus)) {
      throw new DomainError('A refund can only be recorded once the order has been dispatched or delivered.', 'ORDER_NOT_REFUNDABLE');
    }

    const paid = order.collectedAmount ?? order.amountPaid ?? dec(0);
    const amount = money(dec(input.amount));
    if (amount.lessThanOrEqualTo(0)) throw new ValidationError('Enter a refund amount greater than zero.');
    const alreadyRefunded = money(dec(order.refundedAmount));
    const nextTotal = money(alreadyRefunded.plus(amount));
    const overcollect = nextTotal.greaterThan(paid);

    let overrideReason: string | null = null;
    if (overcollect) {
      if (!options.canOverride) {
        throw new DomainError(`Refunds (${nextTotal.toString()}) cannot exceed what was collected (${paid.toString()}).`, 'REFUND_EXCEEDS_COLLECTED');
      }
      if (!input.overrideReason || input.overrideReason.trim().length < 5) {
        throw new ValidationError('Explain why the refund exceeds the collected amount.', { overrideReason: ['Give a reason'] });
      }
      overrideReason = input.overrideReason;
    }

    if (input.orderLineId) {
      const line = await tx.orderLine.findFirst({ where: { id: input.orderLineId, orderId: order.id }, select: { id: true } });
      if (!line) throw new ValidationError('That line is not part of this order.');
    }

    const code = await nextDocumentNumber(tx, 'REFUND');
    const refund = await tx.refund.create({
      data: {
        code,
        orderId: order.id,
        orderLineId: input.orderLineId,
        amount,
        refundDate: input.refundDate ? parseBusinessDate(input.refundDate) : new Date(),
        method: input.method,
        reasonKind: input.reasonKind,
        note: input.note,
        isOverride: overcollect,
        overrideReason,
        actorId: user.id,
        actorName: user.name,
      },
      select: { id: true, code: true },
    });
    await tx.order.update({ where: { id: order.id }, data: { refundedAmount: nextTotal, version: { increment: 1 } } });
    await tx.orderDeliveryLog.create({
      data: { orderId: order.id, event: 'REFUND_RECORDED', detail: `${refund.code} · ${amount.toFixed(2)} via ${input.method}`, actorId: user.id, actorName: user.name },
    });
    await recordActivity(tx, user, {
      module: 'refunds',
      action: overcollect ? 'REFUND_OVERRIDE' : 'REFUND_RECORDED',
      entityType: 'Refund',
      entityId: refund.id,
      entityRef: refund.code,
      storeId: order.storeId,
      reason: overrideReason ?? input.note ?? null,
      beforeData: { refunded: alreadyRefunded.toFixed(2) },
      afterData: { amount: amount.toFixed(2), refunded: nextTotal.toFixed(2), method: input.method },
    });

    return { id: refund.id, code: refund.code, amount: amount.toFixed(2), refundedTotal: nextTotal.toFixed(2) };
  });
}

/**
 * Links delivered lines to an exchange. The replacement order is created by the
 * normal order flow; this records the intent and the quantity while it is being
 * prepared, so the same units cannot be promised twice.
 */
export async function linkExchange(user: SessionUser, input: LinkExchangeInput): Promise<{ linkIds: string[] }> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'exchange.link');
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        version: true,
        internalStatus: true,
        lines: { select: { id: true, quantity: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true, status: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    if (new Set(input.lines.map((line) => line.orderLineId)).size !== input.lines.length) {
      throw new ValidationError('The same order line appears more than once.');
    }
    const linesById = new Map(order.lines.map((line) => [line.id, line]));
    // Report an exhausted quantity before the order-level status gate. A return
    // already in progress consumes its expected units, so this gives staff the
    // useful quantity error instead of masking it with ORDER_NOT_DELIVERED.
    for (const requested of input.lines) {
      const line = linesById.get(requested.orderLineId);
      if (!line) continue;
      const used = line.returnedQuantity + line.exchangedQuantity;
      if (requested.quantity + used > line.quantity) {
        throw new DomainError(`${line.productTitle}: only ${line.quantity - used} unit(s) can still be exchanged.`, 'EXCHANGE_EXCEEDS_QUANTITY');
      }
    }
    // A second exchange on the same order is normal (spec 10.4): the first one
    // leaves it Partially Exchanged while the remaining units stay delivered.
    if (!EXCHANGEABLE_ORDER_STATUSES.includes(order.internalStatus)) {
      throw new DomainError('An exchange can only start from a delivered order.', 'ORDER_NOT_DELIVERED');
    }

    const selectedLines: Array<{ requested: LinkExchangeInput['lines'][number]; line: (typeof order.lines)[number] }> = [];
    for (const requested of input.lines) {
      const line = linesById.get(requested.orderLineId);
      if (!line) throw new ValidationError('That line is not part of this order.');
      if (line.status !== 'DELIVERED') throw new DomainError(`${line.productTitle} is not currently Delivered.`, 'LINE_NOT_DELIVERED');
      selectedLines.push({ requested, line });
    }

    const linkIds: string[] = [];
    for (const { requested, line } of selectedLines) {
      const link = await tx.exchangeLink.create({
        data: {
          originalOrderId: order.id,
          originalLineId: line.id,
          quantity: requested.quantity,
          status: 'PROCESSING',
          metadata: input.note ? { note: input.note } : undefined,
        },
        select: { id: true },
      });
      linkIds.push(link.id);
      // A link reserves the selected quantity, but the original goods remain
      // Delivered until the replacement order has been created successfully.
      // Partial selections split off the units staying with the customer.
      if (requested.quantity < line.quantity) {
        const kept = line.quantity - requested.quantity;
        await splitOrderLine(tx, { lineId: line.id, quantity: kept, status: 'DELIVERED', label: `Exchange of ${requested.quantity} unit${requested.quantity === 1 ? '' : 's'}` });
      }
      await tx.orderLine.update({
        where: { id: line.id },
        data: { exchangedQuantity: line.exchangedQuantity + requested.quantity },
      });
    }
    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: 'EXCHANGE_LINKED',
        detail: input.lines.map((line) => `${line.quantity} unit(s)`).join(', '),
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_LINKED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      afterData: { lines: input.lines },
    });
    const versionClaim = await tx.order.updateMany({
      where: { id: order.id, version: order.version },
      data: { version: { increment: 1 } },
    });
    if (versionClaim.count !== 1) throw new VersionConflictError('order');
    return { linkIds };
  });
}

/**
 * Creates the exchange order for a set of links (spec 10.2).
 *
 * The replacement is an ordinary order priced from the newly selected products
 * only: the value of the original items is neither credited nor deducted, and no
 * exchange offset is created. The original line quantities move to Exchange
 * Processing only once this succeeds — if creation fails nothing on the original
 * order has been touched, so there is no orphan relationship to clean up.
 */
export async function createExchangeOrder(
  user: SessionUser,
  input: {
    linkIds: string[];
    storeId: string;
    channel: 'FACEBOOK' | 'IN_STORE' | 'OTHER';
    orderDate?: string;
    customerId: string | null;
    customerName: string;
    customerPhone: string;
    customerAltPhone: string | null;
    saveCustomer: boolean;
    deliveryAddress: string;
    deliveryDistrict: string;
    deliveryUpazila: string | null;
    deliveryNote: string | null;
    internalNote: string | null;
    courierNote: string | null;
    lines: Array<{ stockItemId: string; quantity: number; unitPrice: string; discountType: 'FIXED' | 'PERCENT' | null; discountValue: string | null }>;
    deliveryCharge: string | null;
    orderDiscountType: 'FIXED' | 'PERCENT' | null;
    orderDiscountValue: string | null;
    amountPaid: string | null;
    idempotencyKey?: string;
  },
): Promise<{ orderId: string; code: string; collectable: string; originalOrderId: string; originalOrderCode: string }> {
  if (input.linkIds.length === 0) throw new ValidationError('Select the original items being exchanged.');
  if (new Set(input.linkIds).size !== input.linkIds.length) throw new ValidationError('The same exchange item was selected more than once.');
  if (!canAccessStore(user, input.storeId)) throw new ForbiddenError('You do not have access to the selected exchange store.');

  return withTransaction(async (tx) => {
    const links = await tx.exchangeLink.findMany({
      where: { id: { in: input.linkIds } },
      select: {
        id: true,
        quantity: true,
        status: true,
        exchangeOrderId: true,
        originalLineId: true,
        originalOrder: { select: { id: true, code: true, storeId: true } },
        originalLine: { select: { id: true, status: true, productTitle: true } },
      },
    });
    if (links.length !== input.linkIds.length) throw new NotFoundError('Exchange link');
    const originalOrderId = links[0]!.originalOrder.id;
    if (links.some((link) => link.originalOrder.id !== originalOrderId)) {
      throw new ValidationError('All links must belong to the same original order.');
    }
    if (new Set(links.map((link) => link.originalLineId)).size !== links.length) {
      throw new ValidationError('Select only one active exchange link per original quantity line.');
    }
    for (const link of links) {
      if (link.exchangeOrderId) throw new ConflictError('One of these items already has an exchange order.');
      if (link.status === 'CANCELLED') throw new ConflictError('One of these exchanges was cancelled.');
      if (link.status === 'EXCHANGED') throw new ConflictError('One of these items was already exchanged.');
      if (link.originalLine.status !== 'DELIVERED') throw new DomainError(`${link.originalLine.productTitle} is no longer Delivered.`, 'LINE_NOT_DELIVERED');
    }

    const original = links[0]!.originalOrder;
    if (!canAccessStore(user, original.storeId)) throw new ForbiddenError('You do not have access to the original order.');
    const created = await createOrder(
      user,
      {
        storeId: input.storeId,
        channel: input.channel,
        orderDate: input.orderDate ?? '',
        customerId: input.customerId,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        customerAltPhone: input.customerAltPhone,
        saveCustomer: input.saveCustomer,
        internalNote: input.internalNote ?? `Exchange for ${original.code}`,
        courierNote: input.courierNote,
        deliveryAddress: input.deliveryAddress,
        deliveryDistrict: input.deliveryDistrict,
        deliveryUpazila: input.deliveryUpazila,
        deliveryNote: input.deliveryNote,
        lines: input.lines,
        deliveryCharge: input.deliveryCharge,
        orderDiscountType: input.orderDiscountType,
        orderDiscountValue: input.orderDiscountValue,
        amountPaid: input.amountPaid,
        // The normal create path reserves the key in this same transaction, so
        // retries cannot leave an unlinked replacement order behind.
        idempotencyKey: input.idempotencyKey ?? `exchange-${randomUUID()}`,
      },
      tx,
    );

    for (const link of links) {
      const claimed = await tx.exchangeLink.updateMany({
        where: { id: link.id, exchangeOrderId: null, status: { in: ['PROCESSING', 'RECEIVED_BACK'] } },
        data: { exchangeOrderId: created.id, actorId: user.id, actorName: user.name },
      });
      if (claimed.count !== 1) throw new ConflictError('This exchange link was already attached to another replacement order.');
      const moved = await tx.orderLine.updateMany({
        where: { id: link.originalLineId, status: 'DELIVERED' },
        data: { status: 'EXCHANGE_PROCESSING' },
      });
      if (moved.count !== 1) throw new ConflictError('The original line changed before the exchange order was linked.');
      await tx.orderStatusHistory.create({
        data: {
          orderId: original.id,
          fromStatus: 'DELIVERED',
          toStatus: 'EXCHANGE_PROCESSING',
          scope: 'LINE',
          reason: `Linked to exchange order ${created.code}`,
          actorId: user.id,
          actorName: user.name,
        },
      });
    }

    await tx.order.update({ where: { id: created.id }, data: { isExchange: true, originalOrderId: original.id } });
    await rederiveOrderStatus(tx, original.id, { user, reason: `Exchange order ${created.code} created` });
    await tx.orderDeliveryLog.create({
      data: { orderId: original.id, event: 'EXCHANGE_ORDER_CREATED', detail: created.code, actorId: user.id, actorName: user.name },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_ORDER_CREATED',
      entityType: 'Order',
      entityId: created.id,
      entityRef: created.code,
      storeId: original.storeId,
      afterData: { original: original.code, links: links.map((link) => link.id) },
    });

    // An in-store replacement is already delivered by the ordinary create path;
    // complete its links now rather than leaving a processing exchange behind.
    if (input.channel === 'IN_STORE') await completeExchangeOnDelivery(tx, user, created.id);
    const order = await tx.order.findUniqueOrThrow({ where: { id: created.id }, select: { customerCollectable: true, code: true } });
    return {
      orderId: created.id,
      code: order.code,
      collectable: order.customerCollectable.toFixed(2),
      originalOrderId: original.id,
      originalOrderCode: original.code,
    };
  });
}

/**
 * Cancels an exchange order (spec 10.4 / BP-62).
 *
 * Cancellation releases the replacement's reservation, marks that order
 * cancelled, and returns only its linked original units to Delivered. It is
 * allowed only before dispatch and is blocked as soon as original goods have
 * been received, because those stock dispositions are final.
 */
export async function cancelExchangeOrder(
  user: SessionUser,
  exchangeOrderId: string,
  reason: string,
): Promise<{ restored: number; refundCreated: string | null; originalOrderId: string | null }> {
  const result = await withTransaction(async (tx) => {
    const exchangeOrder = await tx.order.findUnique({
      where: { id: exchangeOrderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        isExchange: true,
        originalOrderId: true,
        internalStatus: true,
        stockReservationHeld: true,
      },
    });
    if (!exchangeOrder || !exchangeOrder.isExchange) throw new NotFoundError('Exchange order');
    if (!canAccessStore(user, exchangeOrder.storeId)) throw new ForbiddenError('You do not have access to that exchange order.');
    if (exchangeOrder.internalStatus === 'CANCELLED') throw new ConflictError('This exchange order was already cancelled.');

    const allLinks = await tx.exchangeLink.findMany({
      where: { exchangeOrderId },
      select: {
        id: true,
        quantity: true,
        originalLineId: true,
        status: true,
        goodsReceivedAt: true,
        goodsReceivedQuantity: true,
        originalOrder: { select: { id: true, code: true, storeId: true } },
      },
    });
    for (const link of allLinks) {
      if (!canAccessStore(user, link.originalOrder.storeId)) throw new ForbiddenError('You do not have access to the original order.');
    }
    if (allLinks.some((link) => link.goodsReceivedQuantity > 0 || link.goodsReceivedAt)) {
      throw new DomainError('Original goods have already been received and dispositioned; this replacement order cannot be cancelled here.', 'EXCHANGE_GOODS_ALREADY_RECEIVED');
    }
    if (allLinks.some((link) => link.status === 'EXCHANGED') ||
      ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'PARTIALLY_EXCHANGED', 'EXCHANGED'].includes(exchangeOrder.internalStatus)) {
      throw new DomainError('This exchange already completed — the original units are Exchanged.', 'EXCHANGE_COMPLETED');
    }
    if (exchangeOrder.internalStatus === 'DISPATCHED') {
      throw new DomainError('The replacement order has already been dispatched; use its return workflow instead.', 'EXCHANGE_ALREADY_DISPATCHED');
    }
    if (!['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'].includes(exchangeOrder.internalStatus)) {
      throw new ConflictError('This exchange order is not in a cancellable state.');
    }

    const links = allLinks.filter((link) => link.status === 'PROCESSING' || link.status === 'RECEIVED_BACK');
    if (links.length === 0) throw new ConflictError('No active original quantities remain on this exchange.');

    const replacementLines = await tx.orderLine.findMany({
      where: { orderId: exchangeOrder.id, status: { not: 'CANCELLED' } },
      select: { id: true, stockItemId: true, quantity: true },
    });
    const heldReservation = exchangeOrder.stockReservationHeld ?? statusHoldsReservation(exchangeOrder.internalStatus);
    if (heldReservation && replacementLines.length > 0) {
      await applyStockMovements(
        tx,
        replacementLines.map((line) => ({
          stockItemId: line.stockItemId,
          storeId: exchangeOrder.storeId,
          bucket: 'SELLABLE' as const,
          quantity: -line.quantity,
          type: 'RESERVATION_RELEASE' as const,
          referenceType: 'Order',
          referenceId: exchangeOrder.id,
          referenceNumber: exchangeOrder.code,
          note: `Reservation released: exchange cancelled (${reason})`,
        })),
        { actorId: user.id, actorName: user.name, referenceLabel: exchangeOrder.code },
      );
    }

    await tx.orderLine.updateMany({
      where: { orderId: exchangeOrder.id, status: { not: 'CANCELLED' } },
      data: { status: 'CANCELLED' },
    });
    await tx.order.update({
      where: { id: exchangeOrder.id },
      data: {
        internalStatus: 'CANCELLED',
        stockReservationHeld: false,
        cancelReason: reason,
        cancelledAt: new Date(),
        version: { increment: 1 },
      },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId: exchangeOrder.id,
        fromStatus: exchangeOrder.internalStatus,
        toStatus: 'CANCELLED',
        scope: 'ORDER',
        reason,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await tx.orderDeliveryLog.create({
      data: { orderId: exchangeOrder.id, event: 'EXCHANGE_ORDER_CANCELLED', detail: reason, actorId: user.id, actorName: user.name },
    });

    for (const link of links) {
      const linkUpdated = await tx.exchangeLink.updateMany({
        where: {
          id: link.id,
          status: { in: ['PROCESSING', 'RECEIVED_BACK'] },
          goodsReceivedQuantity: 0,
          goodsReceivedAt: null,
        },
        data: { status: 'CANCELLED', reversalReason: reason, actorId: user.id, actorName: user.name },
      });
      if (linkUpdated.count !== 1) {
        throw new DomainError('Original goods have already been received; this exchange cannot be cancelled.', 'EXCHANGE_GOODS_ALREADY_RECEIVED');
      }
      const lineUpdated = await tx.orderLine.updateMany({
        where: { id: link.originalLineId, status: 'EXCHANGE_PROCESSING', exchangedQuantity: { gte: link.quantity } },
        data: { exchangedQuantity: { decrement: link.quantity }, status: 'DELIVERED' },
      });
      if (lineUpdated.count !== 1) throw new ConflictError('The original exchange quantity changed before cancellation.');
    }

    if (exchangeOrder.originalOrderId) {
      await rederiveOrderStatus(tx, exchangeOrder.originalOrderId, { user, reason: 'Exchange order cancelled' });
      await tx.orderDeliveryLog.create({
        data: {
          orderId: exchangeOrder.originalOrderId,
          event: 'EXCHANGE_CANCELLED',
          detail: `${exchangeOrder.code}: ${reason}`,
          actorId: user.id,
          actorName: user.name,
        },
      });
    }

    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_ORDER_CANCELLED',
      entityType: 'Order',
      entityId: exchangeOrder.id,
      entityRef: exchangeOrder.code,
      storeId: exchangeOrder.storeId,
      reason,
      afterData: { restored: links.reduce((total, link) => total + link.quantity, 0) },
    });
    return {
      restored: links.reduce((total, link) => total + link.quantity, 0),
      refundCreated: null,
      originalOrderId: exchangeOrder.originalOrderId,
      cancelCourier: exchangeOrder.internalStatus === 'READY_TO_DISPATCH',
    };
  });

  if (result.cancelCourier) {
    try {
      const { attemptCourierCancellationForOrderCancellation } = await import('@/features/courier/service');
      await attemptCourierCancellationForOrderCancellation(user, exchangeOrderId, reason);
    } catch {
      // Internal cancellation remains final; the courier dimension records any failure.
    }
  }
  return { restored: result.restored, refundCreated: result.refundCreated, originalOrderId: result.originalOrderId };
}

/**
 * Completes an exchange when the replacement order is delivered (spec 10.4 /
 * BP-62): the linked original quantities become Exchanged and the original order
 * shows Exchanged or Partially Exchanged.
 */
export async function completeExchangeOnDelivery(
  tx: Tx,
  user: SessionUser | null,
  exchangeOrderId: string,
): Promise<{ completed: number }> {
  const order = await tx.order.findUnique({ where: { id: exchangeOrderId }, select: { id: true, code: true, isExchange: true, originalOrderId: true } });
  if (!order?.isExchange || !order.originalOrderId) return { completed: 0 };
  const links = await tx.exchangeLink.findMany({
    where: { exchangeOrderId: order.id, status: { in: ['PROCESSING', 'RECEIVED_BACK'] } },
    select: { id: true, quantity: true, originalLineId: true },
  });
  if (links.length === 0) return { completed: 0 };

  for (const link of links) {
    await tx.exchangeLink.update({ where: { id: link.id }, data: { status: 'EXCHANGED' } });
    const line = await tx.orderLine.findUniqueOrThrow({
      where: { id: link.originalLineId },
      select: { quantity: true, exchangedQuantity: true, returnedQuantity: true },
    });
    // A line only becomes EXCHANGED once every unit on it has gone. If some
    // units were exchanged earlier and others are still with the customer, the
    // line stays Delivered — the order header reports Partially Exchanged.
    const allExchanged = line.exchangedQuantity >= line.quantity;
    await tx.orderLine.update({
      where: { id: link.originalLineId },
      data: { status: allExchanged ? 'EXCHANGED' : 'DELIVERED' },
    });
  }
  await rederiveOrderStatus(tx, order.originalOrderId, { user, reason: `Exchange order ${order.code} delivered` });
  await tx.orderDeliveryLog.create({
    data: { orderId: order.originalOrderId, event: 'EXCHANGE_COMPLETED', detail: order.code },
  });
  return { completed: links.reduce((total, link) => total + link.quantity, 0) };
}

/** Receives original exchange items partially and immediately restocks or damages each received unit. */
export async function receiveExchangeGoods(
  user: SessionUser,
  input: ReceiveExchangeGoodsInput,
): Promise<{ orderId: string; units: number; storeName: string }> {
  if (!canAccessStore(user, input.storeId)) throw new ForbiddenError('You do not have access to the selected return store.');
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'exchange.goods.receive');
    const store = await tx.store.findFirst({
      where: { id: input.storeId, isActive: true },
      select: { id: true, name: true },
    });
    if (!store) throw new ValidationError('Choose an active return store.');

    const requestedIds = input.receipts.map((receipt) => receipt.exchangeLinkId);
    const links = await tx.exchangeLink.findMany({
      where: { id: { in: requestedIds } },
      select: {
        id: true,
        quantity: true,
        status: true,
        goodsReceivedQuantity: true,
        goodsReceivedAt: true,
        goodsReceivedById: true,
        goodsReceivedByName: true,
        originalLineId: true,
        originalOrder: { select: { id: true, code: true, storeId: true, version: true } },
        originalLine: { select: { stockItemId: true } },
      },
    });
    if (links.length !== input.receipts.length) throw new NotFoundError('Exchange link');
    const orderIds = new Set(links.map((link) => link.originalOrder.id));
    if (orderIds.size !== 1) throw new ValidationError('Receive exchange goods from one original order at a time.');
    const originalOrder = links[0]!.originalOrder;
    if (!canAccessStore(user, originalOrder.storeId)) throw new ForbiddenError('You do not have access to the original exchange order.');

    for (const receipt of input.receipts) {
      const link = links.find((candidate) => candidate.id === receipt.exchangeLinkId)!;
      if (link.status === 'CANCELLED') throw new ConflictError('This exchange was cancelled.');
      // Prior releases used receivedAt without quantity counters. Treat such a
      // link as fully received so a schema upgrade cannot double-add its stock.
      const received = link.goodsReceivedAt && link.goodsReceivedQuantity === 0
        ? link.quantity
        : link.goodsReceivedQuantity;
      const outstanding = link.quantity - received;
      if (receipt.quantity > outstanding) {
        throw new DomainError(`Only ${Math.max(outstanding, 0)} original unit(s) remain outstanding.`, 'EXCHANGE_RECEIPT_EXCEEDS_QUANTITY');
      }
    }

    const receivedAt = input.receivedDate ? parseBusinessDate(input.receivedDate) : new Date();
    const orderId = links[0]!.originalOrder.id;
    const orderCode = links[0]!.originalOrder.code;
    let units = 0;
    const receiptSummary: Array<{ exchangeLinkId: string; quantity: number; disposition: string }> = [];

    for (const receipt of input.receipts) {
      const link = links.find((candidate) => candidate.id === receipt.exchangeLinkId)!;
      const restocked = receipt.disposition === 'RESTOCKED' ? receipt.quantity : 0;
      const damaged = receipt.disposition === 'DAMAGED' ? receipt.quantity : 0;
      const updated = await tx.exchangeLink.updateMany({
        where: {
          id: link.id,
          status: { not: 'CANCELLED' },
          goodsReceivedQuantity: { lte: link.quantity - receipt.quantity },
        },
        data: {
          goodsReceivedQuantity: { increment: receipt.quantity },
          goodsRestockedQuantity: { increment: restocked },
          goodsDamagedQuantity: { increment: damaged },
          goodsReceivedAt: link.goodsReceivedAt ?? receivedAt,
          goodsReceivedById: link.goodsReceivedById ?? user.id,
          goodsReceivedByName: link.goodsReceivedByName ?? user.name,
          ...(link.status === 'PROCESSING' && link.goodsReceivedQuantity + receipt.quantity >= link.quantity
            ? { status: 'RECEIVED_BACK' as const }
            : {}),
        },
      });
      if (updated.count !== 1) throw new ConflictError('Another clerk received these original goods or the expected quantity changed.');

      await tx.exchangeGoodsReceipt.create({
        data: {
          exchangeLinkId: link.id,
          storeId: store.id,
          quantity: receipt.quantity,
          disposition: receipt.disposition,
          note: input.note ?? null,
          receivedAt,
          receivedById: user.id,
          receivedByName: user.name,
        },
      });
      await applyStockMovements(
        tx,
        [{
          stockItemId: link.originalLine.stockItemId,
          storeId: store.id,
          bucket: receipt.disposition === 'RESTOCKED' ? 'SELLABLE' : 'DAMAGED',
          quantity: receipt.quantity,
          type: 'EXCHANGE_GOODS_RECEIVED',
          referenceType: 'ExchangeLink',
          referenceId: link.id,
          referenceNumber: orderCode,
          note: input.note ?? `${receipt.disposition === 'RESTOCKED' ? 'Exchange good restocked' : 'Exchange good damaged'} · ${orderCode}`,
        }],
        { actorId: user.id, actorName: user.name, referenceLabel: orderCode },
      );
      await tx.orderLine.update({
        where: { id: link.originalLineId },
        data: {
          ...(restocked > 0 ? { restockedQuantity: { increment: restocked } } : {}),
          ...(damaged > 0 ? { damagedQuantity: { increment: damaged } } : {}),
        },
      });
      units += receipt.quantity;
      receiptSummary.push({ exchangeLinkId: link.id, quantity: receipt.quantity, disposition: receipt.disposition });
    }

    await tx.orderDeliveryLog.create({
      data: {
        orderId,
        event: 'EXCHANGE_GOODS_RECEIVED_AND_DISPOSITIONED',
        detail: `${units} original unit(s) · ${store.name}`,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_GOODS_RECEIVED_AND_DISPOSITIONED',
      entityType: 'Order',
      entityId: orderId,
      entityRef: orderCode,
      storeId: store.id,
      reason: input.note ?? null,
      afterData: { units, receipts: receiptSummary },
    });
    const versionClaim = await tx.order.updateMany({
      where: { id: originalOrder.id, version: originalOrder.version },
      data: { version: { increment: 1 } },
    });
    if (versionClaim.count !== 1) throw new VersionConflictError('order');
    await tx.idempotencyKey.updateMany({
      where: { key: input.idempotencyKey, scope: 'exchange.goods.receive' },
      data: { resultRef: orderId },
    });
    return { orderId, units, storeName: store.name };
  });
}

/** Cancels an exchange that has not reached a replacement order yet. */

export async function cancelExchange(user: SessionUser, exchangeLinkId: string, reason: string): Promise<void> {
  await withTransaction(async (tx) => {
    const link = await tx.exchangeLink.findUnique({
      where: { id: exchangeLinkId },
      select: {
        id: true,
        quantity: true,
        status: true,
        exchangeOrderId: true,
        originalOrderId: true,
        originalLineId: true,
        goodsReceivedQuantity: true,
        goodsReceivedAt: true,
        originalOrder: { select: { id: true, code: true, storeId: true, internalStatus: true } },
      },
    });
    if (!link) throw new NotFoundError('Exchange link');
    if (!canAccessStore(user, link.originalOrder.storeId)) throw new ForbiddenError('You do not have access to that order.');
    if (link.exchangeOrderId) throw new ConflictError('Cancel the replacement order instead.');
    if (link.status === 'CANCELLED') throw new ConflictError('This exchange was already cancelled.');
    if (link.goodsReceivedQuantity > 0 || link.goodsReceivedAt) {
      throw new ConflictError('Original goods have already been received and dispositioned; this exchange cannot be cancelled here.');
    }
    const line = await tx.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId }, select: { exchangedQuantity: true } });
    await tx.exchangeLink.update({ where: { id: link.id }, data: { status: 'CANCELLED', reversalReason: reason } });
    await tx.orderLine.update({
      where: { id: link.originalLineId },
      data: { exchangedQuantity: Math.max(0, line.exchangedQuantity - link.quantity), status: 'DELIVERED' },
    });
    await rederiveOrderStatus(tx, link.originalOrderId, { user, reason: `Exchange cancelled: ${reason}` });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_CANCELLED',
      entityType: 'ExchangeLink',
      entityId: link.id,
      entityRef: link.originalOrder.code,
      storeId: link.originalOrder.storeId,
      reason,
    });
  });
}

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

/** Everything the order page needs to show return/refund/exchange state and the forms. */
export async function getReturnContext(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      internalStatus: true,
      customerCollectable: true,
      collectedAmount: true,
      amountPaid: true,
      refundedAmount: true,
      lines: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          productTitle: true,
          variantLabel: true,
          sku: true,
          quantity: true,
          unitPrice: true,
          lineTotal: true,
          status: true,
          returnedQuantity: true,
          restockedQuantity: true,
          damagedQuantity: true,
          exchangedQuantity: true,
          inspectionStatus: true,
          stockItemId: true,
          position: true,
          pendingInspectionQuantity: true,
          // Spec 9.2: a split line explains itself as "Split from line N".
          sourceOrderLineId: true,
          splitFromPosition: true,
          inspectedOutcomeAt: true,
          metadata: true,
        },
      },
      returnEntries: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          code: true,
          orderLineId: true,
          quantity: true,
          reasonKind: true,
          status: true,
          receivedQuantity: true,
          receivedAt: true,
          inspectedAt: true,
          restockedQuantity: true,
          damagedQuantity: true,
          receipts: {
            orderBy: { receivedAt: 'asc' },
            select: { id: true, storeId: true, quantity: true, disposition: true, note: true, receivedAt: true, receivedByName: true },
          },
          note: true,
          createdAt: true,
          actorName: true,
          inspectedByName: true,
        },
      },
      refunds: { orderBy: { createdAt: 'desc' }, select: { id: true, code: true, amount: true, method: true, reasonKind: true, isOverride: true, refundDate: true, note: true, actorName: true } },
      exchangeLinks: {
        select: {
          id: true,
          quantity: true,
          status: true,
          originalLineId: true,
          exchangeOrderId: true,
          goodsReceivedQuantity: true,
          goodsRestockedQuantity: true,
          goodsDamagedQuantity: true,
          goodsReceivedAt: true,
          goodsReceivedByName: true,
          goodsReceipts: {
            orderBy: { receivedAt: 'asc' },
            select: { id: true, storeId: true, quantity: true, disposition: true, note: true, receivedAt: true, receivedByName: true },
          },
          actorName: true,
          originalLine: { select: { productTitle: true, variantLabel: true, sku: true, position: true } },
          exchangeOrder: { select: { id: true, code: true, internalStatus: true, customerCollectable: true, orderDate: true } },
        },
      },
      exchangeOrders: { select: { id: true, code: true, internalStatus: true, customerCollectable: true, orderDate: true } },
      originalOrder: { select: { id: true, code: true } },
      // On an exchange order this says which original quantities it covers (10.5).
      exchangeLinksAsNew: {
        select: {
          id: true,
          quantity: true,
          status: true,
          goodsReceivedQuantity: true,
          goodsRestockedQuantity: true,
          goodsDamagedQuantity: true,
          goodsReceivedAt: true,
          goodsReceipts: {
            orderBy: { receivedAt: 'asc' },
            select: { id: true, storeId: true, quantity: true, disposition: true, note: true, receivedAt: true, receivedByName: true },
          },
          originalOrder: { select: { id: true, code: true } },
          originalLine: { select: { id: true, productTitle: true, variantLabel: true, sku: true, position: true } },
        },
      },
    },
  });
  if (!order) throw new NotFoundError('Order');

  const paid = order.collectedAmount ?? order.amountPaid ?? dec(0);
  const refundable = money(dec(paid).minus(order.refundedAmount));
  const units = order.lines.map((line) => ({
    ...line,
    returnable: Math.max(0, line.quantity - line.returnedQuantity - line.exchangedQuantity),
  }));
  const openReturns = order.returnEntries.filter((entry) => {
    if (entry.status === 'CANCELLED') return false;
    const progress = returnReceiptProgress(entry);
    return progress.outstanding > 0 || progress.dispositionOutstanding > 0;
  }).length;
  const pendingInspection = order.lines.reduce((total, line) => total + line.pendingInspectionQuantity, 0);

  return {
    order,
    lines: units,
    refundable,
    paid,
    openReturns,
    pendingInspection,
    canStartReturn: RETURN_HOME_STATUSES.includes(order.internalStatus) && units.some((line) => line.returnable > 0),
    canRefund: REFUNDABLE_ORDER_STATUSES.includes(order.internalStatus),
    canExchange: EXCHANGEABLE_ORDER_STATUSES.includes(order.internalStatus),
  };
}

/**
 * What the create-order form needs to open prefilled for an exchange (spec 10.2).
 *
 * The customer, channel and address come from the original order; the selected
 * quantities come from the links, and are shown read-only because changing the
 * selection means going back to the dialog.
 */
export async function getExchangeDraft(originalOrderId: string, linkIds: string[]) {
  const order = await prisma.order.findUnique({
    where: { id: originalOrderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      channel: true,
      customerId: true,
      customerName: true,
      customerPhone: true,
      customerAltPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      deliveryUpazila: true,
    },
  });
  if (!order) throw new NotFoundError('Order');
  const links = await prisma.exchangeLink.findMany({
    where: { id: { in: linkIds }, originalOrderId },
    select: {
      id: true,
      quantity: true,
      status: true,
      exchangeOrderId: true,
      originalLine: { select: { productTitle: true, variantLabel: true, sku: true } },
    },
  });
  return {
    originalOrder: { id: order.id, code: order.code },
    storeId: order.storeId,
    channel: order.channel as 'FACEBOOK' | 'IN_STORE' | 'OTHER',
    customer: {
      id: order.customerId,
      name: order.customerName,
      phone: order.customerPhone ?? '',
      altPhone: order.customerAltPhone ?? '',
      address: order.deliveryAddress ?? '',
      district: order.deliveryDistrict ?? '',
      upazila: order.deliveryUpazila ?? '',
    },
    links: links.map((link) => ({
      id: link.id,
      quantity: link.quantity,
      status: link.status,
      exchangeOrderId: link.exchangeOrderId,
      productTitle: link.originalLine.productTitle,
      variantLabel: link.originalLine.variantLabel,
      sku: link.originalLine.sku,
    })),
  };
}

export type ReturnContext = Awaited<ReturnType<typeof getReturnContext>>;

/**
 * The returns-and-exchanges tab (spec 9.5) and the related-orders tab (10.5).
 * Both live on the original order page, so they are assembled from the context
 * above plus the exchange coverage.
 */
export function returnsAndExchanges(context: ReturnContext) {
  const lineById = new Map(context.lines.map((line) => [line.id, line]));
  const returns = context.order.returnEntries.map((entry) => {
    const line = lineById.get(entry.orderLineId);
    const progress = returnReceiptProgress(entry);
    const outcome =
      progress.outstanding > 0 && progress.received === 0
        ? 'Not received'
        : progress.outstanding > 0
          ? 'Partially received'
          : progress.dispositionOutstanding > 0
            ? 'Legacy disposition pending'
            : entry.damagedQuantity === entry.quantity
              ? 'Damaged'
              : entry.restockedQuantity === entry.quantity
                ? 'Restocked'
                : entry.damagedQuantity > 0 && entry.restockedQuantity > 0
                  ? 'Mixed'
                  : 'Received';
    return {
      ...entry,
      expected: entry.quantity,
      received: progress.received,
      outstanding: progress.outstanding,
      dispositionOutstanding: progress.dispositionOutstanding,
      productTitle: line?.productTitle ?? 'item',
      variantLabel: line?.variantLabel ?? null,
      sku: line?.sku ?? '',
      outcome,
    };
  });

  const exchanges = context.order.exchangeLinks.map((link) => {
    const received = link.goodsReceivedAt && link.goodsReceivedQuantity === 0 ? link.quantity : link.goodsReceivedQuantity;
    return {
      ...link,
      goodsReceivedQuantity: received,
      goodsOutstandingQuantity: Math.max(0, link.quantity - received),
      originalLine: link.originalLine,
    };
  });

  return { returns, exchanges };
}

/**
 * The original order as seen from an exchange order (spec 10.5), including the
 * exact quantities it covers.
 */
export function exchangeCoverage(context: ReturnContext) {
  const links = context.order.exchangeLinksAsNew;
  if (links.length === 0) return null;
  return {
    originalOrder: links[0]!.originalOrder,
    lines: links.map((link) => ({ ...link, originalLine: link.originalLine })),
    units: links.reduce((total, link) => total + link.quantity, 0),
  };
}


/** Compact list for the returns index page. */
export async function listReturns(params: { status?: string; q?: string } = {}) {
  const where: Prisma.ReturnEntryWhereInput = {};
  if (params.status && params.status !== 'ALL') {
    where.status = params.status;
  }
  if (params.q) {
    where.OR = [{ code: { contains: params.q } }, { order: { code: { contains: params.q } } }];
  }
  const rows = await prisma.returnEntry.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: {
      id: true,
      code: true,
      quantity: true,
      reasonKind: true,
      status: true,
      receivedQuantity: true,
      receivedAt: true,
      inspectedAt: true,
      restockedQuantity: true,
      damagedQuantity: true,
      createdAt: true,
      order: { select: { id: true, code: true, customerName: true } },
      orderLine: { select: { productTitle: true, variantLabel: true, sku: true } },
    },
  });
  return rows.map((row) => ({ ...row, ...returnReceiptProgress(row) }));
}

// Orders cannot import this module (it creates orders through that module), so
// delivery of an exchange order reaches back here through a registered hook.
registerExchangeCompletionHook((tx, user, exchangeOrderId) => completeExchangeOnDelivery(tx, user, exchangeOrderId));
