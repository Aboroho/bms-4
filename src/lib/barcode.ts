import 'server-only';

import type { Prisma, PrismaClient } from '@prisma/client';
import { isUniqueConstraintError } from '@/lib/db-utils';
import { can } from '@/lib/auth/authorize';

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
export const VARIANT_BARCODE_PREFIX = '200';

type DbClient = Prisma.TransactionClient | PrismaClient;

export function computeEan13CheckDigit(twelveDigits: string): string {
  if (!/^\d{12}$/.test(twelveDigits)) {
    throw new Error(`EAN-13 payload must be exactly 12 digits, got "${twelveDigits}".`);
  }
  let sum = 0;
  for (let i = 0; i < 12; i += 1) {
    const digit = Number(twelveDigits[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const check = (10 - (sum % 10)) % 10;
  return String(check);
}

export function buildEan13(twelveDigits: string): string {
  return `${twelveDigits}${computeEan13CheckDigit(twelveDigits)}`;
}

export function isValidEan13(value: string): boolean {
  if (!/^\d{13}$/.test(value)) return false;
  return computeEan13CheckDigit(value.slice(0, 12)) === value[12];
}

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
