import 'server-only';

import { randomUUID } from 'node:crypto';

import type { OrderStatus, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { nextDocumentNumber } from '@/lib/documents';
import { dec, money } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import { recordLineStatusChanges, recalculateOrderTotals } from '@/features/orders/service';
import { rederiveOrderStatus as rederiveOrderStatusTx } from '@/features/orders/line-service';
import { applyLineTransitions } from '@/features/orders/line-service';
import { canTransitionLine, LINE_STATUS_LABELS } from '@/features/orders/status';
import type {
  CreateExchangeOrderInput,
  CreateReturnInput,
  ReceiveExchangeGoodsInput,
  RecordRefundInput,
} from '@/features/returns/schemas';

/**
 * Returns, exchanges and refunds (policy §9).
 *
 * There is no return-request document workflow. The Return & Delivery tab moves
 * quantities from one line status to another and the shared line service posts
 * the matching movement. A ReturnEntry only exists as the audit trail of that
 * decision, so the same quantity can never be "expected" twice.
 *
 * A refund remains a separate money document against collected cash; it never
 * moves stock.
 */

const RETURN_HOME_STATUSES: OrderStatus[] = ['DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'MIXED'];
const EXCHANGEABLE_ORDER_STATUSES: OrderStatus[] = ['DELIVERED', 'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'MIXED'];
const REFUNDABLE_ORDER_STATUSES: OrderStatus[] = ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGED', 'PARTIALLY_EXCHANGED', 'MIXED'];


/**
 * Compatibility entry point used by API clients and the integration tests: it
 * records the audit entries for a return decision. Quantity changes remain the
 * responsibility of `recordLineStatusChanges`, which is the only writer.
 */
export async function createReturn(
  user: SessionUser,
  input: CreateReturnInput,
): Promise<{ id: string; code: string; returnCode: string; entryIds: string[]; returnCodes: string[] }> {
  if (input.lines.length === 0) throw new ValidationError('Pick at least one line to return.');
  if (new Set(input.lines.map((line) => line.orderLineId)).size !== input.lines.length) {
    throw new ValidationError('The same order line appears more than once.');
  }
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'return.create');
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        status: true,
        lines: { select: { id: true, quantity: true, status: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
    if (!RETURN_HOME_STATUSES.includes(order.status)) {
      throw new DomainError('A return can only start once the order has been dispatched.', 'ORDER_NOT_DISPATCHABLE');
    }

    const codes: string[] = [];
    const entryIds: string[] = [];
    for (const line of input.lines) {
      const target = order.lines.find((candidate) => candidate.id === line.orderLineId);
      if (!target) throw new ValidationError('One of those lines is not part of this order.');
      if (!canTransitionLine(target.status, 'RETURN_PROCESSING')) {
        throw new DomainError(`${target.productTitle} is ${LINE_STATUS_LABELS[target.status].toLowerCase()} and cannot enter return processing.`, 'INVALID_LINE_TRANSITION');
      }
      const available = target.quantity - target.returnedQuantity - target.exchangedQuantity;
      if (line.quantity > available) {
        throw new DomainError(`${target.productTitle}: only ${Math.max(0, available)} unit(s) can still be returned.`, 'RETURN_EXCEEDS_QUANTITY');
      }
      const code = await nextDocumentNumber(tx, 'RETURN');
      codes.push(code);
    }

    await recordLineStatusChanges(user, {
      orderId: order.id,
      reason: input.note ?? `Return started (${input.reasonKind.replaceAll('_', ' ').toLowerCase()})`,
      changes: input.lines.map((line) => ({ lineId: line.orderLineId, quantity: line.quantity, targetStatus: 'RETURN_PROCESSING' as const })),
    });

    for (const [index, line] of input.lines.entries()) {
      const entry = await tx.returnEntry.create({
        data: {
          code: codes[index]!,
          orderId: order.id,
          orderLineId: line.orderLineId,
          quantity: line.quantity,
          reasonKind: input.reasonKind,
          note: input.note ?? null,
          status: 'RETURN_PROCESSING',
          transitStoreId: order.storeId,
          actorId: user.id,
          actorName: user.name,
        },
        select: { id: true },
      });
      entryIds.push(entry.id);
    }
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'return.create' }, data: { resultRef: order.id } });
    return { id: order.id, code: order.code, returnCode: codes[0] ?? '', entryIds, returnCodes: codes };
  });
}

