import type { OrderStatus } from '@prisma/client';

/**
 * Who may edit an order, and when.
 *
 * One place decides what makes an order "after dispatch" for editing purposes,
 * because three separate layers need the same answer: the page read model (is
 * the control shown?), the server action (is the call allowed?) and the
 * command itself (is the write allowed?). When those three disagreed, staff
 * were offered a button that the server then refused — or worse, the reverse.
 *
 * This module is pure: it takes the order facts it needs and the caller's
 * permissions already resolved **in the order's own store**, and returns a
 * decision. It never reads the session and never touches the database.
 */

/**
 * Order statuses staff may edit with plain `orders.edit`.
 *
 * Anything outside this list means the parcel has moved on, so editing it also
 * needs the dedicated `orders.edit_after_dispatch` permission and an audited
 * reason.
 */
export const STAFF_EDITABLE_ORDER_STATUSES: readonly OrderStatus[] = [
  'PENDING',
  'CONFIRMED',
  'PRE_ORDER',
  'ON_HOLD',
  'READY_TO_DISPATCH',
];

/** The order facts that decide whether editing is restricted. */
export type OrderEditFacts = {
  status: OrderStatus;
  courierStatus: string;
  /** Any consignment row at all means a courier booking exists. */
  hasConsignment: boolean;
  settlementStatus: string;
  dispatchedAt: Date | string | null;
  isExchange: boolean;
};

export type OrderEditRestrictions = {
  /** An exchange order that was cancelled can never be edited. */
  cancelledExchange: boolean;
  /** The order is past the point where stock and money have stood still. */
  afterDispatchRestricted: boolean;
  /** A reason must be recorded with the edit. */
  requiresReason: boolean;
  /** The order's own status is outside the staff-editable set. */
  statusRestricted: boolean;
  /** A courier parcel has been booked for this order. */
  courierBooked: boolean;
  /** Money has been settled. */
  settled: boolean;
};

/**
 * Derive every editing restriction from the order alone — no user, no store.
 */
export function orderEditRestrictions(order: OrderEditFacts): OrderEditRestrictions {
  const statusRestricted = !STAFF_EDITABLE_ORDER_STATUSES.includes(order.status);
  const courierBooked = order.courierStatus !== 'NOT_BOOKED' || order.hasConsignment;
  const settled = order.settlementStatus === 'SETTLED';
  const afterDispatchRestricted = statusRestricted || courierBooked || settled || Boolean(order.dispatchedAt);
  return {
    cancelledExchange: order.isExchange && order.status === 'CANCELLED',
    afterDispatchRestricted,
    // The same three conditions that need the elevated permission also need an
    // audited reason, so the reason box is offered exactly when the server will
    // demand it.
    requiresReason: afterDispatchRestricted,
    statusRestricted,
    courierBooked,
    settled,
  };
}

/**
 * Whether a caller may edit this order, given permissions already resolved in
 * the order's own store.
 *
 * Deliberately NOT super-admin-only: `orders.edit_after_dispatch` is the
 * existing elevated permission for editing after dispatch, and a super admin
 * simply satisfies every `canInStore` check already.
 */
export function canEditOrderWithPermissions(params: {
  restrictions: OrderEditRestrictions;
  canEdit: boolean;
  canEditAfterDispatch: boolean;
}): boolean {
  const { restrictions, canEdit, canEditAfterDispatch } = params;
  if (restrictions.cancelledExchange) return false;
  if (!canEdit) return false;
  if (!restrictions.afterDispatchRestricted) return true;
  return canEditAfterDispatch;
}
