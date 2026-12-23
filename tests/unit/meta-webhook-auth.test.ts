import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  metaWebhookSignature,
  verifyWebhookSignature,
  verifyWebhookSubscription,
} from '@/features/communications/infrastructure/meta-webhook-auth';

/*
 * Meta webhook authentication: the GET verification handshake and the POST
 * X-Hub-Signature-256 check. Both use timing-safe comparisons; the signature
 * is computed over the exact raw body bytes, so any mutation of the body —
 * even re-serializing identical JSON differently — must fail verification.
 */

const SECRET = 'test-app-secret';

describe('webhook GET verification', () => {
  it('returns the exact challenge for a valid subscribe request', () => {
    const outcome = verifyWebhookSubscription({
      mode: 'subscribe',
      verifyToken: 'my-verify-token',
      challenge: '1158201444',
      configuredToken: 'my-verify-token',
    });
    expect(outcome).toEqual({ ok: true, challenge: '1158201444' });
  });

  it('rejects a wrong token, a wrong mode and missing parameters', () => {
    expect(verifyWebhookSubscription({ mode: 'subscribe', verifyToken: 'wrong', challenge: 'c', configuredToken: 'expected' })).toEqual({
      ok: false,
      reason: 'INVALID',
    });
    expect(verifyWebhookSubscription({ mode: 'unsubscribe', verifyToken: 't', challenge: 'c', configuredToken: 't' })).toEqual({
      ok: false,
      reason: 'INVALID',
    });
    expect(verifyWebhookSubscription({ mode: 'subscribe', verifyToken: null, challenge: 'c', configuredToken: 't' })).toEqual({
      ok: false,
      reason: 'INVALID',
    });
    expect(verifyWebhookSubscription({ mode: 'subscribe', verifyToken: 't', challenge: null, configuredToken: 't' })).toEqual({
      ok: false,
      reason: 'INVALID',
    });
    // Length differences must not crash the timing-safe comparison.
    expect(verifyWebhookSubscription({ mode: 'subscribe', verifyToken: 'short', challenge: 'c', configuredToken: 'a-much-longer-token' })).toEqual({
      ok: false,
      reason: 'INVALID',
    });
  });

  it('reports an unconfigured deployment distinctly', () => {
    expect(verifyWebhookSubscription({ mode: 'subscribe', verifyToken: 't', challenge: 'c', configuredToken: null })).toEqual({
      ok: false,
      reason: 'NOT_CONFIGURED',
    });
  });
});

describe('webhook POST signature (X-Hub-Signature-256)', () => {
  const body = new TextEncoder().encode(JSON.stringify({ object: 'page', entry: [] }));

  it('accepts a signature computed over the exact raw bytes with the App Secret', () => {
    const signature = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
    expect(verifyWebhookSignature({ rawBody: body, signatureHeader: signature, appSecret: SECRET })).toEqual({ ok: true });
    expect(metaWebhookSignature(body, SECRET)).toBe(signature);
  });

  it('rejects a signature for a different body, a different secret, and malformed headers', () => {
    const signature = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
    // One changed byte invalidates the signature — raw-body validation, never re-serialized JSON.
    const mutated = new TextEncoder().encode(`${JSON.stringify({ object: 'page', entry: [] })} `);
    expect(verifyWebhookSignature({ rawBody: mutated, signatureHeader: signature, appSecret: SECRET })).toEqual({ ok: false, reason: 'INVALID' });
    // Wrong secret.
    expect(verifyWebhookSignature({ rawBody: body, signatureHeader: signature, appSecret: 'other-secret' })).toEqual({ ok: false, reason: 'INVALID' });
    // Missing / malformed headers.
    expect(verifyWebhookSignature({ rawBody: body, signatureHeader: null, appSecret: SECRET })).toEqual({ ok: false, reason: 'MISSING' });
    expect(verifyWebhookSignature({ rawBody: body, signatureHeader: 'sha1=abc', appSecret: SECRET })).toEqual({ ok: false, reason: 'INVALID' });
    expect(verifyWebhookSignature({ rawBody: body, signatureHeader: 'sha256=deadbeef', appSecret: SECRET })).toEqual({ ok: false, reason: 'INVALID' });
    // No App Secret configured on the deployment.
    expect(verifyWebhookSignature({ rawBody: body, signatureHeader: signature, appSecret: null })).toEqual({ ok: false, reason: 'NOT_CONFIGURED' });
  });
});

describe('env-driven configuration', () => {
  const ORIGINAL = { ...process.env };
  beforeEach(() => {
    delete process.env.META_APP_SECRET;
  });
  afterEach(() => {
    process.env = { ...ORIGINAL };
  });

  it('treats a missing verify token as not configured', () => {
    expect(verifyWebhookSubscription({ mode: 'subscribe', verifyToken: 't', challenge: 'c', configuredToken: null }).ok).toBe(false);
  });
});
