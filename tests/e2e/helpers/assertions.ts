import { expect } from '@playwright/test';
import { balanceOf, balancesFor, count, one, query } from './db';

/**
 * Business-outcome assertions (Stage 2). Every helper verifies persisted
 * state through read-only queries — never through application mutations.
 *
 * The bucket rules being asserted (inventory policy):
 * - NULL is a balancing bucket only (no balance row, no store).
 * - IN_AIR / LOST_IN_AIR: purchasing lifecycle (business-wide, store NULL).
 * - AVAILABLE sellable, BOOKED reserved, *_TRANSIT physical movement.
 * - DAMAGED / COMPLETE / LOST: non-saleable destinations.
 */

export interface BalanceExpectation {
  stockItemId: string;
  bucket: string;
  storeId?: string | null;
  expected: number;
}

/** Assert one (stockItem, bucket, store) balance equals expected. */
export async function expectInventoryBalance(e: BalanceExpectation): Promise<void> {
  const actual = await balanceOf(e.stockItemId, e.bucket, e.storeId === undefined ? null : e.storeId);
  expect(
    actual,
    `balance ${e.bucket}/${e.storeId ?? 'global'} for ${e.stockItemId}: expected ${e.expected}, got ${actual}`,
  ).toBe(e.expected);
}

/** Assert a set of balance expectations in one go. */
export async function expectBalances(expectations: BalanceExpectation[]): Promise<void> {
  for (const e of expectations) await expectInventoryBalance(e);
}

export interface MovementExpectation {
  stockItemId: string;
  sourceBucket: string;
  destinationBucket: string;
  quantity: number;
  sourceStoreId?: string | null;
  destinationStoreId?: string | null;
  referenceType?: string;
  referenceId?: string;
  movementType?: string;
}

/**
 * Assert at least one movement row matches. Use `expectMovementCount` for
 * exact-count assertions (idempotency / no-duplicate checks).
 */
export async function expectMovement(m: MovementExpectation): Promise<void> {
  const clauses = [
    '"stockItemId" = $1',
    '"sourceBucket" = $2',
    '"destinationBucket" = $3',
    'quantity = $4',
  ];
  const params: unknown[] = [m.stockItemId, m.sourceBucket, m.destinationBucket, m.quantity];
  if (m.sourceStoreId !== undefined) {
    clauses.push('"sourceStoreId" IS NOT DISTINCT FROM $' + (params.length + 1));
    params.push(m.sourceStoreId);
  }
  if (m.destinationStoreId !== undefined) {
    clauses.push('"destinationStoreId" IS NOT DISTINCT FROM $' + (params.length + 1));
    params.push(m.destinationStoreId);
  }
  if (m.referenceType) {
    clauses.push('"referenceType" = $' + (params.length + 1));
    params.push(m.referenceType);
  }
  if (m.referenceId) {
    clauses.push('"referenceId" = $' + (params.length + 1));
    params.push(m.referenceId);
  }
  if (m.movementType) {
    clauses.push('"movementType" = $' + (params.length + 1));
    params.push(m.movementType);
  }
  const n = await count(`SELECT id FROM "InventoryMovement" WHERE ${clauses.join(' AND ')}`, params);
  expect(n, `expected ≥1 movement ${m.sourceBucket}→${m.destinationBucket} qty ${m.quantity} for ${m.stockItemId}, found ${n}`).toBeGreaterThanOrEqual(1);
}

/** Assert the EXACT number of matching movements (duplicate/retry detection). */
export async function expectMovementCount(m: MovementExpectation, expected: number): Promise<void> {
  const clauses = ['"stockItemId" = $1', '"sourceBucket" = $2', '"destinationBucket" = $3', 'quantity = $4'];
  const params: unknown[] = [m.stockItemId, m.sourceBucket, m.destinationBucket, m.quantity];
  if (m.referenceType) {
    clauses.push('"referenceType" = $' + (params.length + 1));
    params.push(m.referenceType);
  }
  if (m.referenceId) {
    clauses.push('"referenceId" = $' + (params.length + 1));
    params.push(m.referenceId);
  }
  const n = await count(`SELECT id FROM "InventoryMovement" WHERE ${clauses.join(' AND ')}`, params);
  expect(n, `movement count ${m.sourceBucket}→${m.destinationBucket} qty ${m.quantity}: expected ${expected}, got ${n}`).toBe(expected);
}

/** Assert a movement exists and its compensating reverse exists too. */
export async function expectMovementPair(
  forward: MovementExpectation,
  reverse: { sourceBucket: string; destinationBucket: string },
): Promise<void> {
  await expectMovement(forward);
  await expectMovement({
    ...forward,
    sourceBucket: reverse.sourceBucket,
    destinationBucket: reverse.destinationBucket,
  });
}

/** Assert no movement with the given reference exists (failed-op proof). */
export async function expectNoInventoryMovement(referenceType: string, referenceId: string): Promise<void> {
  const n = await count('SELECT id FROM "InventoryMovement" WHERE "referenceType" = $1 AND "referenceId" = $2', [referenceType, referenceId]);
  expect(n, `expected no movements for ${referenceType}:${referenceId}, found ${n}`).toBe(0);
}

