import type { BucketName } from '@/features/inventory/types';

export type RackBoundaryMovement = {
  stockItemId: string;
  sourceBucket: BucketName;
  destinationBucket: BucketName;
  sourceStoreId: string | null;
  destinationStoreId: string | null;
  quantity: number;
};

export type RackPendingDelta = {
  storeId: string;
  stockItemId: string;
  pendingIn: number;
  pendingOut: number;
};

const ON_HAND_BUCKETS = new Set<BucketName>(['AVAILABLE', 'BOOKED']);

/**
 * Derive pending physical rack tasks from inventory movement shapes.
 * Available ↔ Booked inside one store stays On hand, while an On hand transfer
 * between stores queues a pull-out and a put-away at its two endpoints.
 */
export function rackPendingDeltas(movements: RackBoundaryMovement[]): RackPendingDelta[] {
  const deltas = new Map<string, RackPendingDelta>();
  const add = (storeId: string | null, stockItemId: string, direction: 'in' | 'out', quantity: number) => {
    if (!storeId) throw new Error('On-hand rack work must belong to a store.');
    const key = `${storeId}:${stockItemId}`;
    const current = deltas.get(key) ?? { storeId, stockItemId, pendingIn: 0, pendingOut: 0 };
    if (direction === 'in') current.pendingIn += quantity;
    else current.pendingOut += quantity;
    deltas.set(key, current);
  };

  for (const movement of movements) {
    const sourceOnHand = ON_HAND_BUCKETS.has(movement.sourceBucket);
    const destinationOnHand = ON_HAND_BUCKETS.has(movement.destinationBucket);
    const sameStore = movement.sourceStoreId === movement.destinationStoreId;

    if (sourceOnHand && (!destinationOnHand || !sameStore)) {
      add(movement.sourceStoreId, movement.stockItemId, 'out', movement.quantity);
    }
    if (destinationOnHand && (!sourceOnHand || !sameStore)) {
      add(movement.destinationStoreId, movement.stockItemId, 'in', movement.quantity);
    }
  }

  return [...deltas.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, delta]) => delta);
}
