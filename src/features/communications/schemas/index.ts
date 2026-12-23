import { z } from 'zod';

/** Input schemas for the Meta messaging settings and identity actions. */

export const metaAccountIdSchema = z.object({
  accountId: z.string().trim().min(1).max(60),
});

export const updateMetaAccountSchema = z.object({
  accountId: z.string().trim().min(1).max(60),
  metaBusinessId: z
    .string()
    .trim()
    .max(64)
    .regex(/^\d*$/, 'The Meta Business ID must be numeric.')
    .optional()
    .transform((value) => (value ? value : null)),
});

export const connectMetaAccountsSchema = z.object({
  /** Page IDs the user selected from the pending OAuth candidate list. */
  pageIds: z.array(z.string().trim().min(1).max(64)).min(1, 'Select at least one Page or account.').max(25),
});

export const linkIdentitySchema = z.object({
  identityId: z.string().trim().min(1).max(60),
  customerId: z.string().trim().min(1).max(60),
});

export const unlinkIdentitySchema = z.object({
  identityId: z.string().trim().min(1).max(60),
});