/**
 * Moves quantities from the return / exchange transit bucket to an outcome.
 * The stock decisions are exactly the policy's:
 *
 *   Return processing → Returned : Incoming transit → On hand
 *   Return processing → Damaged  : Incoming transit → Damaged
 *   Return processing → Lost     : Incoming transit → Lost
 *   Exchange processing → Exchanged : Incoming transit → On hand
 */
export async function markReturned(user: SessionUser, input: { orderId: string; changes: Array<{ lineId: string; quantity: number; targetStatus: 'RETURNED' | 'DAMAGED' | 'LOST' | 'EXCHANGED' | 'DELIVERED'; storeId?: string | null }>; reason: string; idempotencyKey?: string | null }): Promise<{ orderId: string; entries: number }> {
  const result = await recordLineStatusChanges(user, {
    orderId: input.orderId,
    reason: input.reason,
    idempotencyKey: input.idempotencyKey,
    changes: input.changes.map((change) => ({
      lineId: change.lineId,
      quantity: change.quantity,
      targetStatus: change.targetStatus,
      transitStoreId: change.storeId ?? null,
    })),
  });
  const moved = result.lines.reduce((total, line) => total + line.quantity, 0);
  await withTransaction(async (tx) => {
    const entries = await tx.returnEntry.findMany({
      where: { orderId: input.orderId, status: 'RETURN_PROCESSING' },
      select: { id: true, quantity: true, orderLineId: true },
    });
    for (const entry of entries) {
      const change = input.changes.find((candidate) => candidate.lineId === entry.orderLineId);
      if (!change) continue;
      await tx.returnEntry.update({
        where: { id: entry.id },
        data: {
          status: change.targetStatus,
          ...(change.targetStatus === 'EXCHANGED' ? {} : {}),
        },
      });
    }
    await recordActivity(tx, user, {
      module: 'returns',
      action: 'RETURN_OUTCOME_RECORDED',
      entityType: 'Order',
      entityId: input.orderId,
      reason: input.reason,
      afterData: { moved },
    });
  });
  return { orderId: input.orderId, entries: input.changes.length };
}

/**
 * Records a refund against an order. Capped at what the customer actually paid,
 * minus refunds already given, unless the actor holds `refunds.override`.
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
      select: { id: true, code: true, storeId: true, status: true, customerCollectable: true, collectedAmount: true, amountPaid: true, refundedAmount: true },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    if (!REFUNDABLE_ORDER_STATUSES.includes(order.status)) {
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
    await recalculateOrderTotals(tx, order.id);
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
 * Creates the replacement order and starts exchange processing on the original
 * quantities in one transaction (§9.2).
 *
 * Original units move Delivered → Exchange processing, which posts
 * Complete → Incoming transit. Cancelling the replacement before receipt moves
 * them back and reverses the movement.
 */
