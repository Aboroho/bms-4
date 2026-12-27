import { z } from 'zod';
import { customerAddressSchema } from '@/features/customers/shared';
import { canonicalDistrict, isKnownDistrict, isUpazilaOf } from '@/lib/geo/bd-locations';
import { idempotencyKey, optionalPhoneField, optionalText, phoneField, positiveInt } from '@/lib/validation/primitives';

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

export const updateEcommerceSiteSchema = z.object({
  siteId: z.string().min(1),
  name: z.string().trim().min(2).max(150).optional(),
  publicBaseUrl: httpsUrl.nullable().optional(),
  isActive: z.boolean().optional(),
  orderStoreId: z.string().min(1).nullable().optional(),
  allowLowStockOrders: z.boolean().optional(),
  // Core BMS prices and order invoices are denominated in Bangladeshi taka.
  currency: z.literal('BDT').optional(),
  codEnabled: z.boolean().optional(),
  guestCheckoutEnabled: z.boolean().optional(),
  catalogMode: z.enum(['ALL_ACTIVE', 'SELECTED']).optional(),
  preorderMessage: z.string().trim().min(10).max(500).optional(),
  logoUrl: z.union([z.string().trim().max(1000), z.literal(''), z.null()]).optional(),
  contactEmail: z.union([z.string().trim().email().max(191), z.literal(''), z.null()]).optional(),
  contactPhone: z.union([z.string().trim().max(30), z.literal(''), z.null()]).optional(),
  seoTitle: z.union([z.string().trim().max(200), z.literal(''), z.null()]).optional(),
  seoDescription: z.union([z.string().trim().max(500), z.literal(''), z.null()]).optional(),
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

export const ecommerceSiteIdSchema = z.object({ siteId: z.string().min(1) }).strict();
export const siteCredentialIdSchema = ecommerceSiteIdSchema.extend({ credentialId: z.string().min(1) }).strict();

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
  couponCode: z.string().trim().min(1).max(80).optional(),
  deliveryDistrict: z.string().trim().min(2).max(100).transform(canonicalDistrict).refine(isKnownDistrict, 'Choose a valid Bangladesh district.').optional(),
}).strict();

const ecommercePlaceOrderFields = z.object({
  items: cartItems,
  customerName: z.string().trim().min(2).max(150),
  customerPhone: phoneField,
  customerAltPhone: optionalPhoneField,
  ...deliveryAddress.shape,
  externalOrderId: z.string().trim().min(1).max(120).optional(),
  purchaseEventId: z.string().trim().min(1).max(160).optional(),
  couponCode: z.string().trim().min(1).max(80).optional(),
});

export const ecommercePlaceOrderSchema = ecommercePlaceOrderFields.extend({
  paymentMethod: z.literal('COD').default('COD'),
}).strict().superRefine((input, ctx) => validateDeliveryLocation(input, ctx));

export const ecommerceBkashCheckoutSchema = ecommercePlaceOrderFields.extend({
  paymentMethod: z.literal('BKASH').default('BKASH'),
  returnUrl: z.string().trim().url().max(500),
}).strict().superRefine((input, ctx) => validateDeliveryLocation(input, ctx));

export const ecommerceSslcommerzCheckoutSchema = ecommercePlaceOrderFields.extend({
  paymentMethod: z.literal('SSLCOMMERZ').default('SSLCOMMERZ'),
  returnUrl: z.string().trim().url().max(500).optional(),
}).strict().superRefine((input, ctx) => validateDeliveryLocation(input, ctx));

export type EcommerceSslcommerzCheckoutInput = z.infer<typeof ecommerceSslcommerzCheckoutSchema>;

export const ecommercePaymentSettingsSchema = z.object({
  siteId: z.string().min(1),
  codEnabled: z.boolean(),
  bkash: z.object({
    enabled: z.boolean(),
    environment: z.enum(['SANDBOX', 'PRODUCTION']),
    appKey: z.string().trim().max(500).optional(),
    appSecret: z.string().max(2000).optional(),
    username: z.string().trim().max(500).optional(),
    password: z.string().max(2000).optional(),
    clearCredentials: z.boolean().optional(),
  }).strict(),
}).strict();

export const ecommercePaymentStatusSchema = z.object({
  paymentId: z.string().min(1).max(60),
  paymentToken: z.string().trim().min(20).max(200),
}).strict();

