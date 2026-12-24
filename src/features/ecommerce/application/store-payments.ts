import 'server-only';

import type { StorePaymentConfig, EcommercePaymentEnvironment, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ForbiddenError, NotFoundError, ValidationError, IntegrationError } from '@/lib/errors';
import { can } from '@/lib/auth/authorize';
import { recordActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/session';
import { decryptEcommerceSecret, encryptEcommerceSecret, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { bkashCredentialsConfigured, testBkashCredentials, BkashProviderError, type BkashConfigRef } from '@/features/ecommerce/infrastructure/bkash';
import { connectedOrderStore } from './queries/site-delivery';
import { validateSslcommerzPayment, type SslcommerzCredentials, type FetchLike } from '@/features/ecommerce/infrastructure/sslcommerz';

/**
 * Store-scoped checkout payments (§10).
 *
 * The STORE owns its payment configuration (like its delivery pricing): one
 * `StorePaymentConfig` per store with COD / bKash / SSLCommerz toggles and
 * AES-256-GCM encrypted credentials. An Ecommerce site uses the configuration
 * of its ORDER-CREATION store — resolved server-side, never from the request.
 *
 * Preservation of existing data: sites that configured bKash at site level
 * (before store scoping existed) keep working unchanged. When the order store
 * has a StorePaymentConfig row it is authoritative; when it does not, the
 * legacy site-level configuration remains the documented fallback and the
 * effective config reports its source. There is never a second, conflicting
 * site-level gateway record: the legacy config is read-only from the CMS once
 * a store config exists.
 */

export type PaymentConfigSource = 'STORE' | 'SITE_FALLBACK' | 'NONE';

export type EffectivePaymentConfig = {
  /** Where the effective configuration comes from, for CMS display + docs. */
  source: PaymentConfigSource;
  sourceStore: { id: string; name: string; code: string } | null;
  codEnabled: boolean;
  bkash: {
    enabled: boolean;
    environment: EcommercePaymentEnvironment;
    credentialsConfigured: boolean;
    source: PaymentConfigSource;
  };
  sslcommerz: {
    enabled: boolean;
    environment: EcommercePaymentEnvironment;
    credentialsConfigured: boolean;
    source: PaymentConfigSource;
  };
};

function storeBkashConfigured(config: StorePaymentConfig): boolean {
  return Boolean(config.bkashAppKeyEncrypted && config.bkashAppSecretEncrypted && config.bkashUsernameEncrypted && config.bkashPasswordEncrypted);
}

export function sslcommerzCredentialsConfigured(config: Pick<StorePaymentConfig, 'sslczStoreIdEncrypted' | 'sslczStorePassEncrypted'>): boolean {
  return Boolean(config.sslczStoreIdEncrypted && config.sslczStorePassEncrypted);
}

/**
 * The effective payment configuration of a site — the single authority used
 * by storefront payment-method listing, checkout gating and gateway flows.
 * Order-creation store first; preserved legacy site config as documented
 * fallback when the store has no saved payment config yet.
 */
export async function resolveEffectivePaymentConfig(context: EcommerceApiContext): Promise<EffectivePaymentConfig> {
  const binding = connectedOrderStore(context);
  const [storeConfig, siteConfig] = await Promise.all([
    prisma.storePaymentConfig.findUnique({ where: { storeId: binding.storeId } }),
    prisma.ecommercePaymentConfig.findUnique({ where: { siteId: context.siteId } }),
  ]);
  const sourceStore = { id: binding.store.id, name: binding.store.name, code: binding.store.code };

  if (storeConfig) {
    return {
      source: 'STORE',
      sourceStore,
      codEnabled: storeConfig.codEnabled,
      bkash: {
        enabled: storeConfig.bkashEnabled && storeBkashConfigured(storeConfig),
        environment: storeConfig.environment,
        credentialsConfigured: storeBkashConfigured(storeConfig),
        source: 'STORE',
      },
      sslcommerz: {
        enabled: storeConfig.sslcommerzEnabled && sslcommerzCredentialsConfigured(storeConfig),
        environment: storeConfig.environment,
        credentialsConfigured: sslcommerzCredentialsConfigured(storeConfig),
        source: 'STORE',
      },
    };
  }

  // Legacy site-level configuration — preserved, never duplicated. SSLCommerz
  // has no site-level configuration (store-scoped only by design).
  const legacyBkash = siteConfig && siteConfig.bkashEnabled && bkashCredentialsConfigured(siteConfig);
  return {
    source: siteConfig ? 'SITE_FALLBACK' : 'NONE',
    sourceStore,
    codEnabled: context.site.configuration?.codEnabled ?? true,
    bkash: {
      enabled: Boolean(legacyBkash),
      environment: siteConfig?.bkashEnvironment ?? 'SANDBOX',
      credentialsConfigured: Boolean(siteConfig && bkashCredentialsConfigured(siteConfig)),
      source: siteConfig ? 'SITE_FALLBACK' : 'NONE',
    },
    sslcommerz: { enabled: false, environment: 'SANDBOX', credentialsConfigured: false, source: 'NONE' },
  };
}

/**
 * Which stored bKash credentials this site's payments must use. The gateway
 * infrastructure keys OAuth tokens by config owner, so this resolves the ref
 * handed to every provider call. Falls back to the site-level config so
 * pre-existing bKash sites keep working without touching their data.
 */
export async function resolveBkashConfigRefForSite(siteId: string): Promise<BkashConfigRef> {
  const site = await prisma.ecommerceSite.findUnique({
    where: { id: siteId },
    select: { configuration: { select: { orderStoreId: true } } },
  });
  const orderStoreId = site?.configuration?.orderStoreId;
  if (orderStoreId) {
    const storeConfig = await prisma.storePaymentConfig.findUnique({ where: { storeId: orderStoreId }, select: { bkashAppKeyEncrypted: true } });
    if (storeConfig?.bkashAppKeyEncrypted) return { storeId: orderStoreId };
  }
  return siteId;
}

/** COD gate used by checkout — store config wins, legacy site flag otherwise. */
export async function isCodEnabledForSite(context: EcommerceApiContext): Promise<boolean> {
  const bindingStoreId = context.site.configuration?.orderStoreId;
  if (bindingStoreId) {
    const storeConfig = await prisma.storePaymentConfig.findUnique({ where: { storeId: bindingStoreId }, select: { codEnabled: true } });
    if (storeConfig) return storeConfig.codEnabled;
  }
  return context.site.configuration?.codEnabled ?? true;
}

/** Decrypted SSLCommerz credentials of the site's order store (server-only). */
export async function resolveSslcommerzCredentials(context: EcommerceApiContext): Promise<SslcommerzCredentials | null> {
  const binding = connectedOrderStore(context);
  const config = await prisma.storePaymentConfig.findUnique({ where: { storeId: binding.storeId } });
  if (!config?.sslcommerzEnabled || !sslcommerzCredentialsConfigured(config)) return null;
  try {
    return {
      storeId: decryptEcommerceSecret(config.sslczStoreIdEncrypted!),
      storePassword: decryptEcommerceSecret(config.sslczStorePassEncrypted!),
      environment: config.environment,
    };
  } catch {
    throw new IntegrationError('Stored SSLCommerz credentials cannot be decrypted. Check the Ecommerce encryption key.');
  }
}

// ------------------------------------------------------------------ CMS side

export type StorePaymentSettingsView = {
  storeId: string;
  storeName: string;
  storeCode: string;
  codEnabled: boolean;
  environment: EcommercePaymentEnvironment;
  bkash: { enabled: boolean; credentialsConfigured: boolean };
  sslcommerz: { enabled: boolean; credentialsConfigured: boolean };
  /** Sites that currently use this store as their order-creation store. */
  usedBySites: Array<{ id: string; name: string; slug: string }>;
};

function assertStorePaymentsPermission(user: SessionUser) {
  if (!user.isSuperAdmin && !can(user, 'store.payments.manage')) {
    throw new ForbiddenError('You do not have permission to manage store payment methods.');
  }
}

export async function getStorePaymentSettings(user: SessionUser, storeId: string): Promise<StorePaymentSettingsView> {
  assertStorePaymentsPermission(user);
  const store = await prisma.store.findUnique({
    where: { id: storeId },
    select: {
      id: true, name: true, code: true,
      ecommercePaymentConfig: true,
      ecommerceOrderForSites: { orderBy: { site: { name: 'asc' } }, select: { site: { select: { id: true, name: true, slug: true } } } },
    },
  });
  if (!store) throw new NotFoundError('Store');
  const config = store.ecommercePaymentConfig;
  return {
    storeId: store.id,
    storeName: store.name,
    storeCode: store.code,
    codEnabled: config?.codEnabled ?? true,
    environment: config?.environment ?? 'SANDBOX',
    bkash: { enabled: config?.bkashEnabled ?? false, credentialsConfigured: Boolean(config && storeBkashConfigured(config)) },
    sslcommerz: { enabled: config?.sslcommerzEnabled ?? false, credentialsConfigured: Boolean(config && sslcommerzCredentialsConfigured(config)) },
    usedBySites: store.ecommerceOrderForSites.map((entry) => entry.site),
  };
}

export type UpdateStorePaymentSettingsInput = {
  storeId: string;
  codEnabled: boolean;
  environment: EcommercePaymentEnvironment;
  bkash: { enabled: boolean; appKey?: string; appSecret?: string; username?: string; password?: string; clearCredentials?: boolean };
  sslcommerz: { enabled: boolean; storeId?: string; storePassword?: string; clearCredentials?: boolean };
};

export async function updateStorePaymentSettings(user: SessionUser, input: UpdateStorePaymentSettingsInput): Promise<StorePaymentSettingsView> {
  assertStorePaymentsPermission(user);
  await withTransaction(async (tx) => {
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, name: true, isActive: true, deletedAt: true, ecommercePaymentConfig: true } });
    if (!store || store.deletedAt) throw new NotFoundError('Store');
    const existing = store.ecommercePaymentConfig;

    const resolve = (value: string | undefined, current: string | null | undefined) => (value?.trim() ? encryptEcommerceSecret(value.trim()) : current ?? null);
    if (input.bkash.clearCredentials && [input.bkash.appKey, input.bkash.appSecret, input.bkash.username, input.bkash.password].some(Boolean)) {
      throw new ValidationError('Clear saved bKash credentials or enter replacements, but not both in one update.');
    }
    if (input.sslcommerz.clearCredentials && [input.sslcommerz.storeId, input.sslcommerz.storePassword].some(Boolean)) {
      throw new ValidationError('Clear saved SSLCommerz credentials or enter replacements, but not both in one update.');
    }
    const appKey = input.bkash.clearCredentials ? null : resolve(input.bkash.appKey, existing?.bkashAppKeyEncrypted);
    const appSecret = input.bkash.clearCredentials ? null : resolve(input.bkash.appSecret, existing?.bkashAppSecretEncrypted);
    const username = input.bkash.clearCredentials ? null : resolve(input.bkash.username, existing?.bkashUsernameEncrypted);
    const password = input.bkash.clearCredentials ? null : resolve(input.bkash.password, existing?.bkashPasswordEncrypted);
    const bkashComplete = Boolean(appKey && appSecret && username && password);
    if (input.bkash.enabled && !bkashComplete) throw new ValidationError('Enter all four bKash credentials before enabling bKash for this store.');

    const sslczId = input.sslcommerz.clearCredentials ? null : resolve(input.sslcommerz.storeId, existing?.sslczStoreIdEncrypted);
    const sslczPass = input.sslcommerz.clearCredentials ? null : resolve(input.sslcommerz.storePassword, existing?.sslczStorePassEncrypted);
    const sslczComplete = Boolean(sslczId && sslczPass);
    if (input.sslcommerz.enabled && !sslczComplete) throw new ValidationError('Enter the SSLCommerz store ID and password before enabling SSLCommerz for this store.');

    const bkashCredentialsChanged = Boolean(
      input.bkash.clearCredentials || input.bkash.appKey?.trim() || input.bkash.appSecret || input.bkash.username?.trim() || input.bkash.password ||
      input.environment !== (existing?.environment ?? 'SANDBOX'),
    );
    const data = {
      codEnabled: input.codEnabled,
      environment: input.environment,
      bkashEnabled: input.bkash.enabled,
      bkashAppKeyEncrypted: appKey,
      bkashAppSecretEncrypted: appSecret,
      bkashUsernameEncrypted: username,
      bkashPasswordEncrypted: password,
      sslcommerzEnabled: input.sslcommerz.enabled,
      sslczStoreIdEncrypted: sslczId,
      sslczStorePassEncrypted: sslczPass,
      updatedById: user.id.slice(0, 60),
      updatedByName: user.name.slice(0, 150),
      version: { increment: 1 },
      ...(bkashCredentialsChanged ? {
        bkashAccessTokenEncrypted: null,
        bkashRefreshTokenEncrypted: null,
        bkashAccessTokenExpiresAt: null,
        bkashRefreshTokenExpiresAt: null,
        bkashTokenLeaseToken: null,
        bkashTokenLeaseExpiresAt: null,
      } : {}),
    } satisfies Prisma.StorePaymentConfigUncheckedUpdateInput;
    await tx.storePaymentConfig.upsert({
      where: { storeId: input.storeId },
      create: { storeId: input.storeId, ...data, version: 1 } as Prisma.StorePaymentConfigUncheckedCreateInput,
      update: data,
    });
    await recordActivity(tx, user, {
      module: 'ecommerce',
      action: 'STORE_PAYMENT_SETTINGS_UPDATE',
      entityType: 'Store',
      entityId: input.storeId,
      entityRef: store.name,
      beforeData: {
        codEnabled: existing?.codEnabled ?? true,
        environment: existing?.environment ?? 'SANDBOX',
        bkashEnabled: existing?.bkashEnabled ?? false,
        bkashCredentialsConfigured: Boolean(existing && storeBkashConfigured(existing)),
        sslcommerzEnabled: existing?.sslcommerzEnabled ?? false,
        sslcommerzCredentialsConfigured: Boolean(existing && sslcommerzCredentialsConfigured(existing)),
      },
      afterData: {
        codEnabled: input.codEnabled,
        environment: input.environment,
        bkashEnabled: input.bkash.enabled,
        bkashCredentialsConfigured: bkashComplete,
        sslcommerzEnabled: input.sslcommerz.enabled,
        sslcommerzCredentialsConfigured: sslczComplete,
      },
      reason: 'Store-scoped checkout payment settings. Credential values are encrypted and excluded from the audit snapshot.',
    });
  });
  return getStorePaymentSettings(user, input.storeId);
}

