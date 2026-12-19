import { z } from 'zod';
import { idempotencyKey, reasonField } from '@/lib/validation/primitives';

const orderIds = z.array(z.string().trim().min(1)).min(1).max(250).refine((values) => new Set(values).size === values.length, {
  message: 'An order may be selected only once.',
});

export const createInStorePaymentSchema = z.object({ orderIds, idempotencyKey });
export const addInStorePaymentOrdersSchema = z.object({ paymentId: z.string().min(1), orderIds, idempotencyKey });
export const removeInStorePaymentOrdersSchema = z.object({
  paymentId: z.string().min(1),
  orderIds,
  reason: reasonField,
  confirmed: z.literal(true),
});
