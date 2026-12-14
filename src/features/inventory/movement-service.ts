import 'server-only';

import type { InventoryBucket } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { DomainError, ValidationError } from '@/lib/errors';
import { isBusinessWide, isStoreBucket, type Bucket } from '@/features/inventory/buckets';

/**
 * Inventory movement service — the only write path to inventory.
 *
 * Every stock change in the system (purchase receipt, purchase completion,
 * transfer, adjustment, reservation, dispatch, delivery, return, exchange) is a
 * list of `MovementInput`s handed to `postMovements`, which:
 *
 *   1. validates the bucket pair (business-wide buckets never carry a store),
 *   2. locks every affected balance row in a deterministic order (deadlock
 *      free) inside the caller's transaction,
 *   3. checks the source balance for every movement — a source bucket can never
 *      go negative,
 *   4. writes the immutable ledger row first, then the balance projection,
 *   5. returns the created movement ids so documents can link to them.
 *
 * Movement rows are append-only: there is deliberately no update or delete
 * function. A correction is a reversal movement with `reversalOfId` set.
 */

export type MovementReferenceType =
  | 'PURCHASE'
  | 'PURCHASE_RECEIPT'
  | 'TRANSFER'
  | 'ADJUSTMENT'
  | 'ORDER'
  | 'ORDER_LINE'
  | 'EXCHANGE';

export type MovementActor = {
  id: string | null;
  name: string;
  isSystem: boolean;
};

export type MovementInput = {
  variantId: string;
  from: { bucket: Bucket; storeId?: string | null };
  to: { bucket: Bucket; storeId?: string | null };
  quantity: number;
  referenceType: MovementReferenceType;
  referenceId: string;
  referenceNumber?: string | null;
  referenceLineId?: string | null;
  reason: string;
  reversalOfId?: string | null;
  operationKey?: string | null;
  metadata?: Record<string, unknown> | null;
};

export type PostedMovement = {
  id: string;
  variantId: string;
  from: { bucket: Bucket; storeId: string | null };
  to: { bucket: Bucket; storeId: string | null };
  quantity: number;
  referenceType: MovementReferenceType;
  referenceId: string;
};

function bucketKey(bucket: Bucket, storeId: string | null | undefined): string {
  return `${bucket}:${storeId ?? 'ALL'}`;
}

/** Ensures a balance row exists and locks it. Throws if a row cannot be created. */
/**
 * Ensures a balance row exists, then locks it exclusively.
 *
 * `INSERT ... ON DUPLICATE KEY UPDATE` is deliberate: unlike `INSERT IGNORE`
 * (which leaves a shared lock on the unique index for the rest of the
 * transaction, so two writers deadlock on the upgrade to exclusive), the
 * no-op update takes the exclusive lock immediately. That makes the following
 * `SELECT ... FOR UPDATE` a plain re-lock and keeps concurrent writers on the
 * same fresh balance serialised instead of deadlocked.
 */
async function lockBalance(
  tx: Tx,
  variantId: string,
  bucket: Bucket,
  storeId: string | null,
): Promise<{ id: string; quantity: number }> {
  if (isBusinessWide(bucket)) {
    await tx.$executeRaw`
      INSERT INTO BusinessBalance (id, variantId, bucket, quantity, updatedAt)
      VALUES (${`${variantId}:${bucket}`}, ${variantId}, ${bucket}, 0, NOW(3))
      ON DUPLICATE KEY UPDATE quantity = quantity
    `;
    const rows = await tx.$queryRaw<Array<{ id: string; quantity: number }>>`
      SELECT id, quantity FROM BusinessBalance
      WHERE variantId = ${variantId} AND bucket = ${String(bucket)}
      FOR UPDATE
    `;
    if (!rows[0]) throw new DomainError('Inventory balance could not be locked. Please retry.', 'BALANCE_LOCK');
    return rows[0];
  }

  if (!storeId) {
    throw new ValidationError(`Bucket ${bucket} requires a store.`);
  }
  await tx.$executeRaw`
    INSERT INTO StoreBalance (id, variantId, storeId, bucket, quantity, updatedAt)
    VALUES (${`${variantId}:${storeId}:${bucket}`}, ${variantId}, ${storeId}, ${bucket}, 0, NOW(3))
    ON DUPLICATE KEY UPDATE quantity = quantity
  `;
  const rows = await tx.$queryRaw<Array<{ id: string; quantity: number }>>`
    SELECT id, quantity FROM StoreBalance
    WHERE variantId = ${variantId} AND storeId = ${storeId} AND bucket = ${String(bucket)}
    FOR UPDATE
  `;
  if (!rows[0]) throw new DomainError('Inventory balance could not be locked. Please retry.', 'BALANCE_LOCK');
  return rows[0];
}

