import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * Dispatcher-level security behaviour that needs no database: route resolution,
 * the removed endpoints, and authentication selection.
 *
 * Real authenticated request/response behaviour against PostgreSQL is covered by
 * `tests/integration/ecommerce-api-security.test.ts`.
 */

const mocks = vi.hoisted(() => ({
  authenticateApiKey: vi.fn(),
  authenticateFeed: vi.fn(),
  authenticatePublicTracking: vi.fn(),
  completeBkash: vi.fn(),
  completeSslcommerz: vi.fn(),
  sslcommerzIpn: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/features/ecommerce/server', () => ({
  authenticateEcommerceRequest: mocks.authenticateApiKey,
  authenticateEcommerceFeedRequest: mocks.authenticateFeed,
  authenticateEcommercePublicTrackingRequest: mocks.authenticatePublicTracking,
  completeEcommerceBkashCallback: mocks.completeBkash,
  completeEcommerceSslcommerzCallback: mocks.completeSslcommerz,
  handleEcommerceSslcommerzIpn: mocks.sslcommerzIpn,
}));

const { handleEcommerceApiRequest } = await import('@/lib/ecommerce/api');

function request(method: string, path: string, init?: RequestInit) {
  return new Request(`https://bms.example/api/ecommerce/v1/${path}`, { method, ...init });
}

const json = async (response: Response) => ({ status: response.status, body: await response.json() });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authenticateApiKey.mockRejectedValue(new Error('should not be reached'));
  mocks.authenticateFeed.mockRejectedValue(new Error('should not be reached'));
  mocks.authenticatePublicTracking.mockRejectedValue(new Error('should not be reached'));
});

describe('Ecommerce dispatcher — contract-first routing', () => {
  it.each([
    ['GET', ['reviews', 'eligibility', 'prod_1']],
    ['POST', ['catalog', 'ratings']],
    ['GET', ['reviews', 'eligibility', 'anything']],
    ['GET', ['not', 'a', 'route']],
    ['DELETE', ['catalog', 'products']],
  ])('answers 404 for the undeclared %s /%s without authenticating', async (method, segments) => {
    const response = await handleEcommerceApiRequest(request(method, segments.join('/')), segments);
    const result = await json(response);
    expect(result.status).toBe(404);
    expect(result.body.error.code).toBe('NOT_FOUND');
    // Routing happens before authentication, so a removed route never even
    // reaches a credential lookup — it cannot be probed for existence.
    expect(mocks.authenticateApiKey).not.toHaveBeenCalled();
    expect(mocks.authenticateFeed).not.toHaveBeenCalled();
    expect(mocks.authenticatePublicTracking).not.toHaveBeenCalled();
  });

  it('serves the public OpenAPI document with no credential at all', async () => {
    const response = await handleEcommerceApiRequest(request('GET', 'openapi.json'), ['openapi.json']);
    const result = await json(response);
    expect(result.status).toBe(200);
    expect(result.body.openapi).toBeDefined();
    expect(result.body.paths).toBeDefined();
    expect(mocks.authenticateApiKey).not.toHaveBeenCalled();
  });

  it('does not expose the removed endpoints in the served OpenAPI document', async () => {
    const response = await handleEcommerceApiRequest(request('GET', 'openapi.json'), ['openapi.json']);
    const result = await response.json();
    const paths = Object.keys(result.paths as Record<string, unknown>);
    expect(paths.some((path) => path.includes('reviews/eligibility'))).toBe(false);
    expect(paths.some((path) => path.includes('catalog/ratings'))).toBe(false);
  });

  it('routes provider callbacks to the provider handler, never to API-key auth', async () => {
    mocks.completeBkash.mockResolvedValue(Response.json({ ok: true, data: { redirect: 'https://shop.example' } }));
    const response = await handleEcommerceApiRequest(request('GET', 'payments/bkash/callback?state=x&paymentID=y&signature=z'), ['payments', 'bkash', 'callback']);
    expect(response.status).toBe(200);
    expect(mocks.completeBkash).toHaveBeenCalledTimes(1);
    expect(mocks.authenticateApiKey).not.toHaveBeenCalled();
  });

  it('requires an API key for a declared API-key operation', async () => {
    mocks.authenticateApiKey.mockResolvedValue(null);
    const response = await handleEcommerceApiRequest(request('GET', 'catalog/products'), ['catalog', 'products']);
    const result = await json(response);
    expect([401, 403, 500]).toContain(result.status);
    expect(mocks.authenticateApiKey).toHaveBeenCalledTimes(1);
  });

  it('selects feed-token authentication for the Meta feed', async () => {
    mocks.authenticateFeed.mockResolvedValue(null);
    await handleEcommerceApiRequest(request('GET', 'feeds/meta'), ['feeds', 'meta']);
    expect(mocks.authenticateFeed).toHaveBeenCalledTimes(1);
    expect(mocks.authenticateApiKey).not.toHaveBeenCalled();
  });

  it('selects browser-key authentication only when the tracking key header is actually sent', async () => {
    mocks.authenticatePublicTracking.mockResolvedValue(null);
    await handleEcommerceApiRequest(
      request('POST', 'tracking/events', { headers: { 'x-ecommerce-public-tracking-key': 'ec_track_example' } }),
      ['tracking', 'events'],
    );
    expect(mocks.authenticatePublicTracking).toHaveBeenCalledTimes(1);
    expect(mocks.authenticateApiKey).not.toHaveBeenCalled();
  });

  it('does not let a browser tracking key reach an operation outside its contract', async () => {
    mocks.authenticateApiKey.mockResolvedValue(null);
    await handleEcommerceApiRequest(
      request('GET', 'orders', { headers: { 'x-ecommerce-public-tracking-key': 'ec_track_example' } }),
      ['orders'],
    );
    // `GET /orders` is API-key + customer authenticated, so the presence of a
    // browser tracking key must not change which authenticator runs.
    expect(mocks.authenticateApiKey).toHaveBeenCalledTimes(1);
    expect(mocks.authenticatePublicTracking).not.toHaveBeenCalled();
  });
});
