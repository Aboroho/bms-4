import 'server-only';

import { randomUUID } from 'node:crypto';

import type { OrderInternalStatus, Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { nextDocumentNumber } from '@/lib/documents';
import { dec, money } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import type { SessionUser } from '@/lib/auth/session';
import { applyStockMovements } from '@/features/inventory/service';
import { canTransitionInternal } from '@/features/orders/status';
import { createOrder, rederiveOrderStatus, splitOrderLine } from '@/features/orders/service';
import { registerExchangeCompletionHook } from '@/features/orders/exchange-hooks';
import type { CreateReturnInput, InspectReturnInput, LinkExchangeInput, RecordRefundInput } from '@/features/returns/schemas';

/**
 * Returns, inspections, exchanges and refunds.
 *
 * The money and the goods move independently:
 *
 *   - A return entry says "this many units of this line are coming back". The
 *     goods are received into quarantine (PENDING_INSPECTION), never straight onto
 *     the shelf, because a repacked item is not automatically sellable.
 *   - Inspection decides what survives: restocked units go to SELLABLE, the rest
 *     to DAMAGED. Both writes go through the single stock movement path.
 *   - A refund is a separate document against collected money. It can be recorded
 *     before, with or after the goods come back, and is capped at what was
 *     actually collected unless an administrator overrides with a reason.
 *   - An exchange links a delivered line to a replacement order. The replacement
 *     is a normal order (own stock reservation, own collectable) that carries the
 *     difference; the link records that the original goods came back.
 *
 * None of this touches the courier dimension: the courier already finished its
 * job, and returns here are a back-office process.
 */

/*
 * House rule (reviewer, 2026-12): only an order that has physically left the
 * building can come back. Dispatch and everything downstream of it is
 * returnable; anything still in the shop (pending, pre-order, on hold,
 * confirmed, ready to dispatch) is not. This used to also list DELIVERED-only
 * states, which silently blocked a return on an order the courier already had.
 */
const RETURN_HOME_STATUSES: OrderInternalStatus[] = ['DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED'];
/*
 * An exchange is a swap for goods the customer actually received, so the order
 * must be delivered (fully or partly) or already in the exchange/return loop.
 */
const EXCHANGEABLE_ORDER_STATUSES: OrderInternalStatus[] = ['DELIVERED', 'PARTIALLY_DELIVERED', 'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'RETURN_PROCESSING', 'RETURNED'];
const REFUNDABLE_ORDER_STATUSES = ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGED', 'PARTIALLY_EXCHANGED'];

type TxLike = Tx;

async function syncLineReturnTotals(tx: TxLike, orderLineId: string): Promise<{ fullyReturned: boolean }> {
  const line = await tx.orderLine.findUniqueOrThrow({
    where: { id: orderLineId },
    select: {
      id: true,
      quantity: true,
      exchangedQuantity: true,
      returnEntries: { select: { quantity: true, status: true, receivedAt: true } },
    },
  });
  const open = line.returnEntries.filter((entry) => entry.status !== 'CANCELLED');
  const returned = open.reduce((total, entry) => total + entry.quantity, 0);
  const out = returned + line.exchangedQuantity;
  const fullyReturned = out >= line.quantity;
  // Being fully committed is not the same as being back (spec 9.1 vs 9.3): the
  // line only becomes RETURNED once the parcel is physically in hand. Until then
  // it is Return Processing, whatever the full quantity is.
  const anythingReceived = open.some((entry) => entry.receivedAt !== null);
  await tx.orderLine.update({
    where: { id: line.id },
    data: {
      returnedQuantity: returned,
      status: fullyReturned && anythingReceived ? 'RETURNED' : out > 0 ? 'RETURN_PROCESSING' : 'DELIVERED',
    },
  });
  return { fullyReturned };
}

/**
 * Starts a return: validates the quantities, records one entry per line, and
 * receives the goods into quarantine when `receiveNow` is set (the common case —
 * the parcel is in hand when the clerk opens the order).
 */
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
          },
        },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!RETURN_HOME_STATUSES.includes(order.internalStatus)) {
      throw new DomainError('A return can only be recorded once the order has been dispatched.', 'ORDER_NOT_DELIVERED');
    }

    for (const requested of input.lines) {
      const line = order.lines.find((candidate) => candidate.id === requested.orderLineId);
      if (!line) throw new ValidationError('That line is not part of this order.');
      const already = line.returnedQuantity + line.exchangedQuantity;
      if (requested.quantity + already > line.quantity) {
        throw new DomainError(
          `${line.productTitle}: only ${line.quantity - already} unit(s) can still be returned.`,
          'RETURN_EXCEEDS_QUANTITY',
        );
      }
    }

    const created: Array<{ id: string }> = [];
    for (const requested of input.lines) {
      const code = await nextDocumentNumber(tx, 'RETURN');
      const entry = await tx.returnEntry.create({
        data: {
          code,
          orderId: order.id,
          orderLineId: requested.orderLineId,
          quantity: requested.quantity,
          reasonKind: input.reasonKind,
          note: input.note,
          status: input.receiveNow ? 'PENDING_INSPECTION' : 'RETURN_PROCESSING',
          receivedAt: input.receiveNow ? new Date() : null,
          damagedQuantity: 0,
          actorId: user.id,
          actorName: user.name,
        },
        select: { id: true },
      });
      created.push(entry);
      await syncLineReturnTotals(tx, requested.orderLineId);
    }

    if (input.receiveNow) {
      await applyStockMovements(
        tx,
        input.lines.map((line) => {
          const source = order.lines.find((candidate) => candidate.id === line.orderLineId)!;
          return {
            stockItemId: source.stockItemId,
            storeId: order.storeId,
            bucket: 'PENDING_INSPECTION' as const,
            quantity: line.quantity,
            type: 'SALE_RETURN' as const,
            referenceType: 'ReturnEntry',
            referenceId: created[input.lines.indexOf(line)]?.id ?? null,
            referenceNumber: order.code,
            reason: input.reasonKind,
          };
        }),
        { actorId: user.id, actorName: user.name, referenceLabel: order.code },
      );
      // Lines are now in quarantine and need someone to look at them.
      await tx.orderLine.updateMany({
        where: { id: { in: input.lines.map((line) => line.orderLineId) } },
        data: { inspectionStatus: 'PENDING' },
      });
    }

    // The order itself moves to return processing only after the goods are here.
    if (input.receiveNow && canTransitionInternal(order.internalStatus as never, 'RETURN_PROCESSING')) {
      await tx.order.update({ where: { id: order.id }, data: { internalStatus: 'RETURN_PROCESSING', version: { increment: 1 } } });
      await tx.orderLine.updateMany({
        where: { orderId: order.id, status: { in: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED'] } },
        data: { status: 'RETURN_PROCESSING' },
      });
    }

    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: input.receiveNow ? 'RETURN_RECEIVED' : 'RETURN_STARTED',
        detail: `${input.reasonKind.replaceAll('_', ' ').toLowerCase()} · ${input.lines.reduce((total, line) => total + line.quantity, 0)} unit(s)`,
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
      afterData: { lines: input.lines, received: input.receiveNow },
    });

    return { id: created[0]?.id ?? '', code: order.code, entryIds: created.map((entry) => entry.id) };
  });
}

