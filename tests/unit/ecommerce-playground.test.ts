import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEcommercePlaygroundRoutes } from '@/features/ecommerce/shared';

const mocks = vi.hoisted(() => {
  class TestApiRequestError extends Error {
    status: number;
    code: string;
    fieldErrors?: Record<string, string[]>;
    constructor(status: number, code: string, message: string, fieldErrors?: Record<string, string[]>) {
      super(message);
      this.status = status;
      this.code = code;
      this.fieldErrors = fieldErrors;
    }
  }
  const user = { id: 'admin-1', name: 'Admin', isSuperAdmin: true, permissions: new Set(['ecommerce.playground']) };
  return {
    ApiRequestError: TestApiRequestError,
    user,
    requireApiUser: vi.fn(async () => user),
    requireApiPermission: vi.fn(),
    createCredential: vi.fn(async () => ({ secret: `ec_test_${'T'.repeat(43)}`, credentialId: 'temporary-credential' })),
    deleteCredential: vi.fn(async () => undefined),
    getSiteAdmin: vi.fn(async () => ({ id: 'site-1', name: 'Test site', slug: 'test-site', isActive: true })),
    handleApi: vi.fn(),
  };
});

vi.mock('@/lib/api/http', () => ({
  ApiRequestError: mocks.ApiRequestError,
  apiFailure: (code: string, message: string, status: number, options?: { fieldErrors?: Record<string, string[]> }) =>
    Response.json({ ok: false, error: { code, message, ...options } }, { status }),
  apiSuccess: (data: unknown, status = 200) => Response.json({ ok: true, data }, { status }),
  requireApiUser: mocks.requireApiUser,
  requireApiPermission: mocks.requireApiPermission,
}));
vi.mock('@/lib/api/cors', () => ({ withApiCors: (handler: (request: Request) => Response | Promise<Response>) => handler }));
vi.mock('@/lib/ecommerce/api', () => ({ handleEcommerceApiRequest: mocks.handleApi }));
vi.mock('@/features/ecommerce/server', () => ({
  createShortLivedPlaygroundCredential: mocks.createCredential,
  deleteShortLivedPlaygroundCredential: mocks.deleteCredential,
  getEcommerceSiteAdmin: mocks.getSiteAdmin,
}));

let post: (request: Request) => Promise<Response>;

beforeEach(async () => {
  vi.clearAllMocks();
  ({ POST: post } = await import('@/app/api/ecommerce/v1/admin/playground/route'));
});

afterEach(() => {
  vi.resetModules();
});

