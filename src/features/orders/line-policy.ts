/**
 * Line-item status policy — pure data, no server imports.
 *
 * A line item holds one variant, one status and one quantity. The transition
 * matrix below is the single source of truth used by the transition service
 * (enforcement) and the Return & Delivery tab (available choices).
 */
export type LineStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'PRE_ORDER'
  | 'ON_HOLD'
  | 'READY_TO_DISPATCH'
  | 'DISPATCHED'
  | 'DELIVERED'
  | 'RETURN_PROCESSING'
  | 'EXCHANGE_PROCESSING'
  | 'RETURNED'
  | 'EXCHANGED'
  | 'DAMAGED'
  | 'LOST'
  | 'CANCELLED';

export const LINE_STATUSES: readonly LineStatus[] = [
  'PENDING',
  'CONFIRMED',
  'PRE_ORDER',
  'ON_HOLD',
  'READY_TO_DISPATCH',
  'DISPATCHED',
  'DELIVERED',
  'RETURN_PROCESSING',
  'EXCHANGE_PROCESSING',
  'RETURNED',
  'EXCHANGED',
  'DAMAGED',
  'LOST',
  'CANCELLED',
];

export const LINE_STATUS_LABELS: Record<LineStatus, string> = {
  PENDING: 'Pending',
  CONFIRMED: 'Confirmed',
  PRE_ORDER: 'Pre-order',
  ON_HOLD: 'On hold',
  READY_TO_DISPATCH: 'Ready to dispatch',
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
 * Normal transitions. READY_TO_DISPATCH is absent from every "allowed" list
 * except the courier-booking path: only the booking operation may set it.
 * EXCHANGE_PROCESSING is only reachable from DELIVERED by the exchange workflow.
 */
export const LINE_TRANSITIONS: Record<LineStatus, readonly LineStatus[]> = {
  PENDING: ['CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'CANCELLED'],
  CONFIRMED: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'CANCELLED'],
  PRE_ORDER: ['PENDING', 'CONFIRMED', 'ON_HOLD', 'READY_TO_DISPATCH', 'CANCELLED'],
  ON_HOLD: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'CANCELLED', 'READY_TO_DISPATCH'],
  READY_TO_DISPATCH: ['DISPATCHED', 'ON_HOLD', 'PRE_ORDER', 'CANCELLED'],
  DISPATCHED: ['DELIVERED', 'RETURN_PROCESSING'],
  DELIVERED: ['RETURN_PROCESSING', 'EXCHANGE_PROCESSING'],
  RETURN_PROCESSING: ['RETURNED', 'DAMAGED', 'LOST'],
  EXCHANGE_PROCESSING: ['EXCHANGED', 'DELIVERED'],
  RETURNED: ['DELIVERED'],
  EXCHANGED: [],
  DAMAGED: [],
  LOST: [],
  // Reopening a cancelled line is a normal transition guarded by the
  // orders.status.reopen permission; it re-reserves stock.
  CANCELLED: ['PENDING'],
};

/**
 * Exceptional transitions. `orders.status.override` is required, a reason is
 * mandatory, and each one still executes its inventory movement — overrides are
 * never direct database writes.
 *
 *   RETURNED  -> DELIVERED   authorized correction (customer took it after all)
 *   DAMAGED   -> RETURN_PROCESSING / LOST / RETURNED   re-classification
 *   LOST      -> RETURNED    the "lost" parcel turned up
 *   EXCHANGED -> DELIVERED   correction when an exchange was recorded in error
 *   CANCELLED -> PENDING     authorized reopen after a wrong cancellation
 */
export const EXCEPTIONAL_TRANSITIONS: Partial<Record<LineStatus, readonly LineStatus[]>> = {
  RETURNED: ['DELIVERED'],
  DAMAGED: ['RETURN_PROCESSING', 'RETURNED', 'LOST'],
  LOST: ['RETURNED'],
  EXCHANGED: ['DELIVERED'],
};

export function allowedLineTargets(from: LineStatus): LineStatus[] {
  return [...(LINE_TRANSITIONS[from] ?? [])];
}

export function isNormalLineTransition(from: string, to: string): boolean {
  return (LINE_TRANSITIONS[from as LineStatus] ?? []).includes(to as LineStatus);
}

export function isExceptionalLineTransition(from: string, to: string): boolean {
  return (EXCEPTIONAL_TRANSITIONS[from as LineStatus] ?? []).includes(to as LineStatus);
}

/** Permission required to move a line into a status through the normal workflow. */
export const LINE_TARGET_PERMISSION = {
  PENDING: 'orders.status.reopen',
  CONFIRMED: 'orders.status.confirm',
  PRE_ORDER: 'orders.status.preorder',
  ON_HOLD: 'orders.status.hold',
  READY_TO_DISPATCH: 'orders.status.ready_to_dispatch',
  DISPATCHED: 'orders.status.dispatch',
  DELIVERED: 'orders.status.deliver',
  RETURN_PROCESSING: 'orders.status.return_processing',
  EXCHANGE_PROCESSING: 'orders.status.exchange_processing',
  RETURNED: 'orders.status.return_received',
  EXCHANGED: 'orders.status.exchanged',
  DAMAGED: 'orders.status.damaged',
  LOST: 'orders.status.lost',
  CANCELLED: 'orders.status.cancel',
} as const satisfies Record<LineStatus, string>;

/** Statuses that hold a BOOKED reservation in the store. */
export const RESERVING_STATUSES: readonly LineStatus[] = ['PENDING', 'CONFIRMED', 'READY_TO_DISPATCH'];

/** Statuses in which the quantity is still "with the store" and sellable stock. */
export function lineStatusHoldsReservation(status: LineStatus): boolean {
  return RESERVING_STATUSES.includes(status);
}

/** How an order-level action maps onto per-line targets. */
export const ORDER_ACTIONS: readonly {
  key: string;
  label: string;
  target: LineStatus;
  /** Statuses whose lines the action moves. */
  from: readonly LineStatus[];
  permission: string;
  destructive?: boolean;
}[] = [
  { key: 'confirm', label: 'Confirm', target: 'CONFIRMED', from: ['PENDING', 'PRE_ORDER', 'ON_HOLD'], permission: 'orders.status.confirm' },
  { key: 'preorder', label: 'Mark pre-order', target: 'PRE_ORDER', from: ['PENDING', 'CONFIRMED', 'ON_HOLD'], permission: 'orders.status.preorder' },
  { key: 'hold', label: 'Put on hold', target: 'ON_HOLD', from: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'READY_TO_DISPATCH'], permission: 'orders.status.hold' },
  { key: 'cancel', label: 'Cancel order', target: 'CANCELLED', from: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH'], permission: 'orders.status.cancel', destructive: true },
  { key: 'reopen', label: 'Reopen order', target: 'PENDING', from: ['CANCELLED'], permission: 'orders.status.reopen' },
  { key: 'dispatch', label: 'Mark dispatched', target: 'DISPATCHED', from: ['READY_TO_DISPATCH'], permission: 'orders.status.dispatch' },
];

export function orderActionByKey(key: string) {
  return ORDER_ACTIONS.find((action) => action.key === key);
}

/** Statuses whose lines are not yet physically with the courier. */
export const PRE_DISPATCH_LINE_STATUSES: readonly LineStatus[] = [
  'PENDING',
  'CONFIRMED',
  'PRE_ORDER',
  'ON_HOLD',
  'READY_TO_DISPATCH',
];

export function isActiveLineStatus(status: LineStatus): boolean {
  return status !== 'CANCELLED';
}