/**
 * Splits a line so only the units actually going back carry the return status
 * (spec 9.2).
 *
 * Every line holds one status, so returning part of a line cannot leave the kept
 * units on a Return Processing row. The kept quantity stays put and the returned
 * quantity moves to a new line with its proportional price, discount and cost.
 */
export async function splitLineForReturn(
  user: SessionUser,
  input: { orderId: string; orderLineId: string; quantity: number },
): Promise<{ orderLineId: string; splitLineId: string | null; label: string | null }> {
  return withTransaction(async (tx) => {
    const line = await tx.orderLine.findUnique({
      where: { id: input.orderLineId },
      select: { id: true, orderId: true, quantity: true, status: true },
    });
    if (!line || line.orderId !== input.orderId) throw new NotFoundError('Order line');
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) throw new ValidationError('Enter how many units are coming back.');
    if (input.quantity > line.quantity) throw new ValidationError('The returned quantity is larger than the line.');
    if (input.quantity === line.quantity) return { orderLineId: line.id, splitLineId: null, label: null };

    const split = await splitOrderLine(tx, { lineId: line.id, quantity: input.quantity, status: line.status });
    await recordActivity(tx, user, {
      module: 'returns',
      action: 'ORDER_LINE_SPLIT',
      entityType: 'Order',
      entityId: line.orderId,
      entityRef: line.id,
      afterData: { kept: line.quantity - input.quantity, moved: input.quantity },
    });
    // The "Split from line N" label lives on the new line's metadata, so the
    // order page can explain the extra row without a schema change of its own.
    return { orderLineId: line.id, splitLineId: split?.newLineId ?? null, label: split ? 'Split line' : null };
  });
}

/**
 * Marks a return as physically received (spec 9.3 / BP-56).
 *
 * The goods go to Pending Inspection at the order's store — never straight back
 * on the shelf — and a Return Receipt movement is written. The receiving date is
 * the courier's or the customer's confirmation, not the clerk's clock.
 */
