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

/** Input schemas for the unified conversation chat. */

export const sendMessageSchema = z.object({
  conversationId: z.string().trim().min(1).max(60),
  requestId: z.string().trim().min(8).max(64),
  text: z.string().trim().max(4000).optional().nullable(),
  template: z
    .object({
      name: z.string().trim().min(1).max(200),
      language: z.string().trim().min(2).max(20),
    })
    .optional()
    .nullable(),
  /** Staged upload ids from the communications upload endpoint (opaque handles, server-bound). */
  attachments: z
    .array(z.object({ uploadId: z.string().trim().min(8).max(64) }))
    .max(10)
    .optional()
    .nullable(),
  /** Optional reply target (BMS message id) — re-validated server-side against the DB. */
  replyToMessageId: z.string().trim().min(1).max(64).optional().nullable(),
});

export const conversationIdSchema = z.object({
  conversationId: z.string().trim().min(1).max(60),
});

export const retryMessageSchema = z.object({
  messageId: z.string().trim().min(1).max(60),
  /** Staff-confirmed resend after ambiguous-outcome reconciliation found no echo. */
  confirmAmbiguous: z.boolean().optional(),
});

export const syncConversationSchema = z.object({
  conversationId: z.string().trim().min(1).max(60),
  older: z.boolean().optional(),
});

export const connectWhatsAppSchema = z.object({
  wabaId: z.string().trim().min(5).max(25),
  phoneNumberId: z.string().trim().min(5).max(25),
  displayName: z.string().trim().min(1).max(120),
  accessToken: z.string().trim().min(10).max(2000),
});

/**
 * Manual Facebook Page connection (non-OAuth path). The Page ID is numeric;
 * the token must be a PAGE access token — both are fully re-verified
 * server-side against the Graph API before anything is saved.
 */
export const connectMetaPageManuallySchema = z.object({
  pageId: z.string().trim().regex(/^\d{5,25}$/, 'Enter the numeric Facebook Page ID.'),
  accessToken: z.string().trim().min(10).max(2000),
  displayName: z.string().trim().max(120).optional(),
  connectInstagram: z.boolean().optional(),
});

/** Explicit WhatsApp test TEMPLATE send from the Meta settings page. */
export const sendWhatsAppTestMessageSchema = z.object({
  accountId: z.string().trim().min(1).max(60),
  recipientPhone: z.string().trim().min(7).max(25),
  templateName: z.string().trim().min(1).max(200),
  templateLanguage: z.string().trim().min(2).max(20).optional(),
});
