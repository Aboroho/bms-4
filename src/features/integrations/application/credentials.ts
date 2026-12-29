import { ForbiddenError, ValidationError, type FieldErrors } from '@/lib/errors';
import { recordPermissionDenied } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { IntegrationNotConfiguredError } from '../domain/errors';
import type {
  CredentialFieldDefinition,
  OAuthConfigurationView,
} from '../domain/provider-definition';
import {
  decryptPlatformBundle,
  encryptPlatformBundle,
  type PlatformCredentialBundle,
} from './credential-bundles';
import { recordIntegrationActivity } from './audit';
import { getProviderRegistration, listProviderDefinitions } from '../infrastructure/provider-registry';
import { assertIntegrationEncryptionReady } from '../infrastructure/credential-crypto';

/**
 * Platform (application-level) provider credentials. Super Administrator
 * only — enforced here on every read and mutation, not just in the UI.
 * Secret values are write-only: views report only whether a value is set.
 */

export type ProviderCredentialFieldView = CredentialFieldDefinition & {
  /** Whether a value is currently stored for this field. */
  configured: boolean;
  /** Current value for non-secret fields; always null for secret fields. */
  value: string | null;
};

export type ProviderCredentialView = {
  provider: string;
  providerName: string;
  description: string;
  logoPath: string;
  configured: boolean;
  fields: ProviderCredentialFieldView[];
  updatedAt: string | null;
  /** Set when stored values exist but cannot be decrypted (key mismatch). */
  unreadable: boolean;
  /** OAuth operator diagnostics (e.g. Google redirect URI), when the provider defines them. */
  oauthConfig?: OAuthConfigurationView | null;
};

export function assertSuperAdmin(user: SessionUser): void {
  if (user.isSuperAdmin) return;
  void recordPermissionDenied(user, {
    module: 'integrations',
    action: 'PROVIDER_CREDENTIALS_ACCESS',
    entityType: 'IntegrationProviderCredential',
    required: [],
  }).catch(() => undefined);
  throw new ForbiddenError('Only Super Administrators can manage integration platform credentials.');
}

async function loadStoredBundle(providerId: string): Promise<{ bundle: PlatformCredentialBundle; unreadable: boolean }> {
  const row = await prisma.integrationProviderCredential.findUnique({ where: { provider: providerId } });
  if (!row) return { bundle: {}, unreadable: false };
  try {
    return { bundle: decryptPlatformBundle(row.encryptedCredentials), unreadable: false };
  } catch {
    return { bundle: {}, unreadable: true };
  }
}

function toView(
  providerId: string,
  bundle: PlatformCredentialBundle,
  updatedAt: Date | null,
  unreadable: boolean,
): ProviderCredentialView {
  const registration = getProviderRegistration(providerId);
  const definition = registration?.definition;
  const fields: ProviderCredentialFieldView[] = (definition?.credentialFields ?? []).map((field) => {
    const stored = bundle[field.key];
    const configured = typeof stored === 'string' && stored.length > 0;
    return {
      ...field,
      configured,
      value: field.secret ? null : (stored ?? null),
    };
  });
  const requiredSatisfied = fields.filter((f) => f.required).every((f) => f.configured);
  return {
    provider: providerId,
    providerName: definition?.name ?? providerId,
    description: definition?.description ?? '',
    logoPath: definition?.logoPath ?? '',
    configured: requiredSatisfied && !unreadable,
    fields,
    updatedAt: updatedAt ? updatedAt.toISOString() : null,
    unreadable,
    oauthConfig: registration?.oauthConfigurationView?.() ?? null,
  };
}

export async function listProviderCredentialViews(user: SessionUser): Promise<ProviderCredentialView[]> {
  assertSuperAdmin(user);
  const views: ProviderCredentialView[] = [];
  for (const definition of listProviderDefinitions()) {
    const row = await prisma.integrationProviderCredential.findUnique({ where: { provider: definition.id } });
    if (!row) {
      views.push(toView(definition.id, {}, null, false));
      continue;
    }
    let bundle: PlatformCredentialBundle = {};
    let unreadable = false;
    try {
      bundle = decryptPlatformBundle(row.encryptedCredentials);
    } catch {
      unreadable = true;
    }
    views.push(toView(definition.id, bundle, row.updatedAt, unreadable));
  }
  return views;
}

/**
 * Saves platform credentials for a provider. Merge rules: an `undefined`
 * value leaves the field untouched; a blank string for a SECRET field also
 * leaves it untouched (the form cannot round-trip existing secrets, so
 * blank means "keep"); a blank non-secret field clears it.
 */
