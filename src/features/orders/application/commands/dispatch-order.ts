import 'server-only';
import type { OrderLineStatus, OrderStatus } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { ORDER_STATUS_LABELS } from '@/features/orders/domain/status';
import { applyLineTransitions, rederiveOrderStatus as rederiveOrderStatusTx } from '@/features/orders/application/commands/order-lines';
import { recalculateOrderFinancials } from '@/features/financials/server';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import { enqueueEcommerceTrackingEvent } from '@/features/ecommerce/server';
import { assertOrderNotCancelledExchange } from '../../domain/policies/order-workflow.policy';
import { OrderForTransition, loadOrderForTransition, readyParcelMovementIds, requirePermission } from './order-transitions';
import { PRE_DISPATCH_LINE_STATUSES } from '@/features/orders/domain/status';

/**
 * Moves an order's lines to Ready to dispatch after a courier booking.
 *
 * Booking a Confirmed order and resuming a booked On hold / Pre-order order both
 * land here (policy §3.2, §3.3). Lines that are already Ready to dispatch are
 * left alone, and a line that has physically shipped is never pulled back.
 */
export async function moveLinesToReady(
  tx: Tx,
  user: { id: string | null; name: string },
  orderId: string,
  orderCode: string,
  orderStoreId: string,
  reason: string,
): Promise<{ moved: number }> {
  const order = await loadOrderForTransition(tx, orderId);
  const candidates = order.lines.filter((line) => PRE_DISPATCH_LINE_STATUSES.includes(line.status) && line.status !== 'READY_TO_DISPATCH');
  if (candidates.length === 0) return { moved: 0 };
  const results = await applyLineTransitions(tx, { userId: user.id, userName: user.name, isSystem: user.id === null }, {
    orderId,
    orderCode,
    orderStoreId,
    transitions: candidates.map((line) => ({
      line,
      request: { lineId: line.id, quantity: line.quantity, targetStatus: 'READY_TO_DISPATCH' as OrderLineStatus },
    })),
    reason,
    orderLevelMove: true,
  });
  return { moved: results.length };
}

/**
 * After a successful courier booking: every pre-dispatch line that still owes a
 * parcel becomes Ready to dispatch (reserving it). Booking failure never reaches
 * this function, so a failed call changes nothing (§13).
 */
export async function markLinesReadyToDispatch(
  tx: Tx,
  orderId: string,
  actor: { id: string | null; name: string },
  detail: { providerName: string; trackingCode?: string | null },
): Promise<{ moved: number }> {
  const order = await loadOrderForTransition(tx, orderId);
  const candidates = order.lines.filter((line) => PRE_DISPATCH_LINE_STATUSES.includes(line.status) && line.status !== 'READY_TO_DISPATCH');
  if (candidates.length === 0) return { moved: 0 };
  const results = await applyLineTransitions(tx, { userId: actor.id, userName: actor.name, isSystem: actor.id === null }, {
    orderId: order.id,
    orderCode: order.code,
    orderStoreId: order.storeId,
    transitions: candidates.map((line) => ({
      line,
      request: { lineId: line.id, quantity: line.quantity, targetStatus: 'READY_TO_DISPATCH' as OrderLineStatus },
    })),
    reason: `Courier booked with ${detail.providerName}${detail.trackingCode ? ` (${detail.trackingCode})` : ''}`,
  });
  await rederiveOrderStatusTx(tx, order.id, { user: actor.id ? { id: actor.id, name: actor.name } : null, reason: 'Courier booked' });
  return { moved: results.length };
}

/**
 * Staff confirm that the parcel physically left the store.
 *
 * Dispatch is an order-level action from Ready to dispatch or Ready Parcel's
 * Packaged state and moves each active line to `DISPATCHED` (policy §3.3.5).
 * The ordinary path posts one movement per line, `Booked → Outgoing transit`;
 * Ready Parcel packaging only removes units from physical racks, so this is
 * where packaged orders record the ledger movement (without duplicate rack work).
 *
 * Lines that already settled (a partial delivery, a return in progress) keep
 * their own status; dispatch never invents a per-line outcome.
 */
export async function markOrderDispatched(
  user: SessionUser,
  input: { orderId: string; note?: string | null; confirmRackOutWarning?: boolean },
): Promise<{ moved: number }> {
  requirePermission(user, 'orders.mark_dispatched');
  return withTransaction(async (tx) => {
    const order = await loadOrderForTransition(tx, input.orderId);
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    assertOrderNotCancelledExchange(order);
    const result = await dispatchOrderTx(tx, user, order, input.note?.trim() || 'Parcel dispatched', Boolean(input.confirmRackOutWarning));
    await enqueueEcommerceTrackingEvent(tx, order.id, 'order.dispatched');
    return { moved: result.moved };
  });
}

