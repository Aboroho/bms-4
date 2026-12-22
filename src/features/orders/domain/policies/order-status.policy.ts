/**
 * Order and line status data, safe to import from client components.
 *
 * The label maps, the transition matrices and the derivation table are pure
 * data; keeping them in their own module (no `server-only`, no Prisma) lets
 * pickers and menus render the same rules the services enforce. `status.ts`
 * re-exports everything here and adds helpers that need server context.
 *
 * Supply-chain policy §7–§8:
 *   - a line row holds exactly one status; partial changes split the row;
 *   - the order status is derived from line quantities except for system-owned Ready Parcel `PACKAGED`;
 *   - Available is the only sellable bucket; Booked holds reservations, and every other bucket is inert to order creation.
 */
import type { CourierStatus, OrderLineStatus, OrderStatus, SettlementStatus } from '@prisma/client';
import { can } from '@/lib/auth/authorize';

/** Display order of order statuses: the lifecycle, start to finish. */
export const STATUS_ORDER: OrderStatus[] = [
  'PENDING',
  'CONFIRMED',
  'PRE_ORDER',
  'ON_HOLD',
  'READY_TO_DISPATCH',
  'PACKAGED',
  'DISPATCHED',
  'DELIVERED',
  'RETURN_PROCESSING',
  'EXCHANGE_PROCESSING',
  'RETURNED',
  'EXCHANGED',
  'DAMAGED',
  'LOST',
  'CANCELLED',
  'PD_PROCESSING',
  'PX_PROCESSING',
  'PARTIALLY_DELIVERED',
  'PARTIALLY_EXCHANGED',
  'MIXED',
];

/**
 * Line statuses offered by the order-list filter. Pre-dispatch workflow states
 * are represented by the order header; dispatch and all reported outcomes are
 * line-level states and can be filtered here.
 */
export const LINE_STATUS_FILTERS: OrderLineStatus[] = [
  'PACKAGED',
  'DISPATCHED',
  'DELIVERED',
  'RETURN_PROCESSING',
  'EXCHANGE_PROCESSING',
  'RETURNED',
  'EXCHANGED',
  'DAMAGED',
  'LOST',
];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PENDING: 'Pending',
  CONFIRMED: 'Confirmed',
  PRE_ORDER: 'Pre-order',
  ON_HOLD: 'On hold',
  READY_TO_DISPATCH: 'Ready to dispatch',
  PACKAGED: 'Packaged',
  DISPATCHED: 'Dispatched',
  DELIVERED: 'Delivered',
  RETURN_PROCESSING: 'Return processing',
  EXCHANGE_PROCESSING: 'Exchange processing',
  RETURNED: 'Returned',
  EXCHANGED: 'Exchanged',
  DAMAGED: 'Damaged',
  LOST: 'Lost',
  CANCELLED: 'Cancelled',
  PD_PROCESSING: 'PD processing',
  PX_PROCESSING: 'PX processing',
  PARTIALLY_DELIVERED: 'Partially delivered',
  PARTIALLY_EXCHANGED: 'Partially exchanged',
  MIXED: 'Mixed',
};

/**
 * Imperative copy for status buttons.
 *
 * A button labelled "Confirmed" reads like a statement of the current state, not
 * an action — staff should not have to work out that it means "confirm this".
 * These labels say what pressing the button will do; the status chip still uses
 * the noun form above.
 */
export const ORDER_ACTION_LABELS: Record<OrderStatus, string> = {
  PENDING: 'Move to pending',
  CONFIRMED: 'Confirm order',
  PRE_ORDER: 'Make pre-order',
  ON_HOLD: 'Put on hold',
  READY_TO_DISPATCH: 'Mark ready',
  PACKAGED: 'Mark packaged',
  DISPATCHED: 'Dispatch',
  DELIVERED: 'Mark delivered',
  RETURN_PROCESSING: 'Start return',
  EXCHANGE_PROCESSING: 'Start exchange',
  RETURNED: 'Mark returned',
  EXCHANGED: 'Mark exchanged',
  DAMAGED: 'Mark damaged',
  LOST: 'Mark lost',
  CANCELLED: 'Cancel order',
  PD_PROCESSING: 'Update to PD',
  PX_PROCESSING: 'Update to PX',
  PARTIALLY_DELIVERED: 'Mark partial delivery',
  PARTIALLY_EXCHANGED: 'Mark partial exchange',
  MIXED: 'Mark mixed outcome',
};

