import 'server-only';

import { prisma } from '@/lib/db';
import { demoProvider, isCourierDemoAllowed } from '@/integrations/courier/demo';
import { steadfastProvider } from '@/integrations/courier/steadfast';
import type { CourierCredentials, CourierProvider, CourierProviderId } from '@/integrations/courier/types';

export type { CourierProviderId, CourierCredentials };
export { isCourierDemoAllowed };

const PROVIDERS: Record<CourierProviderId, CourierProvider> = {
  steadfast: steadfastProvider,
  demo: demoProvider,
  manual: {
    info: {
      id: 'manual',
      name: 'Manual / other courier',
      docsUrl: null,
      description: 'Book with any courier yourself and paste the tracking code. No API call is made.',
      credentialFields: [],
    },
    isConfigured: () => true,
    async book() {
      throw new Error('The manual provider does not book parcels — record the tracking code on the order instead.');
    },
    async cancel() {
      return { cancelled: true, detail: 'Manual consignment marked cancelled in the system only.', responsePayload: null };
    },
    async track() {
      throw new Error('The manual provider cannot poll a courier.');
    },
    verifyWebhook: () => false,
    parseWebhook: () => null,
  },
};

/** Providers that may be chosen in settings or on an order right now. */
export function availableProviders(): CourierProvider[] {
  return Object.values(PROVIDERS).filter((provider) => provider.info.id !== 'demo' || isCourierDemoAllowed());
}

export function getProvider(id: string): CourierProvider {
  const provider = PROVIDERS[id as CourierProviderId];
  if (!provider) throw new Error(`Unknown courier provider "${id}".`);
  if (provider.info.id === 'demo' && !isCourierDemoAllowed()) {
    throw new Error('The demo courier is only available in development builds.');
  }
  return provider;
}

export function providerCredentials(
  row:
    | { apiKey: string | null; secretKey: string | null; baseUrl: string | null; webhookSecret: string | null; paymentApiPath?: string | null }
    | null
    | undefined,
): CourierCredentials {
  return {
    apiKey: row?.apiKey ?? null,
    secretKey: row?.secretKey ?? null,
    baseUrl: row?.baseUrl ?? null,
    webhookSecret: row?.webhookSecret ?? null,
    paymentApiPath: row?.paymentApiPath ?? null,
  };
}

export type ResolvedCourier = {
  provider: CourierProvider;
  credentials: CourierCredentials;
  accountId: string | null;
  /** How the provider was chosen — surfaced in the UI so it is never a mystery. */
  source: 'order' | 'default' | 'demo';
  configured: boolean;
};

/**
 * Chooses the courier for an order.
 *
 *   1. the provider already pinned on the order (a consignment or metadata),
 *   2. the default active account in courier settings,
 *   3. the demo simulator — but only in development builds, and only when no real
 *      courier is configured. In production this returns null and booking is
 *      refused rather than silently using a fake courier.
 *
 * The demo fallback is what lets a fresh install exercise the courier flow
 * without any credentials.
 */
export async function resolveCourierForOrder(orderId?: string): Promise<ResolvedCourier | null> {
  if (orderId) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { consignment: { select: { provider: true } }, metadata: true },
    });
    const pinned = order?.consignment?.provider ?? providerFromMetadata(order?.metadata);
    if (pinned) {
      const account = await prisma.courierAccount.findUnique({ where: { provider: pinned } });
      const provider = getProvider(pinned);
      // A demo order stays bookable/trackable even if the demo account row was
      // never saved: the simulator needs no real credentials to be consistent.
      const credentials = provider.info.id === 'demo' && isCourierDemoAllowed() ? demoCredentials(account) : providerCredentials(account);
      return { provider, credentials, accountId: account?.id ?? null, source: 'order', configured: provider.isConfigured(credentials) };
    }
  }

  const accounts = await prisma.courierAccount.findMany({ where: { isActive: true } });
  const realAccounts = accounts.filter((account) => account.provider !== 'demo');
  const preferred = realAccounts.find((account) => account.isDefault) ?? realAccounts[0];
  if (preferred) {
    const provider = getProvider(preferred.provider);
    const credentials = providerCredentials(preferred);
    return { provider, credentials, accountId: preferred.id, source: 'default', configured: provider.isConfigured(credentials) };
  }

  const demoAccount = accounts.find((account) => account.provider === 'demo');
  if (isCourierDemoAllowed()) {
    return {
      provider: demoProvider,
      credentials: demoCredentials(demoAccount ?? null),
      accountId: demoAccount?.id ?? null,
      source: 'demo',
      configured: true,
    };
  }
  return null;
}

/** Demo credentials always resolve in development: the simulator's key is a marker, not a secret. */
function demoCredentials(account: { apiKey: string | null; secretKey: string | null; baseUrl: string | null; webhookSecret: string | null } | null): CourierCredentials {
  const credentials = providerCredentials(account);
  return { ...credentials, apiKey: credentials.apiKey ?? 'demo-key' };
}

function providerFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const value = (metadata as Record<string, unknown>).courierProvider;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Summary for the settings panel and order pages. */
export async function courierConfigurationSummary() {
  const accounts = await prisma.courierAccount.findMany({ orderBy: { provider: 'asc' } });
  const byProvider = new Map(accounts.map((account) => [account.provider, account]));
  return availableProviders().map((provider) => {
    const account = byProvider.get(provider.info.id) ?? null;
    const credentials = providerCredentials(account);
    return {
      provider: provider.info,
      account,
      /** The adapter can report settlement payments (spec 12.2). */
      supportsPayments: Boolean(provider.fetchPayment),
      configured: provider.isConfigured(credentials),
      isActive: Boolean(account?.isActive),
      isDefault: Boolean(account?.isDefault),
      effective: Boolean(account?.isActive && provider.isConfigured(credentials)),
    };
  });
}

/** True when nothing real is configured, so the demo is the effective courier. */
export async function needsCourierSetup(): Promise<boolean> {
  const accounts = await prisma.courierAccount.findMany({ where: { isActive: true } });
  return !accounts.some((account) => account.provider !== 'demo');
}
