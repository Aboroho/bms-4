import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
  const user = { id: 'admin-1', name: 'Admin', isAdministrator: true, permissions: new Set(['ecommerce.playground']) };
  return {
    ApiRequestError: TestApiRequestError,
    user,
    requireApiUser: vi.fn(async () => user),
    requireApiPermission: vi.fn(),
    createCredential: vi.fn(async () => ({ secret: `ec_test_${'T'.repeat(43)}`, credentialId: 'temporary-credential' })),
    deleteCredential: vi.fn(async () => undefined),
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
vi.mock('@/features/ecommerce/service', () => ({
  createShortLivedPlaygroundCredential: mocks.createCredential,
  deleteShortLivedPlaygroundCredential: mocks.deleteCredential,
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

  it('requires server-enforced write confirmation before issuing a temporary credential', async () => {
    const response = await post(request({ siteId: 'site-1', path: 'orders', method: 'POST', body: {} }));
    expect(response.status).toBe(400);
    expect(mocks.createCredential).not.toHaveBeenCalled();
    expect(mocks.handleApi).not.toHaveBeenCalled();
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
    const response = await post(request({ siteId: 'site-1', path: 'customers/login', method: 'POST', body: { login: 'user@example.test' }, confirmedWrite: true }));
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
