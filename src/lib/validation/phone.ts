/**
 * Bangladesh phone normalisation.
 * Accepts 01XXXXXXXXX, 8801XXXXXXXXX, +8801XXXXXXXXX (with optional spaces or
 * dashes) and stores the canonical national form 01XXXXXXXXX.
 *
 * Bengali digits (০১২৩৪৫৬৭৮৯) are accepted everywhere an English-digit
 * number is: they are converted to English digits BEFORE any matching or
 * validation runs, so the stored/canonical number is always English digits
 * and no validation rule is relaxed — the same regexes decide.
 */

/** The Bengali numerals ০ ১ ২ ৩ ৪ ৫ ৬ ৭ ৮ ৯, in numeric order. */
const BENGALI_DIGITS = '০১২৩৪৫৬৭৮৯';

/** True when the string contains at least one Bengali numeral. */
export function containsBengaliDigits(input: string): boolean {
  return /[\u09E6-\u09EF]/.test(input);
}

/**
 * Bengali digits → English digits. Every other character (spaces, hyphens,
 * parentheses, `+`, letters, anything else) is preserved untouched, and the
 * conversion is one code point per digit, so the result has exactly the same
 * length as the input — callers can rely on that to keep caret positions.
 */
export function bengaliToEnglishDigits(input: string): string {
  let result = '';
  let changed = false;
  for (const character of input) {
    const digit = BENGALI_DIGITS.indexOf(character);
    if (digit >= 0) {
      result += String(digit);
      changed = true;
    } else {
      result += character;
    }
  }
  return changed ? result : input;
}

/** English digits → Bengali digits, for UI display references. */
export function toBengaliDigits(input: string): string {
  let result = '';
  for (const character of input) {
    result += /^\d$/.test(character) ? BENGALI_DIGITS[Number(character)] : character;
  }
  return result;
}

export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  // Bengali digits first: everything below (separator stripping, prefix
  // matching, canonical form) sees plain English digits.
  const cleaned = bengaliToEnglishDigits(input).replace(/[\s\-()]/g, '');
  if (!cleaned) return null;
  const match = /^(?:\+?880|0)(1[3-9]\d{8})$/.exec(cleaned);
  if (match) return `0${match[1]}`;
  // Already-national numbers with operators handled by the generic rule below
  if (/^01[3-9]\d{8}$/.test(cleaned)) return cleaned;
  return cleaned.startsWith('+') ? cleaned : cleaned;
}

export function isValidPhone(input: string | null | undefined): boolean {
  const normalized = normalizePhone(input);
  if (!normalized) return false;
  return /^01[3-9]\d{8}$/.test(normalized);
}

export function formatPhone(input: string | null | undefined): string {
  const normalized = normalizePhone(input);
  if (!normalized) return '—';
  if (/^01[3-9]\d{8}$/.test(normalized)) {
    return `${normalized.slice(0, 5)}-${normalized.slice(5)}`;
  }
  return normalized;
}