export const ecommerceAttributionCorrectionSchema = z.object({
  orderId: z.string().trim().min(1).max(60),
  targetSiteId: z.string().trim().min(1).max(60),
  reason: z.string().trim().min(10).max(500),
}).strict();

export const ecommerceVisitorHeartbeatSchema = z.object({
  visitorId: z.string().trim().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/),
  sessionId: z.string().trim().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/),
}).strict();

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

export const ecommerceInventoryBulkSchema = z.object({
  stockItemIds: z.array(z.string().min(1)).min(1).max(100).optional(),
  skus: z.array(z.string().trim().min(1).max(80)).min(1).max(100).optional(),
}).strict().refine((input) => Boolean(input.stockItemIds) !== Boolean(input.skus), 'Provide exactly one list: stockItemIds or skus.')
  .refine((input) => new Set(input.stockItemIds ?? input.skus).size === (input.stockItemIds ?? input.skus)?.length, 'Inventory items must be unique.');

export const ecommerceCartPatchSchema = z.object({
  items: cartItems.optional(),
  couponCode: z.union([z.string().trim().min(1).max(80), z.literal(''), z.null()]).optional(),
}).strict().refine((input) => input.items !== undefined || input.couponCode !== undefined, 'Provide cart items or a coupon update.');

export const ecommerceCartMergeSchema = z.object({
  sourceCartId: z.string().min(1).max(60),
  sourceCartToken: z.string().min(20).max(200),
}).strict();

export const ecommerceCouponValidateSchema = z.object({
  code: z.string().trim().min(1).max(80),
  subtotal: z.union([z.string(), z.number()]).refine((value) => Number.isFinite(Number(value)) && Number(value) >= 0),
}).strict();

export const ecommerceCustomerPasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(10).max(128),
}).strict();

export const ecommerceGuestTrackingSchema = z.object({
  code: z.string().trim().min(3).max(30),
  phone: phoneField,
}).strict();

export const ecommerceTrackingPlatformSchema = z.enum(['meta', 'google', 'tiktok']);
export const ecommerceTrackingEventNameSchema = z.enum([
  'PageView', 'ViewContent', 'Search', 'AddToCart', 'RemoveFromCart', 'ViewCart',
  'InitiateCheckout', 'AddPaymentInfo', 'AddShippingInfo', 'Purchase', 'Login', 'Lead', 'CompleteRegistration',
]);

export const ecommerceTrackingEventSchema = z.object({
  platform: ecommerceTrackingPlatformSchema,
  event_name: ecommerceTrackingEventNameSchema,
  event_id: z.string().trim().min(1).max(160),
  event_time: z.union([z.number().int().positive(), z.string().datetime()]).optional(),
  page_url: z.string().url().max(2000).optional(),
  referrer: z.string().url().max(2000).optional(),
  search_string: z.string().trim().max(200).optional(),
  content_ids: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  content_name: z.string().trim().max(200).optional(),
  content_type: z.string().trim().max(40).optional(),
  /** Server-derived at ingest from request headers (never trusted from the body on the public path). */
  client_ip_address: z.string().trim().max(45).optional(),
  client_user_agent: z.string().trim().max(512).optional(),
  value: z.union([z.string(), z.number()]).refine((value) => Number.isFinite(Number(value)) && Number(value) >= 0).optional(),
  currency: z.literal('BDT').optional(),
  customer: z.object({ email: z.string().trim().email().max(191).optional(), phone: z.string().trim().max(30).optional() }).strict().optional(),
  order: z.object({
    id: z.string().min(1).max(60).optional(),
    code: z.string().min(1).max(30).optional(),
    value: z.union([z.string(), z.number()]).refine((value) => Number.isFinite(Number(value)) && Number(value) >= 0).optional(),
    currency: z.literal('BDT').optional(),
    items: z.array(z.object({ sku: z.string().max(80), quantity: positiveInt, price: z.union([z.string(), z.number()]) }).strict()).max(50).optional(),
  }).strict().optional(),
}).strict();

export const ecommerceTrackingBatchSchema = z.object({
  events: z.array(ecommerceTrackingEventSchema).min(1).max(100),
}).strict();

