import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type TestConfig = {
  siteId: string;
  bkashEnabled: boolean;
  bkashEnvironment: 'SANDBOX' | 'PRODUCTION';
  bkashAppKeyEncrypted: string | null;
  bkashAppSecretEncrypted: string | null;
  bkashUsernameEncrypted: string | null;
  bkashPasswordEncrypted: string | null;
  bkashAccessTokenEncrypted: string | null;
  bkashRefreshTokenEncrypted: string | null;
  bkashAccessTokenExpiresAt: Date | null;
  bkashRefreshTokenExpiresAt: Date | null;
  bkashTokenLeaseToken: string | null;
  bkashTokenLeaseExpiresAt: Date | null;
};

const mocks = vi.hoisted(() => {
  const configs = new Map<string, TestConfig>();
  const reservedCalls: Array<{ sql: string; values: unknown[] }> = [];
  const reservedCounts = new Map<string, number>();
  return {
    configs,
    reservedCalls,
    reservedCounts,
    prisma: {
      ecommercePaymentConfig: {
        findUnique: vi.fn(async ({ where }: { where: { siteId: string } }) => configs.get(where.siteId) ?? null),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
    },
    tx: {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const key = `${String(values[0])}:${String(values[1])}`;
        reservedCalls.push({ sql: Array.from(strings).join('?'), values });
        const calls = reservedCounts.get(key) ?? 0;
        if (calls >= 2) return [];
        reservedCounts.set(key, calls + 1);
        return [{ callsInWindow: calls + 1 }];
      }),
    },
    fetch: vi.fn(async (input: string | URL, init?: RequestInit) => {
      if (!input || !init?.method) throw new Error('Expected a provider request.');
      return new Response(JSON.stringify({
        statusCode: '0000',
        id_token: 'provider-access-token',
        refresh_token: 'provider-refresh-token',
        expires_in: 3600,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }),
  };
});

vi.mock('@/lib/db', () => ({ prisma: mocks.prisma }));
vi.mock('@/lib/db-utils', () => ({
  withTransaction: vi.fn(async (callback: (tx: typeof mocks.tx) => Promise<unknown>) => callback(mocks.tx)),
}));
vi.mock('@/features/ecommerce/infrastructure/credentials', () => ({
  decryptEcommerceSecret: (value: string) => value,
  encryptEcommerceSecret: (value: string) => `encrypted:${value}`,
  sha256: (value: string) => `sha256:${value}`,
}));

import { BkashProviderError, createBkashProviderPayment, testBkashCredentials } from '@/features/ecommerce/infrastructure/bkash';

function makeConfig(siteId: string, environment: TestConfig['bkashEnvironment'] = 'SANDBOX', appKey = 'shared-app-key'): TestConfig {
  return {
    siteId,
    bkashEnabled: true,
    bkashEnvironment: environment,
    bkashAppKeyEncrypted: appKey,
    bkashAppSecretEncrypted: 'app-secret',
    bkashUsernameEncrypted: 'username',
    bkashPasswordEncrypted: 'password',
    bkashAccessTokenEncrypted: null,
    bkashRefreshTokenEncrypted: null,
    bkashAccessTokenExpiresAt: null,
    bkashRefreshTokenExpiresAt: null,
    bkashTokenLeaseToken: null,
    bkashTokenLeaseExpiresAt: null,
  };
}

beforeEach(() => {
  mocks.configs.clear();
  mocks.reservedCalls.length = 0;
  mocks.reservedCounts.clear();
  mocks.prisma.ecommercePaymentConfig.findUnique.mockClear();
  mocks.prisma.ecommercePaymentConfig.updateMany.mockClear();
  mocks.tx.$queryRaw.mockClear();
  mocks.fetch.mockClear();
  vi.stubGlobal('fetch', mocks.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('shared bKash authorization-call budget', () => {
  it('shares the two-call limit across sites with the same app key and environment', async () => {
    mocks.configs.set('site-a', makeConfig('site-a'));
    mocks.configs.set('site-b', makeConfig('site-b'));
    mocks.configs.set('site-c', makeConfig('site-c'));
    mocks.configs.set('site-production', makeConfig('site-production', 'PRODUCTION'));

    await expect(testBkashCredentials('site-a')).resolves.toMatchObject({ authenticated: true, paymentCreated: false });
    await expect(testBkashCredentials('site-b')).resolves.toMatchObject({ authenticated: true, paymentCreated: false });
    await expect(testBkashCredentials('site-c')).rejects.toBeInstanceOf(BkashProviderError);
    await expect(testBkashCredentials('site-production')).resolves.toMatchObject({ authenticated: true, paymentCreated: false });

    expect(mocks.fetch).toHaveBeenCalledTimes(3);
    expect(mocks.reservedCalls).toHaveLength(4);
    expect(mocks.reservedCalls.map(({ values }) => values.slice(0, 2))).toEqual([
      ['sha256:shared-app-key', 'SANDBOX'],
      ['sha256:shared-app-key', 'SANDBOX'],
      ['sha256:shared-app-key', 'SANDBOX'],
      ['sha256:shared-app-key', 'PRODUCTION'],
    ]);
    expect(mocks.reservedCalls[0].sql).toContain('ON CONFLICT');
    expect(mocks.reservedCalls[0].sql).toContain('callsInWindow');

    const firstRequest = mocks.fetch.mock.calls[0];
    expect(firstRequest?.[0]).toBe('https://tokenized.sandbox.bka.sh/v2/tokenized-checkout/auth/grant-token');
    expect(firstRequest?.[1]).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
  });

  it('rejects redirects for provider payment requests as well as token requests', async () => {
    const config = makeConfig('site-payment');
    config.bkashAccessTokenEncrypted = 'cached-access-token';
    config.bkashAccessTokenExpiresAt = new Date(Date.now() + 60 * 60_000);
    mocks.configs.set('site-payment', config);
    mocks.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ paymentID: 'provider-payment', statusCode: '0000' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));

    await expect(createBkashProviderPayment({
      siteId: 'site-payment',
      payerReference: '01712345678',
      callbackURL: 'https://bms.example.test/callback',
      amount: '2.90',
      merchantInvoiceNumber: 'EC-invoice',
    })).resolves.toMatchObject({ paymentID: 'provider-payment' });

    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0]?.[0]).toBe('https://tokenized.sandbox.bka.sh/v2/tokenized-checkout/payment/create');
    expect(mocks.fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
    expect(mocks.reservedCalls).toHaveLength(0);
  });
});