/** Retained export name used across the existing screens. */
export const INTERNAL_STATUS_LABELS = ORDER_STATUS_LABELS;

export const LINE_STATUS_LABELS: Record<OrderLineStatus, string> = {
  PENDING: 'Pending',
  CONFIRMED: 'Confirmed',
  PRE_ORDER: 'Pre-order',
  ON_HOLD: 'On hold',
  READY_TO_DISPATCH: 'Ready to dispatch',
  PACKAGED: 'Packaged',
  DISPATCHED: 'Dispatched',
  DELIVERED: 'Delivered',
  RETURN_PROCESSING: 'Return processing',
  EXCHANGE_PROCESSING: 'Exchange processing',
  RETURNED: 'Returned',
  EXCHANGED: 'Exchanged',
  DAMAGED: 'Damaged',
  LOST: 'Lost',
  CANCELLED: 'Cancelled',
};

/**
 * Complete normal transition matrix (policy §7.2). `Ready to dispatch` is only
 * reachable through a successful courier booking, `Exchange processing` only by
 * creating a linked exchange order; the workflow layer enforces both.
 */
export const LINE_TRANSITIONS: Record<OrderLineStatus, OrderLineStatus[]> = {
  /*
   * Order-level statuses. These are only ever reached by moving the whole order,
   * never one line at a time, so they have no line-level edge of their own. The
   * line picks them up because the order moves *every* line together (policy §1,
   * §4.1); `applyLineTransitions` is called with the whole order in hand.
   */
  PENDING: [],
  CONFIRMED: [],
  PRE_ORDER: [],
  ON_HOLD: [],
  READY_TO_DISPATCH: [],
  // Only Ready Parcel confirmation can assign Packaged. Order-level moves may
  // move it to dispatch, On hold, Pre-order or Cancelled; ordinary line actions
  // never create this status.
  PACKAGED: [],
  // Dispatch is recorded at order level from Ready to dispatch or Packaged and
  // stamps every active line with it. A physically received and inspected courier return may
  // be recorded directly as Returned; the service requires an explicit receipt
  // confirmation and posts the outgoing-transit → Available movement atomically.
  DISPATCHED: ['DELIVERED', 'RETURN_PROCESSING', 'RETURNED'],
  // Line-level statuses: the courier's report about quantity already shipped.
  DELIVERED: ['RETURN_PROCESSING', 'EXCHANGE_PROCESSING'],
  RETURN_PROCESSING: ['RETURNED', 'DAMAGED', 'LOST'],
  EXCHANGE_PROCESSING: ['EXCHANGED'],
  // Terminal statuses. A correction is an authorized reversal that restores the
  // previous status *and* reverses its movement (§7); ordinary edits never leave
  // these, so no plain transition exists.
  RETURNED: [],
  EXCHANGED: [],
  DAMAGED: [],
  LOST: [],
  CANCELLED: [],
};

export function allowedLineTransitions(from: OrderLineStatus): OrderLineStatus[] {
  return LINE_TRANSITIONS[from] ?? [];
}

export function canTransitionLine(from: OrderLineStatus, to: OrderLineStatus): boolean {
  if (from === to) return false;
  return LINE_TRANSITIONS[from]?.includes(to) ?? false;
}

/**
 * Statuses whose quantities hold a reservation (policy §8.1).
 *
 * Pending, Confirmed and Ready to dispatch keep the units Booked. On hold and
 * Pre-order hold nothing, Cancelled releases.
 */
export const RESERVING_LINE_STATUSES: OrderLineStatus[] = ['PENDING', 'CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED'];

export function lineStatusHoldsReservation(status: OrderLineStatus): boolean {
  return RESERVING_LINE_STATUSES.includes(status);
}

/** Statuses that still represent operational (not yet closed) quantity. */
export const PRE_DISPATCH_LINE_STATUSES: OrderLineStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED'];

/** Statuses whose orders can still be edited or cancelled before dispatch. */
export const PRE_DISPATCH_ORDER_STATUSES: OrderStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED'];
/** Retained export name used by the existing order screens. */
export const PRE_DISPATCH_STATUSES = PRE_DISPATCH_ORDER_STATUSES;

