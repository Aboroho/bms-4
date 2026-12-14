import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';

/**
 * Database helpers shared by the stock-sensitive services.
 *
 * Row-level locking lives in `features/inventory/service.ts` (the single
 * movement write path); this module only owns transaction retry semantics.
 */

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
