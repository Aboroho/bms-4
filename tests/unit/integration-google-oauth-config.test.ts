import { afterEach, describe, expect, it, vi } from 'vitest';

import { getProviderRegistration } from '@/features/integrations/infrastructure/provider-registry';
import { resolveGoogleOAuthConfig } from '@/integrations/providers/google';
import type { GoogleHttpClient, GoogleHttpRequest } from '@/integrations/providers/google';

const CALLBACK = '/api/integrations/google/callback';

describe('resolveGoogleOAuthConfig', () => {
  it('builds the exact callback URI from PUBLIC_BASE_URL', () => {
    const config = resolveGoogleOAuthConfig({ PUBLIC_BASE_URL: 'https://bms.example.com', NODE_ENV: 'production' });
    expect(config.valid).toBe(true);
    expect(config.source).toBe('PUBLIC_BASE_URL');
    expect(config.redirectUri).toBe(`https://bms.example.com${CALLBACK}`);
    expect(config.problems).toEqual([]);
  });

  it('prefers PUBLIC_BASE_URL over BETTER_AUTH_URL', () => {
    const config = resolveGoogleOAuthConfig({
      PUBLIC_BASE_URL: 'https://canonical.example.com',
      BETTER_AUTH_URL: 'http://localhost:3000',
      NODE_ENV: 'production',
    });
    expect(config.source).toBe('PUBLIC_BASE_URL');
    expect(config.redirectUri).toBe(`https://canonical.example.com${CALLBACK}`);
  });

  it('falls back to BETTER_AUTH_URL when PUBLIC_BASE_URL is missing', () => {
    const config = resolveGoogleOAuthConfig({ BETTER_AUTH_URL: 'http://localhost:3000' });
    expect(config.valid).toBe(true);
    expect(config.source).toBe('BETTER_AUTH_URL');
    expect(config.redirectUri).toBe(`http://localhost:3000${CALLBACK}`);
  });

  it('normalizes trailing slashes', () => {
    const config = resolveGoogleOAuthConfig({ PUBLIC_BASE_URL: 'https://bms.example.com///' });
    expect(config.valid).toBe(true);
    expect(config.redirectUri).toBe(`https://bms.example.com${CALLBACK}`);
  });

  it('reports a missing configuration with the variable to fix', () => {
    const config = resolveGoogleOAuthConfig({});
    expect(config.valid).toBe(false);
    expect(config.redirectUri).toBeNull();
    expect(config.problems.join(' ')).toContain('PUBLIC_BASE_URL');
  });

  it('rejects malformed URLs and names the offending variable', () => {
    const config = resolveGoogleOAuthConfig({ PUBLIC_BASE_URL: 'not a url' });
    expect(config.valid).toBe(false);
    expect(config.problems.join(' ')).toContain('PUBLIC_BASE_URL');
  });

  it('rejects plain HTTP in production', () => {
    const config = resolveGoogleOAuthConfig({
      PUBLIC_BASE_URL: 'http://bms.example.com',
      NODE_ENV: 'production',
    });
    expect(config.valid).toBe(false);
    expect(config.problems.join(' ')).toContain('https://');
  });

  it('rejects credentials, query strings, fragments, and unintended paths', () => {
    for (const value of [
      'https://user:pass@bms.example.com',
      'https://bms.example.com?x=1',
      'https://bms.example.com#frag',
      'https://bms.example.com/app',
      'https://bms.example.com/app/',
    ]) {
      const config = resolveGoogleOAuthConfig({ PUBLIC_BASE_URL: value, NODE_ENV: 'production' });
      expect(config.valid, value).toBe(false);
      expect(config.redirectUri, value).toBeNull();
    }
  });

  it('does not silently fall back when PUBLIC_BASE_URL is set but invalid', () => {
    const config = resolveGoogleOAuthConfig({
      PUBLIC_BASE_URL: 'http://bms.example.com',
      BETTER_AUTH_URL: 'https://fallback.example.com',
      NODE_ENV: 'production',
    });
    expect(config.valid).toBe(false);
    expect(config.source).toBe('PUBLIC_BASE_URL');
  });
});

describe('Google OAuth handlers (registry wiring)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function fakeHttp() {
    const requests: GoogleHttpRequest[] = [];
    const http: GoogleHttpClient = {
      async request(req) {
        requests.push(req);
        const text = JSON.stringify({ access_token: 'at', expires_in: 3600 });
        return { status: 200, bodyText: text, bodyBytes: new TextEncoder().encode(text) };
      },
    };
    return { http, requests };
  }

  it('uses the identical redirect URI for authorize and code exchange', async () => {
    vi.stubEnv('PUBLIC_BASE_URL', 'https://bms.example.com/');
    vi.stubEnv('BETTER_AUTH_URL', '');
    const registration = getProviderRegistration('google')!;
    const authorizeUrl = registration.oauth!.buildAuthorizeUrl({
      platformCredentials: { clientId: 'cid' },
      serviceId: 'storage',
      state: 'state-1',
    })!;
    const authorizeRedirect = new URL(authorizeUrl).searchParams.get('redirect_uri');
    expect(authorizeRedirect).toBe(`https://bms.example.com${CALLBACK}`);

    const { http, requests } = fakeHttp();
    await registration.oauth!.exchangeCode(http, {
      code: 'code-1',
      platformCredentials: { clientId: 'cid', clientSecret: 'secret' },
      serviceId: 'storage',
    });
    const exchangeBody = new URLSearchParams(requests[0]!.body as string);
    expect(exchangeBody.get('redirect_uri')).toBe(authorizeRedirect);
  });

  it('surfaces the resolver diagnostics in the operator configuration view', () => {
    vi.stubEnv('PUBLIC_BASE_URL', 'https://bms.example.com');
    vi.stubEnv('BETTER_AUTH_URL', '');
    const view = getProviderRegistration('google')!.oauthConfigurationView!()!;
    expect(view.valid).toBe(true);
    expect(view.redirectUri).toBe(`https://bms.example.com${CALLBACK}`);
    expect(view.source).toBe('PUBLIC_BASE_URL');
    expect(view.problems).toEqual([]);
    // Diagnostics never carry secrets or tokens.
    expect(JSON.stringify(view)).not.toContain('secret');
    expect(JSON.stringify(view)).not.toContain('Bearer');
  });

  it('blocks authorization when the configuration is invalid in production', () => {
    vi.stubEnv('PUBLIC_BASE_URL', 'http://bms.example.com');
    vi.stubEnv('BETTER_AUTH_URL', '');
    vi.stubEnv('NODE_ENV', 'production');
    const registration = getProviderRegistration('google')!;
    expect(
      registration.oauth!.buildAuthorizeUrl({ platformCredentials: { clientId: 'cid' }, serviceId: 'storage', state: 's' }),
    ).toBeNull();
    const view = registration.oauthConfigurationView!()!;
    expect(view.valid).toBe(false);
    expect(view.redirectUri).toBeNull();
    expect(view.problems.join(' ')).toContain('PUBLIC_BASE_URL');
  });
});