/**
 * Order-level transitions through ordinary workflow actions (§8.3). Every one of
 * them is executed by moving the underlying line quantities through their own
 * valid transitions, never by rewriting the header alone.
 */
export const ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ['CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'CANCELLED'],
  CONFIRMED: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'CANCELLED'],
  PRE_ORDER: ['PENDING', 'CONFIRMED', 'ON_HOLD', 'CANCELLED'],
  ON_HOLD: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'CANCELLED'],
  // Dispatched is reached only by the courier handoff action, from Ready to
  // dispatch or Packaged; it is never a manually selected status.
  READY_TO_DISPATCH: ['DISPATCHED', 'ON_HOLD', 'PRE_ORDER', 'CANCELLED'],
  // Ready Parcel performs only the physical rack-out; stock stays Booked until
  // dispatch. Before handoff, the existing release paths may move it to a pause
  // or cancellation state.
  PACKAGED: ['DISPATCHED', 'ON_HOLD', 'PRE_ORDER', 'CANCELLED'],
  /*
   * A cancelled order may be reopened before dispatch, to any pre-dispatch
   * status (§3.1). Pending and Confirmed re-reserve the stock (and are refused
   * when any line is short); Pre-order and On hold hold nothing.
   */
  CANCELLED: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD'],
  // Everything below is derived from line quantities and has no direct target.
  DISPATCHED: [],
  DELIVERED: [],
  RETURN_PROCESSING: [],
  EXCHANGE_PROCESSING: [],
  RETURNED: [],
  EXCHANGED: [],
  DAMAGED: [],
  LOST: [],
  PD_PROCESSING: [],
  PX_PROCESSING: [],
  PARTIALLY_DELIVERED: [],
  PARTIALLY_EXCHANGED: [],
  MIXED: [],
};

export function allowedOrderTransitions(from: OrderStatus): OrderStatus[] {
  return ORDER_TRANSITIONS[from] ?? [];
}

