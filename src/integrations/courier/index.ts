import 'server-only';

import type { CourierAccount } from '@prisma/client';
import { prisma } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { decryptCourierSecret, isEncryptedCourierSecret } from '@/lib/courier-credentials';
import { demoProvider, isCourierDemoAllowed } from '@/integrations/courier/demo';
import { steadfastProvider } from '@/integrations/courier/steadfast';
import type { CourierCapability, CourierCredentials, CourierProvider, CourierProviderId } from '@/integrations/courier/types';

export type { CourierProviderId, CourierCredentials };
export { isCourierDemoAllowed };

/** Executable adapter code is registered here; provider implementations never come from database data. */
const PROVIDERS: Record<string, CourierProvider> = {
  steadfast: steadfastProvider,
  demo: demoProvider,
  manual: {
    info: {
      id: 'manual',
      name: 'Manual / other courier',
      docsUrl: null,
      description: 'Book with any courier yourself and paste the tracking code. No remote API call is made.',
      credentialFields: [],
      capabilities: [],
    },
    isConfigured: () => true,
  },
};

const CAPABILITY_METHODS: Record<CourierCapability, string[]> = {
  booking: ['book'],
  bulkBooking: ['bookBulk'],
  cancellation: ['cancel'],
  tracking: ['track'],
  webhooks: ['verifyWebhook', 'parseWebhook', 'sanitizeWebhookEvent'],
  connectionTest: ['testConnection'],
  payments: ['listPayments', 'fetchPayment'],
  fraudCheck: ['fraudCheck'],
  balance: ['getBalance'],
  parcelStates: ['getParcelStates', 'getParcelsByState'],
  statistics: ['getStats'],
  pickups: ['createPickupRequest'],
  returns: ['createReturnRequest', 'getReturnRequests', 'getReturnRequest'],
  policeStations: ['getPoliceStations'],
};

/** Providers that may be selected in settings or on an order right now. */
export function availableProviders(): CourierProvider[] {
  return Object.values(PROVIDERS).filter((provider) => provider.info.id !== 'demo' || isCourierDemoAllowed());
}

export function getRegisteredProviderForMaintenance(id: string): CourierProvider {
  const provider = Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : undefined;
  if (!provider) throw new DomainError(`Unknown courier provider "${id}".`, 'UNKNOWN_COURIER_PROVIDER');
  return provider;
}

export function getProvider(id: string): CourierProvider {
  const provider = getRegisteredProviderForMaintenance(id);
  if (provider.info.id === 'demo' && !isCourierDemoAllowed()) {
    throw new DomainError('The demo courier is only available in development builds.', 'COURIER_PROVIDER_UNAVAILABLE');
  }
  return provider;
}

/** Capability metadata and implementation must agree before an operation is exposed or called. */
export function hasCourierCapability(provider: CourierProvider, capability: CourierCapability): boolean {
  if (!provider.info.capabilities.includes(capability)) return false;
  const methods = CAPABILITY_METHODS[capability];
  const adapter = provider as unknown as Record<string, unknown>;
  return methods.every((method) => typeof adapter[method] === 'function');
}

export function providerSupportsPayments(provider: CourierProvider): boolean {
  return hasCourierCapability(provider, 'payments');
}

function bookableProviderIds(): Set<string> {
  return new Set(availableProviders().filter((provider) => hasCourierCapability(provider, 'booking')).map((provider) => provider.info.id));
}

type CourierAccountCredentials = Pick<
  CourierAccount,
  'provider' | 'apiKey' | 'secretKey' | 'baseUrl' | 'webhookSecret' | 'paymentApiPath' | 'providerFields'
>;

const LEGACY_SECRET_FIELDS = new Set(['apiKey', 'secretKey', 'webhookSecret']);
const LEGACY_COLUMNS = new Set(['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath']);

function providerFields(value: unknown): Record<string, string | null> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const fields: Record<string, string | null> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === 'string' || entry === null) fields[key] = entry;
  }
  return fields;
}

