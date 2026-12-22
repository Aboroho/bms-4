
import { can } from '@/lib/auth/authorize';/**
 * Turns an exception into something a shop-floor user can act on.
 *
 * Server actions and client handlers can throw anything: a Prisma constraint
 * violation, a dropped fetch, a Zod issue, a `TypeError` from a bad assumption.
 * Printing `error.message` put SQL fragments, model names and stack-ish text in
 * front of staff, which reads as a broken app and leaks internals. Domain errors
 * that were written for humans still pass through; everything that looks like
 * machinery is logged for developers and replaced with a plain sentence.
 */

const TECHNICAL_PATTERNS = [
  /\bprisma\b/i,
  /\bp\d{4}\b/, // Prisma error codes (P2002, P2025)
  /\bsql\b/i,
  /\bselect\b[\s\S]{0,80}\bfrom\b/i,
  /\binsert into\b/i,
  /\bupdate\b[\s\S]{0,40}\bset\b/i,
  /\brelation\b|\bcolumn\b|\bconstraint\b|\bviolates\b/i,
  /\binvalid input syntax\b|\bdoes not exist\b/i,
  /\bat\s+\S+\.(ts|tsx|js):\d+/,
  /\b(TypeError|ReferenceError|SyntaxError)\b/,
  /\b(ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed)\b/i,
  /\bstack\b/i,
];

export function isTechnicalMessage(message: string): boolean {
  return TECHNICAL_PATTERNS.some((pattern) => pattern.test(message));
}

export function userFacingError(
  error: unknown,
  fallback = 'Something went wrong and nothing was saved. Please try again.',
): string {
  const raw =
    typeof error === 'string'
      ? error
      : error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
        ? error.message
        : '';
  const message = raw.trim();

  if (!message || message.length > 240 || isTechnicalMessage(message)) {
    if (process.env.NODE_ENV !== 'production') {
      console.error('[user-facing-error] hidden technical message:', error);
    }
    return fallback;
  }
  return message;
}
