/**
 * The single source of truth for the image upload size limit.
 *
 * The default is 5 MB (5,242,880 bytes). Deployments may override it with the
 * `MAX_UPLOAD_BYTES` environment variable, but the value is parsed defensively:
 * a missing, empty, whitespace-only, zero, negative or non-numeric value must
 * never disable uploads — it always falls back to the 5 MB default. (The
 * previous `Number(process.env.MAX_UPLOAD_BYTES ?? 5 * 1024 * 1024)` parsing
 * converted the empty string shipped in `.env.example` to 0 bytes, which
 * rejected every image as "too large".)
 *
 * This module is intentionally free of `server-only` and of any Node API so
 * client upload components can import the same default and the same message
 * helpers; only the `maxUploadBytes()` resolver reads the environment, and in
 * a browser bundle `process.env.MAX_UPLOAD_BYTES` is simply undefined, which
 * resolves to the default.
 */

/** 5 MB — the default and fallback upload limit, in bytes. */
export const DEFAULT_MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5_242_880

/**
 * Parses a raw `MAX_UPLOAD_BYTES` value safely.
 *
 * - `undefined` / `null` / empty / whitespace-only → default.
 * - A positive integer string (bytes) → that many bytes.
 * - Zero, negative, decimal, scientific or otherwise invalid → default.
 */
export function parseMaxUploadBytes(raw: string | undefined | null): number {
  if (typeof raw !== 'string') return DEFAULT_MAX_UPLOAD_BYTES;
  const trimmed = raw.trim();
  if (trimmed === '') return DEFAULT_MAX_UPLOAD_BYTES;
  if (!/^\d+$/.test(trimmed)) return DEFAULT_MAX_UPLOAD_BYTES;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0) return DEFAULT_MAX_UPLOAD_BYTES;
  return value;
}

/** The configured upload limit for this process, in bytes. Resolved per call. */
export function maxUploadBytes(): number {
  return parseMaxUploadBytes(process.env.MAX_UPLOAD_BYTES);
}

/** Human-readable limit: "5 MB", "1 MB", "512 KB", "820 bytes". */
export function formatUploadLimit(bytes: number): string {
  if (bytes >= 1024 * 1024 && bytes % (1024 * 1024) === 0) return `${bytes / (1024 * 1024)} MB`;
  if (bytes >= 1024 && bytes % 1024 === 0) return `${bytes / 1024} KB`;
  return `${bytes} bytes`;
}

/**
 * The one clear message every surface shows for an oversized image, always
 * stating the actual limit (e.g. "… must be 5 MB or smaller.").
 */
export function uploadSizeErrorMessage(limitBytes: number = DEFAULT_MAX_UPLOAD_BYTES): string {
  return `Image is too large — images must be ${formatUploadLimit(limitBytes)} or smaller.`;
}