function storedField(row: CourierAccountCredentials | null | undefined, key: string): string | null {
  if (!row) return null;
  if (key === 'apiKey' || key === 'secretKey' || key === 'baseUrl' || key === 'webhookSecret' || key === 'paymentApiPath') {
    return row[key];
  }
  return providerFields(row.providerFields)[key] ?? null;
}

function readCredential(row: CourierAccountCredentials | null | undefined, key: string, secret?: boolean): string | null {
  const stored = storedField(row, key);
  if (stored === null || stored === '') return null;
  const isSecret = secret === true || LEGACY_SECRET_FIELDS.has(key);
  if (isSecret && !isEncryptedCourierSecret(stored)) {
    throw new DomainError('Stored courier credentials must be encrypted. Set COURIER_CREDENTIALS_ENCRYPTION_KEY and save the credentials again in Settings.', 'COURIER_CREDENTIALS_NOT_ENCRYPTED');
  }
  return isSecret ? decryptCourierSecret(stored) : stored;
}

/**
 * Resolve credentials for server-side use. Provider environment overrides are
 * declared by the adapter; settings and application services do not branch on
 * vendor names to assemble API keys.
 */
export function providerCredentials(
  row: CourierAccountCredentials | null | undefined,
  providerId?: string,
): CourierCredentials {
  const id = providerId ?? row?.provider;
  if (!id) throw new DomainError('A courier provider ID is required to resolve credentials.', 'COURIER_PROVIDER_REQUIRED');
  const provider = getProvider(id);
  const environment = provider.environmentCredentials?.() ?? {};
  const fieldDeclarations = new Map(provider.info.credentialFields.map((field) => [field.key, field]));
  const read = (key: string) => readCredential(row, key, fieldDeclarations.get(key)?.secret);
  const environmentValue = (key: keyof CourierCredentials, stored: string | null) => {
    const configured = environment[key];
    return typeof configured === 'string' && configured.trim() ? configured.trim() : stored;
  };

  const dynamicFields: Record<string, string | null> = {};
  for (const field of provider.info.credentialFields) {
    if (LEGACY_COLUMNS.has(field.key)) continue;
    const envValue = environment.fields?.[field.key];
    dynamicFields[field.key] = envValue?.trim() ? envValue.trim() : read(field.key);
  }
  for (const [key, value] of Object.entries(environment.fields ?? {})) {
    if (!fieldDeclarations.has(key) || LEGACY_COLUMNS.has(key)) continue;
    if (!(key in dynamicFields)) dynamicFields[key] = value?.trim() || read(key);
  }

  return {
    apiKey: environmentValue('apiKey', read('apiKey')),
    secretKey: environmentValue('secretKey', read('secretKey')),
    baseUrl: environmentValue('baseUrl', read('baseUrl')),
    webhookSecret: environmentValue('webhookSecret', read('webhookSecret')),
    paymentApiPath: environmentValue('paymentApiPath', read('paymentApiPath')),
    fields: dynamicFields,
  };
}

export type ResolvedCourier = {
  provider: CourierProvider;
  credentials: CourierCredentials;
  accountId: string | null;
  /** How the provider was chosen — surfaced in the UI so the choice is explicit. */
  source: 'order' | 'default' | 'demo';
  configured: boolean;
};

/**
 * Choose the provider already pinned to the order, then the store's active
 * default, then a configured provider from environment settings, then
 * development demo. Courier accounts are store-owned: every lookup is scoped to
 * the order's store (or an explicitly passed store).
 */
