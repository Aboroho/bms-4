import { z } from 'zod';

export const courierAccountSchema = z.object({
  provider: z.enum(['steadfast', 'demo', 'manual']),
  isActive: z.boolean().default(false),
  isDefault: z.boolean().default(false),
  apiKey: z.string().trim().max(500).optional().transform((value) => (value ? value : null)),
  secretKey: z.string().trim().max(500).optional().transform((value) => (value ? value : null)),
  baseUrl: z.string().trim().max(300).optional().transform((value) => (value ? value : null)),
  webhookUrl: z.string().trim().max(300).optional().transform((value) => (value ? value : null)),
  webhookSecret: z.string().trim().max(300).optional().transform((value) => (value ? value : null)),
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
  note: z.string().trim().max(500).optional().transform((value) => (value ? value : null)),
});

export const manualTrackingSchema = z.object({
  orderId: z.string().min(1),
  trackingCode: z.string().trim().min(3, 'Enter the courier tracking code').max(80),
  consignmentId: z.string().trim().max(80).optional().transform((value) => (value ? value : null)),
  note: z.string().trim().max(500).optional().transform((value) => (value ? value : null)),
});

export const cancelConsignmentSchema = z.object({
  orderId: z.string().min(1),
  reason: z.string().trim().min(5, 'Give a reason (5+ characters)').max(500),
});

export const syncCourierSchema = z.object({
  orderId: z.string().min(1),
});

export const DEMO_WEBHOOK_HEADER = 'x-demo-signature';
