import type { CourierStatus, OrderInternalStatus, OrderLineStatus, SettlementStatus } from '@prisma/client';
import type { PermissionKey } from '@/lib/permissions';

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
export const INTERNAL_STATUS_LABELS: Record<OrderInternalStatus, string> = {
  PENDING: 'Pending',
  PRE_ORDER: 'Pre-order',
  ON_HOLD: 'On hold',
  CONFIRMED: 'Confirmed',
  READY_TO_DISPATCH: 'Ready to dispatch',
  DISPATCHED: 'Dispatched',
  DELIVERED: 'Delivered',
  PARTIALLY_DELIVERED: 'Partially delivered',
  RETURN_PROCESSING: 'Return processing',
  RETURNED: 'Returned',
  DAMAGED: 'Damaged',
  EXCHANGE_PROCESSING: 'Exchange processing',
  PARTIALLY_EXCHANGED: 'Partially exchanged',
  EXCHANGED: 'Exchanged',
  CANCELLED: 'Cancelled',
};

export const COURIER_STATUS_LABELS: Record<CourierStatus, string> = {
  NOT_BOOKED: 'Not booked',
  BOOKED: 'Booked',
  IN_TRANSIT: 'In transit',
  DELIVERED: 'Delivered',
  PARTIAL_DELIVERED: 'Partially delivered',
  RETURNED: 'Returned',
  CANCELLED: 'Cancelled',
  UNKNOWN: 'Unknown',
};

export const SETTLEMENT_STATUS_LABELS: Record<SettlementStatus, string> = {
  NOT_APPLICABLE: 'Not applicable',
  UNSETTLED: 'Unsettled',
  IN_PAYMENT: 'In payment',
  SETTLED: 'Settled',
};

/** Allowed internal transitions from each state. */
const INTERNAL_TRANSITIONS: Record<OrderInternalStatus, OrderInternalStatus[]> = {
  PENDING: ['CONFIRMED', 'ON_HOLD', 'PRE_ORDER', 'CANCELLED'],
  PRE_ORDER: ['PENDING', 'CONFIRMED', 'ON_HOLD', 'CANCELLED'],
  ON_HOLD: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'CANCELLED'],
  CONFIRMED: ['READY_TO_DISPATCH', 'ON_HOLD', 'CANCELLED', 'DISPATCHED'],
  READY_TO_DISPATCH: ['DISPATCHED', 'CONFIRMED', 'ON_HOLD', 'CANCELLED'],
  DISPATCHED: ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'CANCELLED'],
  DELIVERED: ['RETURN_PROCESSING', 'EXCHANGE_PROCESSING'],
  PARTIALLY_DELIVERED: ['DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING'],
  RETURN_PROCESSING: ['RETURNED', 'PARTIALLY_DELIVERED', 'DAMAGED', 'EXCHANGE_PROCESSING'],
  RETURNED: ['EXCHANGE_PROCESSING', 'RETURN_PROCESSING'],
  DAMAGED: ['RETURNED', 'EXCHANGE_PROCESSING'],
  EXCHANGE_PROCESSING: ['EXCHANGED', 'PARTIALLY_EXCHANGED', 'RETURNED', 'DELIVERED'],
  PARTIALLY_EXCHANGED: ['EXCHANGED', 'EXCHANGE_PROCESSING'],
  EXCHANGED: ['RETURN_PROCESSING'],
  CANCELLED: [],
};

/** Allowed courier transitions (driven by Steadfast webhooks or manual sync). */
const COURIER_TRANSITIONS: Record<CourierStatus, CourierStatus[]> = {
  NOT_BOOKED: ['BOOKED', 'CANCELLED', 'UNKNOWN'],
  // A courier can report a completed delivery without ever reporting the transit
  // step, so completion is reachable straight from BOOKED.
  BOOKED: ['IN_TRANSIT', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED', 'UNKNOWN'],
  IN_TRANSIT: ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'UNKNOWN'],
  DELIVERED: ['RETURNED'],
  PARTIAL_DELIVERED: ['DELIVERED', 'RETURNED'],
  RETURNED: ['DELIVERED'],
  CANCELLED: [],
  UNKNOWN: ['BOOKED', 'IN_TRANSIT', 'DELIVERED', 'RETURNED', 'CANCELLED'],
};

/** Statuses that may never be reverted without an administrator override. */
const TERMINAL_COURIER: CourierStatus[] = ['CANCELLED'];

export function canTransitionInternal(from: OrderInternalStatus, to: OrderInternalStatus): boolean {
  if (from === to) return true;
  return INTERNAL_TRANSITIONS[from]?.includes(to) ?? false;
}

export function allowedInternalTransitions(from: OrderInternalStatus): OrderInternalStatus[] {
  return INTERNAL_TRANSITIONS[from] ?? [];
}

export function canTransitionCourier(from: CourierStatus, to: CourierStatus): boolean {
  if (from === to) return true;
  if (TERMINAL_COURIER.includes(from)) return false;
  return COURIER_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Internal statuses that hold or release reserved stock. */
export function statusHoldsReservation(status: OrderInternalStatus): boolean {
  return ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'].includes(status);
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
 * order header: a line cannot be returned before it was dispatched, and a
 * returned line cannot be "delivered" without an inspection first.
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
  // Mixed outcomes: some goods are with the customer while the rest are still
  // in transit, on hold, or came back. "Partially" is about physical arrival,
  // so it needs at least one line actually delivered.
  const delivered = statuses.filter((status) => status === 'DELIVERED').length;
  if (delivered > 0 && delivered < statuses.length) return 'PARTIALLY_DELIVERED';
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
  if (override) return 'orders.status_override';
  if (to === 'CANCELLED') return 'orders.cancel';
  if (to === 'ON_HOLD') return 'orders.hold';
  if (to === 'DISPATCHED') return 'orders.dispatch';
  return 'orders.confirm';
}

/** Settlement becomes applicable once a courier is involved. */
export function settlementApplicable(courierStatus: CourierStatus): boolean {
  return courierStatus !== 'NOT_BOOKED';
}