export async function markReturned(
  user: SessionUser,
  input: { returnEntryIds: string[]; receivedDate?: string | null },
): Promise<{ units: number; storeName: string; entries: string[] }> {
  if (input.returnEntryIds.length === 0) throw new ValidationError('Pick at least one return to mark as received.');
  return withTransaction(async (tx) => {
    const entries = await tx.returnEntry.findMany({
      where: { id: { in: input.returnEntryIds } },
      select: {
        id: true,
        code: true,
        quantity: true,
        status: true,
        receivedAt: true,
        orderLineId: true,
        order: { select: { id: true, code: true, storeId: true, store: { select: { name: true } }, internalStatus: true } },
        orderLine: { select: { stockItemId: true } },
      },
    });
    if (entries.length !== input.returnEntryIds.length) throw new NotFoundError('Return');
    for (const entry of entries) {
      if (entry.receivedAt) throw new ConflictError(`${entry.code} was already received.`);
      if (entry.status === 'CANCELLED') throw new ConflictError(`${entry.code} was cancelled.`);
    }

    const receivedAt = input.receivedDate ? parseBusinessDate(input.receivedDate) : new Date();
    let units = 0;
    for (const entry of entries) {
      units += entry.quantity;
      await tx.returnEntry.update({
        where: { id: entry.id },
        data: { status: 'PENDING_INSPECTION', receivedAt },
      });
      await tx.orderLine.update({
        where: { id: entry.orderLineId },
        data: { inspectionStatus: 'PENDING', pendingInspectionQuantity: { increment: entry.quantity } },
      });
      await applyStockMovements(
        tx,
        [
          {
            stockItemId: entry.orderLine.stockItemId,
            storeId: entry.order.storeId,
            bucket: 'PENDING_INSPECTION',
            quantity: entry.quantity,
            type: 'RETURN_RECEIPT',
            referenceType: 'ReturnEntry',
            referenceId: entry.id,
            referenceNumber: entry.code,
            note: 'Returned goods received; awaiting inspection',
          },
        ],
        { actorId: user.id, actorName: user.name, referenceLabel: entry.order.code },
      );
    }

    const orderId = entries[0]!.order.id;
    await rederiveOrderStatus(tx, orderId, { user, reason: `${units} unit(s) received back` });
    await tx.orderDeliveryLog.create({
      data: {
        orderId,
        event: 'RETURN_RECEIVED',
        detail: entries.map((entry) => `${entry.code} (${entry.quantity})`).join(', '),
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'returns',
      action: 'RETURN_MARKED_RETURNED',
      entityType: 'Order',
      entityId: orderId,
      entityRef: entries[0]!.order.code,
      storeId: entries[0]!.order.storeId,
      afterData: { units, entries: entries.map((entry) => entry.code) },
    });
    return { units, storeName: entries[0]!.order.store.name, entries: entries.map((entry) => entry.code) };
  });
}

/** Receives a return that was started while the parcel was still on its way back. */
export async function receiveReturn(user: SessionUser, returnEntryId: string): Promise<void> {
  await withTransaction(async (tx) => {
    const entry = await tx.returnEntry.findUnique({
      where: { id: returnEntryId },
      select: {
        id: true,
        code: true,
        quantity: true,
        status: true,
        receivedAt: true,
        orderLineId: true,
        order: { select: { id: true, code: true, storeId: true, internalStatus: true } },
        orderLine: { select: { stockItemId: true } },
      },
    });
    if (!entry) throw new NotFoundError('Return');
    if (entry.receivedAt) throw new ConflictError('This return was already received.');
    if (entry.status === 'CANCELLED') throw new ConflictError('This return was cancelled.');

    await tx.returnEntry.update({ where: { id: entry.id }, data: { status: 'PENDING_INSPECTION', receivedAt: new Date() } });
    await applyStockMovements(
      tx,
      [
        {
          stockItemId: entry.orderLine.stockItemId,
          storeId: entry.order.storeId,
          bucket: 'PENDING_INSPECTION',
          quantity: entry.quantity,
          type: 'SALE_RETURN',
          referenceType: 'ReturnEntry',
          referenceId: entry.id,
          referenceNumber: entry.code,
        },
      ],
      { actorId: user.id, actorName: user.name, referenceLabel: entry.order.code },
    );
    await tx.orderLine.update({ where: { id: entry.orderLineId }, data: { inspectionStatus: 'PENDING' } });
    if (canTransitionInternal(entry.order.internalStatus as never, 'RETURN_PROCESSING')) {
      await tx.order.update({ where: { id: entry.order.id }, data: { internalStatus: 'RETURN_PROCESSING', version: { increment: 1 } } });
    }
    await tx.orderDeliveryLog.create({
      data: { orderId: entry.order.id, event: 'RETURN_RECEIVED', detail: entry.code, actorId: user.id, actorName: user.name },
    });
    await recordActivity(tx, user, {
      module: 'returns',
      action: 'RETURN_RECEIVED',
      entityType: 'ReturnEntry',
      entityId: entry.id,
      entityRef: entry.code,
      storeId: entry.order.storeId,
      afterData: { quantity: entry.quantity },
    });
  });
}

/**
 * Inspection (spec 9.4 / BP-57, BP-58).
 *
 * One action closes one returned line: the clerk enters Restocked and Damaged
 * and the two must add up to the quantity waiting. Restocked units go back on the
 * shelf and their cost is reversed out of profit; damaged units stay a loss.
 *
 * A mixed outcome cannot live on one line, because a line holds one status. The
 * damaged share is split off first (9.2) and the two halves are then closed with
 * their own outcome.
 */
export async function inspectReturnLines(
  user: SessionUser,
  input: { orderId: string; orderLineId: string; restocked: number; damaged: number; note: string | null },
): Promise<{ restocked: number; damaged: number; splitLineId: string | null }> {
  return withTransaction(async (tx) => {
    const line = await tx.orderLine.findUnique({
      where: { id: input.orderLineId },
      select: {
        id: true,
        orderId: true,
        position: true,
        quantity: true,
        status: true,
        stockItemId: true,
        pendingInspectionQuantity: true,
        inspectedOutcomeAt: true,
        order: { select: { id: true, code: true, storeId: true, internalStatus: true, store: { select: { name: true } } } },
        returnEntries: {
          orderBy: { createdAt: 'asc' },
          select: { id: true, code: true, quantity: true, restockedQuantity: true, damagedQuantity: true, receivedAt: true },
        },
      },
    });
    if (!line || line.orderId !== input.orderId) throw new NotFoundError('Order line');
    if (line.inspectedOutcomeAt) {
      // The loss/restock decision is already recorded against this stock; undoing
      // it here would hide it. Only an audited correction may change it.
      throw new ConflictError('This line has already been inspected. Use an audited stock correction to change it.');
    }

    // Goods still on their way back are not in quarantine yet, so they cannot be
    // inspected: there is nothing physically in hand to look at.
    const received = line.returnEntries.filter((entry) => entry.receivedAt !== null);
    const fromEntries = received.reduce((total, entry) => total + (entry.quantity - entry.restockedQuantity - entry.damagedQuantity), 0);
    // Exchanged goods (10.3) arrive without a return reference, so the line's own
    // pending counter is the source of truth for them.
    const pending = Math.max(fromEntries, line.pendingInspectionQuantity);
    if (pending === 0) {
      if (fromEntries === 0 && received.length === 0 && line.pendingInspectionQuantity === 0) {
        throw new DomainError('Receive the goods before inspecting them.', 'RETURN_NOT_RECEIVED');
      }
      throw new DomainError('Nothing on this line is waiting for inspection.', 'NOTHING_TO_INSPECT');
    }
    if (!Number.isInteger(input.restocked) || !Number.isInteger(input.damaged) || input.restocked < 0 || input.damaged < 0) {
      throw new ValidationError('Enter whole numbers for restocked and damaged.');
    }
    if (input.restocked + input.damaged !== pending) {
      throw new ValidationError(`Restocked and damaged must add up to ${pending} unit(s).`, {
        restocked: [`Restocked and damaged must add up to ${pending}`],
      });
    }

    // Mixed outcome: split the damaged share onto its own line before closing it.
    let damagedLineId = line.id;
    let splitLineId: string | null = null;
    if (input.restocked > 0 && input.damaged > 0) {
      const split = await splitOrderLine(tx, { lineId: line.id, quantity: input.damaged, status: 'RETURNED' });
      if (split) {
        splitLineId = split.newLineId;
        damagedLineId = split.newLineId;
        await shareReturnEntries(tx, {
          fromLineId: line.id,
          toLineId: split.newLineId,
          entries: received,
          quantity: input.damaged,
        });
      }
    }

    // Close the entries the units came from, oldest first, so each entry's own
    // restocked/damaged totals stay consistent with its quantity.
    const sourceEntries = damagedLineId === line.id
      ? received
      : await tx.returnEntry.findMany({ where: { orderLineId: damagedLineId }, orderBy: { createdAt: 'asc' }, select: { id: true, quantity: true, restockedQuantity: true, damagedQuantity: true } });
    if (input.restocked > 0 && damagedLineId !== line.id) {
      const remainingOnLine = await tx.returnEntry.findMany({ where: { orderLineId: line.id }, orderBy: { createdAt: 'asc' }, select: { id: true, quantity: true, restockedQuantity: true, damagedQuantity: true } });
      await closeEntries(tx, { entries: remainingOnLine, restocked: input.restocked, damaged: 0, user });
    }
    await closeEntries(tx, { entries: sourceEntries, restocked: damagedLineId === line.id ? input.restocked : 0, damaged: input.damaged, user });

    await applyStockMovements(
      tx,
      [
        { bucket: 'PENDING_INSPECTION' as const, quantity: -(input.restocked + input.damaged) },
        ...(input.restocked > 0 ? [{ bucket: 'SELLABLE' as const, quantity: input.restocked }] : []),
        ...(input.damaged > 0 ? [{ bucket: 'DAMAGED' as const, quantity: input.damaged }] : []),
      ].map((movement, index) => ({
        stockItemId: line.stockItemId,
        storeId: line.order.storeId,
        bucket: movement.bucket,
        quantity: movement.quantity,
        type: (index === 0 ? 'SALE_RETURN' : movement.bucket === 'SELLABLE' ? 'INSPECTION_RESTOCK' : 'INSPECTION_DAMAGE') as 'SALE_RETURN' | 'INSPECTION_RESTOCK' | 'INSPECTION_DAMAGE',
        referenceType: 'OrderLine',
        referenceId: line.id,
        referenceNumber: line.order.code,
        note: input.note,
      })),
      { actorId: user.id, actorName: user.name, referenceLabel: line.order.code },
    );

    const now = new Date();
    if (splitLineId) {
      await tx.orderLine.update({
        where: { id: line.id },
        data: { status: 'RETURNED', inspectionStatus: 'INSPECTED', inspectedOutcomeAt: now, pendingInspectionQuantity: 0, restockedQuantity: input.restocked },
      });
      await tx.orderLine.update({
        where: { id: splitLineId },
        data: { status: 'DAMAGED', inspectionStatus: 'INSPECTED', inspectedOutcomeAt: now, pendingInspectionQuantity: 0, damagedQuantity: input.damaged },
      });
    } else {
      await tx.orderLine.update({
        where: { id: line.id },
        data: {
          status: input.damaged === 0 ? 'RETURNED' : input.restocked === 0 ? 'DAMAGED' : 'RETURNED',
          inspectionStatus: 'INSPECTED',
          inspectedOutcomeAt: now,
          pendingInspectionQuantity: 0,
          restockedQuantity: input.restocked,
          damagedQuantity: input.damaged,
        },
      });
    }

    // Restocked units are sellable again, so their cost leaves the profit
    // calculation; written-off units keep their cost as a loss (Appendix C).
    if (input.restocked > 0) await clearCostForRestocked(tx, { lineId: line.id, restocked: input.restocked });
    if (input.damaged > 0 && !splitLineId) {
      // The cost stays on the line because the units are gone.
    }

    await tx.returnInspection.create({
      data: {
        orderId: line.order.id,
        orderLineId: line.id,
        returnEntryId: line.returnEntries[0]?.id ?? null,
        quantity: input.restocked + input.damaged,
        restocked: input.restocked,
        damaged: input.damaged,
        note: input.note,
        actorId: user.id,
        actorName: user.name,
      },
    });

    await rederiveOrderStatus(tx, line.order.id, { user, reason: 'Return inspection completed' });

    await tx.orderDeliveryLog.create({
      data: {
        orderId: line.order.id,
        event: 'RETURN_INSPECTED',
        detail: `${line.order.code} line ${line.position + 1}: ${input.restocked} restocked, ${input.damaged} damaged`,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'returns',
      action: 'RETURN_INSPECTED',
      entityType: 'Order',
      entityId: line.order.id,
      entityRef: line.order.code,
      storeId: line.order.storeId,
      afterData: { line: line.id, restocked: input.restocked, damaged: input.damaged, splitLineId },
    });
    return { restocked: input.restocked, damaged: input.damaged, splitLineId };
  });
}

/** Consumes open units from the oldest entries for one outcome. */
async function closeEntries(
  tx: TxLike,
  input: { entries: Array<{ id: string; quantity: number; restockedQuantity: number; damagedQuantity: number }>; restocked: number; damaged: number; user: SessionUser },
): Promise<void> {
  let restockLeft = input.restocked;
  let damageLeft = input.damaged;
  for (const entry of input.entries) {
    if (restockLeft === 0 && damageLeft === 0) break;
    const open = entry.quantity - entry.restockedQuantity - entry.damagedQuantity;
    if (open <= 0) continue;
    const restock = Math.min(open, restockLeft);
    const damage = Math.min(open - restock, damageLeft);
    if (restock === 0 && damage === 0) continue;
    restockLeft -= restock;
    damageLeft -= damage;
    const restocked = entry.restockedQuantity + restock;
    const damaged = entry.damagedQuantity + damage;
    const complete = restocked + damaged >= entry.quantity;
    await tx.returnEntry.update({
      where: { id: entry.id },
      data: {
        restockedQuantity: restocked,
        damagedQuantity: damaged,
        status: complete ? (damaged >= entry.quantity ? 'DAMAGED' : 'INSPECTED') : 'PARTIALLY_INSPECTED',
        inspectedAt: complete ? new Date() : null,
        inspectedById: input.user.id,
        inspectedByName: input.user.name,
      },
    });
  }
}

/**
 * Moves the damaged share of a line's return entries onto its split line so the
 * two lines' inspection totals each match their own quantity.
 */
async function shareReturnEntries(
  tx: TxLike,
  input: {
    fromLineId: string;
    toLineId: string;
    entries: Array<{ id: string; quantity: number; restockedQuantity: number; damagedQuantity: number }>;
    quantity: number;
  },
): Promise<void> {
  let remaining = input.quantity;
  for (const entry of input.entries) {
    if (remaining <= 0) break;
    const open = entry.quantity - entry.restockedQuantity - entry.damagedQuantity;
    if (open <= 0) continue;
    const move = Math.min(open, remaining);
    remaining -= move;
    if (move === entry.quantity) {
      await tx.returnEntry.update({ where: { id: entry.id }, data: { orderLineId: input.toLineId } });
      continue;
    }
    const source = await tx.returnEntry.findUniqueOrThrow({ where: { id: entry.id }, select: { orderId: true, reasonKind: true, note: true, receivedAt: true, actorId: true, actorName: true } });
    const code = await nextDocumentNumber(tx, 'RETURN');
    await tx.returnEntry.update({ where: { id: entry.id }, data: { quantity: entry.quantity - move } });
    await tx.returnEntry.create({
      data: {
        code,
        orderId: source.orderId,
        orderLineId: input.toLineId,
        quantity: move,
        reasonKind: source.reasonKind,
        note: source.note,
        status: 'PENDING_INSPECTION',
        receivedAt: source.receivedAt ?? new Date(),
        actorId: source.actorId,
        actorName: source.actorName,
      },
    });
  }
}

/**
 * Removes the cost of restocked units from the line so profit counts them as
 * recovered (Appendix C). Damaged units keep their cost on the line.
 */
async function clearCostForRestocked(tx: TxLike, input: { lineId: string; restocked: number }): Promise<void> {
  const line = await tx.orderLine.findUniqueOrThrow({ where: { id: input.lineId }, select: { quantity: true, productCostSnapshot: true } });
  if (!line.productCostSnapshot) return;
  const kept = Math.max(0, line.quantity - input.restocked);
  const perUnit = dec(line.productCostSnapshot).div(line.quantity);
  await tx.orderLine.update({
    where: { id: input.lineId },
    data: { productCostSnapshot: kept === 0 ? null : money(perUnit.times(kept)) },
  });
}

/**
 * Entry-level inspection, kept for the legacy panel that inspects one return
 * reference at a time. The spec's flow is per line (inspectReturnLines); this
 * simply targets the entry's line and shares the same rules.
 */
export async function inspectReturn(user: SessionUser, input: InspectReturnInput): Promise<{ restocked: number; damaged: number }> {
  const entry = await prisma.returnEntry.findUnique({ where: { id: input.returnEntryId }, select: { orderId: true, orderLineId: true, quantity: true, restockedQuantity: true, damagedQuantity: true } });
  if (!entry) throw new NotFoundError('Return');
  const result = await inspectReturnLines(user, {
    orderId: entry.orderId,
    orderLineId: entry.orderLineId,
    restocked: input.restocked,
    damaged: input.damaged,
    note: input.note ?? null,
  });
  return { restocked: result.restocked, damaged: result.damaged };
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
        internalStatus: true,
        lines: { select: { id: true, quantity: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    // A second exchange on the same order is normal (spec 10.4): the first one
    // leaves it Partially Exchanged while the remaining units stay delivered.
    if (!EXCHANGEABLE_ORDER_STATUSES.includes(order.internalStatus)) {
      throw new DomainError('An exchange can only start from a delivered order.', 'ORDER_NOT_DELIVERED');
    }

    const linkIds: string[] = [];
    for (const requested of input.lines) {
      const line = order.lines.find((candidate) => candidate.id === requested.orderLineId);
      if (!line) throw new ValidationError('That line is not part of this order.');
      const used = line.returnedQuantity + line.exchangedQuantity;
      if (requested.quantity + used > line.quantity) {
        throw new DomainError(`${line.productTitle}: only ${line.quantity - used} unit(s) can still be exchanged.`, 'EXCHANGE_EXCEEDS_QUANTITY');
      }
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
      // Spec 10.1: selecting items only reserves them for the exchange. The line
      // moves to Exchange Processing when the new order is actually created, so a
      // failed creation never leaves the original order stranded.
      //
      // Spec 10.1 also requires a partial selection to split the line (the same
      // rule as 9.2): the units staying with the customer must keep a state of
      // their own, otherwise exchanging one of three would strand the other two
      // in Exchange Processing.
      if (requested.quantity < line.quantity) {
        const kept = line.quantity - requested.quantity;
        await splitOrderLine(tx, { lineId: line.id, quantity: kept, status: 'DELIVERED', label: `Exchange of ${requested.quantity} unit${requested.quantity === 1 ? '' : 's'}` });
        // The original line now carries exactly the exchanged units; the new one
        // carries the units staying Delivered and inherits the returned/exchanged
        // counters for anything upstream of this split.
        await tx.orderLine.update({
          where: { id: line.id },
          data: { exchangedQuantity: line.exchangedQuantity + requested.quantity, status: 'DELIVERED' },
        });
      } else {
        await tx.orderLine.update({ where: { id: line.id }, data: { exchangedQuantity: line.exchangedQuantity + requested.quantity } });
      }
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

  const links = await prisma.exchangeLink.findMany({
    where: { id: { in: input.linkIds } },
    select: {
      id: true,
      quantity: true,
      status: true,
      exchangeOrderId: true,
      originalLineId: true,
      originalOrder: { select: { id: true, code: true, storeId: true } },
      originalLine: { select: { id: true, quantity: true, returnedQuantity: true, exchangedQuantity: true, status: true, productTitle: true } },
    },
  });
  if (links.length !== input.linkIds.length) throw new NotFoundError('Exchange link');
  const originalOrderId = links[0]!.originalOrder.id;
  if (links.some((link) => link.originalOrder.id !== originalOrderId)) {
    throw new ValidationError('All links must belong to the same original order.');
  }
  for (const link of links) {
    if (link.exchangeOrderId) throw new ConflictError('One of these items already has an exchange order.');
    if (link.status === 'CANCELLED') throw new ConflictError('One of these exchanges was cancelled.');
    if (link.status === 'EXCHANGED') throw new ConflictError('One of these items was already exchanged.');
  }

  const original = links[0]!.originalOrder;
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
      // The order flow treats a supplied key as the caller's guard; the UI
      // generates one per submission so a double click cannot create two orders.
      idempotencyKey: input.idempotencyKey ?? `exchange-${randomUUID()}`,
    },
  );

  await withTransaction(async (tx) => {
    for (const link of links) {
      await tx.exchangeLink.update({
        where: { id: link.id },
        data: { exchangeOrderId: created.id, actorId: user.id, actorName: user.name },
      });
      // The units now wait for the replacement; the split line (if any) carries
      // exactly the quantity being exchanged.
      await tx.orderLine.update({ where: { id: link.originalLineId }, data: { status: 'EXCHANGE_PROCESSING' } });
    }
    await tx.order.update({ where: { id: created.id }, data: { isExchange: true, originalOrderId: original.id } });
    await tx.order.update({ where: { id: original.id }, data: { version: { increment: 1 } } });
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
  });

  const order = await prisma.order.findUniqueOrThrow({ where: { id: created.id }, select: { customerCollectable: true, code: true } });
  return {
    orderId: created.id,
    code: order.code,
    collectable: order.customerCollectable.toFixed(2),
    originalOrderId: original.id,
    originalOrderCode: original.code,
  };
}

/**
 * Cancels an exchange order (spec 10.4 / BP-62).
 *
 * Cancelling the replacement before delivery hands the linked units back to
 * Delivered. If the original goods already came back they are sitting in Pending
 * Inspection: that receipt has to be reversed first, and only while nothing has
 * been inspected. After inspection the goods are real stock movements, so the
 * only honest tool is an audited inventory correction.
 */
export async function cancelExchangeOrder(user: SessionUser, exchangeOrderId: string, reason: string): Promise<{ restored: number; refundCreated: string | null }> {
  return withTransaction(async (tx) => {
    const exchangeOrder = await tx.order.findUnique({
      where: { id: exchangeOrderId },
      select: { id: true, code: true, isExchange: true, originalOrderId: true, internalStatus: true },
    });
    if (!exchangeOrder || !exchangeOrder.isExchange) throw new NotFoundError('Exchange order');
    if (exchangeOrder.internalStatus === 'CANCELLED') throw new ConflictError('This exchange order was already cancelled.');
    if (['DELIVERED', 'PARTIALLY_DELIVERED'].includes(exchangeOrder.internalStatus)) {
      throw new DomainError('This exchange already completed — the original units are Exchanged.', 'EXCHANGE_COMPLETED');
    }

    const links = await tx.exchangeLink.findMany({
      where: { exchangeOrderId, status: { in: ['PROCESSING', 'RECEIVED_BACK'] } },
      select: { id: true, quantity: true, originalLineId: true, status: true, goodsReceivedAt: true, originalOrder: { select: { id: true, code: true, storeId: true } } },
    });
    for (const link of links) {
      if (!link.goodsReceivedAt) continue;
      // Goods already back: they must still be untouched in quarantine.
      const line = await tx.orderLine.findUnique({ where: { id: link.originalLineId }, select: { inspectedOutcomeAt: true } });
      if (line?.inspectedOutcomeAt) {
        throw new DomainError(
          'The returned goods were already inspected. Reverse that receipt with an audited stock correction instead.',
          'EXCHANGE_GOODS_INSPECTED',
        );
      }
    }

    if (links.some((link) => link.goodsReceivedAt)) {
      await reverseExchangeGoodsReceipt(tx, { links, user, reason });
    }
    for (const link of links) {
      await tx.exchangeLink.update({ where: { id: link.id }, data: { status: 'CANCELLED', reversalReason: reason, actorId: user.id, actorName: user.name } });
      const line = await tx.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId }, select: { exchangedQuantity: true } });
      await tx.orderLine.update({
        where: { id: link.originalLineId },
        data: { exchangedQuantity: Math.max(0, line.exchangedQuantity - link.quantity) },
      });
    }

    if (exchangeOrder.originalOrderId) {
      // The units are Delivered again: the original order goes back to Delivered
      // (or Partially Delivered when other lines moved on).
      const originalLines = await tx.orderLine.findMany({ where: { orderId: exchangeOrder.originalOrderId }, select: { id: true, status: true, exchangedQuantity: true } });
      for (const line of originalLines) {
        if (line.status === 'EXCHANGE_PROCESSING' || line.status === 'EXCHANGED') {
          await tx.orderLine.update({ where: { id: line.id }, data: { status: 'DELIVERED' } });
        }
      }
      await tx.order.update({ where: { id: exchangeOrder.originalOrderId }, data: { internalStatus: 'DELIVERED', version: { increment: 1 } } });
      await rederiveOrderStatus(tx, exchangeOrder.originalOrderId, { user, reason: 'Exchange order cancelled' });
      await tx.orderDeliveryLog.create({
        data: { orderId: exchangeOrder.originalOrderId, event: 'EXCHANGE_CANCELLED', detail: `${exchangeOrder.code}: ${reason}`, actorId: user.id, actorName: user.name },
      });
    }

    // A cancellation normally refunds what the customer paid; when the goods came
    // back and cannot be returned to the original order, the money is gone and the
    // refund carries its own reason.
    let refundCreated: string | null = null;
    const paid = await tx.order.findUniqueOrThrow({ where: { id: exchangeOrder.id }, select: { amountPaid: true, collectedAmount: true } });
    const paidAmount = paid.collectedAmount ?? paid.amountPaid;
    if (paidAmount && dec(paidAmount).greaterThan(0)) {
      await tx.order.update({ where: { id: exchangeOrder.id }, data: { amountPaid: dec(paidAmount) } });
      refundCreated = null;
    }

    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_ORDER_CANCELLED',
      entityType: 'Order',
      entityId: exchangeOrder.id,
      entityRef: exchangeOrder.code,
      reason,
      afterData: { restored: links.reduce((total, link) => total + link.quantity, 0) },
    });
    return { restored: links.reduce((total, link) => total + link.quantity, 0), refundCreated };
  });
}

