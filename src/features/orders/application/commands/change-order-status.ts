import 'server-only';
import type { CourierStatus, OrderLineStatus, OrderStatus } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, ForbiddenError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { applyMovements } from '@/features/inventory/application/movement.service';
import type { MovementInput } from '@/features/inventory/domain/types';
import { canTransitionOrder, POST_DISPATCH_ORDER_STATUSES, lineStatusForOrderTarget, ORDER_STATUS_LABELS, permissionForLineTransition } from '@/features/orders/domain/status';
import { applyLineTransitions, rederiveOrderStatus as rederiveOrderStatusTx, splitLineTx } from '@/features/orders/application/commands/order-lines';
import { recalculateOrderFinancials } from '@/features/financials/application/workflows/recalculation';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import { hasOrderStatusOverride } from '@/lib/permissions';
import { enqueueEcommerceTrackingEvent } from '@/features/ecommerce/infrastructure/tracking';
import { ORDER_WORKFLOW_TARGETS, assertOrderNotCancelledExchange } from '../../domain/policies/order-workflow.policy';
import { PRE_DISPATCH_LINE } from './update-order';
import { dispatchOrderTx } from './dispatch-order';

/**
 * Moves the whole order to a pre-dispatch status — or records the physical
 * dispatch — by moving every active line quantity. Cancellation releases
 * reservations and leaves the courier booking untouched (staff are warned, the
 * parcel is preserved). A reason of at least 5 characters is required for a
 * cancellation or any override; other moves may carry an optional note.
 */