export async function createExchangeOrder(
  user: SessionUser,
  input: CreateExchangeOrderInput,
): Promise<{ orderId: string; code: string; collectable: string; originalOrderId: string; originalOrderCode: string }> {
  if (input.selections.length === 0) throw new ValidationError('Select the original items being exchanged.');
  if (new Set(input.selections.map((selection) => selection.orderLineId)).size !== input.selections.length) {
    throw new ValidationError('The same original line was selected more than once.');
  }
  if (!canAccessStore(user, input.storeId)) throw new ForbiddenError('You do not have access to the selected exchange store.');

  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'exchange.create');
    const original = await tx.order.findUnique({
      where: { id: input.originalOrderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        version: true,
        status: true,
        lines: {
          select: { id: true, stockItemId: true, quantity: true, status: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true, variantLabel: true, sku: true },
        },
      },
    });
    if (!original) throw new NotFoundError('Original order');
    if (!canAccessStore(user, original.storeId)) throw new ForbiddenError('You do not have access to the original order.');
    if (!EXCHANGEABLE_ORDER_STATUSES.includes(original.status)) {
      throw new DomainError('An exchange can only start from a delivered order.', 'ORDER_NOT_DELIVERED');
    }

    const selectedLines: Array<{ selection: CreateExchangeOrderInput['selections'][number]; line: (typeof original.lines)[number] }> = [];
    for (const selection of input.selections) {
      const line = original.lines.find((candidate) => candidate.id === selection.orderLineId);
      if (!line) throw new ValidationError('That line is not part of the original order.');
      if (line.status !== 'DELIVERED') throw new DomainError(`${line.productTitle} is not currently Delivered.`, 'LINE_NOT_DELIVERED');
      const available = line.quantity - line.returnedQuantity - line.exchangedQuantity;
      if (selection.quantity > available) {
        throw new DomainError(`${line.productTitle}: only ${Math.max(available, 0)} unit(s) can still be exchanged.`, 'EXCHANGE_EXCEEDS_QUANTITY');
      }
      selectedLines.push({ selection, line });
    }

    const claimed = await tx.order.updateMany({ where: { id: original.id, version: original.version }, data: { version: { increment: 1 } } });
    if (claimed.count !== 1) throw new VersionConflictError('original order');

    const created = await import('@/features/orders/service').then((module) => module.createOrder(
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
        orderDiscountType: input.orderDiscountType ?? null,
        orderDiscountValue: input.orderDiscountValue ?? null,
        amountPaid: input.amountPaid ?? null,
        idempotencyKey: `exchange-order-${randomUUID()}`,
      },
      tx,
    ));

    // Original quantities: Delivered → Exchange processing (Complete → Incoming).
    for (const { selection, line } of selectedLines) {
      const transitions = await applyLineTransitions(
        tx,
        { userId: user.id, userName: user.name },
        {
          orderId: original.id,
          orderCode: original.code,
          orderStoreId: original.storeId,
          reason: `Linked to exchange order ${created.code}`,
          transitions: [{
            line,
            request: {
              lineId: line.id,
              quantity: selection.quantity,
              targetStatus: 'EXCHANGE_PROCESSING',
              transitStoreId: input.storeId,
              reason: `Exchange order ${created.code}`,
            },
            exchangeStoreId: input.storeId,
          }],
        },
      );
      const moved = transitions[0];
      if (!moved) throw new ConflictError('Could not start exchange processing for the selected quantity.');
      if (selection.quantity < line.quantity) {
        // applyLineTransitions already split the row for a partial quantity.
      }
      await tx.exchangeLink.create({
        data: {
          originalOrderId: original.id,
          originalLineId: moved.lineId,
          exchangeOrderId: created.id,
          quantity: selection.quantity,
          status: 'PROCESSING',
          transitStoreId: input.storeId,
          actorId: user.id,
          actorName: user.name,
        },
      });
    }

    await tx.order.update({ where: { id: created.id }, data: { isExchange: true, originalOrderId: original.id } });
    await rederiveOrderStatusTx(tx, original.id, { user, reason: `Exchange order ${created.code} created` });
    const detail = selectedLines
      .map(({ selection, line }) => `${line.productTitle}${line.variantLabel ? ` · ${line.variantLabel}` : ''} ×${selection.quantity}`)
      .join(', ');
    await tx.orderDeliveryLog.create({
      data: { orderId: original.id, event: 'EXCHANGE_ORDER_CREATED', detail: `${created.code} · ${detail}`, actorId: user.id, actorName: user.name },
    });
    await tx.orderDeliveryLog.create({
      data: { orderId: created.id, event: 'EXCHANGE_LINKED_TO_ORIGINAL', detail: original.code, actorId: user.id, actorName: user.name },
    });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_ORDER_CREATED',
      entityType: 'Order',
      entityId: created.id,
      entityRef: created.code,
      storeId: original.storeId,
      reason: `Exchange for ${original.code}`,
      afterData: {
        originalOrderId: original.id,
        originalOrderCode: original.code,
        replacementStoreId: input.storeId,
        selections: selectedLines.map(({ selection, line }) => ({ orderLineId: line.id, productTitle: line.productTitle, quantity: selection.quantity })),
      },
    });

    const replacement = await tx.order.findUniqueOrThrow({ where: { id: created.id }, select: { customerCollectable: true, code: true } });
    await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'exchange.create' }, data: { resultRef: created.id } });
    return {
      orderId: created.id,
      code: replacement.code,
      collectable: replacement.customerCollectable.toFixed(2),
      originalOrderId: original.id,
      originalOrderCode: original.code,
    };
  });
}

/**
 * Cancels an exchange order before its original goods have been received.
 * The original quantities return to Delivered and the movement is reversed.
 */
