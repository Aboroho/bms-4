import 'server-only';

import { randomUUID } from 'node:crypto';

import { prisma, type Tx } from '@/lib/db';
import { DomainError, ValidationError } from '@/lib/errors';
import { EMPTY_AVAILABILITY, type Availability } from '@/features/inventory/availability';
import {
  BUCKET_LABELS,
  BUCKET_SCOPE,
  MOVEMENT_PRESETS,
  isBalancingBucket,
  type AppliedMovement,
  type BucketName,
  type BucketRef,
  type MovementContext,
  type MovementInput,
} from '@/features/inventory/types';

/**
 * Single write path for stock (policy §5.2–§5.3).
 *
 * Every operation that changes a quantity — order reservation, dispatch,
 * delivery, return, exchange, purchase, transfer, adjustment — goes through
 * `applyMovements`, which
 *
 *  1. validates the bucket pair and normalises the store scope,
 *  2. inserts balance rows for every touched key and locks them with
 *     `SELECT … FOR UPDATE` in a deterministic order (deadlock-free),
 *  3. refuses a source bucket that does not hold enough quantity,
 *  4. updates both balances and appends the immutable ledger row in the same
 *     transaction the caller opened.
 *
 * Balances are only ever written together with a movement row, so the ledger can
 * always be replayed to reproduce every current balance and `reconcileInventory`
 * can prove it.
 */

function balanceKey(ref: BucketRef): string {
  return `${ref.stockItemId}:${ref.bucket}:${ref.storeId ?? ''}`;
}

/** A store-specific bucket needs a store; a business-wide bucket must not have one. */
function normalizeRef(ref: BucketRef, side: 'source' | 'destination'): BucketRef {
  const scope = BUCKET_SCOPE[ref.bucket];
  if (!scope) throw new ValidationError(`Unknown inventory bucket ${String(ref.bucket)}.`);
  if (scope === 'store') {
    if (!ref.storeId) {
      throw new DomainError(`The ${side} bucket ${BUCKET_LABELS[ref.bucket]} must belong to a store.`, 'BUCKET_STORE_REQUIRED');
    }
    return { stockItemId: ref.stockItemId, bucket: ref.bucket, storeId: ref.storeId };
  }
  if (ref.storeId) {
    throw new DomainError(`The ${side} bucket ${BUCKET_LABELS[ref.bucket]} is business-wide and cannot belong to a store.`, 'BUCKET_STORE_FORBIDDEN');
  }
  return { stockItemId: ref.stockItemId, bucket: ref.bucket, storeId: null };
}

/**
 * Locks (creating when missing) the balance rows for the given keys.
 *
 * Rows are identified by the natural key — (stock item, bucket, store) — and
 * never by `id`. `id` is a Prisma cuid, so a row written by any other path (the
 * seed, a migration backfill, a fixture) exists with an id this module did not
 * choose; looking it up by a synthesised id would silently miss the row and
 * report a lock failure while the balance sat there unsued. Lookup by the
 * unique index finds the row whoever created it.
 *
 * `INSERT IGNORE` keeps this race-free without a read-then-write gap: a
 * concurrent transaction inserting the same key is ignored, and the following
 * `SELECT … FOR UPDATE` blocks on it until that transaction commits.
 */
async function lockBalances(
  tx: Tx,
  keys: Array<{ stockItemId: string; bucket: BucketName; storeId: string | null }>,
): Promise<Map<string, { id: string; quantity: number }>> {
  const unique = new Map<string, { stockItemId: string; bucket: BucketName; storeId: string | null }>();
  for (const key of keys) unique.set(balanceKey(key), key);
  const ordered = [...unique.entries()].sort(([a], [b]) => a.localeCompare(b));

  for (const [, ref] of ordered) {
    await tx.$executeRaw`
      INSERT IGNORE INTO InventoryBalance (id, stockItemId, storeId, bucket, quantity, version, updatedAt)
      VALUES (${randomUUID().replace(/-/g, '')}, ${ref.stockItemId}, ${ref.storeId}, ${String(ref.bucket)}, 0, 0, NOW(3))
    `;
  }

  const result = new Map<string, { id: string; quantity: number }>();
  for (const [key, ref] of ordered) {
    // `storeId` must be matched with `= NULL`-safe SQL: the business-wide buckets
    // carry no store, and `WHERE storeId = NULL` matches nothing in MySQL.
    const rows = ref.storeId
      ? await tx.$queryRaw<Array<{ id: string; quantity: number }>>`
          SELECT id, quantity FROM InventoryBalance
          WHERE stockItemId = ${ref.stockItemId} AND bucket = ${String(ref.bucket)} AND storeId = ${ref.storeId}
          FOR UPDATE
        `
      : await tx.$queryRaw<Array<{ id: string; quantity: number }>>`
          SELECT id, quantity FROM InventoryBalance
          WHERE stockItemId = ${ref.stockItemId} AND bucket = ${String(ref.bucket)} AND storeId IS NULL
          FOR UPDATE
        `;
    if (!rows[0]) throw new DomainError('An inventory balance row could not be locked. Please retry.', 'BALANCE_LOCK');
    result.set(key, rows[0]);
  }
  return result;
}