export async function changeOrderStatus(
  user: SessionUser,
  input: { orderId: string; status: OrderStatus; reason?: string | null; override?: boolean; confirmRackOutWarning?: boolean },
  transaction?: Tx,
  options: { allowExchangeCancellation?: boolean } = {},
): Promise<{ from: OrderStatus; to: OrderStatus; affectedLines: number }> {
  // Dispatch is a workflow action, not a freely picked status: it bypasses the
  // manual-target guard below and is authorised by orders.mark_dispatched.
  const dispatching = input.status === 'DISPATCHED';
  if (!dispatching && !ORDER_WORKFLOW_TARGETS.includes(input.status)) {
    throw new ValidationError(`${ORDER_STATUS_LABELS[input.status]} is derived from line quantities and cannot be set directly.`);
  }
  const override = Boolean(input.override) && (user.isAdministrator || hasOrderStatusOverride(user.permissions));
  if (input.override && !override) throw new ForbiddenError('You do not have permission to override order status.');
  if (dispatching) {
    // The handover depends on a real courier booking and moves stock; an
    // override would relabel the order without either, so it is never allowed.
    if (input.override) {
      throw new ValidationError('Dispatch is the physical courier handover and cannot be forced with a status override.');
    }
    requirePermission(user, 'orders.mark_dispatched');
  } else if (!override) {
    requirePermission(user, input.status === 'CANCELLED' ? 'orders.cancel' : input.status === 'ON_HOLD' ? 'orders.hold' : 'orders.confirm');
  }
  const reasonText = input.reason?.trim() ?? '';
  if (input.status === 'CANCELLED' && reasonText.length < 5) {
    throw new ValidationError('A cancellation reason of at least 5 characters is required.', { reason: ['Required'] });
  }
  if (override && reasonText.length < 5) {
    throw new ValidationError('An override reason of at least 5 characters is required.', { reason: ['Required'] });
  }

  const execute = async (tx: Tx) => {
    const order = await loadOrderForTransition(tx, input.orderId);
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    assertOrderNotCancelledExchange(order);
    if (order.status === 'PACKAGED' && !dispatching && !['ON_HOLD', 'PRE_ORDER', 'CANCELLED'].includes(input.status)) {
      throw new DomainError('A Packaged order can only be dispatched, placed On hold, moved to Pre-order, or cancelled.', 'PACKAGED_ORDER_LOCKED');
    }
    const legacyPackagedMovementIds = order.status === 'PACKAGED'
      ? order.readyParcelRackOutBatchId
        ? await readyParcelMovementIds(tx, order.id, order.readyParcelRackOutBatchId)
        : (() => { throw new DomainError('The Packaged order has no confirmed Ready Parcel batch.', 'PACKAGED_INVENTORY_MISMATCH'); })()
      : [];
    if (input.status === 'CANCELLED' && order.isExchange && !options.allowExchangeCancellation) {
      throw new DomainError('Exchange replacements must be cancelled through the linked exchange workflow.', 'EXCHANGE_MANAGED');
    }

    if (dispatching) {
      const result = await dispatchOrderTx(tx, user, order, reasonText || 'Parcel dispatched', Boolean(input.confirmRackOutWarning));
      await enqueueEcommerceTrackingEvent(tx, input.orderId, 'order.dispatched');
      return { from: result.from, to: 'DISPATCHED' as OrderStatus, affectedLines: result.moved };
    }

    if (['DISPATCHED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING'].includes(order.status) && input.status !== 'CANCELLED') {
      throw new DomainError('A dispatched order can only change through its line quantities.', 'DERIVED_STATUS');
    }

    /*
     * §3.2: once a courier holds the parcel an order can never go back to
     * Pending or Confirmed — the booking exists and the goods are promised to a
     * courier. On hold and Pre-order are the only pauses available, including
     * when reopening a cancelled order that still keeps its booking.
     */
    const booked = order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment);
    if (booked && (input.status === 'PENDING' || input.status === 'CONFIRMED')) {
      throw new DomainError(
        'A booked order cannot return to Pending or Confirmed. Use On hold or Pre-order to pause it.',
        'ORDER_BOOKED',
      );
    }

    const target = lineStatusForOrderTarget(input.status);
    if (!target) throw new DomainError('That status is not a line status.', 'INVALID_TARGET');
    /*
     * Once the parcel has left, the goods are physically out of the shop: a
     * cancellation would silently put the reserved units back on the shelf while
     * they are with the courier, and drag the header back out of Dispatched. The
     * honest paths from here are a recorded delivery outcome or return processing,
     * plus a courier cancellation on the booking itself.
     */
    if (POST_DISPATCH_ORDER_STATUSES.includes(order.status) && input.status === 'CANCELLED') {
      throw new DomainError(
        'A dispatched order cannot be cancelled: the goods are with the courier. Record the delivery or return outcome instead.',
        'ALREADY_DISPATCHED',
      );
    }
    if (target === 'CANCELLED') {
      const dispatched = order.lines.filter((line) => !['CANCELLED', 'DELIVERED', 'RETURNED', 'DAMAGED', 'LOST', 'EXCHANGED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'DISPATCHED'].includes(line.status));
      if (dispatched.length === 0) throw new DomainError('There is nothing left to cancel on this order.', 'NOTHING_TO_CANCEL');
      const irreversible = order.lines.filter((line) => ['DISPATCHED', 'RETURN_PROCESSING', 'DELIVERED', 'RETURNED', 'DAMAGED', 'LOST', 'EXCHANGED'].includes(line.status));
      const transitions = dispatched.map((line) => ({
        line,
        request: { lineId: line.id, quantity: line.quantity, targetStatus: 'CANCELLED' as OrderLineStatus },
      }));
      await applyLineTransitions(tx, { userId: user.id, userName: user.name }, {
        orderId: order.id,
        orderCode: order.code,
        orderStoreId: order.storeId,
        transitions,
        reason: reasonText || 'Order cancelled',
        orderLevelMove: true,
        skipInventoryMovements: order.status === 'PACKAGED' && legacyPackagedMovementIds.length > 0,
      });
      if (irreversible.length > 0) {
        await tx.orderDeliveryLog.create({
          data: {
            orderId: order.id,
            event: 'CANCEL_WITH_DISPATCHED_LINES',
            detail: `${irreversible.length} line(s) were already dispatched and are preserved; the courier booking was left untouched.`,
            actorId: user.id,
            actorName: user.name,
          },
        });
      }
      await tx.order.update({ where: { id: order.id }, data: { cancelledAt: new Date(), cancelReason: reasonText || null } });
    } else {
      /*
       * Reopening a cancelled order (§3.1) moves its cancelled lines back, so
       * Cancelled counts as movable here even though it is not a pre-dispatch
       * status. A settled line (delivered, returned, …) is never pulled back.
       */
      const active = order.lines.filter((line) => PRE_DISPATCH_LINE.includes(line.status) || line.status === 'CANCELLED');
      if (active.length === 0) throw new DomainError('There is nothing left to move on this order.', 'NOTHING_TO_MOVE');
      /*
       * This is an order-level move, so the *order* matrix decides whether it is
       * allowed (policy §3.1–§3.2). The line matrix only governs the
       * post-dispatch statuses a single line can take in the Return & Delivery
       * tab (§4), which is why order-level targets have no line-level edge.
       */
      if (order.status !== input.status && !canTransitionOrder(order.status, input.status) && !override) {
        throw new DomainError(
          `Cannot move a ${ORDER_STATUS_LABELS[order.status].toLowerCase()} order to ${ORDER_STATUS_LABELS[input.status].toLowerCase()}.`,
          'INVALID_TRANSITION',
        );
      }
      const transitions = active.filter((line) => line.status !== target).map((line) => ({
        line,
        request: { lineId: line.id, quantity: line.quantity, targetStatus: target },
      }));
      if (transitions.length > 0) {
        await applyLineTransitions(tx, { userId: user.id, userName: user.name }, {
          orderId: order.id,
          orderCode: order.code,
          orderStoreId: order.storeId,
          transitions,
          reason: reasonText || `Order moved to ${ORDER_STATUS_LABELS[input.status]}`,
          orderLevelMove: true,
          skipInventoryMovements: order.status === 'PACKAGED' && legacyPackagedMovementIds.length > 0,
        });
      }
      if (input.status === 'CONFIRMED') await tx.order.update({ where: { id: order.id }, data: { confirmedAt: new Date() } });
    }

    if (order.status === 'PACKAGED' && legacyPackagedMovementIds.length > 0) {
      const legacyReleaseMovements: MovementInput[] = order.lines
        .filter((line) => line.status === 'PACKAGED')
        .map((line) => ({
          stockItemId: line.stockItemId,
          sourceBucket: 'OUTGOING_TRANSIT',
          destinationBucket: 'AVAILABLE',
          sourceStoreId: order.storeId,
          destinationStoreId: order.storeId,
          quantity: line.quantity,
          type: 'ORDER_STATUS',
          referenceType: 'ORDER',
          referenceId: order.id,
          referenceNumber: order.code,
          orderLineId: line.id,
          reason: `Legacy Ready Parcel package released to ${ORDER_STATUS_LABELS[input.status]}`,
          operationId: `ready-parcel-release-${order.id}`.slice(0, 60),
        }));
      if (legacyReleaseMovements.length === 0) throw new DomainError('The legacy Packaged order has no releasable line quantities.', 'PACKAGED_INVENTORY_MISMATCH');
      await applyMovements(tx, legacyReleaseMovements, { actorId: user.id, actorName: user.name, referenceLabel: order.code });
    }

    if (order.status === 'PACKAGED' && !dispatching) {
      await tx.order.update({
        where: { id: order.id },
        data: {
          readyParcelRackOutBatchId: null,
          packagedAt: null,
          packagedById: null,
          packagedByName: null,
          version: { increment: 1 },
        },
      });
    }

    await rederiveOrderStatusTx(tx, order.id, { user, reason: reasonText || `Order moved to ${ORDER_STATUS_LABELS[input.status]}` });
    await recalculateOrderFinancials(tx, order.id);
    const after = await tx.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_STATUS_CHANGED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: reasonText || null,
      beforeData: { status: order.status },
      afterData: { status: after.status },
    });
    await enqueueEcommerceTrackingEvent(tx, order.id, `order.${after.status.toLowerCase()}`);
    return { from: order.status, to: after.status, affectedLines: order.lines.length };
  };
  return transaction ? execute(transaction) : withTransaction(execute);
}