export async function resolveCourierForOrder(orderId?: string, storeId?: string | null): Promise<ResolvedCourier | null> {
  let effectiveStoreId = storeId ?? null;
  if (orderId) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { storeId: true, consignment: { select: { provider: true } }, metadata: true },
    });
    effectiveStoreId = order?.storeId ?? effectiveStoreId;
    const pinned = order?.consignment?.provider ?? providerFromMetadata(order?.metadata);
    if (pinned) {
      const account = effectiveStoreId
        ? await prisma.courierAccount.findUnique({ where: { storeId_provider: { storeId: effectiveStoreId, provider: pinned } } })
        : null;
      const provider = getProvider(pinned);
      const credentials = providerCredentials(account, provider.info.id);
      return { provider, credentials, accountId: account?.id ?? null, source: 'order', configured: provider.isConfigured(credentials) };
    }
  }

  const accounts = await prisma.courierAccount.findMany({
    where: { isActive: true, ...(effectiveStoreId ? { storeId: effectiveStoreId } : {}) },
  });
  const bookingProviders = bookableProviderIds();
  const realAccounts = accounts.filter((account) => account.provider !== 'demo' && bookingProviders.has(account.provider));
  const preferred = realAccounts.find((account) => account.isDefault) ?? realAccounts[0];
  if (preferred) {
    const provider = getProvider(preferred.provider);
    const credentials = providerCredentials(preferred, preferred.provider);
    return { provider, credentials, accountId: preferred.id, source: 'default', configured: provider.isConfigured(credentials) };
  }

  for (const provider of availableProviders()) {
    if (provider.info.id === 'demo' || provider.info.id === 'manual' || !hasCourierCapability(provider, 'booking')) continue;
    const credentials = providerCredentials(null, provider.info.id);
    if (provider.isConfigured(credentials)) {
      return { provider, credentials, accountId: null, source: 'default', configured: true };
    }
  }

  if (isCourierDemoAllowed()) {
    const provider = getProvider('demo');
    const demoAccount = accounts.find((account) => account.provider === 'demo') ?? null;
    const credentials = providerCredentials(demoAccount, 'demo');
    return { provider, credentials, accountId: demoAccount?.id ?? null, source: 'demo', configured: provider.isConfigured(credentials) };
  }
  return null;
}

function providerFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const value = (metadata as Record<string, unknown>).courierProvider;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Safe configuration summary used by settings and order pages. Scoped to one
 * store: courier accounts are configured per store.
 */
export async function courierConfigurationSummary(storeId?: string | null) {
  const accounts = await prisma.courierAccount.findMany({
    where: storeId ? { storeId } : {},
    orderBy: { provider: 'asc' },
  });
  const byProvider = new Map(accounts.map((account) => [account.provider, account]));
  const resolved = await resolveCourierForOrder(undefined, storeId ?? null);
  const bookingProviders = bookableProviderIds();
  const hasActiveRealAccount = accounts.some((entry) => entry.isActive && entry.provider !== 'demo' && bookingProviders.has(entry.provider));

  return availableProviders().map((provider) => {
    const account = byProvider.get(provider.info.id) ?? null;
    const credentials = providerCredentials(account, provider.info.id);
    const environmentCredentials = providerCredentials(null, provider.info.id);
    const environmentConfigured = provider.info.id !== 'demo' && provider.info.id !== 'manual' && provider.isConfigured(environmentCredentials);
    const canBook = hasCourierCapability(provider, 'booking');
    const isActive = canBook && Boolean(account?.isActive || environmentConfigured);
    const isDefault = canBook && Boolean((account?.isDefault && account.isActive) || (environmentConfigured && !hasActiveRealAccount));
    const providerInfo = {
      ...provider.info,
      capabilities: provider.info.capabilities.filter((capability) => hasCourierCapability(provider, capability)),
    };
    return {
      provider: providerInfo,
      account,
      supportsPayments: providerSupportsPayments(provider),
      webhookConfigured: hasCourierCapability(provider, 'webhooks') && (provider.webhookConfigured?.(credentials) ?? provider.isConfigured(credentials)),
      configured: provider.isConfigured(credentials),
      isActive,
      isDefault,
      effective: resolved?.provider.info.id === provider.info.id,
    };
  });
}

/** True when no live courier account or provider environment configuration exists. */
export async function needsCourierSetup(): Promise<boolean> {
  const accounts = await prisma.courierAccount.findMany({ where: { isActive: true } });
  const bookingProviders = bookableProviderIds();
  if (accounts.some((account) => account.provider !== 'demo' && bookingProviders.has(account.provider))) return false;
  return !availableProviders().some((provider) =>
    provider.info.id !== 'demo' && hasCourierCapability(provider, 'booking') && provider.isConfigured(providerCredentials(null, provider.info.id)),
  );
}
