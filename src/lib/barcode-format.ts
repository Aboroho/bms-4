/**
 * Pure EAN-13 helpers, safe to import from client components.
 *
 * This is the ONE EAN-13 implementation in the codebase (moved here from
 * `src/lib/barcode.ts` so the product form can validate a manual barcode
 * before submission without pulling `server-only` code into the client
 * bundle). `src/lib/barcode.ts` re-exports everything here and adds the
 * server-side allocator/registry functions on top.
 *
 * These barcodes are internal business barcodes in the GS1 internal-use
 * prefix range (20-29) — EAN-13-compatible but NOT GS1-registered GTINs.
 */

export const VARIANT_BARCODE_PREFIX = '200';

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

/**
 * Validates a MANUALLY entered barcode and returns a field-level message.
 * Empty input is valid (it means "generate one for me"); anything else must
 * be exactly 13 numeric digits with a valid EAN-13 check digit. The server
 * re-validates every rule — this only gives the user a useful error early.
 */
export function manualBarcodeFieldError(value: string | null | undefined): string | null {
  const candidate = (value ?? '').trim();
  if (!candidate) return null;
  if (!/^\d{13}$/.test(candidate)) {
    return 'A barcode must be exactly 13 numeric digits.';
  }
  const expected = computeEan13CheckDigit(candidate.slice(0, 12));
  if (candidate[12] !== expected) {
    return `Invalid EAN-13 check digit — the last digit should be ${expected}.`;
  }
  return null;
}
