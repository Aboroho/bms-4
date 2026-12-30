import 'server-only';
import type { OrderLineStatus } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { reverseMovements } from '@/features/inventory/server';

import { rederiveOrderStatus as rederiveOrderStatusTx } from '@/features/orders/server';
import { lockOrderFinancialContext, recalculateOrderFinancials } from '@/features/financials/server';
import { applyLineTransitions } from '@/features/orders/server';
import { POST_DISPATCH_ORDER_STATUSES } from '@/features/orders/shared';
import type { ReceiveExchangeGoodsInput } from '@/features/returns/schemas/returns.schema';
import { requireExchangePermissionsIn } from '../workflows/create-exchange';
import { hasStoreAccess, requireResourceStorePermission } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/**
 * Cancels an exchange replacement before dispatch or receipt. The replacement's
 * reservations are released and every pending original link is reversed to
 * Delivered in the same transaction.
 */
export async function cancelExchangeOrder(user: SessionUser, exchangeOrderId: string, reason: string): Promise<{ originalOrderId: string }> {
  if (reason.trim().length < 5) throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });
  return withTransaction((tx) => cancelExchangeOrderTx(tx, user, exchangeOrderId, reason));
}

/**
 * Receives the original goods of an exchange: Exchange processing → Exchanged
 * moves Incoming transit → Available and completes the link.
 */
export async function receiveExchangeGoods(
  user: SessionUser,
  input: ReceiveExchangeGoodsInput,
): Promise<{ orderId: string; exchangeOrderId: string; units: number }> {
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'exchange.receive');
    const link = await tx.exchangeLink.findUnique({
      where: { id: input.exchangeLinkId },
      select: {
        id: true,
        quantity: true,
        status: true,
        acceptedAt: true,
        transitStoreId: true,
        originalOrderId: true,
        originalLineId: true,
        exchangeOrderId: true,
        exchangeOrder: { select: { id: true, storeId: true, status: true, isExchange: true, originalOrderId: true } },
      },
    });
    if (!link) throw new NotFoundError('Exchange link');
    if (link.status !== 'PROCESSING' || link.acceptedAt) {
      throw new DomainError('This exchange has already been settled.', 'EXCHANGE_SETTLED');
    }
    if (!link.exchangeOrderId || !link.exchangeOrder || !link.exchangeOrder.isExchange || link.exchangeOrder.originalOrderId !== link.originalOrderId) {
      throw new DomainError('This exchange link has no valid replacement order.', 'EXCHANGE_LINK_MISMATCH');
    }
    if (link.exchangeOrder.status === 'CANCELLED') {
      throw new DomainError('The replacement order is cancelled, so its original goods cannot be received.', 'EXCHANGE_CANCELLED');
    }

    const original = await tx.order.findUnique({
      where: { id: link.originalOrderId },
      select: { id: true, code: true, storeId: true },
    });
    if (!original) throw new NotFoundError('Original order');
    // Canonical financial locks for the original order before its line is
    // claimed or moved, so the refresh below cannot invert against a resync.
    await lockOrderFinancialContext(tx, original.id);
    const receivingStoreId = link.transitStoreId ?? original.storeId;
    if (!hasStoreAccess(user, original.storeId) || !hasStoreAccess(user, link.exchangeOrder.storeId) || !hasStoreAccess(user, receivingStoreId)) {
      throw new ForbiddenError('You do not have access to every store involved in this exchange receipt.');
    }
    /*
     * Confirming the physical receipt of the original goods is its own
     * capability, and it is checked in every store this receipt touches: the
     * store that receives the goods, the store that owns the original order and
     * the store that owns the replacement. The globally selected store never
     * decides it.
     */
    requireExchangePermissionsIn(user, [receivingStoreId, original.storeId, link.exchangeOrder.storeId], 'exchanges.view', 'exchanges.receive');
    if (input.storeId !== receivingStoreId) {
      throw new DomainError('Receive the original goods at the store holding this exchange in transit.', 'EXCHANGE_STORE_MISMATCH');
    }

    const line = await tx.orderLine.findUnique({
      where: { id: link.originalLineId },
      select: { id: true, stockItemId: true, status: true, quantity: true, returnedQuantity: true, exchangedQuantity: true },
    });
    if (!line || line.status !== 'EXCHANGE_PROCESSING') {
      throw new DomainError('The original quantity is no longer in exchange processing.', 'NOT_IN_EXCHANGE');
    }
    if (line.quantity !== link.quantity || line.exchangedQuantity < link.quantity) {
      throw new DomainError('The linked exchange quantity no longer matches its original line.', 'EXCHANGE_LINE_MISMATCH');
    }

    // Claim finality before posting inventory. Cancellation uses the same
    // conditional update, so only one operation can settle a link.
    const claimed = await tx.exchangeLink.updateMany({
      where: { id: link.id, status: 'PROCESSING', acceptedAt: null },
      data: { status: 'EXCHANGED', acceptedAt: new Date(), acceptedById: user.id, acceptedByName: user.name },
    });
    if (claimed.count !== 1) throw new DomainError('This exchange has already been settled.', 'EXCHANGE_SETTLED');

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
          request: { lineId: line.id, quantity: link.quantity, targetStatus: 'EXCHANGED', transitStoreId: receivingStoreId },
        }],
      },
    );
    await rederiveOrderStatusTx(tx, original.id, { user, reason: 'Exchange goods received' });
    await recalculateOrderFinancials(tx, original.id);
    await recordActivity(tx, user, {
      module: 'exchanges',
      action: 'EXCHANGE_GOODS_RECEIVED',
      entityType: 'ExchangeLink',
      entityId: link.id,
      storeId: original.storeId,
      reason: input.note ?? null,
      afterData: { quantity: link.quantity, exchangeOrderId: link.exchangeOrderId, receivingStoreId },
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'exchange.receive' }, data: { resultRef: link.id } });
    return { orderId: original.id, exchangeOrderId: link.exchangeOrderId, units: link.quantity };
  });
}