/** Verifies stored SSLCommerz credentials by creating a real sandbox session probe against the validation API. */
export async function testStoreSslcommerzCredentials(user: SessionUser, storeId: string, fetchImpl?: FetchLike) {
  assertStorePaymentsPermission(user);
  const config = await prisma.storePaymentConfig.findUnique({ where: { storeId } });
  if (!config || !sslcommerzCredentialsConfigured(config)) {
    throw new ValidationError('Save the SSLCommerz store ID and password before testing.');
  }
  const credentials: SslcommerzCredentials = {
    storeId: decryptEcommerceSecret(config.sslczStoreIdEncrypted!),
    storePassword: decryptEcommerceSecret(config.sslczStorePassEncrypted!),
    environment: config.environment,
  };
  // A validation lookup with a non-existent val_id proves the credentials are
  // recognized by the gateway without creating or charging anything.
  const result = await validateSslcommerzPayment(credentials, 'bms-credential-probe', fetchImpl);
  if (result.status === 'UNKNOWN' && !result.tranId) {
    // The gateway answered; unknown val_id for VALID credentials returns
    // INVALID_TRANSACTION (status string) rather than an auth failure.
  }
  return {
    authenticated: result.status !== 'UNKNOWN',
    gatewayStatus: result.status,
    test: true,
    paymentCreated: false,
    message: 'SSLCommerz credentials were checked against the validation API. No payment was created or charged.',
  };
}

