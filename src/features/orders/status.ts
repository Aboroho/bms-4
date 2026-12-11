import type { CourierStatus, OrderInternalStatus, OrderLineStatus } from '@prisma/client';
import type { PermissionKey } from '@/lib/permissions';
import { canTransitionReturnDelivery, RETURN_DELIVERY_TRANSITIONS } from '@/features/orders/status-rules';

// The data lives in a client-safe module so menus and pickers can share it;
// this file re-exports it and owns the server-side helpers.
export {
  allowedInternalTransitions,
  canTransitionInternal,
  canTransitionCourier,
  INTERNAL_STATUS_LABELS,
  COURIER_STATUS_LABELS,
  SETTLEMENT_STATUS_LABELS,
  INTERNAL_TRANSITIONS,
  COURIER_TRANSITIONS,
  TERMINAL_COURIER,
  RETURN_DELIVERY_STATUS_LABELS,
  RETURN_DELIVERY_TRANSITIONS,
  allowedReturnDeliveryTransitions,
  canTransitionReturnDelivery,
} from '@/features/orders/status-rules';

/**
 * Order status rules.
 *
 * An order carries three INDEPENDENT status dimensions:
 *   1. internalStatus   — operational lifecycle (pending → confirmed → … ).
 *   2. courierStatus    — what the courier reports.
 *   3. settlementStatus — whether the courier has paid us.
 *
 * Changing one dimension never implies another. The matrices below are the
 * single source of truth used by services (enforcement) and the UI (choices).
 * Every transition outside the matrix requires the corresponding admin override
 * permission and a reason.
 */






/** Internal statuses that hold or release reserved stock. */
export function statusHoldsReservation(status: OrderInternalStatus): boolean {
  // Pre-orders represent demand without claiming existing inventory. Stock is
  // reserved only after an explicit, successful move back into the normal queue.
  return ['PENDING', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'].includes(status);
}

export function statusIsDispatchable(status: OrderInternalStatus): boolean {
  return status === 'CONFIRMED' || status === 'READY_TO_DISPATCH';
}

export function statusIsCancelled(status: OrderInternalStatus): boolean {
  return status === 'CANCELLED';
}

/**
 * Allowed per-line transitions (spec 7.5 / BP-48).
 *
 * A line's physical outcome is decided by the goods themselves, not by the
 * order header. Return receipt/disposition updates the outcome atomically; it is
 * not a normal manual status transition.
 */
const LINE_TRANSITIONS: Record<OrderLineStatus, OrderLineStatus[]> = {
  PENDING: ['PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'CANCELLED'],
  PRE_ORDER: ['PENDING', 'ON_HOLD', 'CONFIRMED', 'CANCELLED'],
  ON_HOLD: ['PENDING', 'PRE_ORDER', 'CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['READY_TO_DISPATCH', 'ON_HOLD', 'CANCELLED'],
  READY_TO_DISPATCH: ['DISPATCHED', 'CONFIRMED', 'ON_HOLD', 'CANCELLED'],
  DISPATCHED: [],
  DELIVERED: [],
  RETURN_PROCESSING: [],
  RETURNED: [],
  DAMAGED: [],
  EXCHANGE_PROCESSING: [],
  EXCHANGED: [],
  CANCELLED: [],
};

export function canTransitionLine(from: OrderLineStatus, to: OrderLineStatus): boolean {
  if (from === to) return false;
  if (from in RETURN_DELIVERY_TRANSITIONS) return canTransitionReturnDelivery(from, to);
  return LINE_TRANSITIONS[from]?.includes(to) ?? false;
}

/**
 * The order status implied by quantity-level line outcomes.
 *
 * A homogeneous set has one truthful common status. A mix of Delivered and
 * Dispatched units is specifically Partially Delivered; a mix of Delivered and
 * Exchanged units retains the established Partially Exchanged label. Every
 * other heterogeneous outcome is explicitly Mixed instead of retaining a
 * stale header. The caller still lets the header lead before physical dispatch.
 */
export function deriveOrderStatusFromLines(statuses: OrderLineStatus[]): OrderInternalStatus | null {
  if (statuses.length === 0) return null;
  const applicable = statuses.filter((status) => status !== 'CANCELLED');
  if (applicable.length === 0) return 'CANCELLED';
  const unique = new Set(applicable);
  if (unique.size === 1) {
    const common = [...unique][0]!;
    if (['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'].includes(common)) return null;
    const lineToOrder: Record<OrderLineStatus, OrderInternalStatus> = {
      PENDING: 'PENDING',
      PRE_ORDER: 'PRE_ORDER',
      ON_HOLD: 'ON_HOLD',
      CONFIRMED: 'CONFIRMED',
      READY_TO_DISPATCH: 'READY_TO_DISPATCH',
      DISPATCHED: 'DISPATCHED',
      DELIVERED: 'DELIVERED',
      RETURN_PROCESSING: 'RETURN_PROCESSING',
      RETURNED: 'RETURNED',
      DAMAGED: 'DAMAGED',
      EXCHANGE_PROCESSING: 'EXCHANGE_PROCESSING',
      EXCHANGED: 'EXCHANGED',
      CANCELLED: 'CANCELLED',
    };
    return lineToOrder[common];
  }

  if (unique.size === 2 && unique.has('DELIVERED') && unique.has('DISPATCHED')) {
    return 'PARTIALLY_DELIVERED';
  }
  if (unique.size === 2 && unique.has('DELIVERED') && unique.has('EXCHANGED')) {
    return 'PARTIALLY_EXCHANGED';
  }
  return 'MIXED';
}

/**
 * The permission that authorises moving an order into a given status (spec 7.6).
 *
 * One person deciding several orders at once must hold the permission for what
 * they are actually doing, not every status permission in the module: a clerk
 * allowed to cancel should not need dispatch rights to cancel a batch.
 */
export function permissionForTransition(to: OrderInternalStatus, override = false): PermissionKey {
  if (override) return 'orders.status.override';
  if (to === 'CANCELLED') return 'orders.cancel';
  if (to === 'ON_HOLD') return 'orders.hold';
  if (to === 'DISPATCHED' || to === 'DELIVERED' || to === 'PARTIALLY_DELIVERED') return 'orders.dispatch';
  return 'orders.confirm';
}

/** Settlement becomes applicable once a courier is involved. */
export function settlementApplicable(courierStatus: CourierStatus): boolean {
  return courierStatus !== 'NOT_BOOKED';
}
