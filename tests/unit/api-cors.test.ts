import { afterEach, describe, expect, it, vi } from 'vitest';
import { addApiCorsHeaders, apiCorsPreflight } from '@/lib/api/cors';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('API CORS policy', () => {
  it('allows only configured origins and the API request headers on preflight', async () => {
    vi.stubEnv('API_CORS_ORIGINS', 'https://portal.example.com, http://localhost:5173');
    const request = new Request('https://bms.example.com/api/v1/actions/orders/create', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://portal.example.com',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, content-type, accept, idempotency-key, x-ecommerce-customer-token, x-ecommerce-cart-token, x-ecommerce-feed-token, x-ecommerce-public-tracking-key',
      },
    });

    const response = apiCorsPreflight(request, ['POST']);
    expect(response.status).toBe(204);
    expect(response.headers.get('access-control-allow-origin')).toBe('https://portal.example.com');
    expect(response.headers.get('access-control-allow-methods')).toBe('POST');
    expect(response.headers.get('access-control-allow-headers')).toBe('Accept, Authorization, Content-Type, Idempotency-Key, X-Ecommerce-Customer-Token, X-Ecommerce-Cart-Token, X-Ecommerce-Feed-Token, X-Ecommerce-Public-Tracking-Key');
    expect(response.headers.get('access-control-max-age')).toBe('600');
    expect(response.headers.get('access-control-allow-credentials')).toBeNull();
    expect(response.headers.get('vary')).toContain('Access-Control-Request-Headers');
    expect(await response.text()).toBe('');
  });

  it('rejects unknown origins, methods, headers, and wildcard origin configuration', () => {
    vi.stubEnv('API_CORS_ORIGINS', 'https://*.example.com, https://portal.example.com/path');
    const request = new Request('https://bms.example.com/api/v1/actions/orders/create', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://portal.example.com',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization',
      },
    });
    const response = apiCorsPreflight(request, ['POST']);
    expect(response.status).toBe(403);
    expect(response.headers.get('access-control-allow-origin')).toBeNull();

    vi.stubEnv('API_CORS_ORIGINS', 'https://portal.example.com');
    expect(apiCorsPreflight(request, ['GET']).status).toBe(403);
    const disallowedHeaderRequest = new Request(request.url, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://portal.example.com',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, x-private-header',
      },
    });
    expect(apiCorsPreflight(disallowedHeaderRequest, ['POST']).status).toBe(403);
  });

  it('adds allow-origin only for configured browser origins and preserves other response headers', async () => {
    vi.stubEnv('API_CORS_ORIGINS', 'https://portal.example.com');
    const response = addApiCorsHeaders(
      new Request('https://bms.example.com/api/v1/queries/me', {
        headers: { origin: 'https://portal.example.com' },
      }),
      new Response('{"ok":true}', { headers: { 'content-type': 'application/json', vary: 'Accept-Encoding' } }),
    );

    expect(response.headers.get('access-control-allow-origin')).toBe('https://portal.example.com');
    expect(response.headers.get('access-control-expose-headers')).toContain('set-auth-token');
    expect(response.headers.get('access-control-expose-headers')).toContain('Content-Disposition');
    expect(response.headers.get('vary')).toContain('Accept-Encoding');
    expect(response.headers.get('vary')).toContain('Origin');
    expect(await response.json()).toEqual({ ok: true });

    const blocked = addApiCorsHeaders(
      new Request('https://bms.example.com/api/v1/queries/me', {
        headers: { origin: 'https://attacker.example' },
      }),
      new Response('blocked', { headers: { 'access-control-allow-origin': '*' } }),
    );
    expect(blocked.headers.get('access-control-allow-origin')).toBeNull();
  });
});
