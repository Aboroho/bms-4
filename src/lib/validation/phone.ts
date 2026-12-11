/**
 * Bangladesh phone normalisation.
 * Accepts 01XXXXXXXXX, 8801XXXXXXXXX, +8801XXXXXXXXX (with optional spaces or
 * dashes) and stores the canonical national form 01XXXXXXXXX.
 */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const cleaned = input.replace(/[\s\-()]/g, '');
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