/** Rack stock rows for a stock item (physical inventory). */
export async function expectRackStock(params: { stockItemId: string; storeId: string; expected: number }): Promise<void> {
  const row = await one<{ total: string }>(
    `SELECT COALESCE(SUM(rs.quantity), 0) AS total
       FROM "RackStock" rs
       JOIN "InventoryRack" r ON r.id = rs."rackId"
      WHERE rs."stockItemId" = $1 AND r."storeId" = $2`,
    [params.stockItemId, params.storeId],
  );
  const actual = Number(row?.total ?? 0);
  expect(actual, `rack stock for ${params.stockItemId} @ ${params.storeId}: expected ${params.expected}, got ${actual}`).toBe(params.expected);
}

export async function expectRackPending(params: {
  stockItemId: string;
  storeId: string;
  pendingIn?: number;
  pendingOut?: number;
}): Promise<void> {
  const row = await one<{ pendingin: number; pendingout: number }>(
    'SELECT "pendingIn", "pendingOut" FROM "RackPending" WHERE "stockItemId" = $1 AND "storeId" = $2',
    [params.stockItemId, params.storeId],
  );
  if (params.pendingIn !== undefined) {
    const actual = Number(row?.pendingin ?? 0);
    expect(actual, `pendingIn: expected ${params.pendingIn}, got ${actual}`).toBe(params.pendingIn);
  }
  if (params.pendingOut !== undefined) {
    const actual = Number(row?.pendingout ?? 0);
    expect(actual, `pendingOut: expected ${params.pendingOut}, got ${actual}`).toBe(params.pendingOut);
  }
}

/**
 * Physical invariant: On hand (AVAILABLE + BOOKED) = rack stock + pendingIn − pendingOut.
 * Computed per stock item across the given store.
 */
export async function expectInventoryLedgerReconciled(params: { stockItemId: string; storeId: string }): Promise<void> {
  const onHand = Number(
    (await one<{ v: string }>(
      `SELECT COALESCE(SUM(quantity), 0) AS v FROM "InventoryBalance"
        WHERE "stockItemId" = $1 AND "storeId" = $2 AND bucket IN ('AVAILABLE','BOOKED')`,
      [params.stockItemId, params.storeId],
    ))?.v ?? 0,
  );
  const rack = Number(
    (await one<{ v: string }>(
      `SELECT COALESCE(SUM(rs.quantity), 0) AS v FROM "RackStock" rs
         JOIN "InventoryRack" r ON r.id = rs."rackId"
        WHERE rs."stockItemId" = $1 AND r."storeId" = $2`,
      [params.stockItemId, params.storeId],
    ))?.v ?? 0,
  );
  const pend = await one<{ pin: string; pout: string }>(
    'SELECT "pendingIn" AS pin, "pendingOut" AS pout FROM "RackPending" WHERE "stockItemId" = $1 AND "storeId" = $2',
    [params.stockItemId, params.storeId],
  );
  const pendingIn = Number(pend?.pin ?? 0);
  const pendingOut = Number(pend?.pout ?? 0);
  expect(
    onHand,
    `ledger reconcile ${params.stockItemId} @ ${params.storeId}: onHand ${onHand} != rack ${rack} + pendingIn ${pendingIn} − pendingOut ${pendingOut}`,
  ).toBe(rack + pendingIn - pendingOut);
}

/** No negative real (non-NULL balancing bucket) balances anywhere. */
export async function expectNoNegativeBalances(): Promise<void> {
  const rows = await query<{ stockItemId: string; bucket: string; quantity: number }>(
    `SELECT "stockItemId", bucket, quantity FROM "InventoryBalance"
      WHERE bucket <> 'NULL' AND quantity < 0`,
  );
  expect(rows, `negative balances found: ${JSON.stringify(rows)}`).toHaveLength(0);
}

/** Movements must always carry a typed document reference. */
export async function expectAllMovementsHaveReferences(): Promise<void> {
  const n = await count(
    `SELECT id FROM "InventoryMovement"
      WHERE ("referenceType" IS NULL OR "referenceType" = '' OR "referenceId" IS NULL OR "referenceId" = '')
         AND "movementType" <> 'REFERENCE_STOCK'`,
  );
  expect(n, `${n} movements without typed reference`).toBe(0);
}

// ---------------------------------------------------------------------------
// Order / purchase / status reads
// ---------------------------------------------------------------------------

export async function orderStatus(orderId: string): Promise<string> {
  const row = await one<{ status: string }>('SELECT status FROM "Order" WHERE id = $1', [orderId]);
  if (!row) throw new Error(`Order ${orderId} not found`);
  return row.status;
}

export async function orderLines(orderId: string): Promise<Array<{ id: string; status: string; quantity: number; stockItemId: string }>> {
  return query('SELECT id, status, quantity, "stockItemId" FROM "OrderLine" WHERE "orderId" = $1 ORDER BY position, id', [orderId]);
}

export async function purchaseQuantities(purchaseId: string): Promise<Array<{
  ordered: number; received: number; pending: number; lost: number; extra: number; stockItemId: string;
}>> {
  const rows = await query<{ orderedquantity: number; receivedquantity: number; lostquantity: number; extrareceivedquantity: number; stockitemid: string }>(
    `SELECT "orderedQuantity", "receivedQuantity", "lostQuantity", "extraReceivedQuantity", "stockItemId"
       FROM "PurchaseLine" WHERE "purchaseId" = $1`,
    [purchaseId],
  );
  return rows.map((r) => ({
    ordered: Number(r.orderedquantity),
    received: Number(r.receivedquantity),
    lost: Number(r.lostquantity),
    extra: Number(r.extrareceivedquantity),
    pending: Number(r.orderedquantity) - Number(r.receivedquantity) - Number(r.lostquantity),
    stockItemId: r.stockitemid,
  }));
}
