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
    | { provider?: string; apiKey: string | null; secretKey: string | null; baseUrl: string | null; webhookSecret: string | null; paymentApiPath?: string | null }
    | null
    | undefined,
  providerId?: string,
): CourierCredentials {
  const isSteadfast = (providerId ?? row?.provider) === 'steadfast';
  // Environment values are optional secure server-side overrides. They make
  // rotation possible without code changes; the settings screen never receives
  // these unmasked values.
  return {
    apiKey: (isSteadfast ? process.env.STEADFAST_API_KEY?.trim() : null) || row?.apiKey || null,
    secretKey: (isSteadfast ? process.env.STEADFAST_SECRET_KEY?.trim() : null) || row?.secretKey || null,
    baseUrl: (isSteadfast ? process.env.STEADFAST_API_BASE_URL?.trim() : null) || row?.baseUrl || null,
    webhookSecret: (isSteadfast ? process.env.STEADFAST_WEBHOOK_TOKEN?.trim() : null) || row?.webhookSecret || null,
    paymentApiPath: row?.paymentApiPath ?? null,
  };
}

function steadfastEnvironmentConfigured(): boolean {
  return Boolean(process.env.STEADFAST_API_KEY?.trim() && process.env.STEADFAST_SECRET_KEY?.trim());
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
      select: {
        metadata: true,
        courierBookings: { where: { cancelledAt: null }, orderBy: { submittedAt: 'desc' }, take: 1, select: { provider: true } },
      },
    });
    // An order's provider is whatever its active booking used; otherwise the
    // provider recorded on the order metadata at creation time.
    const pinned = order?.courierBookings[0]?.provider ?? providerFromMetadata(order?.metadata);
    if (pinned) {
      const account = await prisma.courierAccount.findUnique({ where: { provider: pinned } });
      const provider = getProvider(pinned);
      // A demo order stays bookable/trackable even if the demo account row was
      // never saved: the simulator needs no real credentials to be consistent.
      const credentials = provider.info.id === 'demo' && isCourierDemoAllowed() ? demoCredentials(account) : providerCredentials(account, provider.info.id);
      return { provider, credentials, accountId: account?.id ?? null, source: 'order', configured: provider.isConfigured(credentials) };
    }
  }

  const accounts = await prisma.courierAccount.findMany({ where: { isActive: true } });
  const realAccounts = accounts.filter((account) => account.provider !== 'demo');
  const preferred = realAccounts.find((account) => account.isDefault) ?? realAccounts[0];
  if (preferred) {
    const provider = getProvider(preferred.provider);
    const credentials = providerCredentials(preferred, preferred.provider);
    return { provider, credentials, accountId: preferred.id, source: 'default', configured: provider.isConfigured(credentials) };
  }

  if (steadfastEnvironmentConfigured()) {
    const provider = getProvider('steadfast');
    const credentials = providerCredentials(null, 'steadfast');
    return { provider, credentials, accountId: null, source: 'default', configured: provider.isConfigured(credentials) };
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
  const resolved = await resolveCourierForOrder();
  return availableProviders().map((provider) => {
    const account = byProvider.get(provider.info.id) ?? null;
    const credentials = providerCredentials(account, provider.info.id);
    const environmentConfigured = provider.info.id === 'steadfast' && steadfastEnvironmentConfigured();
    const isActive = Boolean(account?.isActive || environmentConfigured);
    const isDefault = Boolean(account?.isDefault || (environmentConfigured && !accounts.some((entry) => entry.provider !== 'demo' && entry.isActive)));
    return {
      provider: provider.info,
      account,
      /** Payment sync requires both the documented list and detail operations. */
      supportsPayments: Boolean(provider.listPayments && provider.fetchPayment),
      webhookConfigured: provider.info.id === 'demo' ? isCourierDemoAllowed() : Boolean(credentials.webhookSecret),
      configured: provider.isConfigured(credentials),
      isActive,
      isDefault,
      effective: resolved?.provider.info.id === provider.info.id,
    };
  });
}

/** True when nothing real is configured, so the demo is the effective courier. */
export async function needsCourierSetup(): Promise<boolean> {
  const accounts = await prisma.courierAccount.findMany({ where: { isActive: true } });
  return !accounts.some((account) => account.provider !== 'demo') && !steadfastEnvironmentConfigured();
}
