import type { InventoryBucket, InventoryMovementType } from '@prisma/client';

export type BucketName = InventoryBucket;
export type MovementTypeName = InventoryMovementType;

/** Buckets that belong to the business as a whole and never carry a store. */
export const BUSINESS_WIDE_BUCKETS: BucketName[] = ['NULL', 'IN_AIR', 'LOST_IN_AIR'];
/** Buckets that always belong to exactly one store. */
export const STORE_BUCKETS: BucketName[] = ['ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST'];

export function isBusinessWideBucket(bucket: BucketName): boolean {
  return BUSINESS_WIDE_BUCKETS.includes(bucket);
}

/**
 * `Null` is the balancing bucket, not a place stock sits.
 *
 * It is the counterparty of every movement that creates or ends stock — the
 * opening receipt, a purchase order going In air, an over-receipt, a write-off,
 * a transfer leaving a store — so its balance is the negative of the quantity
 * the business has ever declared into or removed from the ledger. Physically it
 * can never run short: there is no shelf behind it to count. Every other bucket
 * holds real units and must not be overdrawn.
 */
export function isBalancingBucket(bucket: BucketName): boolean {
  return bucket === 'NULL';
}

/** Human labels used across the inventory UI. */
export const BUCKET_LABELS: Record<BucketName, string> = {
  NULL: 'Null (balancing)',
  IN_AIR: 'In air',
  LOST_IN_AIR: 'Lost in air',
  ON_HAND: 'On hand',
  BOOKED: 'Booked',
  INCOMING_TRANSIT: 'Incoming transit',
  OUTGOING_TRANSIT: 'Outgoing transit',
  DAMAGED: 'Damaged',
  COMPLETE: 'Complete',
  LOST: 'Lost',
};

/** Movement reasons, worded for the ledger screens. */
export const MOVEMENT_TYPE_LABELS: Record<MovementTypeName, string> = {
  PURCHASE_ORDER: 'Purchase ordered',
  PURCHASE_RECEIPT: 'Purchase received',
  PURCHASE_COMPLETION: 'Purchase completed (lost in air)',
  INVENTORY_TRANSFER: 'Store transfer',
  INVENTORY_ADJUSTMENT: 'Stock adjustment',
  ORDER_STATUS: 'Order status movement',
  EXCHANGE: 'Exchange movement',
  REVERSAL: 'Reversal',
  REFERENCE_STOCK: 'Reference stock correction',
};

export const BUCKET_SCOPE: Record<BucketName, 'business' | 'store'> = {
  NULL: 'business',
  IN_AIR: 'business',
  LOST_IN_AIR: 'business',
  ON_HAND: 'store',
  BOOKED: 'store',
  INCOMING_TRANSIT: 'store',
  OUTGOING_TRANSIT: 'store',
  DAMAGED: 'store',
  COMPLETE: 'store',
  LOST: 'store',
};

/**
 * One side of a movement: a variant in a bucket, at a store when the bucket is
 * store-specific. `storeId` must be null for business-wide buckets.
 */
export type BucketRef = {
  stockItemId: string;
  bucket: BucketName;
  storeId?: string | null;
};

/**
 * A single ledger entry request. Direction is expressed by the bucket pair; the
 * quantity is always positive. Moving `quantity` from source to destination
 * decrements the source balance and increments the destination balance.
 */
export type MovementInput = {
  stockItemId: string;
  sourceBucket: BucketName;
  destinationBucket: BucketName;
  sourceStoreId?: string | null;
  destinationStoreId?: string | null;
  quantity: number;
  type: MovementTypeName;
  referenceType: string;
  referenceId: string;
  referenceNumber?: string | null;
  referenceLineId?: string | null;
  reason?: string | null;
  /** Set when this movement reverses a previously posted movement. */
  reversesMovementId?: string | null;
  note?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type MovementContext = {
  actorId?: string | null;
  actorName?: string | null;
  isSystem?: boolean;
  /** Label used in error messages, e.g. the order number. */
  referenceLabel?: string;
};

export type AppliedMovement = {
  movementId: string;
  stockItemId: string;
  sourceBucket: BucketName;
  destinationBucket: BucketName;
  sourceStoreId: string | null;
  destinationStoreId: string | null;
  quantity: number;
  sourceAfter: number;
  destinationAfter: number;
};

/** A bucket pair that describes one policy event. */
export const MOVEMENT_PRESETS = {
  orderReserve: { source: 'ON_HAND', destination: 'BOOKED' },
  orderRelease: { source: 'BOOKED', destination: 'ON_HAND' },
  orderDispatch: { source: 'BOOKED', destination: 'OUTGOING_TRANSIT' },
  orderDeliver: { source: 'OUTGOING_TRANSIT', destination: 'COMPLETE' },
  returnRequested: { source: 'COMPLETE', destination: 'INCOMING_TRANSIT' },
  returnAccepted: { source: 'INCOMING_TRANSIT', destination: 'ON_HAND' },
  returnDamaged: { source: 'INCOMING_TRANSIT', destination: 'DAMAGED' },
  returnLost: { source: 'INCOMING_TRANSIT', destination: 'LOST' },
  exchangeInitiated: { source: 'COMPLETE', destination: 'INCOMING_TRANSIT' },
  exchangeAccepted: { source: 'INCOMING_TRANSIT', destination: 'ON_HAND' },
  purchaseOrdered: { source: 'NULL', destination: 'IN_AIR' },
  purchaseReceived: { source: 'IN_AIR', destination: 'ON_HAND' },
  purchaseLostInAir: { source: 'IN_AIR', destination: 'LOST_IN_AIR' },
  stockIncrease: { source: 'NULL', destination: 'ON_HAND' },
  stockDecrease: { source: 'ON_HAND', destination: 'NULL' },
  markDamaged: { source: 'ON_HAND', destination: 'DAMAGED' },
  recoverDamaged: { source: 'DAMAGED', destination: 'ON_HAND' },
  transferOut: { source: 'ON_HAND', destination: 'NULL' },
  transferIn: { source: 'NULL', destination: 'ON_HAND' },
} as const satisfies Record<string, { source: BucketName; destination: BucketName }>;
