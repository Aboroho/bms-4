/**
 * Spreadsheet column addressing shared by the engine. Pure and client-safe.
 */

export const MAX_COLUMN_INDEX = 16383; // XFD (column 16384), the widest Google Sheets column.
export const MAX_MAPPINGS_PER_WORKSHEET = 200;

/** 0-based column index → A1 letters (0 → A, 25 → Z, 26 → AA). */
export function columnIndexToLetter(index: number): string {
  let remaining = index + 1;
  let letters = '';
  while (remaining > 0) {
    const remainder = (remaining - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return letters;
}

/** A1 letters → 0-based column index (-1 when not a valid column). */
export function columnLetterToIndex(letters: string): number {
  const normalized = letters.trim().toUpperCase();
  if (!/^[A-Z]+$/.test(normalized)) return -1;
  let value = 0;
  for (const ch of normalized) value = value * 26 + (ch.charCodeAt(0) - 64);
  return value - 1;
}