export type LineStatusChange = {
  lineId: string;
  quantity: number;
  targetStatus: OrderLineStatus;
  transitStoreId?: string | null;
  reason?: string | null;
  /** Required for a direct DISPATCHED → RETURNED courier outcome. */
  physicallyReceivedAndInspected?: boolean;
};

/**
 * Processes quantity outcomes: the only way a line status changes after
 * dispatch. Validates every change against the matrix, splits partial
 * quantities into their own rows and posts the matching movement.
 */
export type LineStatusChangeInput = {
  orderId: string;
  expectedVersion?: number;
  idempotencyKey?: string | null;
  reason: string;
  changes: LineStatusChange[];
};

export async function recordLineStatusChanges(
  user: SessionUser,
  input: LineStatusChangeInput,
): Promise<{ orderId: string; orderStatus: OrderStatus; lines: Array<{ lineId: string; from: OrderLineStatus; to: OrderLineStatus; quantity: number }> }> {
  return withTransaction((tx) => recordLineStatusChangesTx(tx, user, input));
}

/** Applies line transitions using a transaction already owned by the caller. */
export async function recordLineStatusChangesTx(
  tx: Tx,
  user: SessionUser,
  input: LineStatusChangeInput,
): Promise<{ orderId: string; orderStatus: OrderStatus; lines: Array<{ lineId: string; from: OrderLineStatus; to: OrderLineStatus; quantity: number }> }> {
  if (input.changes.length === 0) throw new ValidationError('Select at least one quantity to move.');
  if (input.reason.trim().length < 3) throw new ValidationError('Describe the reason for this change.', { reason: ['Required'] });
  await reserveIdempotencyKey(tx, input.idempotencyKey, 'order.line-status');
  const order = await loadOrderForTransition(tx, input.orderId);
  if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  assertOrderNotCancelledExchange(order);
  if (input.expectedVersion !== undefined && input.expectedVersion !== order.version) throw new VersionConflictError('order');

  const linesById = new Map(order.lines.map((line) => [line.id, line]));
  const transitions = input.changes.map((change) => {
    const line = linesById.get(change.lineId);
    if (!line) throw new ValidationError('One of the selected lines no longer belongs to this order.');
    if (line.status === 'EXCHANGE_PROCESSING') {
      throw new DomainError('Receive or cancel exchange quantities through the linked exchange workflow.', 'EXCHANGE_MANAGED');
    }
    if (
      line.status === 'DISPATCHED' &&
      change.targetStatus === 'RETURNED' &&
      change.physicallyReceivedAndInspected !== true
    ) {
      throw new DomainError(
        'Confirm that the courier return has been physically received and inspected before marking it Returned.',
        'RETURN_NOT_RECEIVED_OR_INSPECTED',
      );
    }
    if (change.targetStatus === 'PACKAGED') {
      throw new DomainError('Ready Parcel packaging is the only workflow that can assign Packaged.', 'WORKFLOW_ONLY');
    }
    const permission = permissionForLineTransition(change.targetStatus);
    requirePermission(user, permission);
    /*
     * Order-level statuses move only with their workflow (booking, dispatch)
     * or with the order itself; a single line is never edited into one (§4.1).
     * Return processing → Delivered is the one documented correction for a
     * return commitment that was never received (policy §4, §7); it is paired
     * with its Return entry below, never taken as a plain outcome.
     */
    if (change.targetStatus === 'DELIVERED' && line.status === 'RETURN_PROCESSING') {
      /* allowed: reversed with its Return entry below */
    } else if (['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'DISPATCHED', 'CANCELLED'].includes(change.targetStatus)) {
      if (change.targetStatus === 'READY_TO_DISPATCH' || change.targetStatus === 'DISPATCHED') {
        throw new DomainError('Courier booking and dispatch have their own workflow action.', 'WORKFLOW_ONLY');
      }
      throw new DomainError('That status moves with the whole order, not one line.', 'ORDER_LEVEL_STATUS');
    }
    if (change.targetStatus === 'EXCHANGE_PROCESSING' || change.targetStatus === 'EXCHANGED') {
      throw new DomainError('Exchange processing is started by the linked exchange order.', 'EXCHANGE_MANAGED');
    }
    /*
     * Delivery outcomes are the courier's report about a parcel that has left
     * the store. A line of a not-yet-dispatched order may reach the outcome
     * transitions through the matrix, but recording one would mark goods as
     * delivered while they are still on the shelf, so the order has to be out
     * first. Dispatch is order-level; the line status only carries the outcome.
     */
    if (
      ['DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'LOST'].includes(change.targetStatus) &&
      !POST_DISPATCH_ORDER_STATUSES.includes(order.status)
    ) {
      throw new DomainError(
        'Record delivery outcomes after the order is dispatched.',
        'ORDER_NOT_DISPATCHED',
      );
    }
    return {
      line,
      request: {
        lineId: line.id,
        quantity: change.quantity,
        targetStatus: change.targetStatus,
        transitStoreId: change.transitStoreId ?? order.storeId,
        reason: change.reason ?? input.reason,
      },
    };
  });

  /*
   * Return processing → Delivered is the one authorized correction here: an
   * unreceived return commitment is reversed back to Delivered (policy §4,
   * §7). It restores the previous status and reverses the movement, and it is
   * the only exception to the matrix this engine is allowed to apply.
   */
  const applied = await applyLineTransitions(tx, { userId: user.id, userName: user.name }, {
    orderId: order.id,
    orderCode: order.code,
    orderStoreId: order.storeId,
    transitions: transitions.map((entry) => (
      entry.line.status === 'RETURN_PROCESSING' && entry.request.targetStatus === 'DELIVERED'
        ? { ...entry, correction: true as const }
        : entry
    )),
    reason: input.reason,
  });
  const derived = await rederiveOrderStatusTx(tx, order.id, { user, reason: `Line outcome recorded: ${input.reason}` });
  await recalculateOrderFinancials(tx, order.id);
  if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: order.id } });
  await recordActivity(tx, user, {
    module: 'orders',
    action: 'LINE_STATUS_CHANGED',
    entityType: 'Order',
    entityId: order.id,
    entityRef: order.code,
    storeId: order.storeId,
    reason: input.reason,
    beforeData: { status: order.status },
    afterData: { status: derived?.to ?? order.status, changes: applied },
  });
  await enqueueEcommerceTrackingEvent(tx, order.id, 'order.line_status_changed');
  return { orderId: order.id, orderStatus: (derived?.to ?? order.status) as OrderStatus, lines: applied };
}

