import { z } from 'zod';
import { canonicalDistrict, isKnownDistrict } from '@/lib/geo/bd-locations';
import { locationBelongsTo } from '@/lib/geo/bd-areas';
import { isCalendarDate } from '@/features/orders/domain/hold-until';
import { dateInput, idempotencyKey, optionalMoney, optionalPhoneField, optionalText, phoneField, positiveInt, reasonField, requiredMoney } from '@/lib/validation/primitives';

export const holdUntilDateInput = z.union([
  z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a valid Hold until date').refine(isCalendarDate, 'Enter a valid Hold until date'),
  z.literal(''),
  z.null(),
]).optional();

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
  // A stored Area/Thana may be an OFFICIAL upazila/thana of the district OR a
  // curated delivery area (Uttara, Mirpur 10, Bashundhara R/A, Agrabad…): both
  // live in the existing `deliveryUpazila` string prop, so both are valid.
  const validUpazila = upazila && isKnownDistrict(district) && locationBelongsTo(district, upazila);
  return {
    ...input,
    deliveryDistrict: district,
    deliveryUpazila: validUpazila ? upazila : upazila && !isKnownDistrict(district) ? upazila : undefined,
  };
}

/**
 * Address fields for an order. Blank is allowed on the way in so an in-store
 * sale can be saved with no delivery details; `requireDeliveryDetails` (service)
 * is what rejects a blank address on a channel that actually ships.
 */
export const createOrderAddressSchema = z.object({
  deliveryAddress: z.string().trim().max(500).default(''),
  deliveryDistrict: z.string().trim().max(100).default(''),
  deliveryUpazila: optionalText(100),
  deliveryNote: optionalText(500),
});

export const createOrderSchema = createOrderAddressSchema.extend({
  storeId: z.string().min(1, 'Choose a store'),
  channel: z.enum(['FACEBOOK', 'IN_STORE', 'OTHER', 'WEBSITE']),
  /** Legacy placed-date input remains accepted for API clients; the dashboard uses holdUntil instead. */
  orderDate: dateInput.optional(),
  holdUntil: holdUntilDateInput,
  customerId: z.string().optional().nullable(),
  /*
   * Customer details are optional for an in-store sale: it is a cash handover at
   * the counter, not a parcel that needs a name, phone and address. The rule is
   * *relaxed* here and then enforced per channel in the service, because the
   * schema alone does not know the channel when it validates a single field.
   */
  customerName: z.string().trim().max(150).default(''),
  // Blank is allowed only for a counter sale; when a number is given it still has
  // to be a real one, or the profile it creates is unusable.
  customerPhone: z.union([z.literal(''), phoneField]).default(''),
  customerAltPhone: optionalPhoneField,
  saveCustomer: z.boolean().default(true),
  internalNote: optionalText(1000),
  // Spec 7.4 D: the courier sees this note, so it is hidden for in-store sales.
  courierNote: optionalText(500).optional(),
  lines: z.array(orderLineSchema).min(1, 'Add at least one item').max(50, 'Too many lines for one order'),
  /*
   * The status the order opens in. Only the three an order can legitimately be
   * *created* in are offered; everything else is reached by transition. The
   * channel rule (no pre-order or hold for a counter sale) is enforced in the
   * service, where the channel is known.
   */
  initialStatus: z.enum(['PENDING', 'PRE_ORDER', 'ON_HOLD']).optional(),
  deliveryCharge: optionalMoney,
  /** Set only when a permitted user deliberately replaced the store's amount. */
  deliveryChargeOverride: z.boolean().optional(),
  orderDiscountType: z.enum(['FIXED', 'PERCENT']).nullable().optional(),
  orderDiscountValue: optionalMoney,
  /// Advance already received with the order. Stored as a manual OrderCollection.
  amountPaid: optionalMoney,
  /// How the counter sale (or advance) was paid. Cash by default.
  paymentMethod: z.enum(['CASH', 'BKASH', 'NAGAD', 'BANK_TRANSFER', 'OTHER']).optional(),
  idempotencyKey,
});

export const updateOrderSchema = orderAddressSchema.extend({
  orderId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  holdUntil: holdUntilDateInput,
  /*
   * Editing may also target an in-store order, which legitimately has no
   * customer details. The shape is still checked when a value is supplied, and
   * the service refuses a blank name or phone on a channel that ships.
   */
  customerName: z.union([z.literal(''), z.string().trim().min(2).max(150)]),
  customerPhone: z.union([z.literal(''), phoneField]),
  customerAltPhone: optionalPhoneField,
  internalNote: optionalText(1000),
  courierNote: optionalText(500).optional(),
  lines: z.array(orderLineSchema.extend({ id: z.string().optional() })).min(1).max(50),
  deliveryCharge: optionalMoney,
  /** Set only when a permitted user deliberately replaced the store's amount. */
  deliveryChargeOverride: z.boolean().optional(),
  orderDiscountType: z.enum(['FIXED', 'PERCENT']).nullable().optional(),
  orderDiscountValue: optionalMoney,
  reason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  idempotencyKey,
});