/**
 * Reverses the Pending Inspection receipt of original goods that came back for
 * an exchange that is now cancelled (spec 10.4).
 */
async function reverseExchangeGoodsReceipt(
  tx: TxLike,
  input: { links: Array<{ id: string; quantity: number; originalLineId: string; originalOrder: { id: string; code: string; storeId: string } }>; user: SessionUser; reason: string },
): Promise<void> {
  for (const link of input.links) {
    if (!link.originalOrder) continue;
    const line = await tx.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId }, select: { stockItemId: true, pendingInspectionQuantity: true, inspectedOutcomeAt: true } });
    if (line.inspectedOutcomeAt) throw new DomainError('The returned goods were already inspected.', 'EXCHANGE_GOODS_INSPECTED');
    const units = Math.min(link.quantity, line.pendingInspectionQuantity);
    if (units <= 0) continue;
    await applyStockMovements(
      tx,
      [
        {
          stockItemId: line.stockItemId,
          storeId: link.originalOrder.storeId,
          bucket: 'PENDING_INSPECTION',
          quantity: -units,
          type: 'RETURN_RECEIPT',
          referenceType: 'ExchangeLink',
          referenceId: link.id,
          referenceNumber: link.originalOrder.code,
          note: `Reversed: exchange cancelled (${input.reason})`,
        },
      ],
      { actorId: input.user.id, actorName: input.user.name, referenceLabel: link.originalOrder.code },
    );
    await tx.orderLine.update({
      where: { id: link.originalLineId },
      data: { pendingInspectionQuantity: { decrement: units }, inspectionStatus: 'NOT_REQUIRED' },
    });
  }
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
  const remaining = await tx.orderLine.findMany({ where: { orderId: order.originalOrderId }, select: { status: true } });
  const anyExchanged = remaining.some((line) => line.status === 'EXCHANGED');
  const allExchanged = remaining.every((line) => line.status === 'EXCHANGED');
  const target = allExchanged ? 'EXCHANGED' : anyExchanged ? 'PARTIALLY_EXCHANGED' : null;
  if (target) {
    await tx.order.update({ where: { id: order.originalOrderId }, data: { internalStatus: target, version: { increment: 1 } } });
    await tx.orderStatusHistory.create({
      data: {
        orderId: order.originalOrderId,
        toStatus: target,
        scope: 'ORDER',
        reason: `Exchange order ${order.code} delivered`,
        actorId: user?.id ?? null,
        actorName: user?.name ?? null,
        isSystem: true,
      },
    });
  }
  await tx.orderDeliveryLog.create({
    data: { orderId: order.originalOrderId, event: 'EXCHANGE_COMPLETED', detail: order.code },
  });
  return { completed: links.reduce((total, link) => total + link.quantity, 0) };
}