export async function cancelExchangeOrder(user: SessionUser, exchangeOrderId: string, reason: string): Promise<{ originalOrderId: string }> {
  if (reason.trim().length < 5) throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });
  return withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: exchangeOrderId },
      select: {
        id: true,
        code: true,
        storeId: true,
        status: true,
        version: true,
        originalOrderId: true,
        exchangeLinksAsNew: { select: { id: true, originalOrderId: true, originalLineId: true, quantity: true, status: true, transitStoreId: true, acceptedAt: true } },
        lines: { select: { id: true, stockItemId: true, status: true } },
      },
    });
    if (!order) throw new NotFoundError('Exchange order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
    if (!order.originalOrderId) throw new DomainError('This order is not an exchange order.', 'NOT_EXCHANGE');
    const accepted = order.exchangeLinksAsNew.some((link) => link.acceptedAt || link.status !== 'PROCESSING');
    if (accepted) throw new DomainError('Original goods have already been received for this exchange; it can no longer be cancelled.', 'EXCHANGE_RECEIVED');
    if (order.status !== 'CANCELLED') {
      await import('@/features/orders/service').then((module) => module.changeOrderStatus(user, { orderId: order.id, status: 'CANCELLED', reason }));
    }

    // Reopen the original quantities: Exchange processing → Delivered (reverse).
    const original = await tx.order.findUniqueOrThrow({
      where: { id: order.originalOrderId! },
      select: { id: true, code: true, storeId: true },
    });
    for (const link of order.exchangeLinksAsNew) {
      const line = await tx.orderLine.findUnique({ where: { id: link.originalLineId }, select: { id: true, stockItemId: true, status: true, quantity: true, returnedQuantity: true, exchangedQuantity: true } });
      if (!line || line.status !== 'EXCHANGE_PROCESSING') continue;
      await applyLineTransitions(
        tx,
        { userId: user.id, userName: user.name },
        {
          orderId: original.id,
          orderCode: original.code,
          orderStoreId: original.storeId,
          reason: `Exchange order ${order.code} cancelled: ${reason}`,
          transitions: [{
            line,
            request: { lineId: line.id, quantity: link.quantity, targetStatus: 'DELIVERED', transitStoreId: link.transitStoreId ?? order.storeId },
          }],
        },
      );
      await tx.exchangeLink.update({
        where: { id: link.id },
        data: { status: 'CANCELLED', reversalReason: reason },
      });
    }
    await rederiveOrderStatusTx(tx, original.id, { user, reason: `Exchange order ${order.code} cancelled` });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_ORDER_CANCELLED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason,
      afterData: { originalOrderId: original.id },
    });
    return { originalOrderId: original.id };
  });
}

/**
 * Receives the original goods of an exchange: Exchange processing → Exchanged
 * moves Incoming transit → On hand and completes the link.
 */
export async function receiveExchangeGoods(user: SessionUser, input: ReceiveExchangeGoodsInput): Promise<{ orderId: string; units: number }> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'exchange.receive');
    const link = await tx.exchangeLink.findUnique({
      where: { id: input.exchangeLinkId },
      select: { id: true, quantity: true, status: true, transitStoreId: true, originalOrderId: true, originalLineId: true, exchangeOrderId: true },
    });
    if (!link) throw new NotFoundError('Exchange link');
    if (link.status !== 'PROCESSING') throw new DomainError('This exchange has already been settled.', 'EXCHANGE_SETTLED');
    const original = await tx.order.findUniqueOrThrow({ where: { id: link.originalOrderId }, select: { id: true, code: true, storeId: true } });
    if (!canAccessStore(user, original.storeId)) throw new ForbiddenError('You do not have access to the original order.');
    const line = await tx.orderLine.findUnique({ where: { id: link.originalLineId }, select: { id: true, stockItemId: true, status: true, quantity: true, returnedQuantity: true, exchangedQuantity: true } });
    if (!line || line.status !== 'EXCHANGE_PROCESSING') throw new DomainError('The original quantity is no longer in exchange processing.', 'NOT_IN_EXCHANGE');

    await applyLineTransitions(
      tx,
      { userId: user.id, userName: user.name },
      {
        orderId: original.id,
        orderCode: original.code,
        orderStoreId: original.storeId,
        reason: input.note ?? 'Original exchange goods received and accepted',
        transitions: [{
          line,
          request: { lineId: line.id, quantity: link.quantity, targetStatus: 'EXCHANGED', transitStoreId: input.storeId ?? link.transitStoreId ?? original.storeId },
        }],
      },
    );
    await tx.exchangeLink.update({
      where: { id: link.id },
      data: { status: 'EXCHANGED', acceptedAt: new Date(), acceptedById: user.id, acceptedByName: user.name },
    });
    await rederiveOrderStatusTx(tx, original.id, { user, reason: 'Exchange goods received' });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_GOODS_RECEIVED',
      entityType: 'ExchangeLink',
      entityId: link.id,
      storeId: original.storeId,
      reason: input.note ?? null,
      afterData: { quantity: link.quantity, exchangeOrderId: link.exchangeOrderId },
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'exchange.receive' }, data: { resultRef: link.id } });
    return { orderId: original.id, units: link.quantity };
  });
}

