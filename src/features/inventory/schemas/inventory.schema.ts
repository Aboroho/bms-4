import { z } from 'zod';
import { idempotencyKey } from '@/lib/validation/primitives';

const bucket = z.enum(['NULL', 'IN_AIR', 'LOST_IN_AIR', 'AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST']);

export const adjustmentLineSchema = z.object({
  stockItemId: z.string().min(1, 'Choose an item'),
  sourceBucket: bucket,
  destinationBucket: bucket,
  quantity: z.coerce.number().int().positive('Enter a quantity greater than zero').max(100000),
  reason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
});

export const createAdjustmentSchema = z.object({
  storeId: z.string().min(1, 'Choose a store'),
  adjustmentDate: z.string().trim().max(10).nullish(),
  reasonKind: z.enum(['STOCK_COUNT', 'LOST', 'FOUND', 'SAMPLE_GIFT', 'WRITE_OFF', 'DAMAGE_RECOVERY', 'OTHER']),
  reason: z.string().trim().min(5, 'Describe the reason (at least 5 characters)').max(500),
  note: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  lines: z.array(adjustmentLineSchema).min(1, 'Add at least one line').max(100),
  /** Post immediately rather than saving a draft. */
  post: z.boolean().default(true),
  idempotencyKey,
});

export const postAdjustmentSchema = z.object({ adjustmentId: z.string().min(1) });
export const approveAdjustmentSchema = z.object({ adjustmentId: z.string().min(1) });

/** Editing a draft (policy §5.4): same fields as creation, plus its version. */
export const updateAdjustmentDraftSchema = createAdjustmentSchema
  .omit({ storeId: true, post: true, idempotencyKey: true })
  .extend({ adjustmentId: z.string().min(1), expectedVersion: z.coerce.number().int().min(0) });

export const deleteAdjustmentDraftSchema = z.object({ adjustmentId: z.string().min(1) });

export const reverseAdjustmentSchema = z.object({
  adjustmentId: z.string().min(1),
  reason: z.string().trim().min(5, 'A reason of at least 5 characters is required').max(500),
});