/**
 * Focused line-item edit: what is in the box and what it costs — nothing else.
 *
 * The full `updateOrderSchema` also carries the customer, the delivery address
 * and both notes, and requires a delivery address and district of at least a
 * few characters. A counter sale legitimately has neither, so editing the lines
 * of an in-store order through the full schema failed on fields that were not
 * even on screen. This schema carries only what the line editor actually edits,
 * and the command fills everything else from the persisted order, so a line-only
 * edit can neither fail on hidden fields nor overwrite them.
 */
export const updateOrderLinesSchema = z.object({
  orderId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  lines: z.array(orderLineSchema.extend({ id: z.string().optional() })).min(1, 'Add at least one item').max(50, 'Too many lines for one order'),
  deliveryCharge: optionalMoney,
  /** Set only when a permitted user deliberately replaced the store's amount. */
  deliveryChargeOverride: z.boolean().optional(),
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
    'CANCELLED',
  ]),
  reason: z.string().trim().max(500).nullish().transform((value) => (value ? value : null)),
  override: z.boolean().default(false),
  confirmRackOutWarning: z.boolean().optional().default(false),
});

export type UpdateOrderLinesInput = z.infer<typeof updateOrderLinesSchema>;

export const createOrderLabelSchema = z.object({
  orderId: z.string().min(1),
  text: z.string().trim().min(1, 'Enter a label').max(100, 'Labels are limited to 100 characters'),
  type: z.enum(['danger', 'attention', 'positive', 'general']),
});

export const removeOrderLabelSchema = z.object({
  orderId: z.string().min(1),
  labelId: z.string().min(1),
});

/** Narrow command: removes only the Store transfer requested system label. */
export const removeStoreTransferRequestedLabelSchema = z.object({
  orderId: z.string().min(1),
});

/**
 * Dedicated single-note update: exactly one of the two existing note fields,
 * nothing else from the order. An empty value clears that one note.
 */
export const updateOrderNoteSchema = z.object({
  orderId: z.string().min(1),
  note: z.enum(['internal', 'courier']),
  value: z.string().trim().max(1000, 'Notes are limited to 1000 characters').nullish().transform((value) => (value ? value : null)),
  expectedVersion: z.coerce.number().int().min(0),
});

export const cancelOrderSchema = z.object({
  orderId: z.string().min(1),
  reason: reasonField,
});

/** Quantity-level transitions available from Return & Delivery; exchange-only states are intentionally absent. */
export const recordLineStatusChangesSchema = z.object({
  orderId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  idempotencyKey: z.string().min(8).max(120),
  reason: z.string().trim().min(5, 'Provide a reason').max(500),
  reasonKind: z.enum(['CUSTOMER_REJECTED', 'WRONG_SIZE', 'DEFECTIVE', 'WRONG_ITEM', 'COURIER_RETURN', 'OTHER']).default('OTHER'),
  changes: z.array(z.object({
    orderLineId: z.string().min(1),
    quantity: positiveInt,
    /*
     * The five line-item outcomes an administrator can grant individually.
     * EXCHANGE_PROCESSING and EXCHANGED are deliberately absent: exchange
     * processing begins only through the exchange creation workflow and
     * Exchanged is recorded only through the exchange receipt workflow, so
     * neither is ever a generic line-status action.
     */
    status: z.enum(['DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'LOST']),
    physicallyReceivedAndInspected: z.boolean().default(false),
  })).min(1).max(100).refine(
    (changes) => new Set(changes.map((change) => change.orderLineId)).size === changes.length,
    'The same order line may only appear once.',
  ),
});

/** One in-place quantity allocation transition from the order detail Return & Delivery list. */
export const transitionOrderLineAllocationSchema = z.object({
  orderId: z.string().min(1),
  orderLineId: z.string().min(1),
  expectedVersion: z.coerce.number().int().min(0),
  idempotencyKey: z.string().min(8).max(120),
  quantity: positiveInt,
  /** Same five granular line outcomes; exchange states are never a generic transition. */
  targetStatus: z.enum(['DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'LOST']),
  storeId: z.string().trim().min(1).nullish().transform((value) => value || null),
  physicallyReceivedAndInspected: z.boolean().default(false),
  reason: optionalText(500),
  note: optionalText(500),
});

/** Recording the physical handover of the parcel (order-level dispatch). */
export const markOrderDispatchedSchema = z.object({
  orderId: z.string().min(1),
  note: optionalText(500),
  confirmRackOutWarning: z.boolean().optional().default(false),
  idempotencyKey,
});

export const resolveDeliveryAttentionSchema = z.object({
  orderId: z.string().min(1),
  reason: reasonField,
});

export const recordCollectedSchema = z.object({
  orderId: z.string().min(1),
  collectedAmount: requiredMoney,
  note: optionalText(500),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type UpdateOrderInput = z.infer<typeof updateOrderSchema>;
export type OrderLineInput = z.infer<typeof orderLineSchema>;
