import { z } from 'zod';
import { idempotencyKey } from '@/lib/validation/primitives';

/**
 * Adjustment document input.
 *
 * An adjustment is one store, one reason and at least one line. Each line is a
 * bucket pair (policy-checked in the service by `isAdjustmentPairAllowed`) and a
 * quantity. There is no "allow negative" flag: a decrease that exceeds on-hand
 * is rejected rather than silently overridden, so the ledger never records a
 * negative balance by accident.
 */
export const adjustmentLineSchema = z.object({
  variantId: z.string().min(1, 'Choose a variant'),
  fromBucket: z.enum(['NULL', 'ON_HAND', 'DAMAGED']),
  toBucket: z.enum(['NULL', 'ON_HAND', 'DAMAGED']),
  quantity: z.coerce.number().int().positive('Enter a quantity greater than zero').max(100000),
  note: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
});

export const createAdjustmentSchema = z.object({
  storeId: z.string().min(1, 'Choose a store'),
  adjustmentDate: z.string().optional(),
  reason: z.string().trim().min(5, 'Describe the reason (at least 5 characters)').max(500),
  notes: z.string().trim().max(1000).nullish().transform((value) => (value ? value : null)),
  lines: z.array(adjustmentLineSchema).min(1, 'Add at least one line'),
  idempotencyKey,
});

export type CreateAdjustmentInput = z.infer<typeof createAdjustmentSchema>;
