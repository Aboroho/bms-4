import { z } from 'zod';
import { customerAddressSchema } from '@/features/customers/schemas';
import { canonicalDistrict, isKnownDistrict, isUpazilaOf } from '@/lib/geo/bd-locations';
import { idempotencyKey, moneyString, optionalMoney, optionalPhoneField, optionalText, phoneField, positiveInt } from '@/lib/validation/primitives';

const nonNegativeMoney = moneyString.refine((value) => value === '' || Number(value) >= 0, 'Amount cannot be negative');
const siteSlug = z.string().trim().min(2).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens.');
const httpsUrl = z.string().trim().url().max(500).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}, 'Use an HTTPS URL without embedded credentials.');

export const createEcommerceSiteSchema = z.object({
  name: z.string().trim().min(2).max(150),
  slug: siteSlug,
  publicBaseUrl: httpsUrl.nullable().optional(),
}).strict();

export const shippingRulesSchema = z.object({
  defaultCharge: nonNegativeMoney.optional(),
  districtCharges: z.record(
    z.string().trim().min(2).max(100).refine((district) => isKnownDistrict(canonicalDistrict(district)), 'Choose a valid Bangladesh district.'),
    nonNegativeMoney,
  ).default({}),
  freeShippingThreshold: optionalMoney.optional(),
}).strict();

export const updateEcommerceSiteSchema = z.object({
  siteId: z.string().min(1),
  name: z.string().trim().min(2).max(150).optional(),
  publicBaseUrl: httpsUrl.nullable().optional(),
  isActive: z.boolean().optional(),
  defaultStoreId: z.string().min(1).nullable().optional(),
  // Core BMS prices and order invoices are denominated in Bangladeshi taka.
  currency: z.literal('BDT').optional(),
  codEnabled: z.boolean().optional(),
  guestCheckoutEnabled: z.boolean().optional(),
  defaultDeliveryCharge: nonNegativeMoney.optional(),
  freeShippingThreshold: optionalMoney.optional(),
  shippingRules: shippingRulesSchema.optional(),
  catalogMode: z.enum(['ALL_ACTIVE', 'SELECTED']).optional(),
  metaFeedEnabled: z.boolean().optional(),
  metaFeedTitle: optionalText(150).optional(),
  metaFeedDescription: optionalText(500).optional(),
  trackingWebhookUrl: z.union([httpsUrl, z.literal(''), z.null()]).optional(),
  /** Blank clears it; omission retains the encrypted value. */
  trackingWebhookSecret: z.string().max(2000).optional(),
}).strict();

export const updateEcommerceStoresSchema = z.object({
  siteId: z.string().min(1),
  stores: z.array(z.object({
    storeId: z.string().min(1),
    acceptsOrders: z.boolean(),
    publishesInventory: z.boolean(),
  }).strict()).max(100),
}).strict().refine((input) => new Set(input.stores.map((store) => store.storeId)).size === input.stores.length, {
  message: 'A store may only be selected once.',
  path: ['stores'],
});

export const updateEcommerceProductsSchema = z.object({
  siteId: z.string().min(1),
  products: z.array(z.object({ productId: z.string().min(1), isPublished: z.boolean() }).strict()).max(1000),
}).strict().refine((input) => new Set(input.products.map((product) => product.productId)).size === input.products.length, {
  message: 'A product may only be selected once.',
  path: ['products'],
});

export const issueEcommerceCredentialSchema = z.object({
  siteId: z.string().min(1),
  label: z.string().trim().min(2).max(80),
  scopes: z.array(z.enum(['read', 'write', 'customer'])).min(1).max(3),
  expiresAt: z.string().datetime().nullable().optional(),
}).strict().refine((input) => new Set(input.scopes).size === input.scopes.length, {
  message: 'Scopes must be unique.',
  path: ['scopes'],
});

export const siteCredentialIdSchema = z.object({ siteId: z.string().min(1), credentialId: z.string().min(1) }).strict();

const cartItems = z.array(z.object({ stockItemId: z.string().min(1), quantity: positiveInt }).strict())
  .min(1).max(50)
  .refine((items) => new Set(items.map((item) => item.stockItemId)).size === items.length, 'Combine duplicate items into one line.');

const deliveryAddress = z.object({
  deliveryAddress: z.string().trim().min(3).max(500),
  deliveryDistrict: z.string().trim().min(2).max(100).transform(canonicalDistrict),
  deliveryUpazila: optionalText(100),
  deliveryNote: optionalText(500),
});

