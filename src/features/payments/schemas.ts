import { z } from 'zod';
import { idempotencyKey, optionalMoney, optionalText, requiredMoney } from '@/lib/validation/primitives';

const paymentBase = z.object({
  provider: z.string().trim().min(2, 'Enter the courier name').max(40),
  paymentId: z.string().trim().min(1, 'Enter the courier payment id').max(80),
  paidAt: z.string().trim().max(40).optional().transform((value) => (value ? value : null)),
  amount: requiredMoney,
  deliveryCharge: optionalMoney,
  codCharge: optionalMoney,
  otherCharge: optionalMoney,
  returnCharge: optionalMoney,
  note: optionalText(500),
  idempotencyKey,
});

export const recordCourierPaymentSchema = paymentBase;

export const allocatePaymentSchema = z.object({
  paymentId: z.string().min(1),
  orderId: z.string().min(1),
  amount: requiredMoney,
  note: optionalText(500),
});

export const unallocatePaymentSchema = z.object({
  associationId: z.string().min(1),
  reason: z.string().trim().min(5, 'Give a reason (5+ characters)').max(500),
});

export type CourierPaymentInput = z.infer<typeof recordCourierPaymentSchema>;
