import type { BucketName } from '@/features/inventory/domain/types';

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

export type RackPickCandidate = {
  rackId: string;
  rackNumber: number;
  quantity: number;
  version?: number;
};

export type RackPickRow = RackPickCandidate & { quantityToPick: number };

export type RackPickPlan = {
  requested: number;
  planned: number;
  shortfall: number;
  rows: RackPickRow[];
};

/**
 * The one deterministic rack-pick policy reused by the rack planner and Ready Parcel.
 * Sort by the smallest positive rack quantity, then rack number; consume
 * that fixed order until the request is covered or physical rack stock runs out.
 */
export function stageRackTransferMove(
  currentNet: number,
  direction: 'A_TO_B' | 'B_TO_A',
  quantity: number,
  rackAQuantity: number,
  rackBQuantity: number,
): { ok: true; netQuantity: number } | { ok: false; netQuantity: number; error: string } {
  if (![currentNet, quantity, rackAQuantity, rackBQuantity].every(Number.isSafeInteger) || quantity < 1 || rackAQuantity < 0 || rackBQuantity < 0) {
    return { ok: false, netQuantity: currentNet, error: 'Enter a positive whole quantity.' };
  }
  const available = direction === 'A_TO_B' ? rackAQuantity - currentNet : rackBQuantity + currentNet;
  if (quantity > available) {
    return { ok: false, netQuantity: currentNet, error: `Only ${Math.max(0, available)} unit(s) are available on the source side.` };
  }
  return { ok: true, netQuantity: direction === 'A_TO_B' ? currentNet + quantity : currentNet - quantity };
}

export function planRackPick(requested: number, candidates: RackPickCandidate[]): RackPickPlan {
  if (!Number.isSafeInteger(requested) || requested < 0) {
    throw new Error('The rack pick quantity must be a non-negative whole number.');
  }

  let remaining = requested;
  const rows: RackPickRow[] = [...candidates]
    .filter((candidate) => Number.isSafeInteger(candidate.quantity) && candidate.quantity > 0)
    .sort((left, right) => left.quantity - right.quantity || left.rackNumber - right.rackNumber || left.rackId.localeCompare(right.rackId))
    .flatMap((candidate) => {
      if (remaining === 0) return [];
      const quantityToPick = Math.min(candidate.quantity, remaining);
      remaining -= quantityToPick;
      return [{ ...candidate, quantityToPick }];
    });
  const planned = requested - remaining;
  return { requested, planned, shortfall: remaining, rows };
}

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