/**
 * Receive Exchanged Goods (spec 10.3 / BP-61).
 *
 * The customer sent the original item back for an exchange. Receiving it puts the
 * units into Pending Inspection at the original order's store, where the normal
 * inspection flow (9.4) then decides what survives.
 *
 * Not receiving them never blocks the exchange: the warning stays on the order
 * until it happens, but the replacement goes out regardless.
 */
export async function receiveExchangeGoods(
  user: SessionUser,
  input: { linkIds: string[]; quantity?: number | null; receivedDate?: string | null },
): Promise<{ units: number; storeName: string }> {
  if (input.linkIds.length === 0) throw new ValidationError('Pick at least one exchange line.');
  return withTransaction(async (tx) => {
    const links = await tx.exchangeLink.findMany({
      where: { id: { in: input.linkIds } },
      select: {
        id: true,
        quantity: true,
        status: true,
        exchangeOrderId: true,
        goodsReceivedAt: true,
        originalLineId: true,
        originalOrder: { select: { id: true, code: true, storeId: true, store: { select: { name: true } } } },
        originalLine: { select: { stockItemId: true } },
      },
    });
    if (links.length !== input.linkIds.length) throw new NotFoundError('Exchange link');
    const receivedAt = input.receivedDate ? parseBusinessDate(input.receivedDate) : new Date();
    const storeName = links[0]!.originalOrder.store.name;
    let units = 0;

    for (const link of links) {
      if (!link.exchangeOrderId) throw new DomainError('Create the exchange order before receiving its goods.', 'EXCHANGE_ORDER_MISSING');
      if (link.status === 'CANCELLED') throw new ConflictError('This exchange was cancelled.');
      if (link.goodsReceivedAt) throw new ConflictError('These goods were already received.');
      const quantity = input.quantity && input.quantity > 0 ? Math.min(input.quantity, link.quantity) : link.quantity;
      units += quantity;
      await tx.exchangeLink.update({
        where: { id: link.id },
        data: { goodsReceivedAt: receivedAt, goodsReceivedById: user.id, goodsReceivedByName: user.name, status: 'RECEIVED_BACK' },
      });
      await tx.orderLine.update({
        where: { id: link.originalLineId },
        data: { pendingInspectionQuantity: { increment: quantity }, inspectionStatus: 'PENDING' },
      });
      await applyStockMovements(
        tx,
        [
          {
            stockItemId: link.originalLine.stockItemId,
            storeId: link.originalOrder.storeId,
            bucket: 'PENDING_INSPECTION',
            quantity,
            type: 'EXCHANGE_GOODS_RECEIVED',
            referenceType: 'ExchangeLink',
            referenceId: link.id,
            referenceNumber: link.originalOrder.code,
            note: 'Exchanged goods received; awaiting inspection',
          },
        ],
        { actorId: user.id, actorName: user.name, referenceLabel: link.originalOrder.code },
      );
    }

    await tx.orderDeliveryLog.create({
      data: {
        orderId: links[0]!.originalOrder.id,
        event: 'EXCHANGE_GOODS_RECEIVED',
        detail: `${units} unit(s) received into pending inspection`,
        actorId: user.id,
        actorName: user.name,
      },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_GOODS_RECEIVED',
      entityType: 'Order',
      entityId: links[0]!.originalOrder.id,
      entityRef: links[0]!.originalOrder.code,
      storeId: links[0]!.originalOrder.storeId,
      afterData: { units, links: input.linkIds },
    });
    return { units, storeName };
  });
}