function request(body: unknown): Request {
  return new Request('https://bms.example/api/ecommerce/v1/admin/playground', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('Ecommerce admin API playground safety', () => {
  it('rejects feed paths and unknown query keys before creating a temporary API credential', async () => {
    const feed = await post(request({ siteId: 'site-1', path: 'feeds/meta?token=ec_feed_secret' }));
    const unknownQuery = await post(request({ siteId: 'site-1', path: 'catalog/products?token=ec_feed_secret' }));
    expect(feed.status).toBe(422);
    expect(unknownQuery.status).toBe(422);
    expect(mocks.createCredential).not.toHaveBeenCalled();
    expect(mocks.handleApi).not.toHaveBeenCalled();
  });

  it('accepts every OpenAPI catalog operation through the proxy with its sample path and required query names', async () => {
    mocks.handleApi.mockImplementation(async () => Response.json({ ok: true, data: { accepted: true } }));
    const queryExamples: Record<string, string> = {
      q: 'shoes', code: 'ORDER-100', phone: '01712345678', state: 'opaque-state',
      paymentID: 'payment-1', status: 'success', signature: 'provider-signature',
    };

    for (const route of getEcommercePlaygroundRoutes()) {
      const query = new URLSearchParams();
      for (const parameter of route.parameters.filter((entry) => entry.in === 'query' && entry.required)) {
        query.set(parameter.name, queryExamples[parameter.name] ?? 'sample-value');
      }
      const path = `${route.path}${query.size ? `?${query.toString()}` : ''}`;
      const body = route.body ? JSON.parse(route.body) as unknown : undefined;
      const response = await post(request({
        siteId: 'site-1',
        path,
        method: route.method,
        ...(body !== undefined ? { body } : {}),
        ...(route.parameters.some((parameter) => parameter.in === 'header' && parameter.name.toLowerCase() === 'idempotency-key') ? { idempotencyKey: 'openapi-playground-key' } : {}),
        ...(route.template === '/feeds/meta' ? { feedToken: `ec_feed_${'F'.repeat(43)}` } : {}),
        ...(route.template.startsWith('/tracking/') && route.method === 'POST' ? { publicTrackingKey: `ec_track_${'T'.repeat(43)}`, storefrontOrigin: 'https://shop.example.test' } : {}),
        ...(route.unavailableWithTestCredential ? { apiKey: `ec_live_${'L'.repeat(43)}` } : {}),
        confirmedWrite: route.method !== 'GET' || route.requiresConfirmation,
      }));
      expect(response.status, `${route.id} through playground proxy`).toBe(200);
    }

    expect(mocks.handleApi).toHaveBeenCalledTimes(getEcommercePlaygroundRoutes().length);
  });

  it('requires server-enforced confirmation for writes and the state-changing bKash GET callback', async () => {
    const response = await post(request({ siteId: 'site-1', path: 'orders', method: 'POST', body: {} }));
    const callback = await post(request({ siteId: 'site-1', path: 'payments/bkash/callback?state=one-time-state&paymentID=payment-1&status=success&signature=provider-signature' }));
    expect(response.status).toBe(400);
    expect(callback.status).toBe(400);
    expect(mocks.createCredential).not.toHaveBeenCalled();
    expect(mocks.handleApi).not.toHaveBeenCalled();
  });

  it('resolves static routes before overlapping parameterized routes and validates their declared queries', async () => {
    mocks.handleApi.mockResolvedValue(Response.json({ ok: true, data: { status: 'PENDING' } }));
    const response = await post(request({ siteId: 'site-1', path: 'orders/track?code=ORDER-100&phone=01712345678' }));

    expect(response.status).toBe(200);
    const forwarded = mocks.handleApi.mock.calls[0]?.[0] as Request;
    expect(new URL(forwarded.url).pathname).toBe('/api/ecommerce/v1/orders/track');
    expect(new URL(forwarded.url).searchParams.get('phone')).toBe('01712345678');
  });

  it('allows the public tracking config, payment methods, and confirmed bKash route through the proxy', async () => {
    mocks.handleApi.mockImplementation(async () => Response.json({ ok: true, data: { status: 'PENDING' } }));

    const trackingConfig = await post(request({ siteId: 'site-1', path: 'tracking/config' }));
    const paymentMethods = await post(request({ siteId: 'site-1', path: 'payments/methods' }));
    const feed = await post(request({ siteId: 'site-1', path: 'feeds/meta', feedToken: `ec_feed_${'F'.repeat(43)}` }));
    const heartbeat = await post(request({
      siteId: 'site-1', path: 'tracking/heartbeat', method: 'POST',
      body: { visitorId: 'v'.repeat(24), sessionId: 's'.repeat(24) },
      publicTrackingKey: `ec_track_${'T'.repeat(43)}`, storefrontOrigin: 'https://shop.example.test',
      confirmedWrite: true,
    }));
    const callback = await post(request({
      siteId: 'site-1',
      path: 'payments/bkash/callback?state=one-time-state&paymentID=payment-1&status=success&signature=provider-signature',
      method: 'GET',
      confirmedWrite: true,
    }));
    const bkash = await post(request({
      siteId: 'site-1',
      path: 'payments/bkash',
      method: 'POST',
      body: JSON.parse(getEcommercePlaygroundRoutes().find((route) => route.id === 'POST /payments/bkash')!.body) as unknown,
      idempotencyKey: 'playground-idempotency-key',
      apiKey: `ec_live_${'L'.repeat(43)}`,
      confirmedWrite: true,
    }));

    expect(trackingConfig.status).toBe(200);
    expect(paymentMethods.status).toBe(200);
    expect(feed.status).toBe(200);
    expect(heartbeat.status).toBe(200);
    expect(callback.status).toBe(200);
    expect(bkash.status).toBe(200);
    const forwarded = mocks.handleApi.mock.calls.map(([requestValue]) => requestValue as Request);
    expect(forwarded.map((forwardedRequest) => new URL(forwardedRequest.url).pathname)).toEqual([
      '/api/ecommerce/v1/tracking/config',
      '/api/ecommerce/v1/payments/methods',
      '/api/ecommerce/v1/feeds/meta',
      '/api/ecommerce/v1/tracking/heartbeat',
      '/api/ecommerce/v1/payments/bkash/callback',
      '/api/ecommerce/v1/payments/bkash',
    ]);
    expect(forwarded[2]?.headers.get('x-ecommerce-feed-token')).toBe(`ec_feed_${'F'.repeat(43)}`);
    expect(forwarded[3]?.headers.get('x-ecommerce-public-tracking-key')).toBe(`ec_track_${'T'.repeat(43)}`);
    expect(forwarded[3]?.headers.get('origin')).toBe('https://shop.example.test');
    expect(new URL(forwarded[4]!.url).searchParams.get('signature')).toBe('provider-signature');
    // A provider callback is never given an API key — it is not API-key authenticated,
    // so the proxy must not attach one.
    expect(forwarded[4]?.headers.get('authorization')).toBeNull();
    expect(forwarded[5]?.headers.get('idempotency-key')).toBe('playground-idempotency-key');
    expect(forwarded[5]?.headers.get('authorization')).toBe(`Bearer ec_live_${'L'.repeat(43)}`);
    // Four, not five: the provider callback is not API-key authenticated, so no
    // temporary credential is created for it.
    expect(mocks.createCredential).toHaveBeenCalledTimes(4);
  });

  it('routes OpenAPI-listed feed and public visitor operations with dedicated credentials and safe headers', async () => {
    mocks.handleApi.mockImplementation(async () => Response.json({ ok: true, data: { accepted: true } }));
    const feed = await post(request({ siteId: 'site-1', path: 'feeds/meta', method: 'GET', feedToken: `ec_feed_${'F'.repeat(43)}` }));
    const heartbeat = await post(request({
      siteId: 'site-1',
      path: 'tracking/heartbeat',
      method: 'POST',
      body: { visitorId: 'v'.repeat(24), sessionId: 's'.repeat(24) },
      publicTrackingKey: `ec_track_${'T'.repeat(43)}`,
      storefrontOrigin: 'https://shop.example.test',
      headers: { 'If-None-Match': '"test-etag"' },
      confirmedWrite: true,
    }));

    expect(feed.status).toBe(200);
    expect(heartbeat.status).toBe(200);
    const forwarded = mocks.handleApi.mock.calls.map(([value]) => value as Request);
    expect(forwarded[0]?.headers.get('x-ecommerce-feed-token')).toBe(`ec_feed_${'F'.repeat(43)}`);
    expect(forwarded[1]?.headers.get('x-ecommerce-public-tracking-key')).toBe(`ec_track_${'T'.repeat(43)}`);
    expect(forwarded[1]?.headers.get('origin')).toBe('https://shop.example.test');
    expect(forwarded[1]?.headers.get('if-none-match')).toBe('"test-etag"');
  });

  it('uses and deletes a one-request test credential while redacting sensitive response fields', async () => {
    mocks.handleApi.mockResolvedValueOnce(new Response(JSON.stringify({
      ok: true,
      data: {
        token: 'feed-secret',
        cartToken: 'cart-secret',
        customerToken: 'customer-secret',
        nested: { apiKey: 'api-secret', password: 'plain-password' },
      },
    }), { headers: { 'content-type': 'application/json' } }));
    const response = await post(request({ siteId: 'site-1', path: 'customers/login', method: 'POST', body: { login: 'user@example.test', password: 'ChangeThisPassword123' }, confirmedWrite: true }));
    const payload = await response.json() as { ok: boolean; data: { status: number; usedTemporaryTestCredential: boolean; customerSessionActive: boolean; customerToken: string; body: { data: Record<string, unknown> } } };
    expect(response.status).toBe(200);
    expect(payload.data.usedTemporaryTestCredential).toBe(true);
    expect(payload.data.customerSessionActive).toBe(true);
    expect(payload.data.customerToken).toBe('customer-secret');
    expect(payload.data.body.data).toMatchObject({
      token: '[redacted]',
      cartToken: '[redacted]',
      customerToken: '[redacted]',
      nested: { apiKey: '[redacted]', password: '[redacted]' },
    });
    expect(mocks.createCredential).toHaveBeenCalledWith(mocks.user, 'site-1');
    expect(mocks.deleteCredential).toHaveBeenCalledWith(mocks.user, 'site-1', 'temporary-credential');
    const upstream = mocks.handleApi.mock.calls[0]?.[0] as Request;
    expect(upstream.headers.get('authorization')).toBe(`Bearer ec_test_${'T'.repeat(43)}`);
  });
});