/** Cancels one exchange link (units back to Delivered) without touching the replacement order. */
export async function cancelExchange(user: SessionUser, exchangeLinkId: string, reason: string): Promise<{ orderId: string }> {
  if (reason.trim().length < 5) throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });
  return withTransaction(async (tx) => {
    const link = await tx.exchangeLink.findUnique({
      where: { id: exchangeLinkId },
      select: { id: true, quantity: true, status: true, transitStoreId: true, originalOrderId: true, originalLineId: true },
    });
    if (!link) throw new NotFoundError('Exchange link');
    if (link.status !== 'PROCESSING') throw new DomainError('Only a processing exchange can be cancelled.', 'EXCHANGE_SETTLED');
    const original = await tx.order.findUniqueOrThrow({ where: { id: link.originalOrderId }, select: { id: true, code: true, storeId: true } });
    if (!canAccessStore(user, original.storeId)) throw new ForbiddenError('You do not have access to the original order.');
    const line = await tx.orderLine.findUnique({ where: { id: link.originalLineId }, select: { id: true, stockItemId: true, status: true, quantity: true, returnedQuantity: true, exchangedQuantity: true } });
    if (!line || line.status !== 'EXCHANGE_PROCESSING') throw new DomainError('The original quantity is no longer in exchange processing.', 'NOT_IN_EXCHANGE');
    await applyLineTransitions(
      tx,
      { userId: user.id, userName: user.name },
      {
        orderId: original.id,
        orderCode: original.code,
        orderStoreId: original.storeId,
        reason,
        transitions: [{ line, request: { lineId: line.id, quantity: link.quantity, targetStatus: 'DELIVERED', transitStoreId: link.transitStoreId ?? original.storeId } }],
      },
    );
    await tx.exchangeLink.update({ where: { id: link.id }, data: { status: 'CANCELLED', reversalReason: reason } });
    await rederiveOrderStatusTx(tx, original.id, { user, reason });
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_CANCELLED',
      entityType: 'ExchangeLink',
      entityId: link.id,
      storeId: original.storeId,
      reason,
    });
    return { orderId: original.id };
  });
}