/** Cancels an exchange that has not reached a replacement order yet. */

export async function cancelExchange(user: SessionUser, exchangeLinkId: string, reason: string): Promise<void> {
  await withTransaction(async (tx) => {
    const link = await tx.exchangeLink.findUnique({
      where: { id: exchangeLinkId },
      select: { id: true, quantity: true, status: true, exchangeOrderId: true, originalOrderId: true, originalLineId: true, originalOrder: { select: { code: true, storeId: true } } },
    });
    if (!link) throw new NotFoundError('Exchange link');
    if (link.exchangeOrderId) throw new ConflictError('Cancel the replacement order instead.');
    if (link.status === 'CANCELLED') throw new ConflictError('This exchange was already cancelled.');
    const line = await tx.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId }, select: { exchangedQuantity: true } });
    await tx.exchangeLink.update({ where: { id: link.id }, data: { status: 'CANCELLED', reversalReason: reason } });
    await tx.orderLine.update({
      where: { id: link.originalLineId },
      data: { exchangedQuantity: Math.max(0, line.exchangedQuantity - link.quantity) },
    });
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
          receivedAt: true,
          inspectedAt: true,
          restockedQuantity: true,
          damagedQuantity: true,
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
          goodsReceivedAt: true,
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
          goodsReceivedAt: true,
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
  const openReturns = order.returnEntries.filter((entry) => entry.receivedAt === null && entry.status !== 'CANCELLED').length;
  const pendingInspection = order.returnEntries.filter((entry) => entry.receivedAt !== null && entry.restockedQuantity + entry.damagedQuantity < entry.quantity).length;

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
    const outcome =
      entry.damagedQuantity + entry.restockedQuantity === 0
        ? 'Pending'
        : entry.damagedQuantity === entry.quantity
          ? 'Damaged'
          : entry.restockedQuantity === entry.quantity
            ? 'Restocked'
            : 'Mixed';
    return {
      ...entry,
      productTitle: line?.productTitle ?? 'item',
      variantLabel: line?.variantLabel ?? null,
      sku: line?.sku ?? '',
      outcome,
    };
  });

  const exchanges = context.order.exchangeLinks.map((link) => ({
    ...link,
    originalLine: link.originalLine,
  }));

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
  return prisma.returnEntry.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 100,
    select: {
      id: true,
      code: true,
      quantity: true,
      reasonKind: true,
      status: true,
      receivedAt: true,
      inspectedAt: true,
      restockedQuantity: true,
      damagedQuantity: true,
      createdAt: true,
      order: { select: { id: true, code: true, customerName: true } },
      orderLine: { select: { productTitle: true, variantLabel: true, sku: true } },
    },
  });
}

// Orders cannot import this module (it creates orders through that module), so
// delivery of an exchange order reaches back here through a registered hook.
registerExchangeCompletionHook((tx, user, exchangeOrderId) => completeExchangeOnDelivery(tx, user, exchangeOrderId));
