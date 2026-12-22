import 'server-only';

import { ConflictError } from '@/lib/errors';
import { prisma, type Tx } from '@/lib/db';
import { isUniqueConstraintError } from '@/lib/db-utils';
import { can } from '@/lib/auth/authorize';

/**
 * Idempotency keys protect against double submissions (double clicks, retries,
 * duplicate webhooks).
 *
 * `reserveIdempotencyKey` inserts the key inside the caller's transaction: a
 * duplicate key throws a ConflictError before any business records are written,
 * and because the insert participates in the same transaction a rollback frees
 * the key automatically.
 */
export async function reserveIdempotencyKey(tx: Tx, key: string | null | undefined, scope: string): Promise<void> {
  if (!key) return;
  try {
    await tx.idempotencyKey.create({ data: { key, scope } });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ConflictError('This request was already submitted. Refresh the page to see the result.');
    }
    throw error;
  }
}

export async function recordIdempotencyResult(key: string | null | undefined, scope: string, resultRef: string): Promise<void> {
  if (!key) return;
  await prisma.idempotencyKey.updateMany({ where: { key, scope }, data: { resultRef } });
}

/** Detects a typed client-generated key so retries can be recognised. */
export function isIdempotencyKey(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 8 && value.length <= 120;
}
