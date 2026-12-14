/**
 * Inventory bucket definitions, pure data.
 *
 * Ten buckets track a variant's lifecycle. Three are business-wide (one balance
 * per variant, no store); seven are per store. Only ON_HAND is sellable.
 *
 * This module has no server imports so both services and UI share one rule set.
 */
export type Bucket =
  | 'NULL'
  | 'IN_AIR'
  | 'LOST_IN_AIR'
  | 'ON_HAND'
  | 'BOOKED'
  | 'INCOMING_TRANSIT'
  | 'OUTGOING_TRANSIT'
  | 'DAMAGED'
  | 'COMPLETE'
  | 'LOST';

export const BUSINESS_WIDE_BUCKETS: readonly Bucket[] = ['NULL', 'IN_AIR', 'LOST_IN_AIR'];
export const STORE_BUCKETS: readonly Bucket[] = [
  'ON_HAND',
  'BOOKED',
  'INCOMING_TRANSIT',
  'OUTGOING_TRANSIT',
  'DAMAGED',
  'COMPLETE',
  'LOST',
];

export const ALL_BUCKETS: readonly Bucket[] = [...BUSINESS_WIDE_BUCKETS, ...STORE_BUCKETS];

export const BUCKET_LABELS: Record<Bucket, string> = {
  NULL: 'Null (vendor balancing)',
  IN_AIR: 'In air (ordered, not received)',
  LOST_IN_AIR: 'Lost in air',
  ON_HAND: 'On hand (sellable)',
  BOOKED: 'Booked (reserved)',
  INCOMING_TRANSIT: 'Incoming transit',
  OUTGOING_TRANSIT: 'Outgoing transit',
  DAMAGED: 'Damaged',
  COMPLETE: 'Complete (delivered)',
  LOST: 'Lost',
};

export const BUCKET_SHORT_LABELS: Record<Bucket, string> = {
  NULL: 'Null',
  IN_AIR: 'In air',
  LOST_IN_AIR: 'Lost in air',
  ON_HAND: 'On hand',
  BOOKED: 'Booked',
  INCOMING_TRANSIT: 'Incoming',
  OUTGOING_TRANSIT: 'Outgoing',
  DAMAGED: 'Damaged',
  COMPLETE: 'Complete',
  LOST: 'Lost',
};

export function isBusinessWide(bucket: Bucket | string): boolean {
  return (BUSINESS_WIDE_BUCKETS as readonly string[]).includes(bucket);
}

export function isStoreBucket(bucket: Bucket | string): boolean {
  return (STORE_BUCKETS as readonly string[]).includes(bucket);
}

/**
 * Buckets a stock adjustment may move between. The NULL bucket is the outside
 * world: stock enters the business (NULL -> store) and leaves it (store -> NULL).
 * Vendor buckets are never touched by adjustments.
 */
export const ADJUSTMENT_PRESETS: Array<{ key: string; label: string; from: Bucket; to: Bucket; note: string }> = [
  { key: 'INCREASE', label: 'Stock increase', from: 'NULL', to: 'ON_HAND', note: 'Stock found or entered the business' },
  { key: 'DECREASE', label: 'Stock decrease', from: 'ON_HAND', to: 'NULL', note: 'Stock removed from the business' },
  { key: 'DAMAGE', label: 'Mark damaged', from: 'ON_HAND', to: 'DAMAGED', note: 'On-hand stock became damaged' },
  { key: 'RECOVER', label: 'Recover damaged stock', from: 'DAMAGED', to: 'ON_HAND', note: 'Damaged stock inspected and sellable again' },
];

const ADJUSTABLE_FROM = new Set<Bucket>(['NULL', 'ON_HAND', 'DAMAGED']);
const ADJUSTABLE_TO = new Set<Bucket>(['NULL', 'ON_HAND', 'DAMAGED']);

/** Validates an adjustment line's bucket pair on the shared rule set. */
export function isAdjustmentPairAllowed(from: Bucket | string, to: Bucket | string): boolean {
  if (from === to) return false;
  return ADJUSTABLE_FROM.has(from as Bucket) && ADJUSTABLE_TO.has(to as Bucket);
}
