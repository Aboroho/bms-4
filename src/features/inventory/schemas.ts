import { z } from 'zod';
import { idempotencyKey } from '@/lib/validation/primitives';

export const createAdjustmentSchema = z.object({
  storeId: z.string().min(1, 'Choose a store'),
  stockItemId: z.string().min(1, 'Choose an item'),
  bucket: z.enum(['SELLABLE', 'DAMAGED', 'PENDING_INSPECTION']),
  direction: z.union([z.literal(1), z.literal(-1)]),
  quantity: z.coerce.number().int().positive('Enter a quantity greater than zero').max(100000),
  reasonKind: z.enum(['STOCK_COUNT', 'LOST', 'FOUND', 'SAMPLE_GIFT', 'WRITE_OFF', 'OTHER']),
  reason: z.string().trim().min(5, 'Describe the reason (at least 5 characters)').max(500),
  note: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  allowNegative: z.boolean().default(false),
  /** Required when allowNegative is used; the service enforces the pairing. */
  overrideReason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  idempotencyKey,
});
