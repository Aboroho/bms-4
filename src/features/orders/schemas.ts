import { z } from 'zod';

/** Money strings are validated (not coerced) so the server never sees NaN. */
const moneyString = z
  .string()
  .trim()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Enter an amount like 1250 or 1250.50');

const optionalMoney = moneyString.optional().or(z.literal(''));

const discountType = z.enum(['FIXED', 'PERCENT']).optional().nullable();

export const orderLineInputSchema = z.object({
  variantId: z.string().min(1, 'Choose a product variant'),
  quantity: z.coerce.number().int().min(1, 'Quantity must be at least 1').max(100000),
  unitPrice: moneyString,
  discountType,
  discountValue: optionalMoney,
  /** Optional explicit stock location override; defaults to the order store. */
  storeId: z.string().optional(),
});

export const createOrderSchema = z.object({
  storeId: z.string().min(1, 'Choose a store'),
  channel: z.enum(['FACEBOOK', 'IN_STORE', 'OTHER']).default('FACEBOOK'),
  orderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date').optional(),
  customerId: z.string().optional().nullable(),
  customerName: z.string().trim().min(2, 'Enter the customer name').max(150),
  customerPhone: z.string().trim().max(30).optional().or(z.literal('')),
  customerAltPhone: z.string().trim().max(30).optional().or(z.literal('')),
  deliveryAddress: z.string().trim().max(500).optional().or(z.literal('')),
  deliveryDistrict: z.string().trim().max(100).optional().or(z.literal('')),
  deliveryUpazila: z.string().trim().max(100).optional().or(z.literal('')),
  deliveryNote: z.string().trim().max(500).optional().or(z.literal('')),
  internalNote: z.string().trim().max(1000).optional().or(z.literal('')),
  courierNote: z.string().trim().max(500).optional().or(z.literal('')),
  deliveryCharge: optionalMoney,
  orderDiscountType: discountType,
  orderDiscountValue: optionalMoney,
  amountPaid: optionalMoney,
  /** Keep the entered status when stock is short (default: pre-order the order). */
  lines: z.array(orderLineInputSchema).min(1, 'Add at least one line'),
  idempotencyKey: z.string().min(8).max(120).optional(),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const updateOrderSchema = createOrderSchema
  .omit({ idempotencyKey: true })
  .extend({ orderId: z.string().min(1), expectedVersion: z.coerce.number().int().optional() });

export type UpdateOrderInput = z.infer<typeof updateOrderSchema>;

export const lineTransitionSchema = z.object({
  orderLineId: z.string().min(1),
  to: z.enum([
    'PENDING',
    'CONFIRMED',
    'PRE_ORDER',
    'ON_HOLD',
    'READY_TO_DISPATCH',
    'DISPATCHED',
    'DELIVERED',
    'RETURN_PROCESSING',
    'EXCHANGE_PROCESSING',
    'RETURNED',
    'EXCHANGED',
    'DAMAGED',
    'LOST',
    'CANCELLED',
  ]),
  quantity: z.coerce.number().int().min(1),
  reason: z.string().trim().max(500).optional().or(z.literal('')),
  note: z.string().trim().max(500).optional().or(z.literal('')),
  override: z.boolean().optional(),
});

export const transitionLinesSchema = z.object({
  orderId: z.string().min(1),
  transitions: z.array(lineTransitionSchema).min(1, 'Select at least one line'),
});

export type TransitionLinesInput = z.infer<typeof transitionLinesSchema>;

export const orderActionSchema = z.object({
  orderId: z.string().min(1),
  action: z.enum(['confirm', 'preorder', 'hold', 'cancel', 'reopen', 'dispatch']),
  reason: z.string().trim().max(500).optional().or(z.literal('')),
  /** Cancelling after a courier booking keeps the booking; the UI warns, the flag acknowledges. */
  acknowledgeCourierBooking: z.boolean().optional(),
});

export type OrderActionInput = z.infer<typeof orderActionSchema>;

export const deleteOrderSchema = z.object({ orderId: z.string().min(1) });

export const recordPaymentSchema = z.object({
  orderId: z.string().min(1),
  amountPaid: moneyString,
  note: z.string().trim().max(500).optional().or(z.literal('')),
});

/** Normalises empty form strings to null for optional text fields. */
export function nullifyEmpty<T extends Record<string, unknown>>(input: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    out[key] = value === '' ? null : value;
  }
  return out as T;
}
