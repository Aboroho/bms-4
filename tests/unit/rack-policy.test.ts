import { describe, expect, it } from 'vitest';
import { planRackPick, rackPendingDeltas, stageRackTransferMove, type RackBoundaryMovement } from '@/features/inventory/domain/policies/rack.policy';

const movement = (input: Partial<RackBoundaryMovement> & Pick<RackBoundaryMovement, 'sourceBucket' | 'destinationBucket'>): RackBoundaryMovement => ({
  stockItemId: 'item-1',
  sourceBucket: input.sourceBucket,
  destinationBucket: input.destinationBucket,
  sourceStoreId: input.sourceStoreId ?? (input.sourceBucket === 'NULL' ? null : 'store-1'),
  destinationStoreId: input.destinationStoreId ?? (input.destinationBucket === 'NULL' ? null : 'store-1'),
  quantity: input.quantity ?? 1,
});

describe('rack pick policy', () => {
  it('takes from the lowest-quantity racks first and breaks ties by rack number', () => {
    expect(planRackPick(7, [
      { rackId: 'rack-1', rackNumber: 1, quantity: 10, version: 4 },
      { rackId: 'rack-5', rackNumber: 5, quantity: 3, version: 2 },
      { rackId: 'rack-2', rackNumber: 2, quantity: 3, version: 8 },
    ])).toEqual({
      requested: 7,
      planned: 7,
      shortfall: 0,
      rows: [
        { rackId: 'rack-2', rackNumber: 2, quantity: 3, version: 8, quantityToPick: 3 },
        { rackId: 'rack-5', rackNumber: 5, quantity: 3, version: 2, quantityToPick: 3 },
        { rackId: 'rack-1', rackNumber: 1, quantity: 10, version: 4, quantityToPick: 1 },
      ],
    });
  });

  it('ignores empty racks, stops at the requested amount, and reports uncovered stock', () => {
    expect(planRackPick(9, [
      { rackId: 'empty', rackNumber: 1, quantity: 0 },
      { rackId: 'rack-4', rackNumber: 4, quantity: 2 },
      { rackId: 'rack-8', rackNumber: 8, quantity: 3 },
    ])).toEqual({
      requested: 9,
      planned: 5,
      shortfall: 4,
      rows: [
        { rackId: 'rack-4', rackNumber: 4, quantity: 2, quantityToPick: 2 },
        { rackId: 'rack-8', rackNumber: 8, quantity: 3, quantityToPick: 3 },
      ],
    });
  });

  it('returns an empty plan for zero demand', () => {
    expect(planRackPick(0, [{ rackId: 'rack-1', rackNumber: 1, quantity: 4 }])).toEqual({
      requested: 0, planned: 0, shortfall: 0, rows: [],
    });
  });
});

describe('staged rack transfer math', () => {
  it('nets moves in both directions against the staged effective stock', () => {
    const movedToB = stageRackTransferMove(0, 'A_TO_B', 3, 5, 2);
    expect(movedToB).toEqual({ ok: true, netQuantity: 3 });
    const movedBack = stageRackTransferMove(movedToB.ok ? movedToB.netQuantity : 0, 'B_TO_A', 2, 5, 2);
    expect(movedBack).toEqual({ ok: true, netQuantity: 1 });
    const reversed = stageRackTransferMove(movedBack.ok ? movedBack.netQuantity : 0, 'B_TO_A', 3, 5, 2);
    expect(reversed).toEqual({ ok: true, netQuantity: -2 });
  });

  it('rejects an amount greater than the effective source-side stock', () => {
    expect(stageRackTransferMove(2, 'A_TO_B', 4, 5, 1)).toEqual({
      ok: false,
      netQuantity: 2,
      error: 'Only 3 unit(s) are available on the source side.',
    });
  });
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