const trackingMappingFieldSchema = z.object({
  source: z.enum([
    'event.event_id', 'event.event_name', 'event.event_time', 'event.page_url', 'event.referrer', 'event.search_string',
    'event.value', 'event.currency', 'event.content_ids', 'event.content_name', 'event.content_type',
    'event.client_ip_address', 'event.client_user_agent',
    'customer.email', 'customer.phone', 'order.id', 'order.code', 'order.value',
    'order.currency', 'order.items', 'site.name',
  ]),
  transform: z.enum(['identity', 'trim', 'lowercase', 'uppercase', 'sha256', 'number', 'money', 'json', 'ids', 'contents']).default('identity'),
  defaultValue: z.unknown().optional(),
}).strict();

export const ecommerceTrackingMappingSchema = z.record(
  z.enum(['meta', 'google', 'tiktok']),
  z.record(ecommerceTrackingEventNameSchema, z.record(z.string().trim().min(1).max(80), trackingMappingFieldSchema)),
);

export const ecommerceTrackingPreviewSchema = z.object({
  siteId: z.string().min(1),
  platform: ecommerceTrackingPlatformSchema,
  eventName: ecommerceTrackingEventNameSchema,
  mapping: ecommerceTrackingMappingSchema.optional(),
}).strict();

export const ecommerceTrackingTestSchema = z.object({
  siteId: z.string().min(1),
  platform: ecommerceTrackingPlatformSchema,
  eventName: ecommerceTrackingEventNameSchema,
  testCode: z.string().trim().min(3).max(100),
}).strict();

export const ecommerceTrackingSettingsSchema = z.object({
  siteId: z.string().min(1),
  meta: z.object({ enabled: z.boolean(), pixelId: z.string().trim().max(100).nullable().optional(), accessToken: z.string().max(2000).optional(), clearAccessToken: z.boolean().optional() }).strict().optional(),
  google: z.object({ enabled: z.boolean(), measurementId: z.string().trim().max(100).nullable().optional(), apiSecret: z.string().max(2000).optional(), clearApiSecret: z.boolean().optional() }).strict().optional(),
  tiktok: z.object({ enabled: z.boolean(), pixelId: z.string().trim().max(100).nullable().optional(), accessToken: z.string().max(2000).optional(), clearAccessToken: z.boolean().optional() }).strict().optional(),
  eventToggles: z.record(ecommerceTrackingEventNameSchema, z.boolean()).optional(),
  dataMapping: ecommerceTrackingMappingSchema.optional(),
  resetMapping: z.boolean().optional(),
}).strict();

export const ecommercePathIdSchema = z.string().min(1).max(60);
export const ecommerceIdempotencyKeySchema = idempotencyKey;

// ---- Ecommerce platform expansion (reviews, wishlist, password reset, pages, banners)

export const ecommerceReviewSubmitSchema = z.object({
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(200).optional(),
  body: z.string().trim().min(3).max(2000),
  authorName: z.string().trim().min(2).max(150).optional(),
}).strict();

export const ecommerceReviewQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
}).strict();

export const ecommerceWishlistItemSchema = z.object({
  productId: z.string().min(1).max(60),
}).strict();

export const ecommerceWishlistMergeSchema = z.object({
  guestToken: z.string().trim().min(20).max(200),
}).strict();

export const ecommercePasswordResetRequestSchema = z.object({
  email: z.string().trim().email().max(191).transform((value) => value.toLowerCase()),
  resetPath: z.string().trim().max(200).regex(/^\/[A-Za-z0-9/_-]*$/, 'Use a site-relative path.').optional(),
}).strict();

export const ecommercePasswordResetConfirmSchema = z.object({
  token: z.string().trim().min(20).max(200),
  password: z.string().min(10).max(128),
}).strict();

export const ecommercePageUpsertSchema = z.object({
  siteId: z.string().min(1),
  pageId: z.string().min(1).optional(),
  slug: z.string().trim().min(1).max(160),
  title: z.string().trim().min(2).max(200),
  content: z.string().min(1).max(200_000),
  seoTitle: z.union([z.string().trim().max(200), z.literal(''), z.null()]).optional(),
  seoDescription: z.union([z.string().trim().max(500), z.literal(''), z.null()]).optional(),
  isPublished: z.boolean().optional(),
}).strict();

