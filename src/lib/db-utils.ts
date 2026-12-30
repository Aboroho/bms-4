import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { ConflictError } from '@/lib/errors';

/**
 * Database helpers shared by the stock-sensitive services.
 *
 * Row-level locking lives in `features/inventory/service.ts` (the single
 * movement write path); this module only owns transaction retry semantics.
 */

/** PostgreSQL transaction failures that guarantee the transaction was rolled back. */
const RETRYABLE_TX_CODES = new Set(['40P01', '40001', '55P03', 'P2034']);

function isRetryableTransactionError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; message?: unknown };
  if (typeof candidate.code === 'string' && RETRYABLE_TX_CODES.has(candidate.code)) return true;
  return typeof candidate.message === 'string' && /deadlock detected|could not serialize access|lock not available/i.test(candidate.message);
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
      const result = await prisma.$transaction(fn, {
        maxWait: 10_000,
        timeout: 30_000,
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      });
      // PostgreSQL triggers enqueue every order-detail invalidation in the
      // committed transaction. Draining a bounded batch here keeps the usual
      // service paths promptly consistent; failures never turn a committed
      // business write into an apparent failure, and the durable outbox is
      // retried by the worker, reads and the next write.
      if (process.env.CACHE_ENABLED?.trim().toLowerCase() === 'true') {
        try {
          const { processOrderCacheOutbox } = await import('@/features/orders/server');
          const configured = Number(process.env.CACHE_POST_COMMIT_DRAIN ?? 25);
          const limit = Number.isInteger(configured) && configured >= 0 && configured <= 250 ? configured : 25;
          if (limit > 0) await processOrderCacheOutbox(limit);
        } catch {
          // The outbox remains pending for the worker/request retry path.
        }
      }
      return result;
    } catch (error) {
      lastError = error;
      if (attempt === attempts && isRetryableTransactionError(error)) {
        // Retries are exhausted: surface a clear application-level conflict
        // (the transaction was rolled back; nothing was partially written)
        // instead of leaking a raw database deadlock/serialization error.
        throw new ConflictError('This change conflicted with a concurrent update and was rolled back without any changes. Try again.');
      }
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
