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

export const addOrderToPaymentSchema = z.object({
  paymentId: z.string().min(1),
  orderId: z.string().min(1),
  unmatchedReference: z.string().trim().max(80).nullish().transform((value) => value || null),
  collectedAmount: requiredMoney,
  /** Per-order courier delivery deduction; does not alter the order's customer-facing fee. */
  deliveryCharge: optionalMoney,
  codCharge: optionalMoney,
  otherCharge: optionalMoney,
  returnCharge: optionalMoney,
  reason: reasonField,
  confirmed: z.literal(true),
  replaceAssociation: z.boolean().optional(),
  expectedCurrentAssociationId: z.string().min(1).optional(),
});

export const updatePaymentTotalsSchema = z.object({
  paymentId: z.string().min(1),
  totalCollectedOverride: optionalMoney,
  totalReceivedOverride: optionalMoney,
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

export const allocateDeductionSchema = z.object({
  paymentId: z.string().min(1),
  orderId: z.string().min(1),
  amount: requiredMoney,
  reason: z.string().trim().min(5, 'Give a reason (5+ characters)').max(500),
});
