/**
 * Order status data, safe to import from client components.
 *
 * The label maps and the transition matrices are pure data; keeping them in
 * their own module (no `server-only`, no Prisma) lets pickers and menus render
 * the same rules the services enforce. `status.ts` re-exports everything here
 * and adds the helpers that need server context.
 */
import type { CourierStatus, OrderInternalStatus, OrderLineStatus, SettlementStatus } from '@prisma/client';

/** Display order of internal statuses: the lifecycle, start to finish. */
export const STATUS_ORDER: OrderInternalStatus[] = [
  'PENDING',
  'PRE_ORDER',
  'ON_HOLD',
  'CONFIRMED',
  'READY_TO_DISPATCH',
  'DISPATCHED',
  'DELIVERED',
  'PARTIALLY_DELIVERED',
  'RETURN_PROCESSING',
  'RETURNED',
  'DAMAGED',
  'EXCHANGE_PROCESSING',
  'PARTIALLY_EXCHANGED',
  'EXCHANGED',
  'MIXED',
  'CANCELLED',
];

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
  MIXED: 'Mixed outcomes',
  CANCELLED: 'Cancelled',
};

/** Status allocations managed by the in-place Return & Delivery workflow. */
export type ReturnDeliveryStatus = Extract<
  OrderLineStatus,
  'DISPATCHED' | 'DELIVERED' | 'RETURN_PROCESSING' | 'EXCHANGE_PROCESSING' | 'RETURNED' | 'EXCHANGED' | 'DAMAGED'
>;

export const RETURN_DELIVERY_STATUS_LABELS: Record<ReturnDeliveryStatus, string> = {
  DISPATCHED: 'Dispatched',
  DELIVERED: 'Delivered',
  RETURN_PROCESSING: 'Return Processing',
  EXCHANGE_PROCESSING: 'Exchange Processing',
  RETURNED: 'Returned',
  EXCHANGED: 'Exchanged',
  DAMAGED: 'Damaged',
};

/**
 * Strict quantity-level transitions for Return & Delivery. Exchange Processing
 * is intentionally never a target here; only the successful Exchange workflow
 * may create it. Exchanged is only reached by physically receiving exchange
 * goods from Exchange Processing.
 */
export const RETURN_DELIVERY_TRANSITIONS: Record<ReturnDeliveryStatus, ReturnDeliveryStatus[]> = {
  DISPATCHED: ['DELIVERED', 'RETURNED', 'RETURN_PROCESSING', 'DAMAGED'],
  DELIVERED: ['RETURNED', 'RETURN_PROCESSING', 'DAMAGED'],
  RETURN_PROCESSING: ['RETURNED', 'DAMAGED', 'DELIVERED'],
  EXCHANGE_PROCESSING: ['EXCHANGED', 'DAMAGED', 'DELIVERED'],
  RETURNED: ['DELIVERED'],
  EXCHANGED: ['DELIVERED'],
  DAMAGED: [],
};

export function allowedReturnDeliveryTransitions(from: OrderLineStatus | string): ReturnDeliveryStatus[] {
  return Object.prototype.hasOwnProperty.call(RETURN_DELIVERY_TRANSITIONS, from)
    ? RETURN_DELIVERY_TRANSITIONS[from as ReturnDeliveryStatus]
    : [];
}

