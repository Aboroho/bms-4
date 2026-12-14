/**
 * Order status derivation — pure data, no server imports.
 *
 * The order status is derived from line-item quantities after every line
 * operation, using quantity-based rules (not row counts). The table in the
 * policy is applied with specific combinations tested before general ones.
 */
import type { LineStatus } from '@/features/orders/line-policy';

export type DerivedOrderStatus =
  | 'DRAFT'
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
  | 'CANCELLED'
  | 'PD_PROCESSING'
  | 'PX_PROCESSING'
  | 'PARTIALLY_EXCHANGED'
  | 'PARTIALLY_DELIVERED'
  | 'MIXED';

export const ORDER_STATUS_LABELS: Record<DerivedOrderStatus, string> = {
  DRAFT: 'Draft',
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
  PD_PROCESSING: 'PD processing',
  PX_PROCESSING: 'PX processing',
  PARTIALLY_EXCHANGED: 'Partially exchanged',
  PARTIALLY_DELIVERED: 'Partially delivered',
  MIXED: 'Mixed',
};

/** Lifecycle order for filters and chips. */
export const ORDER_STATUS_ORDER: readonly DerivedOrderStatus[] = [
  'DRAFT',
  'PENDING',
  'CONFIRMED',
  'PRE_ORDER',
  'ON_HOLD',
  'READY_TO_DISPATCH',
  'DISPATCHED',
  'DELIVERED',
  'RETURN_PROCESSING',
  'EXCHANGE_PROCESSING',
  'PD_PROCESSING',
  'PX_PROCESSING',
  'RETURNED',
  'EXCHANGED',
  'PARTIALLY_DELIVERED',
  'PARTIALLY_EXCHANGED',
  'DAMAGED',
  'LOST',
  'MIXED',
  'CANCELLED',
];

const ORDER_STATUS_SET = new Set<string>(ORDER_STATUS_ORDER);

export function isDerivedOrderStatus(value: string): value is DerivedOrderStatus {
  return ORDER_STATUS_SET.has(value);
}

export type LineQuantity = { status: LineStatus; quantity: number };

/**
 * Derives the order status from line quantities.
 *
 * Rules, in the policy's priority order:
 *  1. A single distinct status across all quantities maps to that status.
 *  2. DELIVERED + RETURN_PROCESSING only            -> PD_PROCESSING
 *  3. DELIVERED + EXCHANGE_PROCESSING (+EXCHANGED)  -> PX_PROCESSING
 *  4. DELIVERED + EXCHANGED only                    -> PARTIALLY_EXCHANGED
 *  5. DELIVERED + RETURNED only                     -> PARTIALLY_DELIVERED
 *  6. EXCHANGE_PROCESSING + (EXCHANGED|DELIVERED|RETURNED) not covered by 3 -> EXCHANGE_PROCESSING
 *  7. Any combination containing DAMAGED or LOST with another status -> MIXED
 *  8. Everything else -> MIXED
 */
export function deriveOrderStatus(lines: LineQuantity[]): DerivedOrderStatus {
  const live = lines.filter((line) => line.quantity > 0);
  // A brand-new order has no lines yet; it is not "mixed", it is a draft.
  if (live.length === 0) return 'DRAFT';
  // Cancelled units are out of the order: a partly cancelled order is described
  // by the units that are still live, not by a "mixed" bag of statuses.
  const positive = live.filter((line) => line.status !== 'CANCELLED');
  if (positive.length === 0) return 'CANCELLED';

  const total = positive.reduce((sum, line) => sum + line.quantity, 0);
  const byStatus = new Map<LineStatus, number>();
  for (const line of positive) byStatus.set(line.status, (byStatus.get(line.status) ?? 0) + line.quantity);

  // 1. One status everywhere (quantity-based: every unit shares it).
  if (byStatus.size === 1) {
    return [...byStatus.keys()][0] as DerivedOrderStatus;
  }

  const exact = (statuses: LineStatus[]) =>
    byStatus.size === statuses.length && statuses.every((status) => byStatus.has(status));

  // 2. Mirrors "Delivered + Return processing only".
  if (exact(['DELIVERED', 'RETURN_PROCESSING'])) return 'PD_PROCESSING';
  // Exchange side: an active exchange processing quantity dominates the order.
  if (byStatus.has('EXCHANGE_PROCESSING')) {
    const allowed = new Set<LineStatus>(['EXCHANGE_PROCESSING', 'EXCHANGED', 'DELIVERED', 'RETURNED']);
    const onlyExchangeFamily = [...byStatus.keys()].every((status) => allowed.has(status));
    if (onlyExchangeFamily) {
      // PX processing: delivered + exchange processing, optionally with exchanged.
      if (byStatus.has('DELIVERED')) return 'PX_PROCESSING';
      return 'EXCHANGE_PROCESSING';
    }
  }
  // 4. "Delivered + Exchanged only" -> partially exchanged.
  if (exact(['DELIVERED', 'EXCHANGED'])) return 'PARTIALLY_EXCHANGED';
  // 5. "Delivered + Returned only" -> partially delivered.
  if (exact(['DELIVERED', 'RETURNED'])) return 'PARTIALLY_DELIVERED';
  // 7 + 8. Anything else, including damaged/lost mixed with another status.
  void total;
  return 'MIXED';
}

/**
 * The order-level action that applies to a derived status, if any. Delivered
 * and later states have no order-level action: they change only through
 * line-item operations (the Return & Delivery tab).
 */
export const ORDER_LEVEL_TARGETS: Partial<Record<DerivedOrderStatus, string[]>> = {
  PENDING: ['confirm', 'preorder', 'hold', 'cancel'],
  CONFIRMED: ['preorder', 'hold', 'cancel'],
  PRE_ORDER: ['confirm', 'hold', 'cancel'],
  ON_HOLD: ['confirm', 'preorder', 'cancel'],
  READY_TO_DISPATCH: ['dispatch', 'hold', 'preorder', 'cancel'],
  CANCELLED: ['reopen'],
};

/** Statuses in which an order can still be edited by staff. */
export const EDITABLE_ORDER_STATUSES: readonly DerivedOrderStatus[] = [
  'PENDING',
  'CONFIRMED',
  'PRE_ORDER',
  'ON_HOLD',
  'READY_TO_DISPATCH',
];

/** Statuses in which nothing has physically left the store yet. */
export const PREDISPATCH_ORDER_STATUSES: readonly DerivedOrderStatus[] = [
  'PENDING',
  'CONFIRMED',
  'PRE_ORDER',
  'ON_HOLD',
  'READY_TO_DISPATCH',
];

export function isPreDispatchStatus(status: string): boolean {
  return (PREDISPATCH_ORDER_STATUSES as readonly string[]).includes(status);
}