/** Verifies store-scoped bKash credentials with a token grant only (no payment). */
export async function testStoreBkashCredentials(user: SessionUser, storeId: string) {
  assertStorePaymentsPermission(user);
  const config = await prisma.storePaymentConfig.findUnique({ where: { storeId } });
  if (!config || !storeBkashConfigured(config)) {
    throw new ValidationError('Save all four bKash credentials for this store before testing.');
  }
  try {
    return await testBkashCredentials({ storeId });
  } catch (error) {
    if (error instanceof BkashProviderError) throw new IntegrationError(error.message);
    throw error;
  }
}

export type SitePaymentOverview = EffectivePaymentConfig & {
  siteId: string;
  /** True when the order store has its own saved payment configuration. */
  storeConfigSaved: boolean;
  /** True when a legacy site-level bKash configuration still exists (preserved data). */
  legacySiteConfigExists: boolean;
  orderStoreActive: boolean;
};

/** Admin view for the CMS payments section: effective config WITH its source store. */
export async function getEcommerceSitePaymentOverview(user: SessionUser, siteId: string): Promise<SitePaymentOverview> {
  if (!user.isSuperAdmin && !can(user, 'ecommerce.view')) {
    throw new ForbiddenError('You do not have permission to view this Ecommerce site.');
  }
  const site = await prisma.ecommerceSite.findUnique({
    where: { id: siteId },
    select: {
      id: true,
      configuration: { select: { orderStoreId: true, codEnabled: true } },
      stores: { include: { store: { select: { id: true, name: true, code: true, type: true, isActive: true } } } },
    },
  });
  if (!site) throw new NotFoundError('Ecommerce site');
  const orderStoreId = site.configuration?.orderStoreId ?? null;
  const orderStore = site.stores.find((entry) => entry.storeId === orderStoreId)?.store ?? null;
  const [storeConfig, siteConfig] = await Promise.all([
    orderStoreId ? prisma.storePaymentConfig.findUnique({ where: { storeId: orderStoreId } }) : Promise.resolve(null),
    prisma.ecommercePaymentConfig.findUnique({ where: { siteId } }),
  ]);
  const sourceStore = orderStore ? { id: orderStore.id, name: orderStore.name, code: orderStore.code } : null;
  const legacyBkash = Boolean(siteConfig?.bkashEnabled && bkashCredentialsConfigured(siteConfig));

  const base = storeConfig
    ? {
        source: 'STORE' as const,
        codEnabled: storeConfig.codEnabled,
        bkash: {
          enabled: storeConfig.bkashEnabled && storeBkashConfigured(storeConfig),
          environment: storeConfig.environment,
          credentialsConfigured: storeBkashConfigured(storeConfig),
          source: 'STORE' as const,
        },
        sslcommerz: {
          enabled: storeConfig.sslcommerzEnabled && sslcommerzCredentialsConfigured(storeConfig),
          environment: storeConfig.environment,
          credentialsConfigured: sslcommerzCredentialsConfigured(storeConfig),
          source: 'STORE' as const,
        },
      }
    : {
        source: siteConfig ? ('SITE_FALLBACK' as const) : ('NONE' as const),
        codEnabled: site.configuration?.codEnabled ?? true,
        bkash: {
          enabled: legacyBkash,
          environment: siteConfig?.bkashEnvironment ?? ('SANDBOX' as const),
          credentialsConfigured: Boolean(siteConfig && bkashCredentialsConfigured(siteConfig)),
          source: siteConfig ? ('SITE_FALLBACK' as const) : ('NONE' as const),
        },
        sslcommerz: { enabled: false, environment: 'SANDBOX' as const, credentialsConfigured: false, source: 'NONE' as const },
      };

  return {
    ...base,
    sourceStore,
    siteId,
    storeConfigSaved: Boolean(storeConfig),
    legacySiteConfigExists: Boolean(siteConfig),
    orderStoreActive: Boolean(orderStore?.isActive),
  };
}

export type { StorePaymentConfig };
