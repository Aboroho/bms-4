import type { OrderStatus } from '@prisma/client';
import { DomainError } from '@/lib/errors';

/**
 * Machine-readable marker for "this line was removed by an order edit".
 *
 * Written in two places at removal time and recognised (in that order) when
 * classifying lines later: the `OrderStatusHistory` row with
 * `scope = 'LINE'` and this exact reason (present on every removal ever
 * recorded, including legacy rows), and the `removedViaEdit` flag merged
 * into the line's own `metadata`. Classification must never depend on the
 * order's overall status — a line removed from a live order is inactive
 * history, not a delivered/returned outcome.
 */
export const EDIT_REMOVED_LINE_REASON = 'Line removed during order edit';
export const EDIT_REMOVED_LINE_METADATA_KEY = 'removedViaEdit';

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
  /**
   * The order itself is cancelled. A cancelled order can NEVER be edited —
   * normal or exchange, regular user, elevated user or super administrator.
   * No permission overrides this; restoring a mistakenly cancelled order is
   * a lifecycle transition (`changeOrderStatus`), not an edit.
   */
  cancelled: boolean;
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
    cancelled: order.status === 'CANCELLED',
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
 * simply satisfies every `canInStore` check already. Cancellation is the one
 * exception to that generosity: a cancelled order answers "no" for every
 * caller, permissions notwithstanding.
 */
export function canEditOrderWithPermissions(params: {
  restrictions: OrderEditRestrictions;
  canEdit: boolean;
  canEditAfterDispatch: boolean;
}): boolean {
  const { restrictions, canEdit, canEditAfterDispatch } = params;
  if (restrictions.cancelled) return false;
  if (!canEdit) return false;
  if (!restrictions.afterDispatchRestricted) return true;
  return canEditAfterDispatch;
}

/**
 * The command-side counterpart of the cancelled check in
 * {@link canEditOrderWithPermissions}: every write path that edits an order
 * (full edit, line-only edit, note update) asserts this before touching a
 * row, so a directly constructed request against a cancelled order is
 * rejected even if a caller bypassed the UI and the server action. The
 * elevated after-dispatch permission deliberately does NOT bypass it.
 */
export function assertOrderNotCancelledForEdit(restrictions: OrderEditRestrictions): void {
  if (restrictions.cancelled) {
    throw new DomainError('Cancelled orders cannot be edited.', 'ORDER_CANCELLED_READ_ONLY');
  }
}