/**
 * Backward-compatible link endpoint. Cancelling any link cancels its entire
 * replacement order because replacement lines are not mapped one-to-one to
 * original links; cancelling less would leave stock reservations ambiguous.
 */
export async function cancelExchange(
  user: SessionUser,
  exchangeLinkId: string,
  reason: string,
): Promise<{ orderId: string; exchangeOrderId: string }> {
  if (reason.trim().length < 5) throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });
  return withTransaction(async (tx) => {
    const link = await tx.exchangeLink.findUnique({
      where: { id: exchangeLinkId },
      select: { id: true, originalOrderId: true, exchangeOrderId: true },
    });
    if (!link) throw new NotFoundError('Exchange link');
    if (!link.exchangeOrderId) throw new DomainError('This exchange link has no replacement order to cancel.', 'EXCHANGE_ORDER_MISSING');
    const result = await cancelExchangeOrderTx(tx, user, link.exchangeOrderId, reason);
    if (result.originalOrderId !== link.originalOrderId) {
      throw new DomainError('This exchange link points to a different original order.', 'EXCHANGE_LINK_MISMATCH');
    }
    return { orderId: result.originalOrderId, exchangeOrderId: link.exchangeOrderId };
  });
}

/** Reverse the original Complete → Incoming transit movement and restore its line. */
async function restoreCancelledExchangeLineTx(
  tx: Tx,
  user: SessionUser,
  original: { id: string; code: string; storeId: string },
  link: { id: string; originalLineId: string; quantity: number; transitStoreId: string | null },
  line: { id: string; stockItemId: string; status: OrderLineStatus; quantity: number; exchangedQuantity: number },
  reason: string,
): Promise<void> {
  /*
   * Re-read the line at restore time: the counter decrement below must be
   * derived from the line's current persisted values, never from a snapshot
   * taken earlier in the transaction (another link or transition may have
   * already restored part of this line).
   */
  const current = await tx.orderLine.findUnique({
    where: { id: line.id },
    select: { id: true, stockItemId: true, status: true, quantity: true, exchangedQuantity: true },
  });
  if (!current || current.status !== 'EXCHANGE_PROCESSING') {
    throw new DomainError('The linked original quantity is no longer in exchange processing.', 'NOT_IN_EXCHANGE');
  }
  if (current.quantity !== link.quantity || current.exchangedQuantity < link.quantity) {
    throw new DomainError('The linked exchange quantity no longer matches its original line.', 'EXCHANGE_LINE_MISMATCH');
  }

  const movements = await tx.inventoryMovement.findMany({
    where: {
      orderLineId: line.id,
      referenceType: 'ORDER',
      referenceId: original.id,
      movementType: 'EXCHANGE',
      sourceBucket: 'COMPLETE',
      destinationBucket: 'INCOMING_TRANSIT',
      reversesMovementId: null,
      reversedByMovements: { none: {} },
    },
    select: {
      id: true,
      stockItemId: true,
      sourceBucket: true,
      destinationBucket: true,
      sourceStoreId: true,
      destinationStoreId: true,
      quantity: true,
      referenceType: true,
      referenceId: true,
      referenceNumber: true,
      orderLineId: true,
      purchaseLineId: true,
      receiptLineId: true,
      adjustmentLineId: true,
      transferLineId: true,
    },
  });
  const transitStoreId = link.transitStoreId ?? original.storeId;
  if (
    movements.length !== 1 ||
    movements[0]!.stockItemId !== current.stockItemId ||
    movements[0]!.quantity !== link.quantity ||
    movements[0]!.sourceStoreId !== original.storeId ||
    movements[0]!.destinationStoreId !== transitStoreId
  ) {
    throw new DomainError('The original exchange movement could not be verified for reversal.', 'EXCHANGE_MOVEMENT_MISSING');
  }

  await reverseMovements(
    tx,
    movements,
    { reason: `Exchange cancellation: ${reason}`, type: 'REVERSAL' },
    { actorId: user.id, actorName: user.name, referenceLabel: original.code },
  );
  await tx.orderLine.update({
    where: { id: current.id },
    data: {
      status: 'DELIVERED',
      exchangedQuantity: Math.max(0, current.exchangedQuantity - link.quantity),
      transitStoreId: null,
    },
  });
  await tx.orderStatusHistory.create({
    data: {
      orderId: original.id,
      fromStatus: 'EXCHANGE_PROCESSING',
      toStatus: 'DELIVERED',
      scope: 'LINE',
      orderLineId: line.id,
      quantity: link.quantity,
      reason,
      actorId: user.id,
      actorName: user.name,
      isSystem: false,
    },
  });
}

