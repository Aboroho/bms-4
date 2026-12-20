import { z } from 'zod';
import { idempotencyKey, reasonField } from '@/lib/validation/primitives';

const ids = z.array(z.string().trim().min(1)).max(500).refine((values) => new Set(values).size === values.length, {
  message: 'A record may be selected only once in its category.',
});

/**
 * Accounting batch sources are payment batches and expenses, both scoped to one
 * store. Courier payments and in-store payments are not accounting sources.
 */
export const createAccountingBatchSchema = z.object({
  accountingPeriod: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a valid accounting month.'),
  storeId: z.string().trim().min(1, 'Choose a store'),
  paymentBatchIds: ids.default([]),
  expenseIds: ids.default([]),
  idempotencyKey,
}).refine((input) => input.paymentBatchIds.length + input.expenseIds.length > 0, {
  message: 'Select at least one eligible record for the batch.',
});

export const accountingBatchIdSchema = z.object({ batchId: z.string().min(1) });
export const reverseAccountingBatchSchema = z.object({
  batchId: z.string().min(1),
  reason: reasonField,
  confirmed: z.literal(true),
});
export const deleteAccountingBatchSchema = z.object({ batchId: z.string().min(1), confirmed: z.literal(true) });
