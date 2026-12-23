import 'server-only';

import { prisma } from '@/lib/db';
import { ApiRequestError } from '@/lib/api/http';

/**
 * Fixed-window, DB-backed rate limiting for public Ecommerce endpoints.
 *
 * Counters live in `EcommerceRateLimitCounter`, so limits hold across every
 * process without Redis/Kafka. Keys are namespaced by purpose and site (never
 * trusting a client-supplied identity beyond hashing it into the key), and old
 * windows are cleaned opportunistically. The limiter fails OPEN on storage
 * errors — a rate-limit outage must never take checkout down — but logs no
 * request contents.
 */

export type RateLimitRule = {
  /** Namespace, e.g. 'login', 'password-reset', 'review', 'wishlist', 'checkout', 'tracking'. */
  name: string;
  /** Maximum requests allowed per window. */
  limit: number;
  /** Window length in seconds. */
  windowSeconds: number;
};

export const ECOMMERCE_RATE_LIMITS = {
  login: { name: 'login', limit: 10, windowSeconds: 300 },
  register: { name: 'register', limit: 10, windowSeconds: 3600 },
  passwordReset: { name: 'password-reset', limit: 5, windowSeconds: 900 },
  passwordResetConfirm: { name: 'password-reset-confirm', limit: 10, windowSeconds: 900 },
  reviewSubmit: { name: 'review-submit', limit: 5, windowSeconds: 3600 },
  wishlistWrite: { name: 'wishlist-write', limit: 60, windowSeconds: 300 },
  checkout: { name: 'checkout', limit: 20, windowSeconds: 300 },
  guestTracking: { name: 'guest-tracking', limit: 30, windowSeconds: 300 },
} as const satisfies Record<string, RateLimitRule>;

function windowStartFor(now: Date, windowSeconds: number): Date {
  const ms = windowSeconds * 1000;
  return new Date(Math.floor(now.getTime() / ms) * ms);
}

/**
 * Consumes one unit for `identity` under `rule`. Throws 429 RATE_LIMITED when
 * the window's budget is exhausted. `identity` should be a stable, opaque
 * subject (siteId + phone/email/code/IP fragment) — it is never stored raw in
 * logs, only hashed into the key by the caller when sensitive.
 */
export async function enforceEcommerceRateLimit(rule: RateLimitRule, identity: string): Promise<void> {
  const now = new Date();
  const windowStart = windowStartFor(now, rule.windowSeconds);
  const key = `${rule.name}:${identity}`.slice(0, 200);
  let count: number;
  try {
    const counter = await prisma.ecommerceRateLimitCounter.upsert({
      where: { key_windowStart: { key, windowStart } },
      create: { key, windowStart, count: 1 },
      update: { count: { increment: 1 } },
    });
    count = counter.count;
    // Opportunistic cleanup of expired windows (never blocks the request path).
    if (count === 1 && Math.random() < 0.02) {
      void prisma.ecommerceRateLimitCounter.deleteMany({ where: { windowStart: { lt: new Date(now.getTime() - 24 * 3600 * 1000) } } }).catch(() => undefined);
    }
  } catch {
    return; // fail open — rate limiting must never break checkout/login
  }
  if (count > rule.limit) {
    throw new ApiRequestError(429, 'RATE_LIMITED', 'Too many requests. Please wait and try again.');
  }
}