/**
 * Buckets that may legitimately go negative.
 *
 * NULL is the imaginary vendor/balancing bucket: ordering stock from a vendor
 * (NULL -> IN_AIR) and entering stock without a purchase (NULL -> ON_HAND) both
 * leave NULL negative by design. Its magnitude is the balancing figure that
 * makes every real bucket reconcile from zero. No physical bucket may go
 * negative.
 */
function mayGoNegative(bucket: Bucket): boolean {
  return bucket === 'NULL';
}

async function applyDelta(
  tx: Tx,
  variantId: string,
  bucket: Bucket,
  storeId: string | null,
  delta: number,
): Promise<void> {
  const balance = await lockBalance(tx, variantId, bucket, storeId);
  const next = balance.quantity + delta;
  if (next < 0 && !mayGoNegative(bucket)) {
    const label = storeId ? `${bucket} in this store` : bucket;
    throw new DomainError(
      `Not enough inventory in ${label} to complete this operation (available ${balance.quantity}, required ${Math.abs(delta)}).`,
      'INSUFFICIENT_STOCK',
    );
  }
  if (isBusinessWide(bucket)) {
    await tx.businessBalance.update({ where: { id: balance.id }, data: { quantity: next } });
  } else {
    await tx.storeBalance.update({ where: { id: balance.id }, data: { quantity: next } });
  }
}

/** Validates one movement's scope rules. Exported for tests. */
export function validateMovementShape(movement: MovementInput): void {
  if (!Number.isInteger(movement.quantity) || movement.quantity <= 0) {
    throw new ValidationError('Movement quantities must be whole positive numbers.');
  }
  for (const side of [movement.from, movement.to]) {
    if (isBusinessWide(side.bucket) && side.storeId) {
      throw new ValidationError(`Bucket ${side.bucket} is business-wide and cannot belong to a store.`);
    }
    if (isStoreBucket(side.bucket) && !side.storeId) {
      throw new ValidationError(`Bucket ${side.bucket} requires a store.`);
    }
  }
  if (movement.from.bucket === movement.to.bucket && (movement.from.storeId ?? null) === (movement.to.storeId ?? null)) {
    throw new ValidationError('A movement must change the bucket or the store.');
  }
}

/**
 * Posts a batch of movements inside the caller's transaction. All rows succeed
 * or the whole transaction rolls back, so balances and the ledger can never
 * disagree.
 */
