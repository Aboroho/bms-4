import { z } from 'zod';
import { idempotencyKey, optionalMoney, optionalText, reasonField, requiredMoney } from '@/lib/validation/primitives';

const paymentBase = z.object({
  provider: z.string().trim().min(2, 'Enter the courier name').max(40),
  paymentId: z.string().trim().min(1, 'Enter the courier payment id').max(80),
  paidAt: z.string().trim().max(40).nullish().transform((value) => (value ? value : null)),
  amount: requiredMoney,
  /** Batch-level fee the courier kept; separate from the delivery charge billed on each order. */
  deliveryCharge: optionalMoney,
  codCharge: optionalMoney,
  otherCharge: optionalMoney,
  returnCharge: optionalMoney,
  note: optionalText(500),
  idempotencyKey,
});

export const recordCourierPaymentSchema = paymentBase;

export const unallocatePaymentSchema = z.object({
  paymentId: z.string().min(1),
  associationId: z.string().min(1),
  reason: reasonField,
  confirmed: z.literal(true),
});

export const setPaymentOrderIncludedSchema = z.object({
  paymentId: z.string().min(1),
  associationId: z.string().min(1),
  isIncluded: z.boolean(),
  reason: reasonField,
  confirmed: z.literal(true),
});

export const resyncPaymentSchema = z.object({
  paymentId: z.string().min(1),
});

export type CourierPaymentInput = z.infer<typeof recordCourierPaymentSchema>;

export const syncPaymentsSchema = z.object({
  provider: z.string().trim().min(1, 'Choose a courier'),
});

export const importPaymentSchema = z.object({
  provider: z.string().trim().min(1, 'Choose a courier'),
  paymentId: z.string().trim().min(1, 'Enter the courier payment id').max(80),
});

export const verifyPaymentSchema = z.object({
  paymentId: z.string().min(1),
});

/**
 * A delivery charge the courier did not report. It is provisional until an
 * authoritative courier value replaces it.
 */
export const addDeliveryChargeSchema = z.object({
  paymentId: z.string().min(1),
  associationId: z.string().min(1),
  amount: requiredMoney.refine((value) => Number(value) > 0, { message: 'Enter a delivery charge greater than zero' }),
  note: optionalText(500),
  idempotencyKey,
  confirmed: z.literal(true),
});

export type AddDeliveryChargeInput = z.infer<typeof addDeliveryChargeSchema>;

/** Removal keeps the association for history and suppresses automatic rematching. */
export const removePaymentOrderSchema = z.object({
  paymentId: z.string().min(1),
  associationId: z.string().min(1),
  reason: reasonField,
  confirmed: z.literal(true),
});
