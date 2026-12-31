import 'server-only';

import type { Prisma, PrismaClient } from '@prisma/client';
import { isUniqueConstraintError } from '@/lib/db-utils';
import { ValidationError } from '@/lib/errors';
import { buildEan13, computeEan13CheckDigit, isValidEan13, VARIANT_BARCODE_PREFIX } from './barcode-format';

/**
 * Internal EAN-13 barcode generation for product variants.
 *
 * Barcodes are for internal business use (not GS1-registered GTINs). The
 * numbering uses the GS1 internal-use prefix range (20-29) so the values are
 * EAN-13-compatible and structurally valid, while remaining clearly separate
 * from licensed GTIN allocations. The strategy is extendable: a future
 * GS1-licensed allocator can use a different sequence name/prefix.
 */

export const VARIANT_BARCODE_SEQUENCE = 'variant_ean13';
/** 3-digit internal-use prefix (20-29 range). 12 data digits total = prefix + 9-digit sequence. */
export { VARIANT_BARCODE_PREFIX } from './barcode-format';
export { computeEan13CheckDigit, buildEan13, isValidEan13 } from './barcode-format';

type DbClient = Prisma.TransactionClient | PrismaClient;

export function assertValidEan13(value: string): void {
  if (!/^\d{13}$/.test(value)) {
    throw new Error(`Barcode must be exactly 13 numeric digits.`);
  }
  const expected = computeEan13CheckDigit(value.slice(0, 12));
  if (value[12] !== expected) {
    throw new Error(`Barcode check digit is invalid (expected ${expected}).`);
  }
}

/**
 * Allocates the next barcode value using a monotonic DB sequence row.
 *
 * Uses PostgreSQL's atomic INSERT .. ON CONFLICT .. RETURNING operation so
 * concurrent transactions never observe the same counter value. Must run inside
 * the same transaction that creates the variant so assignment commits atomically.
 */
export async function allocateVariantBarcode(
  tx: DbClient,
  options?: { sequenceName?: string; prefix?: string },
): Promise<string> {
  const sequenceName = options?.sequenceName ?? VARIANT_BARCODE_SEQUENCE;
  const prefix = options?.prefix ?? VARIANT_BARCODE_PREFIX;
  if (!/^\d{1,11}$/.test(prefix)) {
    throw new Error('Barcode prefix must be numeric and leave room for sequence + check digit.');
  }
  const seqDigits = 12 - prefix.length;
  if (seqDigits < 1) throw new Error('Barcode prefix is too long.');
  const max = 10 ** seqDigits - 1;

  // Insert the first value or atomically increment the existing row. RETURNING
  // returns the allocated value while the row lock is still held by this tx.
  const rows = await tx.$queryRaw<Array<{ counter: number | bigint }>>`
    INSERT INTO "BarcodeSequence" AS sequence ("id", "counter")
    VALUES (${sequenceName}, 1)
    ON CONFLICT ("id") DO UPDATE SET "counter" = sequence."counter" + 1
    RETURNING sequence."counter" AS "counter"
  `;
  const raw = rows[0]?.counter;
  const counter = typeof raw === 'bigint' ? Number(raw) : Number(raw);
  if (!Number.isInteger(counter) || counter < 1 || counter > max) {
    throw new Error('Barcode numbering range has been exhausted for the configured prefix.');
  }
  const payload = `${prefix}${String(counter).padStart(seqDigits, '0')}`;
  return buildEan13(payload);
}

/**
 * The barcode-registry row for a value, when one exists.
 *
 * The registry is the authoritative, race-safe index of every barcode in
 * circulation; the per-table unique constraints remain as defence in depth.
 */
export async function findBarcodeOwner(
  tx: DbClient,
  barcode: string,
): Promise<{ stockItemId: string } | null> {
  return tx.barcodeRegistry.findUnique({ where: { barcode }, select: { stockItemId: true } });
}