export async function getReturnContext(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      status: true,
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
          exchangedQuantity: true,
          stockItemId: true,
          position: true,
          sourceOrderLineId: true,
          splitFromPosition: true,
          transitStoreId: true,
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
          transitStoreId: true,
          note: true,
          createdAt: true,
          actorName: true,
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
          transitStoreId: true,
          acceptedAt: true,
          acceptedByName: true,
          actorName: true,
          originalLine: { select: { productTitle: true, variantLabel: true, sku: true, position: true, status: true } },
          exchangeOrder: { select: { id: true, code: true, status: true, customerCollectable: true, orderDate: true } },
        },
      },
      exchangeOrders: { select: { id: true, code: true, status: true, customerCollectable: true, orderDate: true } },
      originalOrder: { select: { id: true, code: true, status: true } },
      exchangeLinksAsNew: {
        select: {
          id: true,
          quantity: true,
          status: true,
          transitStoreId: true,
          acceptedAt: true,
          acceptedByName: true,
          originalOrder: { select: { id: true, code: true, status: true } },
          originalLine: { select: { id: true, productTitle: true, variantLabel: true, sku: true, position: true, status: true } },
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
  const openReturns = order.returnEntries.filter((entry) => entry.status === 'RETURN_PROCESSING').length;
  const inTransit = order.lines.reduce((total, line) => total + (line.status === 'RETURN_PROCESSING' || line.status === 'EXCHANGE_PROCESSING' ? line.quantity : 0), 0);

  return {
    order,
    lines: units,
    refundable,
    paid,
    openReturns,
    inTransit,
    canStartReturn: RETURN_HOME_STATUSES.includes(order.status) && units.some((line) => line.returnable > 0),
    canRefund: REFUNDABLE_ORDER_STATUSES.includes(order.status),
    canExchange: EXCHANGEABLE_ORDER_STATUSES.includes(order.status),
  };
}

/**
 * What the create-order form needs to open prefilled for an exchange (§9.2).
 * Browser state only: nothing is persisted until the replacement is submitted.
 */
export async function getExchangeDraft(
  user: SessionUser,
  originalOrderId: string,
  selections: Array<{ orderLineId: string; quantity: number }>,
) {
  if (selections.length === 0 || new Set(selections.map((selection) => selection.orderLineId)).size !== selections.length) return null;
  const order = await prisma.order.findUnique({
    where: { id: originalOrderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      status: true,
      channel: true,
      customerId: true,
      customerName: true,
      customerPhone: true,
      customerAltPhone: true,
      deliveryAddress: true,
      deliveryDistrict: true,
      deliveryUpazila: true,
      deliveryNote: true,
      lines: {
        where: { id: { in: selections.map((selection) => selection.orderLineId) } },
        select: { id: true, stockItemId: true, quantity: true, status: true, returnedQuantity: true, exchangedQuantity: true, productTitle: true, variantLabel: true, sku: true },
      },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to the original order.');
  if (!EXCHANGEABLE_ORDER_STATUSES.includes(order.status) || order.lines.length !== selections.length) return null;

  const lines = selections.map((selection) => {
    const line = order.lines.find((candidate) => candidate.id === selection.orderLineId);
    if (!line || line.status !== 'DELIVERED') return null;
    const available = line.quantity - line.returnedQuantity - line.exchangedQuantity;
    if (!Number.isInteger(selection.quantity) || selection.quantity <= 0 || selection.quantity > available) return null;
    return { ...selection, line };
  });
  if (lines.some((line) => line === null)) return null;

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
      note: order.deliveryNote ?? '',
    },
    selections: lines.map((selected) => ({
      orderLineId: selected!.orderLineId,
      quantity: selected!.quantity,
      productTitle: selected!.line.productTitle,
      variantLabel: selected!.line.variantLabel,
      sku: selected!.line.sku,
    })),
  };
}

export type ReturnContext = Awaited<ReturnType<typeof getReturnContext>>;

/** The returns-and-exchanges tab plus the related-orders view (§9). */
export function returnsAndExchanges(context: ReturnContext) {
  const lineById = new Map(context.lines.map((line) => [line.id, line]));
  const returns = context.order.returnEntries.map((entry) => {
    const line = lineById.get(entry.orderLineId);
    return {
      ...entry,
      expected: entry.quantity,
      received: entry.status === 'RETURN_PROCESSING' ? 0 : entry.quantity,
      outstanding: entry.status === 'RETURN_PROCESSING' ? entry.quantity : 0,
      dispositionOutstanding: 0,
      productTitle: line?.productTitle ?? 'item',
      variantLabel: line?.variantLabel ?? null,
      sku: line?.sku ?? '',
      outcome: entry.status === 'RETURN_PROCESSING' ? 'In transit' : LINE_STATUS_LABELS[entry.status as keyof typeof LINE_STATUS_LABELS] ?? entry.status,
    };
  });

  const exchanges = context.order.exchangeLinks.map((link) => ({
    ...link,
    goodsReceivedQuantity: link.status === 'EXCHANGED' ? link.quantity : 0,
    goodsOutstandingQuantity: link.status === 'EXCHANGED' ? 0 : link.quantity,
    originalLine: link.originalLine,
  }));

  return { returns, exchanges };
}

/** The original order as seen from an exchange order, including covered quantities. */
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
  if (params.status && params.status !== 'ALL') where.status = params.status;
  if (params.q) where.OR = [{ code: { contains: params.q } }, { order: { code: { contains: params.q } } }];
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
      transitStoreId: true,
      createdAt: true,
      order: { select: { id: true, code: true, customerName: true } },
      orderLine: { select: { productTitle: true, variantLabel: true, sku: true, status: true } },
    },
  });
}