export function canTransitionOrder(from: OrderStatus, to: OrderStatus): boolean {
  if (from === to) return true;
  return ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Non-manual order statuses: derived from line quantities or set by the Ready Parcel confirmation workflow. */
export const DERIVED_ONLY_ORDER_STATUSES: OrderStatus[] = [
  'PACKAGED',
  'DELIVERED',
  'RETURN_PROCESSING',
  'EXCHANGE_PROCESSING',
  'RETURNED',
  'EXCHANGED',
  'DAMAGED',
  'LOST',
  'PD_PROCESSING',
  'PX_PROCESSING',
  'PARTIALLY_DELIVERED',
  'PARTIALLY_EXCHANGED',
  'MIXED',
];

/** Statuses only the courier booking operation may assign (§7.2). */
export const BOOKING_ONLY_STATUSES: OrderStatus[] = ['READY_TO_DISPATCH'];

/**
 * Order statuses whose lines all had their quantity status decided by an
 * earlier handover, so re-deriving from line quantities alone would drag the
 * header backwards. Once the parcel is out, the order keeps its status until
 * the lines report an outcome (delivered, returned, …).
 */
export const DISPATCHED_ORDER_STATUSES: OrderStatus[] = ['DISPATCHED'];

/**
 * Order statuses in which the parcel has left the store, so a line may take a
 * delivery outcome (Delivered / Return processing). Delivery outcomes are the
 * courier's report about a parcel — they cannot be recorded before it shipped.
 */
export const POST_DISPATCH_ORDER_STATUSES: OrderStatus[] = [
  'DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING',
  'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST', 'MIXED',
  'PD_PROCESSING', 'PX_PROCESSING', 'PARTIALLY_EXCHANGED',
];

/**
 * Lines whose goods have left (or are about to leave) but whose physical
 * outcome the courier has not reported yet. `DISPATCHED` is the status every
 * line carries between the handover and the courier's report (§3.3.5), so it
 * belongs here alongside the pre-dispatch reservations a not-yet-stamped order
 * can still hold.
 */
export const IN_FLIGHT_LINE_STATUSES: OrderLineStatus[] = ['DISPATCHED', 'CONFIRMED', 'PENDING', 'READY_TO_DISPATCH', 'PACKAGED'];

/** Statuses only an authorized override/reversal operation may assign. */
export const CORRECTION_ONLY_STATUSES: OrderStatus[] = ['RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST'];

/**
 * Derives the order status from quantity-level line statuses (§8.2).
 *
 * Quantity-based, not row-based: the caller passes one status per line and the
 * line quantity, and every rule below weighs quantities. Specific combinations
 * are applied before the general ones. Returns null when the lines carry no
 * operational quantity (an empty order has no truthful status).
 */
export function deriveOrderStatus(entries: Array<{ status: OrderLineStatus; quantity: number }>): OrderStatus | null {
  const totals = new Map<OrderLineStatus, number>();
  let total = 0;
  for (const entry of entries) {
    if (!Number.isFinite(entry.quantity) || entry.quantity <= 0) continue;
    total += entry.quantity;
    totals.set(entry.status, (totals.get(entry.status) ?? 0) + entry.quantity);
  }
  if (total <= 0) return null;

  const has = (status: OrderLineStatus) => (totals.get(status) ?? 0) > 0;
  const only = (...statuses: OrderLineStatus[]) => {
    const allowed = new Set<OrderLineStatus>(statuses);
    return [...totals.keys()].every((status) => allowed.has(status));
  };
  const amount = (status: OrderLineStatus) => totals.get(status) ?? 0;

  // 1. Homogeneous quantities take that status directly.
  if (totals.size === 1) return [...totals.keys()][0]! as OrderStatus;

  /*
   * §5, specific before general. Each row lists the combination it names; a
   * super-set (say Delivered + Returned + Return processing) still belongs to
   * the row whose defining quantities are present, so the tests are `has`
   * based rather than strict equality. Damage and loss only ever reach `MIXED`.
   */
  if (has('DELIVERED') && has('RETURN_PROCESSING')) return 'PD_PROCESSING';
  if (has('DELIVERED') && has('EXCHANGE_PROCESSING') && only('DELIVERED', 'EXCHANGE_PROCESSING')) return 'PX_PROCESSING';
  if (has('EXCHANGE_PROCESSING') && only('EXCHANGE_PROCESSING', 'EXCHANGED', 'DELIVERED', 'RETURNED')) return 'EXCHANGE_PROCESSING';
  if (has('DELIVERED') && has('EXCHANGED') && only('DELIVERED', 'EXCHANGED')) return 'PARTIALLY_EXCHANGED';
  if (has('DELIVERED') && has('RETURNED')) return 'PARTIALLY_DELIVERED';
  if (has('DAMAGED') || has('LOST')) return 'MIXED';

  // 3. A delivered/exchanged tail that is not covered above.
  if (only('DELIVERED', 'EXCHANGED', 'RETURNED') && has('DELIVERED')) {
    if (amount('RETURNED') > 0) return 'PARTIALLY_DELIVERED';
    return 'PARTIALLY_EXCHANGED';
  }

  // 4. Pre-dispatch mixes keep the most progress-averse operational status so the
  //    order still allows the ordinary workflow (Pending over Confirmed over …).
  const preDispatch: OrderLineStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED'];
  if ([...totals.keys()].every((status) => preDispatch.includes(status) || status === 'CANCELLED')) {
    if (totals.size === 1) return 'CANCELLED';
    const pick = preDispatch.find((status) => has(status));
    return (pick ?? 'CANCELLED') as OrderStatus;
  }

  return 'MIXED';
}

/** Convenience wrapper retained for the existing call sites. */
export function deriveOrderStatusFromLines(statuses: OrderLineStatus[]): OrderStatus | null {
  if (statuses.length === 0) return null;
  // Treat every row as one unit when only statuses are available.
  return deriveOrderStatus(statuses.map((status) => ({ status, quantity: 1 })));
}

/*
 * In the pre-dispatch homogeneous case the order status equals the line status.
 * `CANCELLED` is the one exception: an order whose quantities are all cancelled
 * is cancelled, and reopening returns it to Pending.
 */
export function lineStatusForOrderTarget(target: OrderStatus): OrderLineStatus | null {
  const shared: OrderStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'CANCELLED'];
  return shared.includes(target) ? (target as OrderLineStatus) : null;
}

/**
 * Order-level statuses a person may pick directly. `DISPATCHED` is not one of
 * them: the parcel leaves through the dispatch action (which needs a courier
 * booking), never by editing a status.
 */
