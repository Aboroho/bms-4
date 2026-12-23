import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Meta webhook authentication — GET verification and POST signature checking.
 *
 * Both comparisons are timing-safe. The POST signature is computed over the
 * EXACT raw request body bytes — never over re-serialized JSON — and failures
 * reveal nothing about why. Credentials are never logged here.
 */

export type WebhookVerificationOutcome =
  | { ok: true; challenge: string }
  | { ok: false; reason: 'NOT_CONFIGURED' | 'INVALID' };

function timingSafeStringEquals(expected: string, received: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  // timingSafeEqual requires equal lengths; hash both sides to keep the
  // comparison constant-time without leaking the expected length.
  const ha = createHmac('sha256', 'cmp').update(a).digest();
  const hb = createHmac('sha256', 'cmp').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Meta's GET verification protocol: `hub.mode=subscribe` with the configured
 * `hub.verify_token` must return the exact `hub.challenge` as plain text.
 */
export function verifyWebhookSubscription(params: {
  mode: string | null;
  verifyToken: string | null;
  challenge: string | null;
  configuredToken: string | null;
}): WebhookVerificationOutcome {
  if (!params.configuredToken) return { ok: false, reason: 'NOT_CONFIGURED' };
  if (params.mode !== 'subscribe' || !params.verifyToken || !params.challenge) {
    return { ok: false, reason: 'INVALID' };
  }
  if (!timingSafeStringEquals(params.configuredToken, params.verifyToken)) {
    return { ok: false, reason: 'INVALID' };
  }
  return { ok: true, challenge: params.challenge };
}

/** Computes the expected `X-Hub-Signature-256` value for raw body bytes. */
export function metaWebhookSignature(rawBody: Uint8Array | Buffer, appSecret: string): string {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`;
}

/**
 * Validates the `X-Hub-Signature-256` header against the raw request bytes
 * using HMAC-SHA256 with the App Secret and a timing-safe comparison.
 */
export function verifyWebhookSignature(params: {
  rawBody: Uint8Array | Buffer;
  signatureHeader: string | null;
  appSecret: string | null;
}): { ok: true } | { ok: false; reason: 'NOT_CONFIGURED' | 'MISSING' | 'INVALID' } {
  if (!params.appSecret) return { ok: false, reason: 'NOT_CONFIGURED' };
  if (!params.signatureHeader) return { ok: false, reason: 'MISSING' };
  const received = params.signatureHeader.trim();
  if (!received.startsWith('sha256=')) return { ok: false, reason: 'INVALID' };
  const expected = metaWebhookSignature(params.rawBody, params.appSecret);
  const expectedBytes = Buffer.from(expected, 'utf8');
  const receivedBytes = Buffer.from(received, 'utf8');
  if (expectedBytes.length !== receivedBytes.length) return { ok: false, reason: 'INVALID' };
  return timingSafeEqual(expectedBytes, receivedBytes) ? { ok: true } : { ok: false, reason: 'INVALID' };
}
