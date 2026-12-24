import type { CourierStatus, OrderStatus } from '@prisma/client';
import type { PermissionKey } from '@/lib/permissions';
import { can } from '@/lib/auth/authorize';
import { DomainError } from '@/lib/errors';

// The data lives in a client-safe module so menus and pickers can share it;
// this file re-exports it and owns the server-side helpers.
export {
  allowedLineTransitions,
  allowedOrderTransitions,
  canTransitionLine,
  canTransitionOrder,
  canTransitionCourier,
  canTransitionReturnDelivery,
  deriveOrderStatus,
  deriveOrderStatusFromLines,
  lineStatusForOrderTarget,
  lineStatusHoldsReservation,
  statusTone,
  allowedReturnDeliveryTransitions,
  ORDER_STATUS_LABELS,
  INTERNAL_STATUS_LABELS,
  LINE_STATUS_LABELS,
  COURIER_STATUS_LABELS,
  SETTLEMENT_STATUS_LABELS,
  ORDER_TRANSITIONS,
  LINE_TRANSITIONS,
  COURIER_TRANSITIONS,
  TERMINAL_COURIER,
  RETURN_DELIVERY_STATUS_LABELS,
  RETURN_DELIVERY_TRANSITIONS,
  RESERVING_LINE_STATUSES,
  MANUAL_ORDER_STATUSES,
  isManualOrderStatus,
  IN_FLIGHT_LINE_STATUSES,
  DISPATCHED_ORDER_STATUSES,
  POST_DISPATCH_ORDER_STATUSES,
  PRE_DISPATCH_LINE_STATUSES,
  PRE_DISPATCH_ORDER_STATUSES,
  PRE_DISPATCH_STATUSES,
  DERIVED_ONLY_ORDER_STATUSES,
  BOOKING_ONLY_STATUSES,
  CORRECTION_ONLY_STATUSES,
  STATUS_ORDER,
  STATUS_TONE_CLASSES,
  ORDER_STATUS_TONES,
  INTERNAL_STATUS_TONES,
  LINE_STATUS_TONES,
  COURIER_STATUS_TONES,
  SETTLEMENT_STATUS_TONES,
  type StatusTone,
  type ReturnDeliveryStatus,
} from '@/features/orders/domain/policies/order-status.policy';

/**
 * Order status rules.
 *
 * An order carries three INDEPENDENT status dimensions:
 *   1. status         — derived from line-item quantities, except the system-owned Ready Parcel `PACKAGED` state (never manually edited).
 *   2. courierStatus  — what the courier reports.
 *   3. settlementStatus — whether the courier has paid us.
 *
 * Changing one dimension never implies another. The matrices in `status-rules`
 * are the single source of truth used by services (enforcement) and the UI
 * (choices). Every transition outside the matrix requires the corresponding
 * admin override permission and a reason.
 */

/** Settlement becomes applicable once a courier is involved. */
export function settlementApplicable(courierStatus: CourierStatus): boolean {
  return courierStatus !== 'NOT_BOOKED';
}

/**
 * The permission that authorises a normal order-level workflow move.
 *
 * A clerk allowed to cancel should not need dispatch rights to cancel a batch,
 * and a clerk allowed to confirm should not gain hold rights by accident.
 */
export function permissionForTransition(to: OrderStatus, override = false): PermissionKey {
  if (override) return 'orders.status.override';
  if (to === 'CANCELLED') return 'orders.cancel';
  if (to === 'ON_HOLD') return 'orders.hold';
  if (to === 'DISPATCHED') return 'orders.mark_dispatched';
  if (to === 'READY_TO_DISPATCH') return 'courier.booking.create';
  return 'orders.confirm';
}

/**
 * Line statuses that belong to a dedicated workflow. They are never reachable
 * through a generic line-status action: exchange processing begins only when an
 * exchange is created, and Exchanged is recorded only when the original goods
 * of an exchange are received.
 */
export const WORKFLOW_ONLY_LINE_STATUSES = ['EXCHANGE_PROCESSING', 'EXCHANGED', 'PACKAGED'] as const;

export function isWorkflowOnlyLineStatus(status: string): boolean {
  return (WORKFLOW_ONLY_LINE_STATUSES as readonly string[]).includes(status);
}

/**
 * The permission that authorises moving a line quantity into a target status.
 *
 * Every outcome the generic line-status workflow can reach has its own granular
 * STORE-scoped permission, so a clerk allowed to mark quantities Delivered never
 * gains the right to receive a return or write stock off. Each of these
 * permissions requires `orders.view` in the same store and nothing else — an
 * order-level permission such as `orders.confirm` never implies one of them.
 *
 * The exchange statuses have no generic permission at all: asking for one is a
 * programming error, because the caller must route the request through the
 * exchange workflow instead.
 */
export function permissionForLineTransition(to: OrderLineStatusName, options: { correction?: boolean } = {}): PermissionKey {
  if (options.correction) return 'orders.status.override';
  switch (to) {
    case 'PENDING':
    case 'CONFIRMED':
      return 'orders.confirm';
    case 'PRE_ORDER':
    case 'ON_HOLD':
      return 'orders.hold';
    case 'CANCELLED':
      return 'orders.cancel';
    case 'READY_TO_DISPATCH':
      return 'courier.booking.create';
    case 'PACKAGED':
      throw new DomainError('Ready Parcel packaging is the only workflow that can assign Packaged.', 'WORKFLOW_ONLY');
    case 'DELIVERED':
      return 'orders.lines.mark_delivered';
    case 'RETURN_PROCESSING':
      return 'returns.lines.start_processing';
    case 'RETURNED':
      return 'returns.lines.mark_returned';
    case 'DAMAGED':
      return 'returns.lines.mark_damaged';
    case 'LOST':
      return 'returns.lines.mark_lost';
    case 'EXCHANGE_PROCESSING':
    case 'EXCHANGED':
      throw new DomainError(
        to === 'EXCHANGE_PROCESSING'
          ? 'Exchange processing only begins through the exchange creation workflow.'
          : 'Exchanged is only recorded through the exchange receipt workflow.',
        'EXCHANGE_MANAGED',
      );
    default:
      return 'orders.status.override';
  }
}

type OrderLineStatusName =
  | 'PENDING'
  | 'CONFIRMED'
  | 'PRE_ORDER'
  | 'ON_HOLD'
  | 'READY_TO_DISPATCH'
  | 'PACKAGED'
  | 'DISPATCHED'
  | 'DELIVERED'
  | 'RETURN_PROCESSING'
  | 'RETURNED'
  | 'DAMAGED'
  | 'LOST'
  | 'EXCHANGED'
  | 'EXCHANGE_PROCESSING'
  | 'CANCELLED';