/** Cancels the replacement and all of its pending links atomically. */
async function cancelExchangeOrderTx(
  tx: Tx,
  user: SessionUser,
  exchangeOrderId: string,
  reason: string,
): Promise<{ originalOrderId: string }> {
  const order = await tx.order.findUnique({
    where: { id: exchangeOrderId },
    select: {
      id: true,
      code: true,
      storeId: true,
      status: true,
      isExchange: true,
      courierStatus: true,
      originalOrderId: true,
      consignment: { select: { id: true, cancelledAt: true } },
      exchangeLinksAsNew: {
        select: {
          id: true,
          originalOrderId: true,
          originalLineId: true,
          quantity: true,
          status: true,
          transitStoreId: true,
          acceptedAt: true,
        },
      },
      lines: { select: { id: true, status: true } },
    },
  });
  if (!order) throw new NotFoundError('Exchange order');
  if (!order.isExchange || !order.originalOrderId) throw new DomainError('This order is not an exchange order.', 'NOT_EXCHANGE');
  if (!hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to this order.');
  const original = await tx.order.findUnique({
    where: { id: order.originalOrderId },
    select: { id: true, code: true, storeId: true },
  });
  if (!original) throw new NotFoundError('Original order');
  // Lock the original's financial context before any link claim or stock
  // movement; the replacement cancellation below locks its own (unassigned)
  // context through changeOrderStatus.
  await lockOrderFinancialContext(tx, original.id);
  if (!hasStoreAccess(user, original.storeId)) throw new ForbiddenError('You do not have access to the original order.');
  /*
   * Cancelling an exchange releases the replacement's reservations and restores
   * the original quantities, so both stores must grant the exact capabilities:
   * exchange cancellation (with exchange visibility) and order cancellation.
   */
  requireResourceStorePermission(user, order.storeId, 'exchanges.view', 'exchanges.cancel', 'orders.cancel');
  requireResourceStorePermission(user, original.storeId, 'exchanges.view', 'exchanges.cancel');
  if (order.exchangeLinksAsNew.length === 0) {
    throw new DomainError('This exchange order has no linked original quantities.', 'EXCHANGE_LINKS_MISSING');
  }
  if (order.exchangeLinksAsNew.some((link) => link.acceptedAt || link.status === 'EXCHANGED')) {
    throw new DomainError('Original goods have already been received for this exchange; it can no longer be cancelled.', 'EXCHANGE_RECEIVED');
  }
  if (order.exchangeLinksAsNew.some((link) => link.status !== 'PROCESSING' && link.status !== 'CANCELLED')) {
    throw new DomainError('The exchange has already been settled and can no longer be cancelled.', 'EXCHANGE_SETTLED');
  }
  if (order.exchangeLinksAsNew.some((link) => link.originalOrderId !== original.id)) {
    throw new DomainError('This exchange contains a link to a different original order.', 'EXCHANGE_LINK_MISMATCH');
  }
  if (
    order.status === 'CANCELLED' &&
    order.exchangeLinksAsNew.every((link) => link.status === 'CANCELLED') &&
    order.lines.every((line) => line.status === 'CANCELLED')
  ) {
    return { originalOrderId: original.id };
  }

  const replacementCannotCancel =
    POST_DISPATCH_ORDER_STATUSES.includes(order.status) ||
    order.lines.some((line) => ['DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST'].includes(line.status));
  if (replacementCannotCancel) {
    throw new DomainError('A replacement parcel that has been dispatched or received cannot be cancelled.', 'ALREADY_DISPATCHED');
  }

  const activeLinks = order.exchangeLinksAsNew.filter((link) => link.status === 'PROCESSING');
  const originalLines = activeLinks.length > 0
    ? await tx.orderLine.findMany({
        where: { orderId: original.id, id: { in: activeLinks.map((link) => link.originalLineId) } },
        select: { id: true, stockItemId: true, status: true, quantity: true, exchangedQuantity: true },
      })
    : [];
  const linesById = new Map(originalLines.map((line) => [line.id, line]));
  for (const link of activeLinks) {
    const line = linesById.get(link.originalLineId);
    if (!line) throw new DomainError('A linked original line no longer belongs to the original order.', 'EXCHANGE_LINK_MISMATCH');
    if (line.status !== 'EXCHANGE_PROCESSING') {
      throw new DomainError('A linked original quantity is no longer in exchange processing.', 'NOT_IN_EXCHANGE');
    }
    if (line.quantity !== link.quantity || line.exchangedQuantity < link.quantity) {
      throw new DomainError('The linked exchange quantity no longer matches its original line.', 'EXCHANGE_LINE_MISMATCH');
    }
  }

  // Claim all outstanding links before touching stock. A concurrent receipt wins
  // the same row-level condition or this transaction rolls back without changes.
  if (activeLinks.length > 0) {
    const claimed = await tx.exchangeLink.updateMany({
      where: { id: { in: activeLinks.map((link) => link.id) }, status: 'PROCESSING', acceptedAt: null },
      data: { status: 'CANCELLED', reversalReason: reason },
    });
    if (claimed.count !== activeLinks.length) {
      throw new DomainError('An exchange link was received or changed while cancellation was in progress.', 'EXCHANGE_SETTLED');
    }
  }

  // The replacement's normal order cancellation releases its Booked quantities.
  // It is deliberately not sent to the courier cancellation API: an already-live
  // consignment is preserved and shown as an operational warning instead.
  const hasOpenReplacementLines = order.lines.some((line) => line.status !== 'CANCELLED');
  if (order.status !== 'CANCELLED' || hasOpenReplacementLines) {
    await import('@/features/orders/server').then((module) => module.changeOrderStatus(
      user,
      { orderId: order.id, status: 'CANCELLED', reason },
      tx,
      { allowExchangeCancellation: true },
    ));
  }

  for (const link of activeLinks) {
    const line = linesById.get(link.originalLineId)!;
    await restoreCancelledExchangeLineTx(tx, user, original, link, line, reason);
  }
  await rederiveOrderStatusTx(tx, original.id, { user, reason: `Exchange order ${order.code} cancelled` });
  await recalculateOrderFinancials(tx, original.id);

  const activeCourierBooking = Boolean(order.consignment && !order.consignment.cancelledAt && order.courierStatus !== 'CANCELLED');
  if (activeCourierBooking) {
    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: 'EXCHANGE_CANCELLED_WITH_ACTIVE_COURIER_BOOKING',
        detail: 'The exchange replacement was cancelled, but its courier booking remains active. This order is now view-only; resolve the carrier booking outside the order workflow.',
        actorId: user.id,
        actorName: user.name,
      },
    });
  }
  await recordActivity(tx, user, {
    module: 'exchanges',
    action: 'EXCHANGE_ORDER_CANCELLED',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    reason,
    afterData: {
      originalOrderId: original.id,
      cancelledLinkIds: activeLinks.map((link) => link.id),
      replacementReservationsReleased: true,
      activeCourierBooking,
    },
  });
  return { originalOrderId: original.id };
}
