import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { normalizeSteadfastStatus, verifyWebhookSignature } from '@/integrations/courier/steadfast-client';

describe('courier status normalisation', () => {
  it('maps Steadfast delivery statuses onto the courier enum', () => {
    expect(normalizeSteadfastStatus('delivered')).toBe('DELIVERED');
    expect(normalizeSteadfastStatus('delivered')).toBe('DELIVERED');
    expect(normalizeSteadfastStatus('delivered_approval_pending')).toBe('UNKNOWN');
    expect(normalizeSteadfastStatus('partial_delivered')).toBe('PARTIAL_DELIVERED');
    expect(normalizeSteadfastStatus('cancelled')).toBe('CANCELLED');
    expect(normalizeSteadfastStatus('hold')).toBe('UNKNOWN');
    expect(normalizeSteadfastStatus('in_review')).toBe('BOOKED');
    expect(normalizeSteadfastStatus('pending')).toBe('BOOKED');
    expect(normalizeSteadfastStatus('returned')).toBe('RETURNED');
    expect(normalizeSteadfastStatus('')).toBe('UNKNOWN');
  });
});

describe('webhook signature verification', () => {
  const secret = 'webhook-secret';
  const payload = JSON.stringify({ consignment_id: 42, status: 'delivered' });

  it('accepts a correct HMAC signature', () => {
    const signature = createHmac('sha256', secret).update(payload).digest('hex');
    expect(verifyWebhookSignature(secret, payload, signature)).toBe(true);
    expect(verifyWebhookSignature(secret, payload, `sha256=${signature}`)).toBe(true);
  });

  it('rejects a wrong or missing signature', () => {
    expect(verifyWebhookSignature(secret, payload, 'deadbeef')).toBe(false);
    expect(verifyWebhookSignature(secret, payload, null)).toBe(false);
    expect(verifyWebhookSignature(null, payload, 'x')).toBe(false);
  });

  it('rejects a signature computed with a different secret', () => {
    const signature = createHmac('sha256', 'other-secret').update(payload).digest('hex');
    expect(verifyWebhookSignature(secret, payload, signature)).toBe(false);
  });
});
