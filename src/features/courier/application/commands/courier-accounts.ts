import 'server-only';
import type { CourierAccount, Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { DomainError, ForbiddenError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { getProvider, hasCourierCapability, providerCredentials } from '@/integrations/courier';
import { testCourierConnection as testCourierConnectionAdapter } from '@/integrations/courier/service';
import { CourierIntegrationError, type CourierCredentials } from '@/integrations/courier/types';
import { decryptCourierSecret, encryptCourierSecret } from '@/lib/courier-credentials';
import { isCourierDemoAllowed } from '@/integrations/courier/demo';

import { resolveSpecific } from './book-consignment';
import { integrationDomainError } from './courier-errors';
import { LEGACY_SECRET_FIELDS, storedCourierField } from '../queries/courier-settings';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

/** Save one registered provider account; declared secret values are encrypted before persistence. */
export async function saveCourierAccount(
  actor: SessionUser,
  input: {
    /** Store the account belongs to; courier accounts are store-owned. */
    storeId: string;
    provider: string;
    isActive: boolean;
    isDefault: boolean;
    apiKey?: string | null;
    secretKey?: string | null;
    baseUrl?: string | null;
    webhookUrl?: string | null;
    webhookSecret?: string | null;
    providerFields?: Record<string, string | null | undefined>;
    paymentApiPath?: string | null;
  },
): Promise<{ id: string }> {
  const providerId = input.provider.trim().toLowerCase();
  if (providerId === 'demo' && !isCourierDemoAllowed()) {
    throw new ValidationError('The demo courier can only be configured in development builds.');
  }
  const provider = getProvider(providerId);
  if (!input.storeId) throw new ValidationError('A store is required for courier settings.');
  requireResourceStorePermission(actor, input.storeId, 'courier.settings.manage');
  const existing = await prisma.courierAccount.findUnique({ where: { storeId_provider: { storeId: input.storeId, provider: providerId } } });
  if (input.isDefault && !input.isActive) {
    throw new ValidationError('Choose an active provider as the default for new bookings.', { isDefault: ['Activate the provider first.'] });
  }
  if ((input.isActive || input.isDefault) && !hasCourierCapability(provider, 'booking')) {
    throw new ValidationError(`${provider.info.name} cannot be selected for automated courier booking.`, { provider: ['This provider does not support booking.'] });
  }
  const declaredFields = provider.info.credentialFields;
  const customFields = declaredFields.filter((field) => !['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath'].includes(field.key));
  const submittedFields = input.providerFields ?? {};
  const allowedKeys = new Set(customFields.map((field) => field.key));
  const unknownKeys = Object.keys(submittedFields).filter((key) => !allowedKeys.has(key));
  if (unknownKeys.length > 0) {
    throw new ValidationError('The submitted settings do not match the registered provider fields.', { providerFields: [`Unsupported field: ${unknownKeys[0]}`] });
  }
  for (const field of declaredFields) {
    if (field.maxLength === undefined) continue;
    const value = ['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath'].includes(field.key)
      ? (input as Record<string, unknown>)[field.key]
      : submittedFields[field.key];
    if (typeof value === 'string' && value.trim().length > field.maxLength) {
      throw new ValidationError(`${field.label} must be at most ${field.maxLength} characters.`, { [field.key]: [`Maximum ${field.maxLength} characters.`] });
    }
  }
  // Declared select fields (e.g. Steadfast's default delivery type) may only
  // ever save one of their declared values; anything else is rejected here
  // so adapters can trust the stored setting and fall back safely when absent.
  for (const field of declaredFields) {
    if (!field.options || field.options.length === 0) continue;
    const value = submittedFields[field.key]?.trim();
    if (value && !field.options.some((option) => option.value === value)) {
      throw new ValidationError(`${field.label} must be one of: ${field.options.map((option) => option.label).join(', ')}.`, {
        [field.key]: [`Choose one of the listed values.`],
      });
    }
  }

  const mask = '••••';
  const secretValue = (incoming: string | null | undefined, stored: string | null): string | null => {
    if (!incoming || incoming.includes(mask)) return decryptCourierSecret(stored);
    return incoming.trim() || decryptCourierSecret(stored);
  };
  const coreField = (key: 'apiKey' | 'secretKey' | 'baseUrl' | 'webhookSecret' | 'paymentApiPath', incoming: string | null | undefined): string | null => {
    const stored = existing?.[key] ?? null;
    const field = declaredFields.find((entry) => entry.key === key);
    const submitted = field ? incoming : undefined;
    const secret = LEGACY_SECRET_FIELDS.has(key) || Boolean(field?.secret);
    if (secret) return encryptCredential(secretValue(submitted, stored));
    if (submitted === undefined) return stored;
    return submitted?.trim() || null;
  };

  const apiKey = coreField('apiKey', input.apiKey);
  const secretKey = coreField('secretKey', input.secretKey);
  const baseUrl = coreField('baseUrl', input.baseUrl);
  const webhookSecret = coreField('webhookSecret', input.webhookSecret);
  const paymentApiPath = coreField('paymentApiPath', input.paymentApiPath);
  const providerFields: Record<string, string> = {};
  if (existing?.providerFields && typeof existing.providerFields === 'object' && !Array.isArray(existing.providerFields)) {
    for (const [key, value] of Object.entries(existing.providerFields as Record<string, unknown>)) {
      if (typeof value === 'string') providerFields[key] = value;
    }
  }

  for (const field of customFields) {
    const hasIncoming = Object.prototype.hasOwnProperty.call(submittedFields, field.key);
    const incoming = submittedFields[field.key];
    const stored = storedCourierField(existing, field.key);
    if (field.secret) {
      const plaintext = !incoming || incoming.includes(mask) ? decryptCourierSecret(stored) : incoming.trim() || decryptCourierSecret(stored);
      const encrypted = encryptCredential(plaintext);
      if (encrypted) providerFields[field.key] = encrypted;
      else delete providerFields[field.key];
    } else if (hasIncoming) {
      if (incoming?.trim()) providerFields[field.key] = incoming.trim();
      else delete providerFields[field.key];
    }
  }

  const candidateRow = {
    provider: providerId,
    apiKey,
    secretKey,
    baseUrl,
    webhookSecret,
    paymentApiPath,
    providerFields: providerFields as Prisma.InputJsonValue,
  };
  const effectiveCredentials = providerCredentials(candidateRow as unknown as CourierAccount, providerId);
  if (input.isActive) {
    for (const field of declaredFields.filter((entry) => entry.required)) {
      const value = ['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath'].includes(field.key)
        ? effectiveCredentials[field.key as keyof CourierCredentials]
        : effectiveCredentials.fields?.[field.key];
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new ValidationError(`${field.label} is required before this provider can be enabled.`, { [field.key]: ['Required'] });
      }
    }
    if (!provider.isConfigured(effectiveCredentials)) {
      throw new ValidationError(`${provider.info.name} is not fully configured. Complete its required settings before enabling it.`);
    }
  }

  const saved = await prisma.$transaction(async (tx) => {
    const account = await tx.courierAccount.upsert({
      where: { storeId_provider: { storeId: input.storeId, provider: providerId } },
      create: {
        storeId: input.storeId,
        provider: providerId,
        isActive: input.isActive,
        isDefault: input.isDefault,
        apiKey,
        secretKey,
        baseUrl,
        webhookUrl: input.webhookUrl?.trim() || null,
        webhookSecret,
        paymentApiPath,
        providerFields: providerFields as Prisma.InputJsonValue,
      },
      update: {
        isActive: input.isActive,
        isDefault: input.isDefault,
        apiKey,
        secretKey,
        baseUrl,
        webhookUrl: input.webhookUrl?.trim() || existing?.webhookUrl || null,
        webhookSecret,
        paymentApiPath,
        providerFields: providerFields as Prisma.InputJsonValue,
      },
      select: { id: true, provider: true },
    });
    if (input.isDefault) {
      // The default selection is scoped to the store, never business-wide.
      await tx.courierAccount.updateMany({ where: { id: { not: account.id }, storeId: input.storeId }, data: { isDefault: false } });
    }
    await recordActivity(tx, actor, {
      module: 'settings',
      action: 'COURIER_ACCOUNT_SAVED',
      entityType: 'CourierAccount',
      entityId: account.id,
      entityRef: account.provider,
      afterData: {
        isActive: input.isActive,
        isDefault: input.isDefault,
        configured: provider.isConfigured(effectiveCredentials),
        credentialFields: declaredFields.map((field) => ({ key: field.key, configured: Boolean(
          ['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath'].includes(field.key)
            ? effectiveCredentials[field.key as keyof CourierCredentials]
            : effectiveCredentials.fields?.[field.key],
        ) })),
      },
    });
    return account;
  });
  return { id: saved.id };
}

export async function testCourierConnection(user: SessionUser, providerId: string, storeId: string): Promise<{ message: string }> {
  requireResourceStorePermission(user, storeId, 'courier.settings.manage');
  const resolved = await resolveSpecific(providerId.trim().toLowerCase(), storeId);
  if (!resolved.provider.isConfigured(resolved.credentials)) {
    throw new DomainError(`${resolved.provider.info.name} is not fully configured. Save its required settings first.`, 'COURIER_NOT_CONFIGURED');
  }
  let result: { ok: boolean; message: string };
  try {
    result = await testCourierConnectionAdapter(resolved.provider, resolved.credentials);
  } catch (error) {
    await recordActivity(prisma, user, {
      module: 'settings',
      action: 'COURIER_CONNECTION_TESTED',
      entityType: 'CourierAccount',
      entityId: resolved.accountId,
      entityRef: resolved.provider.info.id,
      afterData: { ok: false, code: error instanceof CourierIntegrationError ? error.code : 'COURIER_CONNECTION_FAILED' },
    });
    if (error instanceof CourierIntegrationError) throw integrationDomainError(resolved.provider.info.name, error);
    throw error;
  }
  if (!result.ok) {
    await recordActivity(prisma, user, {
      module: 'settings',
      action: 'COURIER_CONNECTION_TESTED',
      entityType: 'CourierAccount',
      entityId: resolved.accountId,
      entityRef: resolved.provider.info.id,
      afterData: { ok: false, code: 'COURIER_CONNECTION_FAILED' },
    });
    throw new DomainError(result.message, 'COURIER_CONNECTION_FAILED');
  }
  await recordActivity(prisma, user, {
    module: 'settings',
    action: 'COURIER_CONNECTION_TESTED',
    entityType: 'CourierAccount',
    entityId: resolved.accountId,
    entityRef: resolved.provider.info.id,
    afterData: { ok: true },
  });
  return { message: result.message };
}

export async function clearCourierAccount(actor: SessionUser, providerId: string, storeId: string): Promise<void> {
  const normalizedProviderId = providerId.trim().toLowerCase();
  requireResourceStorePermission(actor, storeId, 'courier.settings.manage');
  const existing = await prisma.courierAccount.findUnique({ where: { storeId_provider: { storeId, provider: normalizedProviderId } }, select: { id: true } });
  if (!existing) return;
  await prisma.$transaction(async (tx) => {
    await tx.courierAccount.delete({ where: { id: existing.id } });
    await recordActivity(tx, actor, {
      module: 'settings',
      action: 'COURIER_ACCOUNT_CLEARED',
      entityType: 'CourierAccount',
      entityId: existing.id,
      entityRef: normalizedProviderId,
    });
  });
}

function encryptCredential(value: string | null): string | null {
  try {
    return encryptCourierSecret(value);
  } catch {
    throw new DomainError('Courier credential encryption is unavailable. Configure COURIER_CREDENTIALS_ENCRYPTION_KEY before saving credentials.', 'COURIER_ENCRYPTION_NOT_CONFIGURED');
  }
}

