import { z } from 'zod';

/**
 * Wire-level validation for approval service inputs. Per-action payload
 * validation lives in the registered handlers (they own the allowlisted
 * fields); these schemas bound the envelope (sizes, ids, TTL).
 */

export const approvalReferenceSchema = z.string().trim().min(1).max(60);
export const approvalItemIdSchema = z.string().trim().min(1).max(60);

export const approvalSourceSchema = z.enum(['AGENT', 'APPLICATION', 'API', 'SYSTEM']);

export const createApprovalRequestSchema = z.object({
  actionType: z.string().trim().min(1).max(80),
  source: approvalSourceSchema,
  items: z.array(z.record(z.string(), z.unknown())).min(1).max(50),
  idempotencyKey: z.string().trim().min(1).max(120).nullish(),
  ttlMinutes: z.number().int().min(1).max(43_200).optional(),
  correlationId: z.string().trim().max(80).nullish(),
});

export type CreateApprovalRequestWireInput = z.infer<typeof createApprovalRequestSchema>;

export const decideApprovalSchema = z.object({
  reference: approvalReferenceSchema,
  itemId: approvalItemIdSchema.optional(),
  reason: z.string().trim().max(500).nullish(),
  correlationId: z.string().trim().max(80).nullish(),
});

export const applyApprovalSchema = z.object({
  reference: approvalReferenceSchema,
  itemId: approvalItemIdSchema.optional(),
  correlationId: z.string().trim().max(80).nullish(),
});

/** Whole-request decision input used by the admin UI server actions. */
export const approvalDecisionSchema = z.object({
  reference: approvalReferenceSchema,
  reason: z.string().trim().max(500).nullish(),
  correlationId: z.string().trim().max(80).nullish(),
});

/** Single-item decision input used by the admin UI server actions. */
export const approvalItemDecisionSchema = z.object({
  reference: approvalReferenceSchema,
  itemId: approvalItemIdSchema,
  reason: z.string().trim().max(500).nullish(),
  correlationId: z.string().trim().max(80).nullish(),
});

/** Explicit multi-item decision input used by the bulk-approval UI. */
export const approvalBulkDecisionSchema = z.object({
  reference: approvalReferenceSchema,
  itemIds: z.array(approvalItemIdSchema).min(1).max(50),
  reason: z.string().trim().max(500).nullish(),
  correlationId: z.string().trim().max(80).nullish(),
});

/** Cross-request bulk decision input used by the approval queue. */
export const approvalCrossRequestDecisionSchema = z.object({
  selections: z
    .array(
      z.object({
        reference: approvalReferenceSchema,
        itemIds: z.array(approvalItemIdSchema).min(1).max(50),
      }),
    )
    .min(1)
    .max(20),
  reason: z.string().trim().max(500).nullish(),
  correlationId: z.string().trim().max(80).nullish(),
});