export async function postMovements(
  tx: Tx,
  movements: MovementInput[],
  actor: MovementActor,
): Promise<PostedMovement[]> {
  if (movements.length === 0) return [];
  for (const movement of movements) validateMovementShape(movement);

  // Lock every balance the batch touches, in a stable order, before writing
  // anything. Sorting by (bucket, store, variant) makes concurrent batches that
  // overlap partially take rows in the same order and therefore wait instead of
  // deadlocking.
  const keys = new Map<string, { variantId: string; bucket: Bucket; storeId: string | null }>();
  for (const movement of movements) {
    for (const side of [movement.from, movement.to]) {
      const storeId = isBusinessWide(side.bucket) ? null : (side.storeId ?? null);
      keys.set(`${movement.variantId}|${bucketKey(side.bucket, storeId)}`, {
        variantId: movement.variantId,
        bucket: side.bucket,
        storeId,
      });
    }
  }
  const ordered = [...keys.values()].sort((a, b) => {
    const bucketOrder = String(a.bucket).localeCompare(String(b.bucket));
    if (bucketOrder !== 0) return bucketOrder;
    const storeOrder = (a.storeId ?? '').localeCompare(b.storeId ?? '');
    if (storeOrder !== 0) return storeOrder;
    return a.variantId.localeCompare(b.variantId);
  });
  for (const key of ordered) await lockBalance(tx, key.variantId, key.bucket, key.storeId);

  const posted: PostedMovement[] = [];
  for (const movement of movements) {
    const fromStoreId = isBusinessWide(movement.from.bucket) ? null : (movement.from.storeId ?? null);
    const toStoreId = isBusinessWide(movement.to.bucket) ? null : (movement.to.storeId ?? null);

    // Source first: a movement can only take what the source bucket holds.
    await applyDelta(tx, movement.variantId, movement.from.bucket, fromStoreId, -movement.quantity);
    await applyDelta(tx, movement.variantId, movement.to.bucket, toStoreId, movement.quantity);

    const row = await tx.inventoryMovement.create({
      data: {
        variantId: movement.variantId,
        toVariantId: movement.variantId,
        fromBucket: movement.from.bucket as InventoryBucket,
        toBucket: movement.to.bucket as InventoryBucket,
        fromStoreId,
        toStoreId,
        quantity: movement.quantity,
        referenceType: movement.referenceType,
        referenceId: movement.referenceId,
        referenceNumber: movement.referenceNumber ?? null,
        referenceLineId: movement.referenceLineId ?? null,
        reason: movement.reason,
        reversalOfId: movement.reversalOfId ?? null,
        actorId: actor.id,
        actorName: actor.name,
        isSystem: actor.isSystem,
        operationKey: movement.operationKey ?? null,
        metadata: (movement.metadata ?? undefined) as never,
      },
      select: { id: true },
    });
    posted.push({
      id: row.id,
      variantId: movement.variantId,
      from: { bucket: movement.from.bucket, storeId: fromStoreId },
      to: { bucket: movement.to.bucket, storeId: toStoreId },
      quantity: movement.quantity,
      referenceType: movement.referenceType,
      referenceId: movement.referenceId,
    });
  }
  return posted;
}

/**
 * Locks a set of (variant, store, bucket) balance rows in a stable order and
 * returns their current quantities. Missing rows count as zero. Used by
 * operations that must decide something (e.g. "reserve or pre-order?") from a
 * consistent snapshot before posting any movement.
 */
export async function lockBalancesFor(
  tx: Tx,
  variantIds: string[],
  storeId: string,
  buckets: Bucket[],
): Promise<Map<string, number>> {
  const keys = [...new Set(variantIds)].sort();
  const result = new Map<string, number>();
  for (const variantId of keys) {
    for (const bucket of buckets) {
      await lockBalance(tx, variantId, bucket, storeId);
      const rows = await tx.$queryRaw<Array<{ quantity: number }>>`
        SELECT quantity FROM StoreBalance
        WHERE variantId = ${variantId} AND storeId = ${storeId} AND bucket = ${String(bucket)}
      `;
      result.set(`${variantId}|${bucket}`, rows[0]?.quantity ?? 0);
    }
  }
  return result;
}

