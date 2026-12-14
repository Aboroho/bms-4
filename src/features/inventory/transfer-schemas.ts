import { z } from 'zod';
import { idempotencyKey } from '@/lib/validation/primitives';

/**
 * Transfer document input.
 *
 * A transfer is one source store, one destination store and its lines. It has no
 * draft: posting it moves stock immediately, so the form must be complete before
 * it is submitted.
 */
export const transferLineSchema = z.object({
  variantId: z.string().min(1, 'Choose a variant'),
  quantity: z.coerce.number().int().positive('Enter a quantity greater than zero').max(100000),
});

export const createTransferSchema = z.object({
  fromStoreId: z.string().min(1, 'Choose the sending store'),
  toStoreId: z.string().min(1, 'Choose the receiving store'),
  transferDate: z.string().optional(),
  note: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  lines: z.array(transferLineSchema).min(1, 'Add at least one line'),
  idempotencyKey,
});

export type CreateTransferInput = z.infer<typeof createTransferSchema>;