export const MANUAL_ORDER_STATUSES: OrderStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'CANCELLED'];

export function isManualOrderStatus(status: OrderStatus): boolean {
  return MANUAL_ORDER_STATUSES.includes(status);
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

/**
 * Allowed courier transitions (driven by Steadfast webhooks or manual sync).
 * The courier dimension is reported by the provider and never overwrites order
 * or line status (§13).
 */
export const COURIER_TRANSITIONS: Record<CourierStatus, CourierStatus[]> = {
  NOT_BOOKED: ['BOOKED', 'CANCELLED', 'UNKNOWN'],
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

export function canTransitionCourier(from: CourierStatus, to: CourierStatus): boolean {
  if (from === to) return true;
  if (TERMINAL_COURIER.includes(from)) return false;
  return COURIER_TRANSITIONS[from]?.includes(to) ?? false;
}

/**
 * Colour families for statuses.
 *
 * Read at a glance on a list of a hundred rows: a returned, lost or cancelled
 * order is bad news (red), something partially delivered or mid-exchange needs
 * attention (amber), a delivered or exchanged order is finished and good
 * (green). Everything in flight is informational (blue) and not-yet-started is
 * neutral.
 */
export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export const ORDER_STATUS_TONES: Record<OrderStatus, StatusTone> = {
  PENDING: 'neutral',
  CONFIRMED: 'info',
  PRE_ORDER: 'info',
  ON_HOLD: 'warning',
  READY_TO_DISPATCH: 'info',
  PACKAGED: 'info',
  DISPATCHED: 'info',
  DELIVERED: 'success',
  RETURN_PROCESSING: 'warning',
  EXCHANGE_PROCESSING: 'warning',
  RETURNED: 'danger',
  EXCHANGED: 'success',
  DAMAGED: 'danger',
  LOST: 'danger',
  CANCELLED: 'danger',
  PD_PROCESSING: 'warning',
  PX_PROCESSING: 'warning',
  PARTIALLY_DELIVERED: 'warning',
  PARTIALLY_EXCHANGED: 'warning',
  MIXED: 'warning',
};
export const INTERNAL_STATUS_TONES = ORDER_STATUS_TONES;

export const LINE_STATUS_TONES: Record<OrderLineStatus, StatusTone> = {
  PENDING: 'neutral',
  CONFIRMED: 'info',
  PRE_ORDER: 'info',
  ON_HOLD: 'warning',
  READY_TO_DISPATCH: 'info',
  PACKAGED: 'info',
  DISPATCHED: 'info',
  DELIVERED: 'success',
  RETURN_PROCESSING: 'warning',
  EXCHANGE_PROCESSING: 'warning',
  RETURNED: 'danger',
  EXCHANGED: 'success',
  DAMAGED: 'danger',
  LOST: 'danger',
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
  if (status in ORDER_STATUS_TONES) return ORDER_STATUS_TONES[status as OrderStatus];
  if (status in LINE_STATUS_TONES) return LINE_STATUS_TONES[status as OrderLineStatus];
  if (status in COURIER_STATUS_TONES) return COURIER_STATUS_TONES[status as CourierStatus];
  if (status in SETTLEMENT_STATUS_TONES) return SETTLEMENT_STATUS_TONES[status as SettlementStatus];
  return 'neutral';
}

/**
 * The Return & Delivery tab works directly on line quantities (§9): pick a
 * permitted target status and the quantity to move. These are the statuses the
 * tab can display; the same transitions the services enforce.
 */
export type ReturnDeliveryStatus = OrderLineStatus;
export const RETURN_DELIVERY_STATUS_LABELS = LINE_STATUS_LABELS;
export const RETURN_DELIVERY_TRANSITIONS = LINE_TRANSITIONS;
export function allowedReturnDeliveryTransitions(from: OrderLineStatus | string): ReturnDeliveryStatus[] {
  return Object.prototype.hasOwnProperty.call(LINE_TRANSITIONS, from)
    ? LINE_TRANSITIONS[from as OrderLineStatus]
    : [];
}
export function canTransitionReturnDelivery(from: string, to: string): boolean {
  return allowedReturnDeliveryTransitions(from).includes(to as ReturnDeliveryStatus);
}