export const ecommercePagePublishSchema = z.object({
  siteId: z.string().min(1),
  pageId: z.string().min(1),
  isPublished: z.boolean(),
}).strict();

export const ecommercePageDeleteSchema = z.object({
  siteId: z.string().min(1),
  pageId: z.string().min(1),
}).strict();

export const ecommerceBannerUpsertSchema = z.object({
  siteId: z.string().min(1),
  bannerId: z.string().min(1).optional(),
  title: z.union([z.string().trim().max(200), z.literal(''), z.null()]).optional(),
  description: z.union([z.string().trim().max(500), z.literal(''), z.null()]).optional(),
  imageUrl: z.string().trim().min(1).max(1000),
  mobileImageUrl: z.union([z.string().trim().max(1000), z.literal(''), z.null()]).optional(),
  altText: z.string().trim().min(2).max(200),
  ctaText: z.union([z.string().trim().max(80), z.literal(''), z.null()]).optional(),
  ctaUrl: z.union([z.string().trim().max(1000), z.literal(''), z.null()]).optional(),
  placement: z.string().trim().min(1).max(60),
  sortOrder: z.number().int().min(0).max(10000),
  isActive: z.boolean(),
  startsAt: z.union([z.string().datetime({ offset: true }), z.string().datetime(), z.literal(''), z.null()]).optional(),
  endsAt: z.union([z.string().datetime({ offset: true }), z.string().datetime(), z.literal(''), z.null()]).optional(),
}).strict();

export const ecommerceBannerStateSchema = z.object({
  siteId: z.string().min(1),
  bannerId: z.string().min(1),
  isActive: z.boolean(),
}).strict();

export const ecommerceBannerDeleteSchema = z.object({
  siteId: z.string().min(1),
  bannerId: z.string().min(1),
}).strict();

export const ecommerceReviewModerationSchema = z.object({
  siteId: z.string().min(1),
  reviewId: z.string().min(1),
  status: z.enum(['APPROVED', 'REJECTED']),
  rejectionReason: z.string().trim().max(300).optional(),
}).strict();

export const ecommerceReviewAdminQuerySchema = z.object({
  siteId: z.string().min(1),
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  page: z.coerce.number().int().min(1).max(100000).default(1),
}).strict();

export const ecommerceStorePaymentSettingsSchema = z.object({
  storeId: z.string().min(1),
  codEnabled: z.boolean(),
  environment: z.enum(['SANDBOX', 'PRODUCTION']),
  bkash: z.object({
    enabled: z.boolean(),
    appKey: z.string().trim().max(500).optional(),
    appSecret: z.string().max(2000).optional(),
    username: z.string().trim().max(500).optional(),
    password: z.string().max(2000).optional(),
    clearCredentials: z.boolean().optional(),
  }).strict(),
  sslcommerz: z.object({
    enabled: z.boolean(),
    storeId: z.string().trim().max(500).optional(),
    storePassword: z.string().max(2000).optional(),
    clearCredentials: z.boolean().optional(),
  }).strict(),
}).strict();

export type EcommerceReviewSubmitInput = z.infer<typeof ecommerceReviewSubmitSchema>;
export type EcommerceStorePaymentSettingsInput = z.infer<typeof ecommerceStorePaymentSettingsSchema>;

export type CreateEcommerceSiteInput = z.infer<typeof createEcommerceSiteSchema>;
export type UpdateEcommerceSiteInput = z.infer<typeof updateEcommerceSiteSchema>;
export type EcommerceCartQuoteInput = z.infer<typeof ecommerceCartQuoteSchema>;
export type EcommercePlaceOrderInput = z.infer<typeof ecommercePlaceOrderSchema>;
export type EcommerceBkashCheckoutInput = z.infer<typeof ecommerceBkashCheckoutSchema>;
export type EcommerceSslcommerzCheckoutInput2 = z.infer<typeof ecommerceSslcommerzCheckoutSchema>;
export type EcommercePaymentSettingsInput = z.infer<typeof ecommercePaymentSettingsSchema>;
export type EcommerceRegisterInput = z.infer<typeof ecommerceRegisterSchema>;
export type EcommerceTrackingEventInput = z.infer<typeof ecommerceTrackingEventSchema>;
export type EcommerceTrackingSettingsInput = z.infer<typeof ecommerceTrackingSettingsSchema>;