function validateDeliveryLocation(
  input: { deliveryDistrict: string; deliveryUpazila?: string | null },
  ctx: z.RefinementCtx,
) {
  if (!isKnownDistrict(input.deliveryDistrict)) {
    ctx.addIssue({ code: 'custom', path: ['deliveryDistrict'], message: 'Choose a valid Bangladesh district.' });
  }
  if (input.deliveryUpazila && isKnownDistrict(input.deliveryDistrict) && !isUpazilaOf(input.deliveryDistrict, input.deliveryUpazila)) {
    ctx.addIssue({ code: 'custom', path: ['deliveryUpazila'], message: 'Choose an upazila in the selected district.' });
  }
}

export const ecommerceCartQuoteSchema = z.object({
  items: cartItems,
  storeId: z.string().min(1).optional(),
  deliveryDistrict: z.string().trim().min(2).max(100).transform(canonicalDistrict).refine(isKnownDistrict, 'Choose a valid Bangladesh district.').optional(),
}).strict();

export const ecommercePlaceOrderSchema = z.object({
  items: cartItems,
  storeId: z.string().min(1).optional(),
  customerName: z.string().trim().min(2).max(150),
  customerPhone: phoneField,
  customerAltPhone: optionalPhoneField,
  ...deliveryAddress.shape,
  externalOrderId: z.string().trim().min(1).max(120).optional(),
  paymentMethod: z.enum(['COD']).default('COD'),
}).strict().superRefine((input, ctx) => validateDeliveryLocation(input, ctx));

export const ecommerceAddressSchema = customerAddressSchema.superRefine((address, ctx) => {
  const district = canonicalDistrict(address.district);
  if (!isKnownDistrict(district)) ctx.addIssue({ code: 'custom', path: ['district'], message: 'Choose a valid Bangladesh district.' });
  if (address.upazila && isKnownDistrict(district) && !isUpazilaOf(district, address.upazila)) {
    ctx.addIssue({ code: 'custom', path: ['upazila'], message: 'Choose an upazila in the selected district.' });
  }
}).transform((address) => ({ ...address, district: canonicalDistrict(address.district) }));

function validateSingleDefaultAddress(addresses: Array<{ isDefault: boolean }>, ctx: z.RefinementCtx) {
  if (addresses.filter((address) => address.isDefault).length > 1) {
    ctx.addIssue({ code: 'custom', path: ['addresses'], message: 'Choose at most one default address.' });
  }
}

export const ecommerceRegisterSchema = z.object({
  name: z.string().trim().min(2).max(150),
  email: z.string().trim().email().max(191).transform((value) => value.toLowerCase()),
  phone: phoneField,
  password: z.string().min(10).max(128),
  addresses: z.array(ecommerceAddressSchema).max(10).default([]),
}).strict().superRefine((input, ctx) => validateSingleDefaultAddress(input.addresses, ctx));

export const ecommerceLoginSchema = z.object({
  login: z.string().trim().min(3).max(191),
  password: z.string().min(1).max(128),
}).strict();

export const ecommerceProfilePatchSchema = z.object({
  name: z.string().trim().min(2).max(150).optional(),
  phone: phoneField.optional(),
  altPhone: optionalPhoneField.optional(),
  email: z.union([z.string().trim().email().max(191).transform((value) => value.toLowerCase()), z.literal(''), z.null()]).optional(),
  addresses: z.array(ecommerceAddressSchema).max(10).optional(),
}).strict().superRefine((input, ctx) => {
  if (input.addresses) validateSingleDefaultAddress(input.addresses, ctx);
});

export const ecommerceAddressDeleteSchema = z.object({ addressId: z.string().min(1) }).strict();

export const ecommerceOrderQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
}).strict();

export const ecommerceInventoryQuerySchema = z.object({
  stockItemId: z.string().min(1).optional(),
  sku: z.string().trim().min(1).max(80).optional(),
}).strict().refine((query) => Boolean(query.stockItemId) !== Boolean(query.sku), 'Provide exactly one of stockItemId or sku.');

export const ecommercePathIdSchema = z.string().min(1).max(60);
export const ecommerceIdempotencyKeySchema = idempotencyKey;

export type CreateEcommerceSiteInput = z.infer<typeof createEcommerceSiteSchema>;
export type UpdateEcommerceSiteInput = z.infer<typeof updateEcommerceSiteSchema>;
export type EcommerceCartQuoteInput = z.infer<typeof ecommerceCartQuoteSchema>;
export type EcommercePlaceOrderInput = z.infer<typeof ecommercePlaceOrderSchema>;
export type EcommerceRegisterInput = z.infer<typeof ecommerceRegisterSchema>;
