import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

let handleEcommerceApiRequest: (request: Request, path: string[]) => Promise<Response>;
let cryptoHelpers: typeof import('@/features/ecommerce/credentials');
let ecommercePrisma: typeof import('@/lib/db')['prisma'];

beforeAll(async () => {
  const oldDatabaseUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL ??= 'postgresql://unit:unit@127.0.0.1:5432/bms_unit_test';
  process.env.ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY = '4d70a2c9f85b3e61d4c02a78ef9b51364a7c0d2e5f9183b6a4c07d9e2f5b8163';
  const api = await import('@/lib/ecommerce/api');
  cryptoHelpers = await import('@/features/ecommerce/credentials');
  ecommercePrisma = (await import('@/lib/db')).prisma;
  handleEcommerceApiRequest = api.handleEcommerceApiRequest;
  if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = oldDatabaseUrl;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Ecommerce API authentication and credentials', () => {
  it('serves the versioned OpenAPI contract without a site credential', async () => {
    const response = await handleEcommerceApiRequest(new Request('https://example.test/api/ecommerce/v1/openapi.json'), ['openapi.json']);
    const spec = await response.json() as { openapi: string; paths: Record<string, unknown> };
    expect(response.status).toBe(200);
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.paths).toHaveProperty('/orders');
    expect(spec.paths).toHaveProperty('/inventory/availability');
    expect(spec.paths).toHaveProperty('/carts/{cartId}/coupon');
    expect(spec.paths).toHaveProperty('/tracking/events/batch');
    expect(spec.paths).toHaveProperty('/feeds/meta');
    const feed = spec.paths['/feeds/meta'] as { get?: { security?: Array<Record<string, string[]>> } };
    expect(feed.get?.security).toEqual([{ feedToken: [] }, { feedTokenHeader: [] }]);
    const cartCoupon = spec.paths['/carts/{cartId}/coupon'] as { delete?: unknown };
    expect(cartCoupon.delete).toBeDefined();
  });

  it('rejects requests without a credential before reading request site identifiers', async () => {
    const request = new Request('https://example.test/api/ecommerce/v1/config?siteId=other-site');
    const response = await handleEcommerceApiRequest(request, ['config']);
    const payload = await response.json() as { ok: boolean; error: { code: string } };
    expect(response.status).toBe(401);
    expect(payload.ok).toBe(false);
    expect(payload.error.code).toBe('UNAUTHENTICATED');
  });

  it('requires a dedicated feed token and never falls back to a site API key', async () => {
    const secret = cryptoHelpers.createApiCredentialSecret('live');
    const response = await handleEcommerceApiRequest(new Request('https://example.test/api/ecommerce/v1/feeds/meta', {
      headers: { authorization: `Bearer ${secret}` },
    }), ['feeds', 'meta']);
    const payload = await response.json() as { ok: boolean; error: { code: string } };
    expect(response.status).toBe(401);
    expect(payload.error.code).toBe('UNAUTHENTICATED');
  });

  it('rejects malformed API keys without looking up a request-provided site', async () => {
    const request = new Request('https://example.test/api/ecommerce/v1/config', {
      headers: { authorization: 'Bearer ec_live_not-a-valid-site-key' },
    });
    const response = await handleEcommerceApiRequest(request, ['config']);
    expect(response.status).toBe(401);
  });

  it('binds a valid credential to its stored site and ignores request-provided site IDs', async () => {
    const secret = cryptoHelpers.createApiCredentialSecret('live');
    const now = new Date();
    const boundSite = {
      id: 'site-bound-to-key',
      name: 'Bound shop',
      slug: 'bound-shop',
      publicBaseUrl: null,
      isActive: true,
      createdAt: now,
      updatedAt: now,
      configuration: {
        siteId: 'site-bound-to-key',
        orderStoreId: null,
        allowLowStockOrders: true,
        currency: 'BDT',
        codEnabled: true,
        guestCheckoutEnabled: true,
        defaultDeliveryCharge: '0.00',
        freeShippingThreshold: null,
        shippingRules: { districtCharges: {} },
        catalogMode: 'ALL_ACTIVE',
        metaFeedEnabled: false,
        metaFeedTitle: null,
        metaFeedDescription: null,
        trackingWebhookUrl: null,
        trackingWebhookSecret: null,
        version: 0,
        createdAt: now,
        updatedAt: now,
      },
      stores: [],
    };
    const findCredential = vi.spyOn(ecommercePrisma.ecommerceApiCredential, 'findUnique')
      .mockResolvedValue({
        id: 'credential-1',
        siteId: boundSite.id,
        label: 'unit test',
        keyPrefix: secret.slice(0, 16),
        secretHash: cryptoHelpers.sha256(secret),
        secretCiphertext: null,
        scopes: ['read'],
        isTest: false,
        createdById: null,
        createdByName: null,
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
        createdAt: now,
        site: boundSite,
      } as never);
    const updateLastUsed = vi.spyOn(ecommercePrisma.ecommerceApiCredential, 'updateMany').mockResolvedValue({ count: 1 });

    const context = await cryptoHelpers.authenticateEcommerceRequest(new Request(
      'https://bms.example/api/ecommerce/v1/config?siteId=attacker-selected-site',
      { headers: { authorization: `Bearer ${secret}` } },
    ));

    expect(context.siteId).toBe('site-bound-to-key');
    expect(context.site.id).toBe('site-bound-to-key');
    expect(context.scopes.has('read')).toBe(true);
    expect(findCredential).toHaveBeenCalledWith(expect.objectContaining({ where: { secretHash: cryptoHelpers.sha256(secret) } }));
    expect(updateLastUsed).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'credential-1', revokedAt: null } }));
  });

  it('authenticates Meta feed tokens from the query or header using only the stored hash', async () => {
    const token = `ec_feed_${'A'.repeat(43)}`;
    const tokenHash = cryptoHelpers.sha256(token);
    const findSite = vi.spyOn(ecommercePrisma.ecommerceSite, 'findFirst').mockResolvedValue({
      id: 'feed-site', name: 'Feed shop', slug: 'feed-shop', publicBaseUrl: 'https://shop.example.test', isActive: true,
      configuration: { siteId: 'feed-site', feedTokenHash: tokenHash, metaFeedEnabled: true }, stores: [],
    } as never);
    const queryContext = await cryptoHelpers.authenticateEcommerceFeedRequest(new Request(`https://bms.example/api/ecommerce/v1/feeds/meta?token=${encodeURIComponent(token)}`));
    const headerContext = await cryptoHelpers.authenticateEcommerceFeedRequest(new Request('https://bms.example/api/ecommerce/v1/feeds/meta?token=', {
      headers: { 'x-ecommerce-feed-token': token },
    }));
    expect(queryContext.siteId).toBe('feed-site');
    expect(headerContext.siteId).toBe('feed-site');
    expect(findSite).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: { isActive: true, configuration: { is: { feedTokenHash: tokenHash, metaFeedEnabled: true } } } }));
    expect(findSite).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { isActive: true, configuration: { is: { feedTokenHash: tokenHash, metaFeedEnabled: true } } } }));
  });

  it('creates random site credential strings and hashes only the presented value', () => {
    const first = cryptoHelpers.createApiCredentialSecret('live');
    const second = cryptoHelpers.createApiCredentialSecret('live');
    expect(first).toMatch(/^ec_live_[A-Za-z0-9_-]{43}$/);
    expect(first).not.toBe(second);
    expect(cryptoHelpers.sha256(first)).toHaveLength(64);
    expect(cryptoHelpers.sha256(first)).not.toBe(first);
  });

  it('encrypts and authenticates Ecommerce secrets with AES-256-GCM', () => {
    const secret = 'tracking-webhook-secret-that-is-never-returned';
    const encrypted = cryptoHelpers.encryptEcommerceSecret(secret);
    expect(encrypted).toMatch(/^bms-ecommerce:v1:/);
    expect(encrypted).not.toContain(secret);
    expect(cryptoHelpers.decryptEcommerceSecret(encrypted)).toBe(secret);
    const prefixedPlaintext = 'bms-ecommerce:v1:customer-supplied-plaintext';
    const prefixedCiphertext = cryptoHelpers.encryptEcommerceSecret(prefixedPlaintext);
    expect(prefixedCiphertext).not.toBe(prefixedPlaintext);
    expect(cryptoHelpers.decryptEcommerceSecret(prefixedCiphertext)).toBe(prefixedPlaintext);
    expect(() => cryptoHelpers.decryptEcommerceSecret(encrypted.replace(/\.[^.]+$/, '.invalid'))).toThrow();
  });
});