/**
 * Claims `barcode` for the sellable identity represented by `stockItemId`.
 *
 * A variant and its linked stock item are ONE sellable identity and share a
 * single registry row. Claims happen in the same transaction that writes the
 * item, so two concurrent transactions cannot both acquire the same barcode:
 * the primary key rejects the second insert while the first is still
 * uncommitted, and PostgreSQL releases the block only when the first commits.
 *
 * Mode decides how a lost race or an already-taken value is reported:
 *  - MANUAL (a user-typed barcode): a deterministic rejection — the caller's
 *    user must pick another value, so a ValidationError that the outer
 *    barcode-retry loops never retry.
 *  - AUTO (allocated from the sequence): a retryable barcode conflict — the
 *    create/update retry loops catch it (message contains "barcode") and
 *    repeat with a fresh allocation.
 */
export async function claimSellableBarcode(
  tx: DbClient,
  barcode: string,
  stockItemId: string,
  mode: 'MANUAL' | 'AUTO',
): Promise<void> {
  // A replacement frees this identity's previous value first; when the value
  // is unchanged the row is ours and the delete is a no-op.
  await tx.barcodeRegistry.deleteMany({ where: { stockItemId, barcode: { not: barcode } } });
  const existing = await findBarcodeOwner(tx, barcode);
  if (existing) {
    if (existing.stockItemId === stockItemId) return; // our own row — nothing to do
    throw barcodeConflictError(barcode, mode);
  }
  try {
    await tx.barcodeRegistry.create({ data: { barcode, stockItemId } });
  } catch (error) {
    // Lost a race: another transaction claimed the value between the read and
    // the insert (its row becomes visible once it commits).
    if (isUniqueConstraintError(error)) throw barcodeConflictError(barcode, mode);
    throw error;
  }
}

function barcodeConflictError(barcode: string, mode: 'MANUAL' | 'AUTO'): Error {
  const message = `The barcode ${barcode} is already used by another item.`;
  if (mode === 'MANUAL') {
    return new ValidationError(message, { barcode: ['That barcode is already used by another item.'] });
  }
  // AUTO conflicts must be recognised by isBarcodeUniqueConflict (message
  // contains "barcode") so the caller's retry loop allocates a fresh value.
  return new Error(message);
}

/** True when `barcode` is free to claim for `stockItemId` (its own row counts as free). */
export async function isBarcodeAvailable(tx: DbClient, barcode: string, selfStockItemId?: string): Promise<boolean> {
  const owner = await findBarcodeOwner(tx, barcode);
  return !owner || owner.stockItemId === selfStockItemId;
}

/**
 * Allocates a barcode and returns it, retrying on unique-constraint conflicts
 * (e.g. if a sequence row was out of sync with existing rows). The caller is
 * responsible for using the returned value in the same transaction.
 */
export async function allocateUniqueVariantBarcode(
  tx: DbClient,
  exists: (barcode: string) => Promise<boolean>,
  options?: { sequenceName?: string; prefix?: string; maxAttempts?: number },
): Promise<string> {
  const maxAttempts = options?.maxAttempts ?? 8;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const barcode = await allocateVariantBarcode(tx, options);
    // Defensive: guarantee we don't hand out a barcode that already exists
    // (e.g. sequence was seeded behind existing data).
    if (!(await exists(barcode))) return barcode;
  }
  throw new Error('Unable to allocate a unique barcode after multiple attempts. Check the barcode sequence.');
}

export function isBarcodeUniqueConflict(error: unknown): boolean {
  if (!isUniqueConstraintError(error)) return false;
  const e = error as { meta?: { target?: unknown }; message?: unknown };
  const target = e.meta?.target;
  if (Array.isArray(target)) return target.some((t) => String(t).toLowerCase().includes('barcode'));
  if (typeof target === 'string') return target.toLowerCase().includes('barcode');
  // Fallback: some adapters only expose the constraint in the message.
  if (typeof e.message === 'string') return e.message.toLowerCase().includes('barcode');
  // Conservative: if we can't tell, don't claim it's a barcode conflict.
  return false;
}