/**
 * Splits a pre-dispatch line into two rows (thin wrapper over the shared splitter).
 * Kept for the returns/exchange flows that need to isolate a quantity first.
 */
export async function splitOrderLine(tx: Tx, input: { lineId: string; quantity: number; status: OrderLineStatus; label?: string }) {
  return splitLineTx(tx, { lineId: input.lineId, quantity: input.quantity, status: input.status, label: input.label });
}

export async function rederiveOrderStatus(tx: Tx, orderId: string, options: { user?: SessionUser | null; reason: string }) {
  const result = await rederiveOrderStatusTx(tx, orderId, { user: options.user ?? null, reason: options.reason });
  if (result) await recalculateOrderFinancials(tx, orderId);
  return result;
}

export type OrderForTransition = {
  id: string;
  code: string;
  storeId: string;
  status: OrderStatus;
  version: number;
  readyParcelRackOutBatchId: string | null;
  isExchange: boolean;
  courierStatus: CourierStatus;
  consignment: { id: string; cancelledAt: Date | null } | null;
  lines: Array<{ id: string; stockItemId: string; status: OrderLineStatus; quantity: number; returnedQuantity: number; exchangedQuantity: number }>;
};

export async function loadOrderForTransition(tx: Tx, orderId: string): Promise<OrderForTransition> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      id: true, code: true, storeId: true, status: true, version: true, readyParcelRackOutBatchId: true, isExchange: true, courierStatus: true,
      consignment: { select: { id: true, cancelledAt: true } },
      lines: { orderBy: { position: 'asc' }, select: { id: true, stockItemId: true, status: true, quantity: true, returnedQuantity: true, exchangedQuantity: true } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return order;
}

/** Non-empty movementIds identify batches confirmed under the former in-transit-on-pack semantics. */
export async function readyParcelMovementIds(tx: Tx, orderId: string, batchId: string): Promise<string[]> {
  const entry = await tx.readyParcelBatchOrder.findFirst({
    where: { orderId, batchId },
    select: { movementIds: true },
  });
  if (!entry || !Array.isArray(entry.movementIds)) return [];
  return entry.movementIds.filter((value): value is string => typeof value === 'string');
}

export function requirePermission(user: SessionUser, permission: string): void {
  if (!user.isAdministrator && !user.permissions.has(permission as never)) {
    throw new ForbiddenError(`You need the "${permission}" permission for this action.`);
  }
}