/**
 * The physical handover, inside the caller's transaction (policy §3.3.5).
 *
 * Shared by the dispatch action (`markOrderDispatched`) and the general status
 * change (`changeOrderStatus` with target `DISPATCHED`) so both paths stamp
 * every active Ready-to-dispatch or Packaged line, move its units `Booked →
 * Outgoing transit` when needed, record `dispatchedAt`, and write the same
 * history, delivery log, profit and activity rows exactly once.
 */
export async function dispatchOrderTx(
  tx: Tx,
  user: SessionUser,
  order: OrderForTransition,
  reason: string,
  confirmRackOutWarning = false,
): Promise<{ from: OrderStatus; moved: number }> {
  if (order.status !== 'READY_TO_DISPATCH' && order.status !== 'PACKAGED') {
    throw new DomainError(
      `Only a Ready to dispatch or Packaged order can be dispatched (currently ${ORDER_STATUS_LABELS[order.status].toLowerCase()}).`,
      'ORDER_NOT_READY_TO_DISPATCH',
    );
  }
  if (order.status === 'READY_TO_DISPATCH' && order.readyParcelRackOutBatchId) {
    throw new DomainError('The Ready-to-dispatch order still references a Ready Parcel batch. Contact an administrator before dispatch.', 'PACKAGED_INVENTORY_MISMATCH');
  }
  if (order.status === 'PACKAGED' && !order.readyParcelRackOutBatchId) {
    throw new DomainError('The Packaged order has no confirmed Ready Parcel batch. Contact an administrator before dispatch.', 'PACKAGED_INVENTORY_MISMATCH');
  }
  if (order.courierStatus === 'NOT_BOOKED' || !order.consignment) {
    throw new DomainError('Book the courier before marking this order dispatched.', 'COURIER_NOT_BOOKED');
  }
  if (order.consignment.cancelledAt || order.courierStatus === 'CANCELLED') {
    throw new DomainError(
      'The courier booking for this order was cancelled. Book a live parcel before marking it dispatched.',
      'COURIER_NOT_BOOKED',
    );
  }
  // Ask for the rack-out confirmation only when the handover is otherwise possible:
  // a missing or cancelled booking is the real blocker and must be reported first.
  if (order.status === 'READY_TO_DISPATCH' && !confirmRackOutWarning) {
    throw new DomainError(
      'Confirm the rack-out warning before dispatching: this creates pending rack-out work and does not deduct rack quantities.',
      'RACK_OUT_CONFIRMATION_REQUIRED',
    );
  }

  const legacyMovementIds = order.status === 'PACKAGED' && order.readyParcelRackOutBatchId
    ? await readyParcelMovementIds(tx, order.id, order.readyParcelRackOutBatchId)
    : [];
  const expectedLineStatus = order.status === 'PACKAGED' ? 'PACKAGED' : 'READY_TO_DISPATCH';
  const activeLines = order.lines.filter((line) => line.status !== 'CANCELLED');
  if (activeLines.length === 0 || activeLines.some((line) => line.status !== expectedLineStatus)) {
    throw new DomainError('This order has mixed or non-dispatchable line quantities; resolve them in the order workflow first.', 'NOTHING_TO_DISPATCH');
  }
  const transitions = activeLines.map((line) => ({
    line,
    request: { lineId: line.id, quantity: line.quantity, targetStatus: 'DISPATCHED' as OrderLineStatus },
  }));
  await applyLineTransitions(tx, { userId: user.id, userName: user.name }, {
    orderId: order.id,
    orderCode: order.code,
    orderStoreId: order.storeId,
    transitions,
    reason,
    orderLevelMove: true,
    // Historical batches moved Booked → Outgoing transit during confirmation.
    // New Ready Parcel batches leave it Booked until this handoff.
    skipInventoryMovements: order.status === 'PACKAGED' && legacyMovementIds.length > 0,
    // New packaged stock is already physically out of its rack. Post its ledger
    // movement now, but do not create a duplicate pending rack-out task.
    suppressRackPendingUpdate: order.status === 'PACKAGED' && legacyMovementIds.length === 0,
  });
  const dispatchedAt = new Date();
  await tx.order.update({
    where: { id: order.id },
    data: { dispatchedAt, status: 'DISPATCHED' },
  });
  await tx.orderStatusHistory.create({
    data: {
      orderId: order.id,
      fromStatus: order.status,
      toStatus: 'DISPATCHED',
      scope: 'ORDER',
      reason,
      actorId: user.id,
      actorName: user.name,
    },
  });
  await tx.orderDeliveryLog.create({
    data: { orderId: order.id, event: 'DISPATCHED', detail: reason, actorId: user.id, actorName: user.name },
  });
  await recalculateOrderFinancials(tx, order.id);
  await recordActivity(tx, user, {
    module: 'orders',
    action: 'ORDER_DISPATCHED',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    reason,
    beforeData: { status: order.status },
    afterData: { status: 'DISPATCHED', lines: activeLines.length, readyParcelLegacyMovement: legacyMovementIds.length > 0 },
  });
  return { from: order.status, moved: activeLines.length };
}
