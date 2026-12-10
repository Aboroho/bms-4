/**
 * Order status data, safe to import from client components.
 *
 * The label maps and the transition matrices are pure data; keeping them in
 * their own module (no `server-only`, no Prisma) lets pickers and menus render
 * the same rules the services enforce. `status.ts` re-exports everything here
 * and adds the helpers that need server context.
 */
import type { CourierStatus, OrderInternalStatus, SettlementStatus } from '@prisma/client';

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
  NOT_APPLICABLE: 'Not Applicable',
  UNSETTLED: 'Unsettled',
  IN_PAYMENT: 'In payment',
  SETTLED: 'Settled',
};

/** Allowed internal transitions from each state. */
export const INTERNAL_TRANSITIONS: Record<OrderInternalStatus, OrderInternalStatus[]> = {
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
export const COURIER_TRANSITIONS: Record<CourierStatus, CourierStatus[]> = {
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
export const TERMINAL_COURIER: CourierStatus[] = ['CANCELLED'];

/** Allowed internal transitions from each state (pure data lookup). */
export function allowedInternalTransitions(from: OrderInternalStatus): OrderInternalStatus[] {
  return INTERNAL_TRANSITIONS[from] ?? [];
}

export function canTransitionInternal(from: OrderInternalStatus, to: OrderInternalStatus): boolean {
  if (from === to) return true;
  return INTERNAL_TRANSITIONS[from]?.includes(to) ?? false;
}

export function canTransitionCourier(from: CourierStatus, to: CourierStatus): boolean {
  if (from === to) return true;
  if (TERMINAL_COURIER.includes(from)) return false;
  return COURIER_TRANSITIONS[from]?.includes(to) ?? false;
}
