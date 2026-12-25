import 'server-only';

import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { DomainError, ValidationError } from '@/lib/errors';
import { EMPTY_AVAILABILITY, type Availability } from '@/features/inventory/domain/availability';
import {
  BUCKET_LABELS,
  BUCKET_SCOPE,
  MOVEMENT_PRESETS,
  REFERENCE_TYPES,
  isBalancingBucket,
  type AppliedMovement,
  type BucketName,
  type BucketRef,
  type MovementContext,
  type MovementInput,
} from '@/features/inventory/domain/types';
import { rackPendingDeltas } from '@/features/inventory/domain/policies/rack.policy';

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
  // Null has no balance and therefore no store; every counted bucket is per store.
  if (scope === 'none') {
    return { stockItemId: ref.stockItemId, bucket: ref.bucket, storeId: null };
  }
  if (!ref.storeId) {
    throw new DomainError(`The ${side} bucket ${BUCKET_LABELS[ref.bucket]} must belong to a store.`, 'BUCKET_STORE_REQUIRED');
  }
  return { stockItemId: ref.stockItemId, bucket: ref.bucket, storeId: ref.storeId };
}

/** The line reference columns, one per document type (policy §2.2). */
function lineRefs(input: MovementInput): {
  orderLineId: string | null;
  purchaseLineId: string | null;
  receiptLineId: string | null;
  adjustmentLineId: string | null;
  transferLineId: string | null;
} {
  const refs = {
    orderLineId: input.orderLineId ?? null,
    purchaseLineId: input.purchaseLineId ?? null,
    receiptLineId: input.receiptLineId ?? null,
    adjustmentLineId: input.adjustmentLineId ?? null,
    transferLineId: input.transferLineId ?? null,
  };
  const filled = Object.entries(refs).filter(([, id]) => Boolean(id));
  const otherPurchaseReferences = [refs.orderLineId, refs.adjustmentLineId, refs.transferLineId].some(Boolean);
  const validPurchaseReference = input.referenceType === 'PURCHASE' &&
    !otherPurchaseReferences &&
    Boolean(refs.purchaseLineId || refs.receiptLineId) &&
    (!refs.receiptLineId || Boolean(refs.purchaseLineId));
  const expected = {
    ORDER: 'orderLineId',
    PURCHASE: null,
    ADJUSTMENT: 'adjustmentLineId',
    TRANSFER: 'transferLineId',
  }[input.referenceType];
  if (
    input.referenceType === 'PURCHASE'
      ? !validPurchaseReference || filled.length > 2
      : filled.length !== 1 || filled[0]?.[0] !== expected
  ) {
    throw new ValidationError(
      input.referenceType === 'PURCHASE'
        ? 'A purchase movement must reference its purchase line and may also reference the receipt line.'
        : `A ${input.referenceType.toLowerCase()} movement must reference exactly one matching document line.`,
    );
  }
  return refs;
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
 * `INSERT .. ON CONFLICT DO NOTHING` keeps this race-free without a
 * read-then-write gap: a concurrent transaction inserting the same key is
 * ignored, and the following `SELECT … FOR UPDATE` waits for that transaction.
 */
async function lockBalances(
  tx: Tx,
  keys: Array<{ stockItemId: string; bucket: BucketName; storeId: string | null }>,
): Promise<Map<string, { id: string; quantity: number }>> {
  const unique = new Map<string, { stockItemId: string; bucket: BucketName; storeId: string | null }>();
  for (const key of keys) unique.set(balanceKey(key), key);
  const ordered = [...unique.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (ordered.length === 0) return new Map();

  // One bulk insert for every missing key (race-free via the unique index,
  // exactly as the former per-key inserts), then ONE locking read for the
  // whole set. Lock acquisition follows the tuple order
  // (stockItemId, bucket, storeId) — every balance locker in the codebase
  // uses this order, so concurrent movement batches cannot deadlock.
  await tx.$executeRaw`
    INSERT INTO "InventoryBalance" ("id", "stockItemId", "storeId", "bucket", "quantity", "version", "updatedAt")
    VALUES ${Prisma.join(ordered.map(([, ref]) => Prisma.sql`(${randomUUID().replace(/-/g, '')}, ${ref.stockItemId}, ${ref.storeId}, ${String(ref.bucket)}, 0, 0, CURRENT_TIMESTAMP(3))`))}
    ON CONFLICT ("stockItemId", "bucket", "storeId") DO NOTHING
  `;
  // The business-wide buckets carry no store, so they need a dedicated
  // IS NULL predicate (`= NULL` never matches a row in SQL).
  const rows = await tx.$queryRaw<Array<{ id: string; stockItemId: string; bucket: BucketName; storeId: string | null; quantity: number }>>`
    SELECT "id", "stockItemId", "bucket", "storeId", "quantity" FROM "InventoryBalance"
    WHERE ${Prisma.join(ordered.map(([, ref]) => ref.storeId
      ? Prisma.sql`("stockItemId" = ${ref.stockItemId} AND "bucket" = ${String(ref.bucket)} AND "storeId" = ${ref.storeId})`
      : Prisma.sql`("stockItemId" = ${ref.stockItemId} AND "bucket" = ${String(ref.bucket)} AND "storeId" IS NULL)`), ' OR ')}
    ORDER BY "stockItemId" ASC, "bucket" ASC, "storeId" ASC NULLS LAST
    FOR UPDATE
  `;
  const result = new Map<string, { id: string; quantity: number }>();
  for (const row of rows) {
    result.set(balanceKey({ stockItemId: row.stockItemId, bucket: row.bucket, storeId: row.storeId }), { id: row.id, quantity: row.quantity });
  }
  if (result.size !== ordered.length) {
    throw new DomainError('An inventory balance row could not be locked. Please retry.', 'BALANCE_LOCK');
  }
  return result;
}

/**
 * Applies a set of movements atomically inside the caller's transaction.
 * Rejects any movement whose source bucket does not hold the quantity.
 */
/** The typed line reference for a movement, by document kind (policy §2.2). */
export function lineReferenceFor(
  kind: 'ORDER' | 'PURCHASE' | 'ADJUSTMENT' | 'TRANSFER',
  lineId: string,
): Pick<MovementInput, 'orderLineId' | 'purchaseLineId' | 'adjustmentLineId' | 'transferLineId'> {
  switch (kind) {
    case 'ORDER': return { orderLineId: lineId };
    case 'PURCHASE': return { purchaseLineId: lineId };
    case 'ADJUSTMENT': return { adjustmentLineId: lineId };
    case 'TRANSFER': return { transferLineId: lineId };
  }
}

type NormalizedMovement = {
  movement: MovementInput;
  source: BucketRef;
  destination: BucketRef;
};

type MovementSimulation = {
  balances: Map<string, { id: string; quantity: number }>;
  running: Map<string, number>;
  movementSnapshots: Array<{ sourceAfter: number; destinationAfter: number }>;
};

/**
 * Updates the separate pending rack projection while the inventory movement
 * transaction already holds its balance locks.
 */
async function updateRackPending(tx: Tx, normalized: NormalizedMovement[]): Promise<void> {
  const deltas = rackPendingDeltas(normalized.map(({ movement, source, destination }) => ({
    stockItemId: movement.stockItemId,
    sourceBucket: source.bucket,
    destinationBucket: destination.bucket,
    sourceStoreId: source.storeId ?? null,
    destinationStoreId: destination.storeId ?? null,
    quantity: movement.quantity,
  })));
  if (deltas.length === 0) return;

  // One bulk insert for every missing pending row, then one locking read in
  // deterministic (storeId, stockItemId) order — the same order the Ready
  // Parcel batch locker uses within a store.
  await tx.$executeRaw`
    INSERT INTO "RackPending" ("id", "storeId", "stockItemId", "pendingIn", "pendingOut", "version", "createdAt", "updatedAt")
    VALUES ${Prisma.join(deltas.map((delta) => Prisma.sql`(${randomUUID().replace(/-/g, '')}, ${delta.storeId}, ${delta.stockItemId}, 0, 0, 0, CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3))`))}
    ON CONFLICT ("storeId", "stockItemId") DO NOTHING
  `;
  const rows = await tx.$queryRaw<Array<{ id: string; storeId: string; stockItemId: string; pendingIn: number; pendingOut: number; version: number }>>`
    SELECT "id", "storeId", "stockItemId", "pendingIn", "pendingOut", "version" FROM "RackPending"
    WHERE ("storeId", "stockItemId") IN (${Prisma.join(deltas.map((delta) => Prisma.sql`(${delta.storeId}, ${delta.stockItemId})`))})
    ORDER BY "storeId" ASC, "stockItemId" ASC
    FOR UPDATE
  `;
  const byPair = new Map(rows.map((row) => [`${row.storeId}:${row.stockItemId}`, row]));

  /*
   * One set-based UPDATE for every delta instead of one round trip per row.
   * `rackPendingDeltas` already aggregates movements to one delta per
   * (store, stock item), and every row above is locked FOR UPDATE by this
   * transaction, so applying all deltas in a single statement is identical
   * to the former per-row writes: quantities move by the same amounts and
   * each touched row's version advances by exactly one. Overflow is still
   * validated against the locked quantities before anything is written.
   */
  const updates: Array<{ id: string; pendingIn: number; pendingOut: number }> = [];
  for (const delta of deltas) {
    const pending = byPair.get(`${delta.storeId}:${delta.stockItemId}`);
    if (!pending) throw new DomainError('The pending rack task could not be locked. Please retry.', 'RACK_PENDING_LOCK');
    if (pending.pendingIn + delta.pendingIn > 2_147_483_647 || pending.pendingOut + delta.pendingOut > 2_147_483_647) {
      throw new DomainError('Pending rack quantity is too large to store.', 'RACK_PENDING_LIMIT');
    }
    updates.push({ id: pending.id, pendingIn: pending.pendingIn + delta.pendingIn, pendingOut: pending.pendingOut + delta.pendingOut });
  }
  if (updates.length > 0) {
    const updatedCount = await tx.$executeRaw`
      UPDATE "RackPending" rp
      SET "pendingIn" = v.pendingIn, "pendingOut" = v.pendingOut, "version" = rp."version" + 1, "updatedAt" = CURRENT_TIMESTAMP(3)
      FROM (VALUES ${Prisma.join(updates.map((update) => Prisma.sql`(${update.id}::text, ${update.pendingIn}::int, ${update.pendingOut}::int)`))}) AS v(id, pendingIn, pendingOut)
      WHERE rp."id" = v.id
    `;
    if (updatedCount !== updates.length) {
      throw new DomainError('The pending rack task changed while it was being updated. Please retry.', 'RACK_PENDING_LOCK');
    }
  }
}

/** Validate and normalize the movement shape before touching balances. */
function normalizeMovements(movements: MovementInput[]): NormalizedMovement[] {
  return movements.map((movement) => {
    if (!Number.isInteger(movement.quantity) || movement.quantity <= 0) {
      throw new ValidationError('Inventory movement quantities must be whole positive numbers.');
    }
    /*
     * Policy §4.2: a transfer is one self-balancing movement whose two sides are
     * the same bucket at two different stores. Any other movement must change
     * bucket, because moving within one bucket at one store would be a no-op that
     * still writes a ledger row.
     */
    const sameBucket = movement.sourceBucket === movement.destinationBucket;
    const betweenStores =
      movement.sourceBucket === 'AVAILABLE' &&
      movement.destinationBucket === 'AVAILABLE' &&
      (movement.sourceStoreId ?? null) !== (movement.destinationStoreId ?? null);
    if (sameBucket && !betweenStores) {
      throw new ValidationError('A movement needs two different buckets, or the same bucket at two different stores.');
    }
    if (!movement.referenceType || !movement.referenceId) {
      throw new DomainError('Every inventory movement must reference the document that produced it.', 'MOVEMENT_REFERENCE_REQUIRED');
    }
    if (!REFERENCE_TYPES.includes(movement.referenceType)) {
      throw new ValidationError(`Unknown movement reference type ${movement.referenceType}.`);
    }
    if (movement.sourceBucket === 'NULL' && movement.destinationBucket === 'NULL') {
      throw new ValidationError('A movement needs at least one real bucket.');
    }
    // Validate the typed document-line FK before any balance or document writes.
    lineRefs(movement);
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
}

/**
 * Locks every balance in stable order and simulates all legs as one batch.
 * Both the dry-run and the write path use this so their stock checks agree.
 */
async function simulateMovements(
  tx: Tx,
  normalized: NormalizedMovement[],
  context: MovementContext,
): Promise<MovementSimulation> {
  /*
   * Null is a black hole: it holds no quantity and has no balance row, so a
   * movement touching it only locks the real side (policy §1). Every other
   * bucket is a per-store balance that must be locked before it is read.
   */
  const counted: Array<{ stockItemId: string; bucket: BucketName; storeId: string | null }> = normalized.flatMap((entry) => [
    entry.source.bucket === 'NULL' ? null : { stockItemId: entry.source.stockItemId, bucket: entry.source.bucket, storeId: entry.source.storeId ?? null },
    entry.destination.bucket === 'NULL' ? null : { stockItemId: entry.destination.stockItemId, bucket: entry.destination.bucket, storeId: entry.destination.storeId ?? null },
  ]).filter((ref): ref is NonNullable<typeof ref> => ref !== null);
  const balances = await lockBalances(tx, counted);

  const running = new Map<string, number>();
  const current = (ref: BucketRef) => {
    if (ref.bucket === 'NULL') return 0;
    const key = balanceKey(ref);
    const cached = running.get(key);
    if (cached !== undefined) return cached;
    const row = balances.get(key);
    if (!row) throw new DomainError('An inventory balance row could not be locked. Please retry.', 'BALANCE_LOCK');
    running.set(key, row.quantity);
    return row.quantity;
  };
  const movementSnapshots: Array<{ sourceAfter: number; destinationAfter: number }> = [];

  // Apply movements in their declared order. This lets a later leg consume a
  // quantity credited by an earlier leg in the same atomic batch, while still
  // checking every source before it can be overdrawn and recording each result.
  for (const { movement, source, destination } of normalized) {
    const sourceBefore = current(source);
    const destinationBefore = current(destination);
    const sourceAfter = sourceBefore - movement.quantity;
    const destinationAfter = destinationBefore + movement.quantity;

    // Null is the balancing bucket: it absorbs whatever the business declares
    // into or removes from stock, so it is allowed to go negative. Every other
    // bucket holds real units and must not be overdrawn.
    if (sourceAfter < 0 && !isBalancingBucket(source.bucket)) {
      throw new DomainError(
        `Not enough stock in ${BUCKET_LABELS[source.bucket]} for this item${context.referenceLabel ? ` on ${context.referenceLabel}` : ''}. Available: ${Math.max(0, sourceBefore)}, required: ${movement.quantity}.`,
        'INSUFFICIENT_STOCK',
      );
    }

    if (source.bucket !== 'NULL') running.set(balanceKey(source), sourceAfter);
    if (destination.bucket !== 'NULL') running.set(balanceKey(destination), destinationAfter);
    movementSnapshots.push({
      sourceAfter: source.bucket === 'NULL' ? 0 : sourceAfter,
      destinationAfter: destination.bucket === 'NULL' ? 0 : destinationAfter,
    });
  }

  return { balances, running, movementSnapshots };
}

/**
 * Checks stock and locks its balances without posting movements. Workflow
 * services use this before changing document rows, so an insufficient-stock
 * rejection cannot leave partial statuses on storage engines without rollback.
 */
export async function validateMovements(
  tx: Tx,
  movements: MovementInput[],
  context: MovementContext = {},
): Promise<void> {
  if (movements.length === 0) return;
  await simulateMovements(tx, normalizeMovements(movements), context);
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

  const normalized = normalizeMovements(movements);
  const { balances, running, movementSnapshots } = await simulateMovements(tx, normalized, context);

  // Rack work is a separate stored projection, but inventory movements can
  // create its pending in/out quantities inside the same atomic transaction.
  // They never change RackStock and never require a rack to exist. Ready Parcel
  // already removed Packaged units physically, so dispatch records its ledger
  // movement without creating a second pending rack-out task.
  if (!context.suppressRackPendingUpdate) await updateRackPending(tx, normalized);

  /*
   * One set-based update for every touched balance. The version advances by
   * the number of movements that touched the bucket — exactly the count the
   * former per-movement writes produced (each touched bucket was rewritten
   * once per movement, incrementing once) — so a batched call leaves every
   * row byte-identical to sequential application, including net-zero
   * batches whose quantities end where they started. All rows are already
   * locked by this transaction, so the update cannot block or partially apply.
   */
  const touchCounts = new Map<string, number>();
  for (const entry of normalized) {
    if (entry.source.bucket !== 'NULL') {
      const key = balanceKey(entry.source);
      touchCounts.set(key, (touchCounts.get(key) ?? 0) + 1);
    }
    if (entry.destination.bucket !== 'NULL') {
      const key = balanceKey(entry.destination);
      touchCounts.set(key, (touchCounts.get(key) ?? 0) + 1);
    }
  }
  const changedBalances: Array<{ id: string; quantity: number; versionDelta: number }> = [];
  for (const [key, quantity] of running) {
    const row = balances.get(key);
    if (!row) continue;
    changedBalances.push({ id: row.id, quantity, versionDelta: touchCounts.get(key) ?? 0 });
  }
  if (changedBalances.length > 0) {
    await tx.$executeRaw`
      UPDATE "InventoryBalance" b
      SET "quantity" = v.quantity, "version" = b.version + v.versionDelta, "updatedAt" = CURRENT_TIMESTAMP(3)
      FROM (VALUES ${Prisma.join(changedBalances.map((balance) => Prisma.sql`(${balance.id}::text, ${balance.quantity}::int, ${balance.versionDelta}::int)`))}) AS v(id, quantity, versionDelta)
      WHERE b."id" = v.id
    `;
  }
  /* A Null balance row is never created: the bucket has no quantity (§1). */

  /*
   * Every movement of one call belongs to one operation, and the whole call
   * carries one idempotency key so a retry cannot duplicate the ledger (policy
   * §2.1, §6). The caller may supply either; they default to a fresh id and to
   * no key (ordinary, one-shot user actions do not need one).
   */
  const operationId = normalized[0]?.movement.operationId ?? randomUUID();
  /*
   * The ledger is append-only and every row lands in this same transaction;
   * ids are generated up front so the whole batch is ONE createMany while
   * each caller still receives its movement ids in input order.
   */
  const movementIds = normalized.map(() => randomUUID().replace(/-/g, ''));
  await tx.inventoryMovement.createMany({
    data: normalized.map(({ movement, source, destination }, index) => {
      const { sourceAfter, destinationAfter } = movementSnapshots[index]!;
      return {
        id: movementIds[index]!,
        stockItemId: movement.stockItemId,
        sourceBucket: movement.sourceBucket,
        destinationBucket: movement.destinationBucket,
        sourceStoreId: source.storeId ?? null,
        destinationStoreId: destination.storeId ?? null,
        quantity: movement.quantity,
        movementType: movement.type,
        referenceType: movement.referenceType,
        referenceId: movement.referenceId.slice(0, 60),
        referenceNumber: movement.referenceNumber ?? null,
        ...lineRefs(movement),
        operationId,
        idempotencyKey: movement.idempotencyKey ?? null,
        reason: movement.reason ?? null,
        reversesMovementId: movement.reversesMovementId ?? null,
        actorId: context.actorId ?? null,
        actorName: context.actorName ?? null,
        isSystem: context.isSystem ?? !context.actorId,
        sourceAfter: source.bucket === 'NULL' ? null : sourceAfter,
        destinationAfter: destination.bucket === 'NULL' ? null : destinationAfter,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        metadata: (movement.metadata ?? undefined) as any,
      };
    }),
  });
  const applied: AppliedMovement[] = normalized.map(({ movement, source, destination }, index) => {
    const { sourceAfter, destinationAfter } = movementSnapshots[index]!;
    return {
      movementId: movementIds[index]!,
      operationId,
      stockItemId: movement.stockItemId,
      sourceBucket: movement.sourceBucket,
      destinationBucket: movement.destinationBucket,
      sourceStoreId: source.storeId ?? null,
      destinationStoreId: destination.storeId ?? null,
      quantity: movement.quantity,
      sourceAfter,
      destinationAfter,
    };
  });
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
    /** The original initiator, carried over so the reversal stays traceable (§2.2). */
    referenceType: string;
    referenceId: string;
    referenceNumber?: string | null;
    orderLineId?: string | null;
    purchaseLineId?: string | null;
    receiptLineId?: string | null;
    adjustmentLineId?: string | null;
    transferLineId?: string | null;
  }>,
  input: {
    reason: string;
    type?: MovementInput['type'];
    /** Overrides the original line reference (adjustment reversals create their own lines). */
    adjustmentLineId?: string | null;
    operationId?: string | null;
  },
  context: MovementContext = {},
): Promise<AppliedMovement[]> {
  /*
   * Policy §2.2: a reversal keeps the same initiator reference as the original
   * and points at it through `reversesMovementId`. The reversal reference stays
   * on the document that caused the movement, so opening the purchase or the
   * adjustment from a reversal row still lands on the real document.
   */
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
      referenceType: movement.referenceType as MovementInput['referenceType'],
      referenceId: movement.referenceId,
      referenceNumber: movement.referenceNumber ?? null,
      orderLineId: movement.orderLineId ?? null,
      purchaseLineId: movement.purchaseLineId ?? null,
      receiptLineId: movement.receiptLineId ?? null,
      adjustmentLineId: input.adjustmentLineId !== undefined ? input.adjustmentLineId : (movement.adjustmentLineId ?? null),
      transferLineId: movement.transferLineId ?? null,
      reason: input.reason,
      reversesMovementId: movement.id,
      operationId: input.operationId ?? null,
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
};

export type { Availability };

const AVAILABILITY_BUCKETS = ['AVAILABLE', 'BOOKED', 'DAMAGED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'COMPLETE', 'LOST'] as const;

/** Lookup returned by the batched read; missing entries are all-zero balances. */
export type AvailabilityLookup = {
  get(storeId: string, stockItemId: string): Availability;
};

function availabilityKey(storeId: string, stockItemId: string): string {
  return `${storeId}:${stockItemId}`;
}

/**
 * Reads the store buckets for a set of variants across several stores in ONE
 * query.
 *
 * Product detail, order lists and pickers used to call `getAvailability` once
 * per store, which multiplied the round trips by the number of visible stores.
 * The values are identical: stored AVAILABLE/BOOKED/... quantities per
 * (stockItem, store) with on-hand derived as available + booked. Stock-changing
 * operations still revalidate inside their own transaction; this read is never
 * an authorization to reserve.
 */
export async function getAvailabilityForStores(
  storeIds: readonly string[],
  stockItemIds: readonly string[],
): Promise<AvailabilityLookup> {
  const uniqueStores = [...new Set(storeIds)];
  const uniqueItems = [...new Set(stockItemIds)];
  const balances = new Map<string, Availability>();
  if (uniqueStores.length > 0 && uniqueItems.length > 0) {
    const rows = await prisma.inventoryBalance.findMany({
      where: {
        stockItemId: { in: uniqueItems },
        storeId: { in: uniqueStores },
        bucket: { in: [...AVAILABILITY_BUCKETS] },
      },
      select: { stockItemId: true, storeId: true, bucket: true, quantity: true },
    });
    for (const row of rows) {
      if (!row.storeId) continue;
      const key = availabilityKey(row.storeId, row.stockItemId);
      let entry = balances.get(key);
      if (!entry) {
        entry = { ...EMPTY_AVAILABILITY };
        balances.set(key, entry);
      }
      if (row.bucket === 'AVAILABLE') entry.available = row.quantity;
      if (row.bucket === 'BOOKED') entry.booked = row.quantity;
      if (row.bucket === 'DAMAGED') entry.damaged = row.quantity;
      if (row.bucket === 'INCOMING_TRANSIT') entry.incomingTransit = row.quantity;
      if (row.bucket === 'OUTGOING_TRANSIT') entry.outgoingTransit = row.quantity;
      if (row.bucket === 'COMPLETE') entry.complete = row.quantity;
      if (row.bucket === 'LOST') entry.lost = row.quantity;
    }
    for (const entry of balances.values()) entry.onHand = entry.available + entry.booked;
  }
  return {
    get(storeId, stockItemId) {
      return balances.get(availabilityKey(storeId, stockItemId)) ?? { ...EMPTY_AVAILABILITY };
    },
  };
}

/** Reads the store buckets for a set of variants in one store, in one query. */
export async function getAvailability(storeId: string, stockItemIds: string[]): Promise<Map<string, Availability>> {
  const result = new Map<string, Availability>();
  if (stockItemIds.length === 0) return result;
  const lookup = await getAvailabilityForStores([storeId], stockItemIds);
  for (const id of new Set(stockItemIds)) result.set(id, lookup.get(storeId, id));
  return result;
}

/**
 * Purchasing buckets for a set of variants in one store.
 *
 * In air and Lost in air belong to the store that ordered the goods (policy §1,
 * §3.2), so a variant can be shipped by one store and still in air at another.
 * Null has no balance and is therefore never returned.
 */
export async function getPurchasingAvailability(
  storeId: string,
  stockItemIds: string[],
): Promise<Map<string, { inAir: number; lostInAir: number }>> {
  const result = new Map<string, { inAir: number; lostInAir: number }>();
  if (stockItemIds.length === 0) return result;
  for (const id of stockItemIds) result.set(id, { inAir: 0, lostInAir: 0 });
  const rows = await prisma.inventoryBalance.findMany({
    where: { stockItemId: { in: stockItemIds }, storeId, bucket: { in: ['IN_AIR', 'LOST_IN_AIR'] } },
    select: { stockItemId: true, bucket: true, quantity: true },
  });
  for (const row of rows) {
    const entry = result.get(row.stockItemId)!;
    if (row.bucket === 'IN_AIR') entry.inAir = row.quantity;
    if (row.bucket === 'LOST_IN_AIR') entry.lostInAir = row.quantity;
  }
  return result;
}

/**
 * In air / Lost in air are store-owned buckets. With `storeId`, this returns
 * one store's totals; without it, it sums the stores represented by the caller's
 * query scope. It does not enforce access control itself. Null has no balance.
 */
export async function getInAirTotals(
  stockItemIds: string[],
  storeId?: string | null,
  storeIds?: string[],
): Promise<Map<string, { inAir: number; lostInAir: number }>> {
  const result = new Map<string, { inAir: number; lostInAir: number }>();
  if (stockItemIds.length === 0) return result;
  for (const id of stockItemIds) result.set(id, { inAir: 0, lostInAir: 0 });
  if (!storeId && storeIds?.length === 0) return result;
  const rows = await prisma.inventoryBalance.findMany({
    where: {
      stockItemId: { in: stockItemIds },
      bucket: { in: ['IN_AIR', 'LOST_IN_AIR'] },
      ...(storeId ? { storeId } : storeIds ? { storeId: { in: storeIds } } : {}),
    },
    select: { stockItemId: true, bucket: true, quantity: true },
  });
  for (const row of rows) {
    const entry = result.get(row.stockItemId)!;
    if (row.bucket === 'IN_AIR') entry.inAir += row.quantity;
    if (row.bucket === 'LOST_IN_AIR') entry.lostInAir += row.quantity;
  }
  return result;
}

export { MOVEMENT_PRESETS, BUCKET_LABELS, BUCKET_SCOPE };
