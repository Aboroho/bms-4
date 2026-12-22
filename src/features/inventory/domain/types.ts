import type { InventoryBucket, InventoryMovementType } from '@prisma/client';
import { can } from '@/lib/auth/authorize';

export type BucketName = InventoryBucket;
export type MovementTypeName = InventoryMovementType;

/**
 * `Null` is a black hole, not a bucket: it has no balance row and is excluded
 * from totals and reconciliation (policy §1). The nine real inventory buckets
 * are stored per store and per variant, including In air and Lost in air.
 */
export const NO_BALANCE_BUCKETS: BucketName[] = ['NULL'];
/** Every bucket that carries a real per-store balance. */
export const STORE_BUCKETS: BucketName[] = ['IN_AIR', 'LOST_IN_AIR', 'AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST'];
/** Every counted bucket is store-scoped; Null alone has no balance. */
export const BUSINESS_WIDE_BUCKETS: BucketName[] = [];

export function isBusinessWideBucket(bucket: BucketName): boolean {
  return BUSINESS_WIDE_BUCKETS.includes(bucket);
}

/** Null holds no quantity, so it never gets a balance row. */
export function isBalancingBucket(bucket: BucketName): boolean {
  return bucket === 'NULL';
}

/** Human labels used across the inventory UI. */
export const BUCKET_LABELS: Record<BucketName, string> = {
  NULL: 'Null (no balance)',
  IN_AIR: 'In air',
  LOST_IN_AIR: 'Lost in air',
  AVAILABLE: 'Available',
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

/**
 * Null is the only bucket without a store. In air and Lost in air belong to the
 * store that ordered the stock (policy §1, §3.2), so a receipt never crosses
 * stores and two stores' orders stay separate.
 */
export const BUCKET_SCOPE: Record<BucketName, 'none' | 'store'> = {
  NULL: 'none',
  IN_AIR: 'store',
  LOST_IN_AIR: 'store',
  AVAILABLE: 'store',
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
  /** ORDER | PURCHASE | ADJUSTMENT | TRANSFER (policy §2.2). */
  referenceType: ReferenceTypeName;
  referenceId: string;
  referenceNumber?: string | null;
  /**
   * The typed document-line foreign key(s) that caused this movement. Every
   * purchase movement references its PurchaseLine; receipt-related movements
   * additionally reference the exact PurchaseReceiptLine (§2.2).
   */
  orderLineId?: string | null;
  purchaseLineId?: string | null;
  /** Optional trace to the exact receipt item for a purchase movement. */
  receiptLineId?: string | null;
  adjustmentLineId?: string | null;
  transferLineId?: string | null;
  reason?: string | null;
  /** Set when this movement reverses a previously posted movement. */
  reversesMovementId?: string | null;
  note?: string | null;
  metadata?: Record<string, unknown> | null;
  /** Groups one user or system action. Generated when the caller omits it. */
  operationId?: string | null;
  /** Retrying the same action must not duplicate its movements (policy §6). */
  idempotencyKey?: string | null;
};

/** The four document types that can initiate a movement (policy §2.2). */
export const REFERENCE_TYPES = ['ORDER', 'PURCHASE', 'ADJUSTMENT', 'TRANSFER'] as const;
export type ReferenceTypeName = (typeof REFERENCE_TYPES)[number];

export type MovementContext = {
  actorId?: string | null;
  actorName?: string | null;
  isSystem?: boolean;
  /** Label used in error messages, e.g. the order number. */
  referenceLabel?: string;
  /** The physical rack-out was completed earlier at Ready Parcel confirmation. */
  suppressRackPendingUpdate?: boolean;
};

export type AppliedMovement = {
  movementId: string;
  operationId: string;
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
  orderReserve: { source: 'AVAILABLE', destination: 'BOOKED' },
  orderRelease: { source: 'BOOKED', destination: 'AVAILABLE' },
  orderDispatch: { source: 'BOOKED', destination: 'OUTGOING_TRANSIT' },
  orderDeliver: { source: 'OUTGOING_TRANSIT', destination: 'COMPLETE' },
  returnRequested: { source: 'COMPLETE', destination: 'INCOMING_TRANSIT' },
  returnAccepted: { source: 'INCOMING_TRANSIT', destination: 'AVAILABLE' },
  returnDamaged: { source: 'INCOMING_TRANSIT', destination: 'DAMAGED' },
  returnLost: { source: 'INCOMING_TRANSIT', destination: 'LOST' },
  exchangeInitiated: { source: 'COMPLETE', destination: 'INCOMING_TRANSIT' },
  exchangeAccepted: { source: 'INCOMING_TRANSIT', destination: 'AVAILABLE' },
  purchaseOrdered: { source: 'NULL', destination: 'IN_AIR' },
  purchaseReceived: { source: 'IN_AIR', destination: 'AVAILABLE' },
  purchaseLostInAir: { source: 'IN_AIR', destination: 'LOST_IN_AIR' },
  stockIncrease: { source: 'NULL', destination: 'AVAILABLE' },
  stockDecrease: { source: 'AVAILABLE', destination: 'NULL' },
  markDamaged: { source: 'AVAILABLE', destination: 'DAMAGED' },
  recoverDamaged: { source: 'DAMAGED', destination: 'AVAILABLE' },
  transfer: { source: 'AVAILABLE', destination: 'AVAILABLE' },
  extraReceived: { source: 'NULL', destination: 'AVAILABLE' },
  extraReceivedCorrection: { source: 'AVAILABLE', destination: 'NULL' },
} as const satisfies Record<string, { source: BucketName; destination: BucketName }>;
