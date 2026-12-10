import { z } from 'zod';
import { canonicalDistrict, isKnownDistrict, upazilasOf } from '@/lib/geo/bd-locations';
import { dateInput, idempotencyKey, optionalMoney, optionalPhoneField, optionalText, phoneField, positiveInt, reasonField, requiredMoney } from '@/lib/validation/primitives';

export const orderLineSchema = z.object({
  stockItemId: z.string().min(1, 'Choose an item'),
  quantity: positiveInt,
  unitPrice: requiredMoney,
  discountType: z.enum(['FIXED', 'PERCENT']).nullable().optional(),
  discountValue: optionalMoney,
});

export const orderAddressSchema = z.object({
  deliveryAddress: z.string().trim().min(3, 'Enter the delivery address').max(500),
  deliveryDistrict: z.string().trim().min(2, 'Choose the district').max(100),
  deliveryUpazila: optionalText(100),
  deliveryNote: optionalText(500),
});

/**
 * Normalise what was received for delivery: the official district spelling, and
 * an upazila only when it genuinely belongs to that district.
 *
 * The schema stays a plain object so `extend` still works; this runs at the top
 * of the service, where both create and edit pass through.
 */
export function normalizeDeliveryLocation<T extends { deliveryDistrict: string; deliveryUpazila?: string | null }>(input: T): T {
  const district = canonicalDistrict(input.deliveryDistrict);
  const upazila = input.deliveryUpazila?.trim();
  const validUpazila = upazila && isKnownDistrict(district) && upazilasOf(district).some((entry) => entry.en.toLowerCase() === upazila.toLowerCase());
  return {
    ...input,
    deliveryDistrict: district,
    deliveryUpazila: validUpazila ? upazila : upazila && !isKnownDistrict(district) ? upazila : undefined,
  };
}

export const createOrderSchema = orderAddressSchema.extend({
  storeId: z.string().min(1, 'Choose a store'),
  channel: z.enum(['FACEBOOK', 'IN_STORE', 'OTHER']),
  orderDate: dateInput,
  customerId: z.string().optional().nullable(),
  customerName: z.string().trim().min(2, 'Enter the customer name').max(150),
  customerPhone: phoneField,
  customerAltPhone: optionalPhoneField,
  saveCustomer: z.boolean().default(true),
  internalNote: optionalText(1000),
  // Spec 7.4 D: the courier sees this note, so it is hidden for in-store sales.
  courierNote: optionalText(500).optional(),
  lines: z.array(orderLineSchema).min(1, 'Add at least one item').max(50, 'Too many lines for one order'),
  deliveryCharge: optionalMoney,
  orderDiscountType: z.enum(['FIXED', 'PERCENT']).nullable().optional(),
  orderDiscountValue: optionalMoney,
  amountPaid: optionalMoney,
  idempotencyKey,
});

export const updateOrderSchema = orderAddressSchema.extend({
  orderId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  customerName: z.string().trim().min(2).max(150),
  customerPhone: phoneField,
  customerAltPhone: optionalPhoneField,
  internalNote: optionalText(1000),
  courierNote: optionalText(500).optional(),
  lines: z.array(orderLineSchema.extend({ id: z.string().optional() })).min(1).max(50),
  deliveryCharge: optionalMoney,
  orderDiscountType: z.enum(['FIXED', 'PERCENT']).nullable().optional(),
  orderDiscountValue: optionalMoney,
  reason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  idempotencyKey,
});

export const changeOrderStatusSchema = z.object({
  orderId: z.string().min(1),
  status: z.enum([
    'PENDING',
    'PRE_ORDER',
    'ON_HOLD',
    'CONFIRMED',
    'READY_TO_DISPATCH',
    'DISPATCHED',
    'DELIVERED',
    'PARTIALLY_DELIVERED',
    'RETURN_PROCESSING',
    'RETURNED',
    'DAMAGED',
    'EXCHANGE_PROCESSING',
    'PARTIALLY_EXCHANGED',
    'EXCHANGED',
    'CANCELLED',
  ]),
  reason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  override: z.boolean().default(false),
});

export const cancelOrderSchema = z.object({
  orderId: z.string().min(1),
  reason: reasonField,
});

export const lineStatusSchema = z.object({
  orderId: z.string().min(1),
  lineId: z.string().min(1),
  status: z.enum([
    'PENDING',
    'PRE_ORDER',
    'ON_HOLD',
    'CONFIRMED',
    'READY_TO_DISPATCH',
    'DISPATCHED',
    'DELIVERED',
    'RETURN_PROCESSING',
    'RETURNED',
    'DAMAGED',
    'EXCHANGE_PROCESSING',
    'EXCHANGED',
    'CANCELLED',
  ]),
  reason: z.string().trim().min(5, 'Provide a reason').max(500),
});

export const recordCollectedSchema = z.object({
  orderId: z.string().min(1),
  collectedAmount: requiredMoney,
  note: optionalText(500),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type UpdateOrderInput = z.infer<typeof updateOrderSchema>;
export type OrderLineInput = z.infer<typeof orderLineSchema>;