async function writeBalance(tx: Tx, id: string, quantity: number): Promise<void> {
  await tx.inventoryBalance.update({
    where: { id },
    data: { quantity, version: { increment: 1 } },
  });
}

/**
 * Applies a set of movements atomically inside the caller's transaction.
 * Rejects any movement whose source bucket does not hold the quantity.
 */
export async function applyMovements(
  tx: Tx,
  movements: MovementInput[],
  context: MovementContext = {},
): Promise<AppliedMovement[]> {
  if (movements.length === 0) return [];

  const normalized = movements.map((movement) => {
    if (!Number.isInteger(movement.quantity) || movement.quantity <= 0) {
      throw new ValidationError('Inventory movement quantities must be whole positive numbers.');
    }
    if (movement.sourceBucket === movement.destinationBucket) {
      throw new ValidationError('A movement needs two different buckets.');
    }
    if (!movement.referenceType || !movement.referenceId) {
      throw new DomainError('Every inventory movement must reference the document that produced it.', 'MOVEMENT_REFERENCE_REQUIRED');
    }
    const source = normalizeRef(
      { stockItemId: movement.stockItemId, bucket: movement.sourceBucket, storeId: movement.sourceStoreId ?? null },
      'source',
    );
    const destination = normalizeRef(
      { stockItemId: movement.stockItemId, bucket: movement.destinationBucket, storeId: movement.destinationStoreId ?? null },
      'destination',
    );
    return { movement, source, destination };
  });

  // Debit every source before crediting any destination so a reversal of the
  // same bucket pair in one batch nets out correctly.
  const balances = await lockBalances(
    tx,
    normalized.flatMap((entry) => [
      { stockItemId: entry.source.stockItemId, bucket: entry.source.bucket, storeId: entry.source.storeId ?? null },
      { stockItemId: entry.destination.stockItemId, bucket: entry.destination.bucket, storeId: entry.destination.storeId ?? null },
    ]),
  );

  const running = new Map<string, number>();
  const current = (ref: BucketRef) => {
    const key = balanceKey(ref);
    const cached = running.get(key);
    if (cached !== undefined) return cached;
    const row = balances.get(key);
    if (!row) throw new DomainError('An inventory balance row could not be locked. Please retry.', 'BALANCE_LOCK');
    running.set(key, row.quantity);
    return row.quantity;
  };

  for (const { movement, source } of normalized) {
    const next = current(source) - movement.quantity;
    // Null is the balancing bucket: it absorbs whatever the business declares
    // into or removes from stock, so it is allowed to go negative. Every other
    // bucket holds real units and must not be overdrawn.
    if (next < 0 && !isBalancingBucket(source.bucket)) {
      throw new DomainError(
        `Not enough stock in ${BUCKET_LABELS[source.bucket]}${source.storeId ? '' : ' (business-wide)'} for this item${context.referenceLabel ? ` on ${context.referenceLabel}` : ''}. Available: ${Math.max(0, current(source))}, required: ${movement.quantity}.`,
        'INSUFFICIENT_STOCK',
      );
    }
    running.set(balanceKey(source), next);
  }
  for (const { movement, destination } of normalized) {
    running.set(balanceKey(destination), current(destination) + movement.quantity);
  }

  for (const [key, quantity] of running) {
    const row = balances.get(key);
    if (!row || row.quantity === quantity) continue;
    await writeBalance(tx, row.id, quantity);
  }

  const applied: AppliedMovement[] = [];
  for (const { movement, source, destination } of normalized) {
    const sourceAfter = current(source);
    const destinationAfter = current(destination);
    const created = await tx.inventoryMovement.create({
      data: {
        stockItemId: movement.stockItemId,
        sourceBucket: movement.sourceBucket,
        destinationBucket: movement.destinationBucket,
        sourceStoreId: source.storeId ?? null,
        destinationStoreId: destination.storeId ?? null,
        quantity: movement.quantity,
        movementType: movement.type,
        referenceType: movement.referenceType.slice(0, 40),
        referenceId: movement.referenceId.slice(0, 60),
        referenceNumber: movement.referenceNumber ?? null,
        referenceLineId: movement.referenceLineId ?? null,
        reason: movement.reason ?? null,
        reversesMovementId: movement.reversesMovementId ?? null,
        actorId: context.actorId ?? null,
        actorName: context.actorName ?? null,
        isSystem: context.isSystem ?? !context.actorId,
        sourceAfter,
        destinationAfter,
        metadata: (movement.metadata ?? undefined) as never,
      },
      select: { id: true },
    });
    applied.push({
      movementId: created.id,
      stockItemId: movement.stockItemId,
      sourceBucket: movement.sourceBucket,
      destinationBucket: movement.destinationBucket,
      sourceStoreId: source.storeId ?? null,
      destinationStoreId: destination.storeId ?? null,
      quantity: movement.quantity,
      sourceAfter,
      destinationAfter,
    });
  }
  return applied;
}

