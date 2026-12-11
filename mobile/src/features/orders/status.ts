/**
 * Order status rules — client-safe port of the web app's status matrices.
 *
 * Three independent dimensions: internal lifecycle, courier status, and
 * settlement. The matrices are the single source for which transitions the UI
 * offers; the backend re-checks everything (including override permissions).
 */
import type { PermissionKey } from '@/lib/permissions';

/** Internal statuses in lifecycle order. */
export const STATUS_ORDER = [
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
] as const;

/** Allowed internal transitions from each state. */
export const INTERNAL_TRANSITIONS: Record<string, string[]> = {
  PENDING: ['CONFIRMED', 'ON_HOLD', 'PRE_ORDER', 'CANCELLED'],
  PRE_ORDER: ['PENDING', 'CONFIRMED', 'ON_HOLD', 'CANCELLED'],
  ON_HOLD: ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'CANCELLED'],
  CONFIRMED: ['READY_TO_DISPATCH', 'ON_HOLD', 'CANCELLED'],
  READY_TO_DISPATCH: ['DISPATCHED', 'CONFIRMED', 'ON_HOLD', 'CANCELLED'],
  DISPATCHED: ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING'],
  DELIVERED: ['RETURN_PROCESSING'],
  PARTIALLY_DELIVERED: [],
  RETURN_PROCESSING: ['RETURNED', 'PARTIALLY_DELIVERED', 'DAMAGED', 'EXCHANGE_PROCESSING'],
  RETURNED: [],
  DAMAGED: ['RETURNED', 'EXCHANGE_PROCESSING'],
  EXCHANGE_PROCESSING: ['EXCHANGED', 'PARTIALLY_EXCHANGED', 'RETURNED', 'DELIVERED'],
  PARTIALLY_EXCHANGED: ['EXCHANGED', 'EXCHANGE_PROCESSING'],
  MIXED: [],
  EXCHANGED: [],
  CANCELLED: ['PENDING'],
};

/** The change-status action accepts only these targets (the schema's enum). */
export const CHANGEABLE_STATUSES = [
  'PENDING',
  'PRE_ORDER',
  'ON_HOLD',
  'CONFIRMED',
  'READY_TO_DISPATCH',
  'DISPATCHED',
  'CANCELLED',
] as const;

export function allowedInternalTransitions(from: string): string[] {
  return INTERNAL_TRANSITIONS[from] ?? [];
}

/** Statuses reachable via the generic change-status action from `from`. */
export function changeableTargets(from: string): string[] {
  return allowedInternalTransitions(from).filter((status) =>
    (CHANGEABLE_STATUSES as readonly string[]).includes(status),
  );
}

/** The permission that authorises moving an order into a given status. */
export function permissionForTransition(to: string, override = false): PermissionKey {
  if (override) return 'orders.status.override';
  if (to === 'CANCELLED') return 'orders.cancel';
  if (to === 'ON_HOLD') return 'orders.hold';
  if (to === 'DISPATCHED' || to === 'DELIVERED' || to === 'PARTIALLY_DELIVERED') return 'orders.dispatch';
  return 'orders.confirm';
}

/** Statuses that still hold reserved stock (pre-dispatch). */
export const PRE_DISPATCH_STATUSES = ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'];

/** Quantity-level transitions available from Return & Delivery. */
export const RETURN_DELIVERY_TRANSITIONS: Record<string, string[]> = {
  DISPATCHED: ['DELIVERED', 'RETURNED', 'RETURN_PROCESSING', 'DAMAGED'],
  DELIVERED: ['RETURNED', 'RETURN_PROCESSING', 'DAMAGED'],
  RETURN_PROCESSING: ['RETURNED', 'DAMAGED', 'DELIVERED'],
  EXCHANGE_PROCESSING: ['EXCHANGED', 'DAMAGED', 'DELIVERED'],
  RETURNED: ['DELIVERED'],
  EXCHANGED: ['DELIVERED'],
  DAMAGED: [],
};

/** Targets offered by the per-line allocation action. */
export const ALLOCATABLE_TARGETS = ['DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED'] as const;

export function allowedLineTransitions(from: string): string[] {
  return RETURN_DELIVERY_TRANSITIONS[from] ?? [];
}
