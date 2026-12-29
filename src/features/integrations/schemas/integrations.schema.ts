import { z } from 'zod';

/** Provider id as registered in the provider registry (validated again server-side). */
export const providerIdSchema = z.string().trim().min(1).max(60);

/**
 * Service id being connected (e.g. `storage` for Google Drive). Shape only —
 * the command validates it against the provider's registered services.
 */
export const serviceIdSchema = z.string().trim().min(1).max(60);

export const beginBusinessConnectSchema = z.object({
  provider: providerIdSchema,
  serviceId: serviceIdSchema,
});

export const beginStoreConnectSchema = z.object({
  provider: providerIdSchema,
  serviceId: serviceIdSchema,
  storeId: z.string().trim().min(1),
});

export const connectionIdSchema = z.object({
  connectionId: z.string().trim().min(1),
});

/**
 * Platform credential values keyed by provider field key. Secret fields may
 * be submitted empty (means "keep the stored value"); unknown keys are
 * dropped by the command, which validates against the provider definition.
 */
export const saveProviderCredentialsSchema = z.object({
  provider: providerIdSchema,
  values: z.record(z.string().max(60), z.string().max(4096)),
});

export const providerCredentialsSchema = z.object({
  provider: providerIdSchema,
});