export function canTransitionReturnDelivery(from: string, to: string): boolean {
  return allowedReturnDeliveryTransitions(from).includes(to as ReturnDeliveryStatus);
}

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
  // Pre-orders do not reserve stock. They may re-enter the normal queue only
  // after the service rechecks that the complete quantity is available.
  PRE_ORDER: ['PENDING', 'CONFIRMED', 'ON_HOLD', 'CANCELLED'],
  ON_HOLD: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'CANCELLED'],
  // READY_TO_DISPATCH is reached by a successful courier booking, not by a
  // generic status edit. DISPATCHED cannot be skipped to from Confirmed.
  CONFIRMED: ['READY_TO_DISPATCH', 'ON_HOLD', 'CANCELLED'],
  READY_TO_DISPATCH: ['DISPATCHED', 'CONFIRMED', 'ON_HOLD', 'CANCELLED'],
  // Once physically dispatched, internal cancellation is no longer a normal
  // transition. Delivery/return outcomes are recorded against line quantities.
  DISPATCHED: ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING'],
  // Exchange processing is initiated only by the exchange workflow, which
  // creates links to selected original quantities.
  DELIVERED: ['RETURN_PROCESSING'],
  // A mixed delivery is resolved at line level; its header has no direct moves.
  PARTIALLY_DELIVERED: [],
  RETURN_PROCESSING: ['RETURNED', 'PARTIALLY_DELIVERED', 'DAMAGED', 'EXCHANGE_PROCESSING'],
  RETURNED: [],
  DAMAGED: ['RETURNED', 'EXCHANGE_PROCESSING'],
  EXCHANGE_PROCESSING: ['EXCHANGED', 'PARTIALLY_EXCHANGED', 'RETURNED', 'DELIVERED'],
  PARTIALLY_EXCHANGED: ['EXCHANGED', 'EXCHANGE_PROCESSING'],
  // Mixed is calculated from quantity outcomes and is never a manual target.
  MIXED: [],
  // Terminal for normal work. Reconciliation of late original goods is handled
  // by the receipt workflow, not by reopening this status.
  EXCHANGED: [],
  /*
   * A cancelled order can be reinstated. Nothing has physically shipped before
   * the cancel point, so a mis-click should be undoable — and the service
   * re-reserves the stock when the order re-enters a holding state. It goes back
   * to Pending rather than to wherever it was, because the shelf may have moved
   * on and Pending re-runs the normal confirmation checks.
   */
  CANCELLED: ['PENDING'],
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

/**
 * Colour families for statuses.
 *
 * Read at a glance on a list of a hundred rows: a returned or cancelled order is
 * bad news (red), something partially delivered or mid-exchange needs attention
 * (amber), a delivered order is finished and good (green). Everything in flight
 * is informational (blue) and not-yet-started is neutral.
 */
export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export const INTERNAL_STATUS_TONES: Record<OrderInternalStatus, StatusTone> = {
  PENDING: 'neutral',
  PRE_ORDER: 'info',
  ON_HOLD: 'warning',
  CONFIRMED: 'info',
  READY_TO_DISPATCH: 'info',
  DISPATCHED: 'info',
  DELIVERED: 'success',
  PARTIALLY_DELIVERED: 'warning',
  RETURN_PROCESSING: 'warning',
  RETURNED: 'danger',
  DAMAGED: 'danger',
  EXCHANGE_PROCESSING: 'warning',
  PARTIALLY_EXCHANGED: 'warning',
  EXCHANGED: 'success',
  MIXED: 'warning',
  CANCELLED: 'danger',
};

export const COURIER_STATUS_TONES: Record<CourierStatus, StatusTone> = {
  NOT_BOOKED: 'neutral',
  BOOKED: 'info',
  IN_TRANSIT: 'info',
  DELIVERED: 'success',
  PARTIAL_DELIVERED: 'warning',
  RETURNED: 'danger',
  CANCELLED: 'danger',
  UNKNOWN: 'warning',
};

export const SETTLEMENT_STATUS_TONES: Record<SettlementStatus, StatusTone> = {
  NOT_APPLICABLE: 'neutral',
  UNSETTLED: 'neutral',
  IN_PAYMENT: 'info',
  SETTLED: 'success',
};

/** Tailwind classes per tone, shared by badges and chips so they never drift. */
export const STATUS_TONE_CLASSES: Record<StatusTone, string> = {
  neutral: 'border-border bg-muted text-muted-foreground',
  info: 'border-info/30 bg-info/15 text-info',
  success: 'border-success/30 bg-success/15 text-success',
  warning: 'border-warning/40 bg-warning/20 text-warning-foreground dark:text-warning',
  danger: 'border-destructive/30 bg-destructive/15 text-destructive',
};

/** Looks up the tone for any status string the app renders. */
export function statusTone(status: string): StatusTone {
  if (status in INTERNAL_STATUS_TONES) return INTERNAL_STATUS_TONES[status as OrderInternalStatus];
  if (status in COURIER_STATUS_TONES) return COURIER_STATUS_TONES[status as CourierStatus];
  if (status in SETTLEMENT_STATUS_TONES) return SETTLEMENT_STATUS_TONES[status as SettlementStatus];
  return 'neutral';
}

/** Statuses whose orders can still be edited or cancelled before dispatch. */
export const PRE_DISPATCH_STATUSES: OrderInternalStatus[] = [
  'PENDING',
  'PRE_ORDER',
  'ON_HOLD',
  'CONFIRMED',
  'READY_TO_DISPATCH',
];
