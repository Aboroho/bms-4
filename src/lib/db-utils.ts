import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';

/**
 * Row-level locking helpers for stock-sensitive operations.
 *
 * MySQL/InnoDB: `SELECT ... FOR UPDATE` inside a transaction locks the row
 * until commit. To avoid deadlocks, callers receive balances sorted by a stable
 * key and must lock in the returned order.
 */
export type LockedBalance = {
  id: string;
  stockItemId: string;
  storeId: string;
  onHand: number;
  reserved: number;
  pendingInspection: number;
  damaged: number;
  version: number;
};

export async function lockStockBalances(
  tx: Tx,
  keys: Array<{ stockItemId: string; storeId: string }>,
): Promise<Map<string, LockedBalance>> {
  const unique = new Map<string, { stockItemId: string; storeId: string }>();
  for (const key of keys) unique.set(`${key.stockItemId}:${key.storeId}`, key);
  const ordered = [...unique.values()].sort((a, b) =>
    a.storeId === b.storeId ? a.stockItemId.localeCompare(b.stockItemId) : a.storeId.localeCompare(b.storeId),
  );

  // Ensure a balance row exists for each key so the subsequent lock always
  // returns a row (INSERT IGNORE is idempotent thanks to the unique index).
  for (const key of ordered) {
    await tx.$executeRaw`
      INSERT IGNORE INTO InventoryStockBalance (id, stockItemId, storeId, onHand, reserved, pendingInspection, damaged, version, updatedAt)
      VALUES (${`${key.stockItemId}_${key.storeId}`}, ${key.stockItemId}, ${key.storeId}, 0, 0, 0, 0, 0, NOW(3))
    `;
  }

  const result = new Map<string, LockedBalance>();
  for (const key of ordered) {
    const rows = await tx.$queryRaw<LockedBalance[]>`
      SELECT id, stockItemId, storeId, onHand, reserved, pendingInspection, damaged, version
      FROM InventoryStockBalance
      WHERE stockItemId = ${key.stockItemId} AND storeId = ${key.storeId}
      FOR UPDATE
    `;
    if (rows[0]) result.set(`${key.stockItemId}:${key.storeId}`, rows[0]);
  }
  return result;
}

export function availableOf(balance: Pick<LockedBalance, 'onHand' | 'reserved'>): number {
  return balance.onHand - balance.reserved;
}

/**
 * MySQL error codes that are safe to retry: the transaction was rolled back by
 * the server and nothing was committed.
 *   1213 = deadlock, 1205 = lock wait timeout.
 */
const RETRYABLE_TX_CODES = new Set(['1213', '1205', 'P2034']);

function isRetryableTransactionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown };
  if (typeof candidate.code === 'string' && RETRYABLE_TX_CODES.has(candidate.code)) return true;
  return typeof candidate.message === 'string' && /Deadlock found|Lock wait timeout/i.test(candidate.message);
}

/**
 * Runs a function inside an interactive transaction with sane defaults and
 * bounded retries for deadlocks. Deadlocks are expected when several orders
 * touch the same stock rows concurrently; because the failed attempt is rolled
 * back, replaying the callback is safe as long as it has no external effects
 * (the codebase never performs HTTP calls inside a transaction).
 */
export async function withTransaction<T>(fn: (tx: Tx) => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await prisma.$transaction(fn, {
        maxWait: 10_000,
        timeout: 30_000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      });
    } catch (error) {
      lastError = error;
      if (attempt === attempts || !isRetryableTransactionError(error)) throw error;
      // Exponential backoff with jitter so retries do not collide again.
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** (attempt - 1) + Math.random() * 25));
    }
  }
  throw lastError;
}

export function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export function isNotFoundError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025';
}
