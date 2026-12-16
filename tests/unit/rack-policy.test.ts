import { describe, expect, it } from 'vitest';
import { rackPendingDeltas, type RackBoundaryMovement } from '@/features/inventory/rack-policy';

const movement = (input: Partial<RackBoundaryMovement> & Pick<RackBoundaryMovement, 'sourceBucket' | 'destinationBucket'>): RackBoundaryMovement => ({
  stockItemId: 'item-1',
  sourceBucket: input.sourceBucket,
  destinationBucket: input.destinationBucket,
  sourceStoreId: input.sourceStoreId ?? (input.sourceBucket === 'NULL' ? null : 'store-1'),
  destinationStoreId: input.destinationStoreId ?? (input.destinationBucket === 'NULL' ? null : 'store-1'),
  quantity: input.quantity ?? 1,
});

describe('pending rack triggers', () => {
  it('queues put-away when stock enters either Available or Booked', () => {
    expect(rackPendingDeltas([
      movement({ sourceBucket: 'NULL', destinationBucket: 'AVAILABLE', quantity: 4 }),
      movement({ sourceBucket: 'DAMAGED', destinationBucket: 'BOOKED', quantity: 2 }),
    ])).toEqual([{ storeId: 'store-1', stockItemId: 'item-1', pendingIn: 6, pendingOut: 0 }]);
  });

  it('queues pull-out when stock leaves On hand for another bucket', () => {
    expect(rackPendingDeltas([
      movement({ sourceBucket: 'AVAILABLE', destinationBucket: 'DAMAGED', quantity: 3 }),
      movement({ sourceBucket: 'BOOKED', destinationBucket: 'OUTGOING_TRANSIT', quantity: 2 }),
    ])).toEqual([{ storeId: 'store-1', stockItemId: 'item-1', pendingIn: 0, pendingOut: 5 }]);
  });

  it('does not create tasks for Available ↔ Booked or movements outside On hand', () => {
    expect(rackPendingDeltas([
      movement({ sourceBucket: 'AVAILABLE', destinationBucket: 'BOOKED', quantity: 3 }),
      movement({ sourceBucket: 'BOOKED', destinationBucket: 'AVAILABLE', quantity: 2 }),
      movement({ sourceBucket: 'IN_AIR', destinationBucket: 'LOST_IN_AIR', quantity: 1 }),
      movement({ sourceBucket: 'DAMAGED', destinationBucket: 'LOST', quantity: 1 }),
    ])).toEqual([]);
  });

  it('queues rack-out and rack-in for a cross-store Available transfer', () => {
    expect(rackPendingDeltas([
      movement({
        sourceBucket: 'AVAILABLE',
        destinationBucket: 'AVAILABLE',
        sourceStoreId: 'store-a',
        destinationStoreId: 'store-b',
        quantity: 5,
      }),
    ])).toEqual([
      { storeId: 'store-a', stockItemId: 'item-1', pendingIn: 0, pendingOut: 5 },
      { storeId: 'store-b', stockItemId: 'item-1', pendingIn: 5, pendingOut: 0 },
    ]);
  });
});