/**
 * Posts the compensating movements for a set of already-applied movements.
 * Used by every reversal path (transfer, adjustment, exchange cancellation).
 */
export async function reverseMovements(
  tx: Tx,
  movements: Array<{
    id: string;
    stockItemId: string;
    sourceBucket: BucketName;
    destinationBucket: BucketName;
    sourceStoreId: string | null;
    destinationStoreId: string | null;
    quantity: number;
  }>,
  input: {
    reason: string;
    referenceType: string;
    referenceId: string;
    referenceNumber?: string | null;
    type?: MovementInput['type'];
  },
  context: MovementContext = {},
): Promise<AppliedMovement[]> {
  return applyMovements(
    tx,
    movements.map((movement) => ({
      stockItemId: movement.stockItemId,
      sourceBucket: movement.destinationBucket,
      destinationBucket: movement.sourceBucket,
      sourceStoreId: movement.destinationStoreId,
      destinationStoreId: movement.sourceStoreId,
      quantity: movement.quantity,
      type: input.type ?? 'REVERSAL',
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      referenceNumber: input.referenceNumber ?? null,
      reason: input.reason,
      reversesMovementId: movement.id,
    })),
    context,
  );
}

/** One bucket's current quantity for a variant (0 when no row exists). */
export async function bucketQuantity(ref: BucketRef): Promise<number> {
  const normalized = normalizeRef(ref, 'source');
  const row = await prisma.inventoryBalance.findFirst({
    where: { stockItemId: normalized.stockItemId, bucket: normalized.bucket, storeId: normalized.storeId ?? null },
    select: { quantity: true },
  });
  return row?.quantity ?? 0;
}

export type StockSnapshot = {
  onHand: number;
  booked: number;
  available: number;
  damaged: number;
  incomingTransit: number;
  outgoingTransit: number;
  complete: number;
  lost: number;
  inAir: number;
  lostInAir: number;
  nullBalance: number;
};

export type { Availability };

/** Reads the store buckets for a set of variants in one store, in one query. */
export async function getAvailability(storeId: string, stockItemIds: string[]): Promise<Map<string, Availability>> {
  const result = new Map<string, Availability>();
  if (stockItemIds.length === 0) return result;
  const rows = await prisma.inventoryBalance.findMany({
    where: {
      stockItemId: { in: stockItemIds },
      storeId,
      bucket: { in: ['ON_HAND', 'BOOKED', 'DAMAGED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'COMPLETE', 'LOST'] },
    },
    select: { stockItemId: true, bucket: true, quantity: true },
  });
  for (const id of stockItemIds) result.set(id, { ...EMPTY_AVAILABILITY });
  for (const row of rows) {
    const entry = result.get(row.stockItemId)!;
    if (row.bucket === 'ON_HAND') entry.onHand = row.quantity;
    if (row.bucket === 'BOOKED') entry.booked = row.quantity;
    if (row.bucket === 'DAMAGED') entry.damaged = row.quantity;
    if (row.bucket === 'INCOMING_TRANSIT') entry.incomingTransit = row.quantity;
    if (row.bucket === 'OUTGOING_TRANSIT') entry.outgoingTransit = row.quantity;
    if (row.bucket === 'COMPLETE') entry.complete = row.quantity;
    if (row.bucket === 'LOST') entry.lost = row.quantity;
  }
  for (const entry of result.values()) entry.available = entry.onHand - entry.booked;
  return result;
}

/** Business-wide buckets for a set of variants (Null, In air, Lost in air). */
export async function getBusinessAvailability(stockItemIds: string[]): Promise<Map<string, { nullBalance: number; inAir: number; lostInAir: number }>> {
  const result = new Map<string, { nullBalance: number; inAir: number; lostInAir: number }>();
  if (stockItemIds.length === 0) return result;
  for (const id of stockItemIds) result.set(id, { nullBalance: 0, inAir: 0, lostInAir: 0 });
  const rows = await prisma.inventoryBalance.findMany({
    where: { stockItemId: { in: stockItemIds }, storeId: null, bucket: { in: ['NULL', 'IN_AIR', 'LOST_IN_AIR'] } },
    select: { stockItemId: true, bucket: true, quantity: true },
  });
  for (const row of rows) {
    const entry = result.get(row.stockItemId)!;
    if (row.bucket === 'NULL') entry.nullBalance = row.quantity;
    if (row.bucket === 'IN_AIR') entry.inAir = row.quantity;
    if (row.bucket === 'LOST_IN_AIR') entry.lostInAir = row.quantity;
  }
  return result;
}

export { MOVEMENT_PRESETS, BUCKET_LABELS, BUCKET_SCOPE };