/** Builds the compensating movements for a set of previously posted movements. */
export async function reverseMovements(
  tx: Tx,
  movementIds: string[],
  actor: MovementActor,
  reason: string,
): Promise<PostedMovement[]> {
  if (movementIds.length === 0) return [];
  const originals = await tx.inventoryMovement.findMany({
    where: { id: { in: movementIds } },
    orderBy: { createdAt: 'asc' },
  });
  if (originals.length !== movementIds.length) {
    throw new DomainError('One or more movements to reverse could not be found.', 'NOT_FOUND');
  }
  const already = await tx.inventoryMovement.findMany({
    where: { reversalOfId: { in: movementIds } },
    select: { reversalOfId: true },
  });
  if (already.length > 0) {
    throw new DomainError('These movements were already reversed.', 'ALREADY_REVERSED');
  }
  const reversals: MovementInput[] = originals
    .filter((original) => original.variantId === original.toVariantId)
    .map((original) => ({
      variantId: original.variantId,
      from: { bucket: original.toBucket as Bucket, storeId: original.toStoreId },
      to: { bucket: original.fromBucket as Bucket, storeId: original.fromStoreId },
      quantity: original.quantity,
      referenceType: original.referenceType,
      referenceId: original.referenceId,
      referenceNumber: original.referenceNumber,
      referenceLineId: original.referenceLineId,
      reason,
      reversalOfId: original.id,
    }));
  return postMovements(tx, reversals, actor);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export type VariantBalances = {
  variantId: string;
  business: Record<'NULL' | 'IN_AIR' | 'LOST_IN_AIR', number>;
  stores: Record<string, Record<'ON_HAND' | 'BOOKED' | 'INCOMING_TRANSIT' | 'OUTGOING_TRANSIT' | 'DAMAGED' | 'COMPLETE' | 'LOST', number>>;
  /** Sellable quantity in a store: on-hand not held by an order. */
  available?: Record<string, number>;
};

const EMPTY_STORE_BUCKETS = {
  ON_HAND: 0,
  BOOKED: 0,
  INCOMING_TRANSIT: 0,
  OUTGOING_TRANSIT: 0,
  DAMAGED: 0,
  COMPLETE: 0,
  LOST: 0,
} as const;

const EMPTY_BUSINESS_BUCKETS = { NULL: 0, IN_AIR: 0, LOST_IN_AIR: 0 } as const;

export async function balancesForVariants(
  variantIds: string[],
  storeIds?: string[],
): Promise<Map<string, VariantBalances>> {
  const result = new Map<string, VariantBalances>();
  if (variantIds.length === 0) return result;
  const [businessRows, storeRows] = await Promise.all([
    prisma.businessBalance.findMany({ where: { variantId: { in: variantIds } } }),
    prisma.storeBalance.findMany({
      where: { variantId: { in: variantIds }, ...(storeIds && storeIds.length ? { storeId: { in: storeIds } } : {}) },
    }),
  ]);
  for (const variantId of variantIds) {
    const business = { ...EMPTY_BUSINESS_BUCKETS } as VariantBalances['business'];
    const stores: VariantBalances['stores'] = {};
    const available: Record<string, number> = {};
    for (const row of businessRows) {
      if (row.variantId !== variantId) continue;
      business[row.bucket as keyof typeof EMPTY_BUSINESS_BUCKETS] = row.quantity;
    }
    for (const row of storeRows) {
      if (row.variantId !== variantId) continue;
      stores[row.storeId] ??= { ...EMPTY_STORE_BUCKETS };
      stores[row.storeId][row.bucket as keyof typeof EMPTY_STORE_BUCKETS] = row.quantity;
    }
    for (const [storeId, buckets] of Object.entries(stores)) {
      available[storeId] = buckets.ON_HAND - buckets.BOOKED;
    }
    result.set(variantId, { variantId, business, stores, available });
  }
  return result;
}

/** Available-to-sell quantity (on-hand minus booked) for one store. */
export async function availableInStore(storeId: string, variantIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (variantIds.length === 0) return map;
  const rows = await prisma.storeBalance.findMany({
    where: { variantId: { in: variantIds }, storeId, bucket: { in: ['ON_HAND', 'BOOKED'] } },
    select: { variantId: true, bucket: true, quantity: true },
  });
  for (const variantId of variantIds) map.set(variantId, 0);
  for (const row of rows) {
    const current = map.get(row.variantId) ?? 0;
    map.set(row.variantId, row.bucket === 'ON_HAND' ? current + row.quantity : current - row.quantity);
  }
  return map;
}
