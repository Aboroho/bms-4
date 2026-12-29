import { NextRequest, type NextResponse } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IntegrationDomainError } from '@/features/integrations/domain/errors';

const mocks = vi.hoisted(() => ({
  getPermittedUser: vi.fn(),
  completeProviderOAuth: vi.fn(),
}));

vi.mock('@/lib/auth/session', () => ({ getPermittedUser: mocks.getPermittedUser }));

vi.mock('@/features/integrations/server', () => ({
  INTEGRATION_OAUTH_STATE_COOKIE: 'bms_integration_oauth_state',
  completeProviderOAuth: mocks.completeProviderOAuth,
}));

import { GET } from '@/app/api/integrations/google/callback/route';

const COOKIE = 'bms_integration_oauth_state';

/** Incoming callback as seen behind Dokploy's proxy: internal container address. */
function callbackRequest(query = 'code=auth-code&state=raw-state') {
  return new NextRequest(`http://0.0.0.0:3000/api/integrations/google/callback?${query}`, {
    headers: { cookie: `${COOKIE}=raw-state` },
  });
}

function expectStateCookieCleared(response: NextResponse) {
  const setCookie = response.headers.get('set-cookie') ?? '';
  expect(setCookie).toContain(`${COOKIE}=`);
  expect(response.cookies.get(COOKIE)?.value).toBe('');
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('PUBLIC_BASE_URL', 'https://your-domain');
  vi.stubEnv('BETTER_AUTH_URL', '');
  vi.stubEnv('NODE_ENV', 'test');
  mocks.getPermittedUser.mockResolvedValue({ id: 'user-1' });
  mocks.completeProviderOAuth.mockResolvedValue({ connectionId: 'conn-1' });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('GET /api/integrations/google/callback', () => {
  it('redirects to the canonical public origin even when the request URL is an internal container address', async () => {
    const response = await GET(callbackRequest());
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('https://your-domain/integrations?connected=1');
    expect(mocks.completeProviderOAuth).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user-1' }),
      { provider: 'google', stateParam: 'raw-state', cookieState: 'raw-state', code: 'auth-code' },
    );
    expectStateCookieCleared(response);
  });

  it('preserves the cancellation error on the public origin and clears the cookie', async () => {
    const response = await GET(
      callbackRequest('error=access_denied&error_description=The+user+cancelled+the+flow&state=raw-state'),
    );
    const location = new URL(response.headers.get('location') ?? '');
    expect(location.origin).toBe('https://your-domain');
    expect(location.pathname).toBe('/integrations');
    expect(location.searchParams.get('integrationError')).toContain('cancelled or refused');
    expect(location.searchParams.get('connected')).toBeNull();
    expect(mocks.completeProviderOAuth).not.toHaveBeenCalled();
    expectStateCookieCleared(response);
  });

  it('handles a missing/changed session on the public origin and clears the cookie', async () => {
    mocks.getPermittedUser.mockRejectedValue(new Error('no session'));
    const response = await GET(callbackRequest());
    const location = new URL(response.headers.get('location') ?? '');
    expect(location.origin).toBe('https://your-domain');
    expect(location.searchParams.get('integrationError')).toContain('session changed');
    expect(mocks.completeProviderOAuth).not.toHaveBeenCalled();
    expectStateCookieCleared(response);
  });

  it('preserves sanitized OAuth failure messages and clears the cookie', async () => {
    mocks.completeProviderOAuth.mockRejectedValue(
      new IntegrationDomainError('This connection attempt has expired. Start again.', 'INTEGRATION_SCOPE'),
    );
    const response = await GET(callbackRequest());
    const location = new URL(response.headers.get('location') ?? '');
    expect(location.origin).toBe('https://your-domain');
    expect(location.searchParams.get('integrationError')).toBe('This connection attempt has expired. Start again.');
    expectStateCookieCleared(response);
  });

  it.each([
    ['missing', { PUBLIC_BASE_URL: '', BETTER_AUTH_URL: '' }],
    ['malformed', { PUBLIC_BASE_URL: 'not-a-url', BETTER_AUTH_URL: 'https://fallback.example.com' }],
    ['plain HTTP in production', { PUBLIC_BASE_URL: 'http://your-domain', NODE_ENV: 'production' }],
  ])('fails closed (%s canonical config) instead of redirecting to an internal address', async (_label, env) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);

    const response = await GET(callbackRequest());
    expect(response.status).toBe(503);
    const location = response.headers.get('location');
    expect(location).toBeNull();
    expect(JSON.stringify(Object.fromEntries(response.headers.entries()))).not.toContain('0.0.0.0');
    expectStateCookieCleared(response);
  });

  it('falls back to BETTER_AUTH_URL when PUBLIC_BASE_URL is unset', async () => {
    vi.stubEnv('PUBLIC_BASE_URL', '');
    vi.stubEnv('BETTER_AUTH_URL', 'https://auth-fallback.example.com/');

    const response = await GET(callbackRequest());
    expect(response.headers.get('location')).toBe('https://auth-fallback.example.com/integrations?connected=1');
    expectStateCookieCleared(response);
  });
});
