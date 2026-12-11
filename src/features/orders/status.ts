import type { CourierStatus, OrderInternalStatus, OrderLineStatus } from '@prisma/client';
import type { PermissionKey } from '@/lib/permissions';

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
  DISPATCHED: ['DELIVERED', 'RETURN_PROCESSING'],
  DELIVERED: ['RETURN_PROCESSING', 'EXCHANGE_PROCESSING'],
  RETURN_PROCESSING: ['RETURNED', 'DAMAGED', 'DELIVERED', 'EXCHANGE_PROCESSING'],
  RETURNED: ['EXCHANGE_PROCESSING', 'DAMAGED'],
  DAMAGED: ['EXCHANGE_PROCESSING', 'RETURNED'],
  EXCHANGE_PROCESSING: ['EXCHANGED', 'DELIVERED', 'RETURNED'],
  EXCHANGED: ['RETURN_PROCESSING'],
  CANCELLED: [],
};

export function canTransitionLine(from: OrderLineStatus, to: OrderLineStatus): boolean {
  if (from === to) return false;
  return LINE_TRANSITIONS[from]?.includes(to) ?? false;
}

/**
 * The order status implied by its lines (BP-47).
 *
 * Only the post-dispatch tail is derived: while an order is still being
 * prepared, the header drives the lines, not the other way round. Returns null
 * when the lines disagree (some delivered, some in transit) and the caller
 * should decide — which is exactly when line resolution is needed.
 */
export function deriveOrderStatusFromLines(statuses: OrderLineStatus[]): OrderInternalStatus | null {
  if (statuses.length === 0) return null;
  const unique = new Set(statuses);
  if (unique.size === 1) {
    const only = [...unique][0]!;
    const map: Partial<Record<OrderLineStatus, OrderInternalStatus>> = {
      DISPATCHED: 'DISPATCHED',
      DELIVERED: 'DELIVERED',
      RETURN_PROCESSING: 'RETURN_PROCESSING',
      RETURNED: 'RETURNED',
      DAMAGED: 'DAMAGED',
      EXCHANGE_PROCESSING: 'EXCHANGE_PROCESSING',
      EXCHANGED: 'EXCHANGED',
      CANCELLED: 'CANCELLED',
    };
    return map[only] ?? null;
  }
  // Workflow outcomes take precedence over delivery mixture. A line in an
  // exchange workflow is not an undelivered parcel, and a returned unit is not
  // a partial-delivery shortfall.
  if (statuses.includes('EXCHANGE_PROCESSING')) return 'EXCHANGE_PROCESSING';
  if (statuses.includes('RETURN_PROCESSING')) return 'RETURN_PROCESSING';
  if (statuses.every((status) => status === 'RETURNED' || status === 'DAMAGED')) {
    return statuses.every((status) => status === 'DAMAGED') ? 'DAMAGED' : 'RETURNED';
  }
  if (statuses.includes('EXCHANGED') && statuses.includes('DELIVERED')) return 'PARTIALLY_EXCHANGED';
  if (statuses.includes('RETURNED') || statuses.includes('DAMAGED')) return 'RETURN_PROCESSING';

  // Partially Delivered describes only a mixture of physically delivered lines
  // and lines that are still dispatched/in transit.
  const delivered = statuses.filter((status) => status === 'DELIVERED').length;
  const stillDispatched = statuses.filter((status) => status === 'DISPATCHED').length;
  if (delivered > 0 && stillDispatched > 0) return 'PARTIALLY_DELIVERED';
  return null;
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
  if (to === 'DISPATCHED') return 'orders.dispatch';
  return 'orders.confirm';
}

/** Settlement becomes applicable once a courier is involved. */
export function settlementApplicable(courierStatus: CourierStatus): boolean {
  return courierStatus !== 'NOT_BOOKED';
}
