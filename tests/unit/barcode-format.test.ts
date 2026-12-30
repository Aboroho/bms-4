import { describe, expect, it } from 'vitest';

import { buildEan13, computeEan13CheckDigit, isValidEan13, manualBarcodeFieldError } from '@/lib/barcode-format';

/**
 * Pure barcode validation, as used by both the form (inline, per keystroke)
 * and the server commands (authoritative). A manual barcode is 13 numeric
 * digits with a valid EAN-13 check digit; anything else is rejected with a
 * field-level message that names the expected check digit.
 */
describe('barcode format', () => {
  it('accepts a valid EAN-13 and an empty value (empty means auto-generate)', () => {
    expect(isValidEan13('4006381333931')).toBe(true);
    expect(manualBarcodeFieldError('4006381333931')).toBeNull();
    // Blank is never an error — create auto-generates, edit keeps the code.
    expect(manualBarcodeFieldError('')).toBeNull();
    expect(manualBarcodeFieldError('   ')).toBeNull();
    expect(manualBarcodeFieldError(null)).toBeNull();
    expect(manualBarcodeFieldError(undefined)).toBeNull();
  });

  it('rejects a wrong check digit and names the expected one', () => {
    // 400638133393 checks to 1, so a trailing 7 is invalid.
    expect(computeEan13CheckDigit('400638133393')).toBe('1');
    expect(isValidEan13('4006381333937')).toBe(false);
    expect(manualBarcodeFieldError('4006381333937')).toBe('Invalid EAN-13 check digit — the last digit should be 1.');
  });

  it('rejects non-numeric and wrong-length values', () => {
    expect(manualBarcodeFieldError('40063813339a')).toBe('A barcode must be exactly 13 numeric digits.');
    expect(manualBarcodeFieldError('40063813393')).toBe('A barcode must be exactly 13 numeric digits.');
    expect(manualBarcodeFieldError('40063813339311')).toBe('A barcode must be exactly 13 numeric digits.');
    expect(isValidEan13('400638133393')).toBe(false);
  });

  it('builds a full code from a 12-digit payload with the check digit', () => {
    expect(buildEan13('400638133393')).toBe('4006381333931');
    // 12-digit payloads starting from the internal prefix stay in range.
    expect(buildEan13('200000000000')).toBe('2000000000008');
  });
});