export async function saveProviderCredentials(
  user: SessionUser,
  providerId: string,
  values: Record<string, string | undefined>,
): Promise<ProviderCredentialView> {
  assertSuperAdmin(user);
  const registration = getProviderRegistration(providerId);
  if (!registration) throw new ValidationError(`Unknown integration provider "${providerId}".`);
  assertIntegrationEncryptionReady();

  const { bundle: existing } = await loadStoredBundle(providerId);
  const allowedKeys = new Set(registration.definition.credentialFields.map((f) => f.key));
  const merged: PlatformCredentialBundle = { ...existing };
  for (const field of registration.definition.credentialFields) {
    if (!Object.prototype.hasOwnProperty.call(values, field.key)) continue;
    const incoming = values[field.key];
    if (incoming === undefined) continue;
    if (field.secret && incoming === '') continue; // blank secret = preserve
    if (incoming === '') delete merged[field.key];
    else merged[field.key] = incoming;
  }
  for (const key of Object.keys(values)) {
    if (!allowedKeys.has(key)) delete merged[key];
  }

  const fieldErrors: FieldErrors = {};
  for (const field of registration.definition.credentialFields) {
    if (field.required && !merged[field.key]) {
      (fieldErrors[field.key] ??= []).push(`${field.label} is required.`);
    }
  }
  if (Object.keys(fieldErrors).length > 0) {
    throw new ValidationError('Please fix the highlighted credential fields.', fieldErrors);
  }

  const isConfigured = registration.definition.credentialFields
    .filter((f) => f.required)
    .every((f) => Boolean(merged[f.key]));
  const encrypted = encryptPlatformBundle(merged);
  const row = await prisma.$transaction(async (tx) => {
    const saved = await tx.integrationProviderCredential.upsert({
      where: { provider: providerId },
      create: { provider: providerId, encryptedCredentials: encrypted, isConfigured, updatedById: user.id },
      update: { encryptedCredentials: encrypted, isConfigured, updatedById: user.id },
    });
    await recordIntegrationActivity(tx, user, {
      action: 'INTEGRATION_PROVIDER_CREDENTIALS_SAVED',
      entityType: 'IntegrationProviderCredential',
      entityId: saved.id,
      provider: providerId,
      operation: 'SAVE_PROVIDER_CREDENTIALS',
      result: 'SUCCESS',
    });
    return saved;
  });
  return toView(providerId, merged, row.updatedAt, false);
}

export async function clearProviderCredentials(user: SessionUser, providerId: string): Promise<void> {
  assertSuperAdmin(user);
  const registration = getProviderRegistration(providerId);
  if (!registration) throw new ValidationError(`Unknown integration provider "${providerId}".`);
  await prisma.$transaction(async (tx) => {
    const existing = await tx.integrationProviderCredential.findUnique({ where: { provider: providerId } });
    if (existing) {
      await tx.integrationProviderCredential.delete({ where: { provider: providerId } });
    }
    await recordIntegrationActivity(tx, user, {
      action: 'INTEGRATION_PROVIDER_CREDENTIALS_CLEARED',
      entityType: 'IntegrationProviderCredential',
      entityId: existing?.id ?? null,
      provider: providerId,
      operation: 'CLEAR_PROVIDER_CREDENTIALS',
      result: 'SUCCESS',
    });
  });
}

export type ProviderConfigurationTest = {
  provider: string;
  configured: boolean;
  problems: string[];
};

/**
 * Validates the stored provider configuration (decryptable + required
 * fields present). Providers without a safe unauthenticated probe are
 * tested at the configuration level; live probes happen via connection tests.
 */
export async function testProviderConfiguration(user: SessionUser, providerId: string): Promise<ProviderConfigurationTest> {
  assertSuperAdmin(user);
  const registration = getProviderRegistration(providerId);
  if (!registration) throw new ValidationError(`Unknown integration provider "${providerId}".`);
  const problems: string[] = [];
  if (!prisma) problems.push('Database is unavailable.');
  try {
    assertIntegrationEncryptionReady();
  } catch (error) {
    problems.push(error instanceof Error ? error.message : 'Integration encryption is not configured.');
  }
  const { bundle, unreadable } = await loadStoredBundle(providerId);
  if (unreadable) {
    problems.push('Stored credentials cannot be decrypted — the encryption key may have changed. Re-save the credentials.');
  }
  for (const field of registration.definition.credentialFields) {
    if (field.required && !bundle[field.key]) problems.push(`${field.label} is not set.`);
  }
  await prisma.$transaction(async (tx) => {
    await recordIntegrationActivity(tx, user, {
      action: 'INTEGRATION_PROVIDER_CREDENTIALS_TESTED',
      entityType: 'IntegrationProviderCredential',
      provider: providerId,
      operation: 'TEST_PROVIDER_CONFIGURATION',
      result: problems.length === 0 ? 'SUCCESS' : 'FAILURE',
      message: problems[0] ?? null,
    });
  });
  return { provider: providerId, configured: problems.length === 0, problems };
}

/**
 * Internal (server-only) accessor used by OAuth and token refresh. Throws a
 * safe, actionable error when the provider is not configured.
 */
export async function loadPlatformCredentialBundle(providerId: string): Promise<PlatformCredentialBundle> {
  const registration = getProviderRegistration(providerId);
  if (!registration) throw new IntegrationNotConfiguredError(providerId);
  const { bundle, unreadable } = await loadStoredBundle(providerId);
  const requiredSatisfied = registration.definition.credentialFields
    .filter((f) => f.required)
    .every((f) => Boolean(bundle[f.key]));
  if (unreadable || !requiredSatisfied) throw new IntegrationNotConfiguredError(providerId);
  return bundle;
}

export async function isProviderConfigured(providerId: string): Promise<boolean> {
  const row = await prisma.integrationProviderCredential.findUnique({
    where: { provider: providerId },
    select: { isConfigured: true },
  });
  return Boolean(row?.isConfigured);
}
