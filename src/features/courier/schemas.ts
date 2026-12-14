import { z } from 'zod';

/** Optional credential/text field: blank or null means "not set". */
const optionalSecret = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => (value ? value : null));

export const courierAccountSchema = z.object({
  provider: z.enum(['steadfast', 'demo', 'manual']),
  isActive: z.boolean().default(false),
  isDefault: z.boolean().default(false),
  apiKey: optionalSecret(500),
  secretKey: optionalSecret(500),
  baseUrl: optionalSecret(300),
  webhookUrl: optionalSecret(300),
  webhookSecret: optionalSecret(300),
  // Spec 12.2: where the courier reports its payment batches. Blank means the
  // adapter's documented default.
  paymentApiPath: optionalSecret(300),
});

export const bookConsignmentSchema = z.object({
  orderId: z.string().min(1),
  provider: z.enum(['steadfast', 'demo', 'manual']).optional(),
  recipientName: z.string().trim().min(2, 'Enter the recipient name').max(150),
  recipientPhone: z.string().trim().min(6, 'Enter the recipient phone').max(30),
  recipientAddress: z.string().trim().min(5, 'Enter the delivery address').max(500),
  codAmount: z
    .union([z.string(), z.number()])
    .transform((value) => (typeof value === 'number' ? value.toFixed(2) : value.trim()))
    .refine((value) => /^\d+(\.\d{1,2})?$/.test(value), { message: 'Enter a valid COD amount' }),
  note: optionalSecret(500),
});

export const manualTrackingSchema = z.object({
  orderId: z.string().min(1),
  trackingCode: z.string().trim().min(3, 'Enter the courier tracking code').max(80),
  consignmentId: optionalSecret(80),
  note: optionalSecret(500),
  reason: z.string().trim().min(5, 'Give a reason (5+ characters)').max(500),
});

/** Resuming a booked On hold / Pre-order order back to Ready to dispatch. */
export const resumeBookedOrderSchema = z.object({
  orderId: z.string().min(1),
});

export const cancelConsignmentSchema = z.object({
  orderId: z.string().min(1),
  reason: z.string().trim().min(5, 'Give a reason (5+ characters)').max(500),
});

export const syncCourierSchema = z.object({
  orderId: z.string().min(1),
});

export const DEMO_WEBHOOK_HEADER = 'x-demo-signature';
