import { z } from 'zod';
import { idempotencyKey, reasonField } from '@/lib/validation/primitives';

const orderIds = z
  .array(z.string().trim().min(1))
  .min(1, 'Select at least one order')
  .max(500)
  .refine((values) => new Set(values).size === values.length, { message: 'An order may be selected only once.' });

export const createPaymentBatchSchema = z.object({
  storeId: z.string().trim().min(1, 'Choose a store'),
  title: z.string().trim().max(160).optional().nullable(),
  orderIds,
  idempotencyKey,
});

export const resyncPaymentBatchSchema = z.object({
  paymentBatchId: z.string().min(1),
  reason: reasonField.optional().nullable(),
});

export const addPaymentBatchOrdersSchema = z.object({
  paymentBatchId: z.string().min(1),
  orderIds,
});

export const removePaymentBatchOrderSchema = z.object({
  paymentBatchId: z.string().min(1),
  orderId: z.string().min(1),
  reason: reasonField,
});

export const renamePaymentBatchSchema = z.object({
  paymentBatchId: z.string().min(1),
  title: z.string().trim().max(160).nullable(),
});

export const deletePaymentBatchSchema = z.object({
  paymentBatchId: z.string().min(1),
  confirmed: z.literal(true),
});

export type CreatePaymentBatchInput = z.infer<typeof createPaymentBatchSchema>;
