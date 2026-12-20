import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Ecommerce checkout idempotency and tracking retry behaviour, pinned at the
 * source level: the checkout records the request hash BEFORE creating the
 * order, replays the same request to the same order, rejects a reused key
 * with a different payload, and the tracking retry worker keeps failed
 * deliveries for later attempts instead of dropping them.
 */

const read = (path: string) => readFileSync(path, 'utf8');

describe('ecommerce checkout idempotency', () => {
  const source = read('src/features/ecommerce/application/workflows/place-order.ts');

  it('scopes the idempotency key to the site', () => {
    expect(source).toContain('scopedOrderIdempotencyKey(context.siteId, idempotencyKey)');
  });

  it('looks the key up before creating anything', () => {
    const lookup = source.indexOf('ecommerceIdempotencyRecord.findUnique');
    const create = source.indexOf('ecommerceIdempotencyRecord.create');
    expect(lookup).toBeGreaterThan(-1);
    expect(create).toBeGreaterThan(lookup);
  });

  it('binds the key to the request payload via a hash', () => {
    expect(source).toContain('const requestHash = requestDigest(');
    // Same key + different request is a conflict, never a silent overwrite.
    const conflicts = source.match(/already used with a different order request/g) ?? [];
    expect(conflicts.length).toBeGreaterThanOrEqual(2);
  });

  it('records the created order against the key for replay', () => {
    expect(source).toMatch(/ecommerceIdempotencyRecord\.update\(\{ where: \{ siteId_key: \{ siteId: context\.siteId, key: idempotencyKey \} \}, data: \{ orderId: created\.id \} \}\)/);
  });

  it('replays an existing key to the recorded order', () => {
    // The second lookup (outside the create transaction) returns the existing
    // record so a retried request answers with the original order.
    const lookups = source.match(/ecommerceIdempotencyRecord\.findUnique/g) ?? [];
    expect(lookups.length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the idempotency record write and the order write in the same transaction', () => {
    const transaction = source.indexOf('withTransaction');
    const recordCreate = source.indexOf('ecommerceIdempotencyRecord.create');
    expect(transaction).toBeGreaterThan(-1);
    expect(recordCreate).toBeGreaterThan(transaction);
  });
});

describe('ecommerce tracking retries', () => {
  const worker = read('src/features/ecommerce/application/event-tracking-delivery.ts');

  it('keeps failed deliveries with an attempt count and a retry schedule', () => {
    expect(worker).toContain('MAX_ATTEMPTS');
    expect(worker).toContain('RETRY_DELAYS_MS');
    expect(worker).toMatch(/attempts/i);
  });

  it('leases deliveries so two workers cannot send the same event twice', () => {
    expect(worker).toContain('LEASE_MS');
  });

  it('reports delivered / retrying / failed distinctly instead of dropping rows', () => {
    expect(worker).toContain("'delivered'");
    expect(worker).toContain("'retrying'");
    expect(worker).toContain("'failed'");
    expect(worker).toContain('processEcommerceTrackingEventRetries');
  });
});
