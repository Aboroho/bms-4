import 'server-only';

import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DomainError } from '@/lib/errors';
import { ApiRequestError, apiFailure, apiSuccess, statusForApiCode } from '@/lib/api/http';
import { isUniqueConstraintError } from '@/lib/db-utils';
import { authenticateEcommerceFeedRequest, authenticateEcommercePublicTrackingRequest, authenticateEcommerceRequest, requireEcommerceScope, type EcommerceApiContext } from '@/features/ecommerce/server';
import { ECOMMERCE_OPENAPI, resolveEcommerceOperation, type EcommerceOperation } from '@/features/ecommerce/shared';
import { ecommerceAddressSchema, ecommerceBkashCheckoutSchema, ecommercePaymentStatusSchema, ecommerceSslcommerzCheckoutSchema, ecommerceVisitorHeartbeatSchema, ecommerceCartMergeSchema, ecommerceCartPatchSchema, ecommerceCartQuoteSchema, ecommerceCouponValidateSchema, ecommerceCustomerPasswordSchema, ecommerceGuestTrackingSchema, ecommerceInventoryBulkSchema, ecommerceInventoryQuerySchema, ecommerceLoginSchema, ecommerceOrderQuerySchema, ecommercePasswordResetConfirmSchema, ecommercePasswordResetRequestSchema, ecommercePathIdSchema, ecommercePlaceOrderSchema, ecommerceProfilePatchSchema, ecommerceRegisterSchema, ecommerceReviewQuerySchema, ecommerceReviewSubmitSchema, ecommerceTrackingBatchSchema, ecommerceTrackingEventSchema, ecommerceWishlistItemSchema, ecommerceWishlistMergeSchema } from '@/features/ecommerce/shared';
import { DISTRICTS, DIVISIONS, upazilasOf } from '@/lib/geo/bd-locations';
import { addEcommerceCustomerAddress, buildMetaCommerceFeed, cancelEcommerceCustomerOrder, changeEcommerceCustomerPassword, createEcommerceCart, deleteEcommerceCart, deleteEcommerceCustomerAddress, getEcommerceCart, getEcommerceCustomerIdentity, getEcommerceCustomerOrder, getEcommerceCustomerOrderTracking, getEcommerceGuestOrderTracking, getEcommerceCustomerProfile, getEcommerceShippingQuote, getPublicEcommerceConfig, getPublicEcommerceInventory, getPublicEcommerceInventoryBulk, getPublicEcommerceProduct, getPublicEcommerceRelatedProducts, getPublicEcommerceSearchSuggestions, listPublicEcommerceBrands, listPublicEcommerceCategories, listPublicEcommerceCoupons, listEcommerceCustomerOrders, listPublicEcommerceProducts, loginEcommerceCustomer, logoutEcommerceCustomer, mergeEcommerceCart, placeEcommerceOrder, quoteEcommerceCart, registerEcommerceCustomer, updateEcommerceCart, updateEcommerceCustomerProfile, validateEcommerceCart, validatePublicEcommerceCoupon } from '@/features/ecommerce/server';
import { getPublicEcommerceTrackingConfig, storeEcommerceTrackingEvent, storeEcommerceTrackingEvents } from '@/features/ecommerce/server';
import { assertEcommerceStorefrontOrigin, connectedStoreRateCard, recordEcommerceVisitorHeartbeat } from '@/features/ecommerce/server';
import { completeEcommerceBkashCallback, getEcommerceBkashPaymentStatus, listEcommercePaymentMethods, startEcommerceBkashCheckout } from '@/features/ecommerce/server';
import { completeEcommerceSslcommerzCallback, getEcommerceSslcommerzPaymentStatus, handleEcommerceSslcommerzIpn, startEcommerceSslcommerzCheckout } from '@/features/ecommerce/server';
import { confirmEcommercePasswordReset, requestEcommercePasswordReset, submitEcommerceReview, listEcommerceProductReviews, getEcommerceWishlist, addEcommerceWishlistItem, removeEcommerceWishlistItem, mergeEcommerceGuestWishlist, listEcommerceActiveBanners, listEcommercePublishedPages, getEcommercePublishedPage } from '@/features/ecommerce/server';
import { recordRuntimeOperation } from '@/lib/db-query-profiler';
import { can } from '@/lib/auth/authorize';

const MAX_JSON_BYTES = 1_048_576;
const PROFILED_API_SECTIONS = new Set([
  'health', 'site', 'config', 'locations', 'catalog', 'inventory', 'carts', 'customers',
  'orders', 'checkout', 'coupons', 'tracking', 'feeds', 'openapi', 'other',
  'payments', 'shipping', 'reviews', 'wishlist', 'pages', 'banners',
]);
const PROFILED_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']);

async function apiEtagSuccess(request: Request, data: unknown): Promise<Response> {
  const response = apiSuccess(data);
  const body = await response.text();
  const etag = `"${createHash('sha256').update(body).digest('hex')}"`;
  const headers = new Headers(response.headers);
  headers.set('etag', etag);
  headers.set('cache-control', 'private, no-cache, must-revalidate');
  headers.append('vary', 'Authorization');

  const ifNoneMatch = request.headers.get('if-none-match');
  const matches = ifNoneMatch?.trim() === '*' || Boolean(ifNoneMatch?.split(',').some((value) => {
    const validator = value.trim();
    return validator === etag || validator === `W/${etag}`;
  }));
  if (matches) return new Response(null, { status: 304, headers });
  return new Response(body, { status: response.status, headers });
}

async function readJson(request: Request): Promise<unknown> {
  if (!request.body) return {};
  const contentType = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') throw new ApiRequestError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send request bodies as application/json.');
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_JSON_BYTES) throw new ApiRequestError(413, 'PAYLOAD_TOO_LARGE', 'The JSON request body exceeds 1 MiB.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_JSON_BYTES) {
      await reader.cancel();
      throw new ApiRequestError(413, 'PAYLOAD_TOO_LARGE', 'The JSON request body exceeds 1 MiB.');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const source = new TextDecoder().decode(bytes);
  if (!source.trim()) return {};
  try { return JSON.parse(source) as unknown; }
  catch { throw new ApiRequestError(400, 'INVALID_JSON', 'The request body is not valid JSON.'); }
}

function requireRead(context: EcommerceApiContext) { requireEcommerceScope(context, 'read'); }
function requireWrite(context: EcommerceApiContext) { requireEcommerceScope(context, 'write'); }
function requireCustomer(context: EcommerceApiContext) { requireEcommerceScope(context, 'customer'); }

/**
 * Derives the originating client IP / user agent from request headers for
 * provider match keys (Meta user_data.client_ip_address /
 * client_user_agent, TikTok user.ip / user.user_agent). Values are taken
 * from the actual HTTP request — never fabricated, never hashed (providers
 * require them raw), and on the public browser path any body-supplied value
 * is overwritten so a client cannot spoof another visitor's identifiers.
 */
function deriveTrackingClientContext(request: Request): { ip?: string; userAgent?: string } {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const candidateIp = forwarded || request.headers.get('x-real-ip')?.trim() || undefined;
  const userAgent = request.headers.get('user-agent')?.trim() || undefined;
  return {
    ip: candidateIp && candidateIp.length <= 45 && !/\s/.test(candidateIp) ? candidateIp : undefined,
    userAgent: userAgent && userAgent.length <= 512 ? userAgent : undefined,
  };
}

function sanitizePublicTrackingEvent(
  input: z.infer<typeof ecommerceTrackingEventSchema>,
  context: EcommerceApiContext,
  client: { ip?: string; userAgent?: string } = {},
) {
  if (input.event_name === 'Purchase' || input.customer || input.order) {
    throw new ApiRequestError(422, 'VALIDATION', 'Public browser events cannot claim a Purchase or include order/customer identifiers.');
  }
  const sanitizeUrl = (value: string | undefined, requireSiteOrigin: boolean): string | undefined => {
    if (!value) return undefined;
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('invalid');
      if (requireSiteOrigin && (!context.site.publicBaseUrl || url.origin !== new URL(context.site.publicBaseUrl).origin)) {
        throw new Error('origin');
      }
      url.search = '';
      url.hash = '';
      return url.toString();
    } catch {
      throw new ApiRequestError(422, 'VALIDATION', 'Public tracking URLs must be HTTPS and the page URL must use the configured storefront origin.');
    }
  };
  return {
    ...input,
    page_url: sanitizeUrl(input.page_url, true),
    referrer: sanitizeUrl(input.referrer, false),
    // search_string is kept (already trimmed/length-capped by schema): Search
    // events legitimately carry it into custom_data.search_string.
    // Client context ALWAYS comes from this request's headers, never the body.
    client_ip_address: client.ip,
    client_user_agent: client.userAgent,
  };
}

function intParam(value: string | null, fallback: number, min: number, max: number): number {
  if (value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new ApiRequestError(422, 'VALIDATION', `Expected an integer from ${min} to ${max}.`);
  return parsed;
}

function queryString(value: string | null, max = 100): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > max) throw new ApiRequestError(422, 'VALIDATION', 'A query value is too long.');
  return trimmed;
}

function queryBoolean(value: string | null): boolean | undefined {
  if (value === null || value === '') return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new ApiRequestError(422, 'VALIDATION', 'Expected true or false.');
}

function queryMoney(value: string | null): string | undefined {
  if (value === null || value === '') return undefined;
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) throw new ApiRequestError(422, 'VALIDATION', 'Expected a non-negative amount with up to two decimal places.');
  return value;
}

function domainErrorResponse(error: unknown): Response {
  if (error instanceof ApiRequestError) return apiFailure(error.code, error.message, error.status, { fieldErrors: error.fieldErrors });
  if (error instanceof DomainError) return apiFailure(error.code, error.message, statusForApiCode(error.code), { fieldErrors: error.fieldErrors, details: error.details });
  if (error instanceof z.ZodError) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of error.issues) {
      const key = issue.path.join('.') || '_form';
      fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
    }
    return apiFailure('VALIDATION', 'Please check the request parameters.', 422, { fieldErrors });
  }
  if (isUniqueConstraintError(error)) return apiFailure('CONFLICT', 'A record with those site-scoped values already exists.', 409);
  // Exception payloads can contain provider/database details. Never emit them to
  // clients or logs; operational dashboards still receive a non-sensitive code.
  console.error('[ecommerce-api] request failed', error instanceof Error ? error.name : 'UnknownError');
  return apiFailure('INTERNAL', 'Something went wrong. Please try again.', 500);
}

async function dispatch(context: EcommerceApiContext, request: Request, path: string[], operation: EcommerceOperation): Promise<Response> {
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const body = () => readJson(request);

  /*
   * Declared-scope enforcement, applied once for every operation.
   *
   * Each operation declares the API-key scopes it needs; enforcing them from
   * the declaration means a handler can never forget a scope check, and two
   * similar operations can never end up with inconsistent authorization.
   * Handlers keep their own narrower checks where the requirement depends on
   * the request (for example a customer session token being present).
   */
  for (const scope of operation.scopes) requireEcommerceScope(context, scope);

  if (path.length === 1 && path[0] === 'health' && method === 'GET') {
    requireRead(context);
    return apiSuccess({ status: 'ok', site: context.site.slug, checkedAt: new Date().toISOString() });
  }

  if (path.length === 1 && (path[0] === 'site' || path[0] === 'config') && method === 'GET') {
    requireRead(context);
    const [config, tracking] = await Promise.all([
      getPublicEcommerceConfig(context),
      getPublicEcommerceTrackingConfig(context),
    ]);
    return apiEtagSuccess(request, { ...config, tracking });
  }

  if (path.length === 2 && path[0] === 'tracking' && path[1] === 'config' && method === 'GET') {
    requireRead(context);
    return apiEtagSuccess(request, await getPublicEcommerceTrackingConfig(context));
  }

  if (path.length === 1 && path[0] === 'locations' && method === 'GET') {
    requireRead(context);
    const districtName = queryString(url.searchParams.get('district'), 100);
    if (districtName) {
      const district = DISTRICTS.find((entry) => entry.en.toLowerCase() === districtName.toLowerCase());
      if (!district) return apiFailure('NOT_FOUND', 'Bangladesh district not found.', 404);
      return apiSuccess({ district: district.en, division: district.division, upazilas: upazilasOf(district.en) });
    }
    return apiSuccess({ divisions: DIVISIONS, districts: DISTRICTS.map(({ en, bn, division }) => ({ name: en, nameBn: bn, division })) });
  }

  if (path[0] === 'catalog' && path.length >= 2) {
    requireRead(context);
    if (path[1] === 'categories' && path.length === 2 && method === 'GET') return apiEtagSuccess(request, await listPublicEcommerceCategories(context));
    if (path[1] === 'brands' && path.length === 2 && method === 'GET') return apiEtagSuccess(request, await listPublicEcommerceBrands(context));
    if (path[1] === 'search' && path[2] === 'suggestions' && path.length === 3 && method === 'GET') {
      const q = queryString(url.searchParams.get('q'), 100) ?? '';
      return apiSuccess(await getPublicEcommerceSearchSuggestions(context, q));
    }
    if (path[1] === 'products' && path.length === 2 && method === 'GET') {
      const q = queryString(url.searchParams.get('q'), 100);
      const page = intParam(url.searchParams.get('page'), 1, 1, 100_000);
      const pageSize = intParam(url.searchParams.get('pageSize'), 20, 1, 100);
      const sort = queryString(url.searchParams.get('sort'), 20);
      if (sort && !['title', 'newest', 'price_asc', 'price_desc'].includes(sort)) throw new ApiRequestError(422, 'VALIDATION', 'Unsupported product sort.');
      const products = await listPublicEcommerceProducts(context, {
        q, page, pageSize,
        category: queryString(url.searchParams.get('category'), 180),
        brand: queryString(url.searchParams.get('brand'), 180),
        minPrice: queryMoney(url.searchParams.get('minPrice')),
        maxPrice: queryMoney(url.searchParams.get('maxPrice')),
        featured: queryBoolean(url.searchParams.get('featured')),
        inStockOnly: queryBoolean(url.searchParams.get('inStock')),
        sort: sort as 'title' | 'newest' | 'price_asc' | 'price_desc' | undefined,
      });
      // Do not cache free-form search requests at either Redis or HTTP level:
      // a caller may use a phone number or other personal data as the query.
      return q ? apiSuccess(products) : apiEtagSuccess(request, products);
    }
    if (path[1] === 'products' && path.length === 4 && path[3] === 'related' && method === 'GET') {
      const identifier = ecommercePathIdSchema.parse(path[2]);
      const limit = intParam(url.searchParams.get('limit'), 8, 1, 20);
      return apiEtagSuccess(request, await getPublicEcommerceRelatedProducts(context, identifier, limit));
    }
    if (path[1] === 'products' && path.length === 3 && method === 'GET') {
      const identifier = ecommercePathIdSchema.parse(path[2]);
      const product = await getPublicEcommerceProduct(context, identifier);
      return product ? apiEtagSuccess(request, product) : apiFailure('NOT_FOUND', 'Product is not published for this storefront.', 404);
    }
  }

  if (path.length === 2 && path[0] === 'inventory' && path[1] === 'availability' && method === 'GET') {
    requireRead(context);
    const parsed = ecommerceInventoryQuerySchema.parse({ stockItemId: url.searchParams.get('stockItemId') ?? undefined, sku: url.searchParams.get('sku') ?? undefined });
    return apiSuccess(await getPublicEcommerceInventory(context, parsed));
  }

  if (path.length === 3 && path[0] === 'inventory' && path[1] === 'availability' && path[2] === 'bulk' && method === 'POST') {
    requireRead(context);
    const input = ecommerceInventoryBulkSchema.parse(await body());
    return apiSuccess(await getPublicEcommerceInventoryBulk(context, input));
  }

  if (path.length === 1 && path[0] === 'carts' && method === 'POST') {
    requireWrite(context);
    if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
    return apiSuccess(await createEcommerceCart(context, request), 201);
  }

  if (path.length === 2 && path[0] === 'carts') {
    const cartId = ecommercePathIdSchema.parse(path[1]);
    if (method === 'GET') {
      requireRead(context);
      if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
      return apiSuccess(await getEcommerceCart(context, request, cartId));
    }
    if (method === 'PATCH') {
      requireWrite(context);
      if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
      return apiSuccess(await updateEcommerceCart(context, request, cartId, ecommerceCartPatchSchema.parse(await body())));
    }
    if (method === 'DELETE') {
      requireWrite(context);
      if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
      return apiSuccess(await deleteEcommerceCart(context, request, cartId));
    }
  }

  if (path.length === 3 && path[0] === 'carts') {
    const cartId = ecommercePathIdSchema.parse(path[1]);
    if (path[2] === 'validate' && method === 'POST') {
      requireRead(context);
      if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
      return apiSuccess(await validateEcommerceCart(context, request, cartId));
    }
    if (path[2] === 'coupon' && method === 'POST') {
      requireWrite(context);
      if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
      const input = z.object({ code: z.string().trim().min(1).max(80) }).strict().parse(await body());
      return apiSuccess(await updateEcommerceCart(context, request, cartId, { couponCode: input.code }));
    }
    if (path[2] === 'coupon' && method === 'DELETE') {
      requireWrite(context);
      if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
      return apiSuccess(await updateEcommerceCart(context, request, cartId, { couponCode: null }));
    }
    if (path[2] === 'merge' && method === 'POST') {
      requireWrite(context);
      requireCustomer(context);
      const input = ecommerceCartMergeSchema.parse(await body());
      return apiSuccess(await mergeEcommerceCart(context, request, cartId, input.sourceCartId, input.sourceCartToken));
    }
  }

  if ((path.length === 2 && path[0] === 'cart' && path[1] === 'quote' || path.length === 2 && path[0] === 'checkout' && (path[1] === 'quote' || path[1] === 'validate')) && method === 'POST') {
    requireRead(context);
    return apiSuccess(await quoteEcommerceCart(context, ecommerceCartQuoteSchema.parse(await body())));
  }

  if (path.length === 1 && path[0] === 'coupons' && method === 'GET') {
    requireRead(context);
    return apiSuccess(await listPublicEcommerceCoupons(context));
  }

  if (path.length === 2 && path[0] === 'coupons' && path[1] === 'validate' && method === 'POST') {
    requireRead(context);
    return apiSuccess(await validatePublicEcommerceCoupon(context, ecommerceCouponValidateSchema.parse(await body())));
  }

  if (path.length === 2 && path[0] === 'payments' && path[1] === 'methods' && method === 'GET') {
    requireRead(context);
    return apiSuccess(await listEcommercePaymentMethods(context));
  }

  if (path.length === 2 && path[0] === 'payments' && path[1] === 'bkash' && method === 'POST') {
    requireWrite(context);
    const input = ecommerceBkashCheckoutSchema.parse(await body());
    const key = request.headers.get('idempotency-key')?.trim();
    if (!key || key.length < 8 || key.length > 120) throw new ApiRequestError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8–120 characters).');
    if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
    const customer = await getEcommerceCustomerIdentity(context, request, false);
    return apiSuccess(await startEcommerceBkashCheckout(context, request.url, input, key, customer), 201);
  }

  if (path.length === 3 && path[0] === 'payments' && path[1] === 'bkash' && path[2] === 'status' && method === 'POST') {
    requireRead(context);
    return apiSuccess(await getEcommerceBkashPaymentStatus(context, ecommercePaymentStatusSchema.parse(await body())));
  }

  if (path.length === 2 && path[0] === 'shipping' && path[1] === 'methods' && method === 'GET') {
    requireRead(context);
    // Rates belong to the connected store; the site key only selects the site.
    const [config, rateCard] = await Promise.all([
      getPublicEcommerceConfig(context),
      connectedStoreRateCard(context),
    ]);
    return apiSuccess({
      currency: config.currency,
      deliveryChargeSource: 'STORE' as const,
      defaultDeliveryCharge: rateCard.defaultDeliveryCharge,
      groups: rateCard.groups,
    });
  }

  if (path.length === 2 && path[0] === 'shipping' && path[1] === 'quote' && method === 'POST') {
    requireRead(context);
    const schema = z.object({ subtotal: z.union([z.string(), z.number()]).refine((value) => Number.isFinite(Number(value)) && Number(value) >= 0), district: z.string().trim().min(2).max(100) }).strict();
    return apiSuccess(await getEcommerceShippingQuote(context, schema.parse(await body())));
  }

  if (path.length === 1 && (path[0] === 'orders' || path[0] === 'checkout')) {
    if (method === 'POST') {
      requireWrite(context);
      const input = ecommercePlaceOrderSchema.parse(await body());
      const key = request.headers.get('idempotency-key')?.trim();
      if (!key || key.length < 8 || key.length > 120) throw new ApiRequestError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8–120 characters).');
      if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
      const customer = await getEcommerceCustomerIdentity(context, request, false);
      return apiSuccess(await placeEcommerceOrder(context, input, key, customer), 201);
    }
    if (path[0] === 'orders' && method === 'GET') {
      requireRead(context);
      requireCustomer(context);
      const identity = await getEcommerceCustomerIdentity(context, request);
      const query = ecommerceOrderQuerySchema.parse({ page: url.searchParams.get('page') ?? undefined, pageSize: url.searchParams.get('pageSize') ?? undefined });
      return apiSuccess(await listEcommerceCustomerOrders(context, identity!, query.page, query.pageSize));
    }
  }

  if (path.length === 2 && path[0] === 'orders' && path[1] === 'track' && method === 'GET' || path.length === 2 && path[0] === 'tracking' && path[1] === 'guest' && method === 'GET') {
    requireRead(context);
    const input = ecommerceGuestTrackingSchema.parse({ code: url.searchParams.get('code'), phone: url.searchParams.get('phone') });
    return apiSuccess(await getEcommerceGuestOrderTracking(context, input));
  }

  if (path.length === 3 && path[0] === 'tracking' && path[1] === 'orders' && method === 'GET') {
    requireRead(context);
    const input = ecommerceGuestTrackingSchema.parse({ code: path[2], phone: url.searchParams.get('phone') });
    return apiSuccess(await getEcommerceGuestOrderTracking(context, input));
  }

  if (path[0] === 'orders' && path.length >= 2) {
    const isCancellation = path.length === 3 && path[2] === 'cancel' && method === 'POST';
    if (isCancellation) requireWrite(context);
    else requireRead(context);
    requireCustomer(context);
    const orderId = ecommercePathIdSchema.parse(path[1]);
    const identity = await getEcommerceCustomerIdentity(context, request);
    if (path.length === 2 && method === 'GET') return apiSuccess(await getEcommerceCustomerOrder(context, identity!, orderId));
    if (isCancellation) {
      const schema = z.object({ reason: z.string().trim().min(5).max(500) }).strict();
      const input = schema.parse(await body());
      return apiSuccess(await cancelEcommerceCustomerOrder(context, identity!, orderId, input.reason));
    }
    if (path.length === 3 && path[2] === 'tracking' && method === 'GET') return apiSuccess(await getEcommerceCustomerOrderTracking(context, identity!, orderId));
  }

  if (path.length === 2 && path[0] === 'customers' && (path[1] === 'register' || path[1] === 'login')) {
    requireCustomer(context);
    if (path[1] === 'register' && method === 'POST') return apiSuccess(await registerEcommerceCustomer(context, ecommerceRegisterSchema.parse(await body())), 201);
    if (path[1] === 'login' && method === 'POST') return apiSuccess(await loginEcommerceCustomer(context, ecommerceLoginSchema.parse(await body())));
  }

  if (path.length === 3 && path[0] === 'customers' && path[1] === 'auth' && (path[2] === 'register' || path[2] === 'login')) {
    requireCustomer(context);
    if (path[2] === 'register' && method === 'POST') return apiSuccess(await registerEcommerceCustomer(context, ecommerceRegisterSchema.parse(await body())), 201);
    if (path[2] === 'login' && method === 'POST') return apiSuccess(await loginEcommerceCustomer(context, ecommerceLoginSchema.parse(await body())));
  }

  if (path.length === 2 && path[0] === 'customers' && path[1] === 'logout' && method === 'POST') {
    requireCustomer(context);
    await getEcommerceCustomerIdentity(context, request);
    return apiSuccess(await logoutEcommerceCustomer(context, request));
  }

  if (path.length === 2 && path[0] === 'customers' && path[1] === 'me') {
    requireCustomer(context);
    if (method === 'PATCH') requireWrite(context);
    const identity = await getEcommerceCustomerIdentity(context, request);
    if (method === 'GET') return apiSuccess(await getEcommerceCustomerProfile(context, identity!));
    if (method === 'PATCH') return apiSuccess(await updateEcommerceCustomerProfile(context, identity!, ecommerceProfilePatchSchema.parse(await body())));
  }

  if (path.length === 3 && path[0] === 'customers' && path[1] === 'me' && path[2] === 'password' && method === 'POST') {
    requireCustomer(context);
    requireWrite(context);
    const identity = await getEcommerceCustomerIdentity(context, request);
    return apiSuccess(await changeEcommerceCustomerPassword(context, identity!, ecommerceCustomerPasswordSchema.parse(await body())));
  }

  if (path.length === 3 && path[0] === 'customers' && path[1] === 'me' && path[2] === 'addresses') {
    requireCustomer(context);
    if (method === 'POST') requireWrite(context);
    const identity = await getEcommerceCustomerIdentity(context, request);
    const profile = method === 'GET' ? await getEcommerceCustomerProfile(context, identity!) : null;
    if (method === 'GET') return apiSuccess(profile?.addresses ?? []);
    if (method === 'POST') return apiSuccess(await addEcommerceCustomerAddress(context, identity!, ecommerceAddressSchema.parse(await body())), 201);
  }

  if (path.length === 4 && path[0] === 'customers' && path[1] === 'me' && path[2] === 'addresses') {
    requireCustomer(context);
    requireWrite(context);
    const identity = await getEcommerceCustomerIdentity(context, request);
    const addressId = ecommercePathIdSchema.parse(path[3]);
    if (method === 'DELETE') return apiSuccess(await deleteEcommerceCustomerAddress(context, identity!, addressId));
    if (method === 'PUT') {
      const updated = ecommerceAddressSchema.parse(await body());
      const profile = await getEcommerceCustomerProfile(context, identity!);
      if (!profile.addresses?.some((address) => address.id === addressId)) return apiFailure('NOT_FOUND', 'Customer address not found.', 404);
      const addresses = profile.addresses.map((address) => ({
        ...(address.id === addressId ? { ...updated, id: addressId } : address),
        ...(updated.isDefault && address.id !== addressId ? { isDefault: false } : {}),
      }));
      return apiSuccess(await updateEcommerceCustomerProfile(context, identity!, { addresses }));
    }
  }

  if (path.length === 2 && path[0] === 'tracking' && path[1] === 'heartbeat' && method === 'POST') {
    requireWrite(context);
    assertEcommerceStorefrontOrigin(request, context);
    return apiSuccess(await recordEcommerceVisitorHeartbeat(context, request, ecommerceVisitorHeartbeatSchema.parse(await body())), 202);
  }

  if (path.length === 2 && path[0] === 'tracking' && path[1] === 'events' && method === 'POST') {
    requireWrite(context);
    const raw = ecommerceTrackingEventSchema.parse(await body());
    const client = deriveTrackingClientContext(request);
    const event = request.headers.has('x-ecommerce-public-tracking-key')
      ? (assertEcommerceStorefrontOrigin(request, context), sanitizePublicTrackingEvent(raw, context, client))
      : {
          ...raw,
          // Authenticated server-to-server ingest: keep an explicitly supplied
          // originating client context, otherwise derive from this request.
          client_ip_address: raw.client_ip_address ?? client.ip,
          client_user_agent: raw.client_user_agent ?? client.userAgent,
        };
    if (context.isTest) throw new ApiRequestError(403, 'FORBIDDEN', 'Temporary playground credentials cannot send events to configured tracking providers.');
    return apiSuccess(await storeEcommerceTrackingEvent(context, event), 202);
  }

  if (path.length === 3 && path[0] === 'tracking' && path[1] === 'events' && path[2] === 'batch' && method === 'POST') {
    requireWrite(context);
    const batch = ecommerceTrackingBatchSchema.parse(await body());
    const client = deriveTrackingClientContext(request);
    const events = request.headers.has('x-ecommerce-public-tracking-key')
      ? (assertEcommerceStorefrontOrigin(request, context), batch.events.map((event) => sanitizePublicTrackingEvent(event, context, client)))
      : batch.events.map((event) => ({
          ...event,
          client_ip_address: event.client_ip_address ?? client.ip,
          client_user_agent: event.client_user_agent ?? client.userAgent,
        }));
    if (context.isTest) throw new ApiRequestError(403, 'FORBIDDEN', 'Temporary playground credentials cannot send events to configured tracking providers.');
    return apiSuccess(await storeEcommerceTrackingEvents(context, events), 202);
  }

  // ------------------------------------------------ SSLCommerz payments (§10)

  if (path.length === 2 && path[0] === 'payments' && path[1] === 'sslcommerz' && method === 'POST') {
    requireWrite(context);
    const input = ecommerceSslcommerzCheckoutSchema.parse(await body());
    const key = request.headers.get('idempotency-key')?.trim();
    if (!key || key.length < 8 || key.length > 120) throw new ApiRequestError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8–120 characters).');
    if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
    const customer = await getEcommerceCustomerIdentity(context, request, false);
    return apiSuccess(await startEcommerceSslcommerzCheckout(context, request.url, input, key, customer), 201);
  }

  if (path.length === 3 && path[0] === 'payments' && path[1] === 'sslcommerz' && path[2] === 'status' && method === 'POST') {
    requireRead(context);
    return apiSuccess(await getEcommerceSslcommerzPaymentStatus(context, ecommercePaymentStatusSchema.parse(await body())));
  }

  // ---------------------------------------------------- reviews & ratings (§5)

  if (path.length === 4 && path[0] === 'catalog' && path[1] === 'products' && path[3] === 'reviews') {
    const productId = ecommercePathIdSchema.parse(path[2]);
    if (method === 'GET') {
      requireRead(context);
      const query = ecommerceReviewQuerySchema.parse({ page: url.searchParams.get('page') ?? undefined, pageSize: url.searchParams.get('pageSize') ?? undefined });
      return apiSuccess(await listEcommerceProductReviews(context, productId, query));
    }
    if (method === 'POST') {
      requireWrite(context);
      if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
      const identity = await getEcommerceCustomerIdentity(context, request, false);
      const input = ecommerceReviewSubmitSchema.parse(await body());
      return apiSuccess(await submitEcommerceReview(context, { productId, ...input }, identity), 201);
    }
  }

  // ------------------------------------------------------------- wishlist (§6)

  const wishlistToken = request.headers.get('x-ecommerce-wishlist-token')?.trim() || null;

  if (path.length === 1 && path[0] === 'wishlist' && method === 'GET') {
    requireRead(context);
    if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
    const identity = await getEcommerceCustomerIdentity(context, request, false);
    return apiSuccess(await getEcommerceWishlist(context, identity, wishlistToken));
  }

  if (path.length === 2 && path[0] === 'wishlist' && path[1] === 'items' && method === 'POST') {
    requireWrite(context);
    if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
    const identity = await getEcommerceCustomerIdentity(context, request, false);
    const input = ecommerceWishlistItemSchema.parse(await body());
    return apiSuccess(await addEcommerceWishlistItem(context, identity, wishlistToken, input.productId), 201);
  }

  if (path.length === 3 && path[0] === 'wishlist' && path[1] === 'items' && method === 'DELETE') {
    requireWrite(context);
    if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
    const identity = await getEcommerceCustomerIdentity(context, request, false);
    const productId = ecommercePathIdSchema.parse(path[2]);
    return apiSuccess(await removeEcommerceWishlistItem(context, identity, wishlistToken, productId));
  }

  if (path.length === 2 && path[0] === 'wishlist' && path[1] === 'merge' && method === 'POST') {
    requireWrite(context);
    requireCustomer(context);
    const identity = await getEcommerceCustomerIdentity(context, request);
    const input = ecommerceWishlistMergeSchema.parse(await body());
    return apiSuccess(await mergeEcommerceGuestWishlist(context, identity!, input.guestToken));
  }

  // -------------------------------------------------- password reset (§7)

  if (path.length === 3 && path[0] === 'customers' && path[1] === 'password-reset' && path[2] === 'request' && method === 'POST') {
    requireCustomer(context);
    requireWrite(context);
    const input = ecommercePasswordResetRequestSchema.parse(await body());
    return apiSuccess(await requestEcommercePasswordReset(context, input), 202);
  }

  if (path.length === 3 && path[0] === 'customers' && path[1] === 'password-reset' && path[2] === 'confirm' && method === 'POST') {
    requireCustomer(context);
    requireWrite(context);
    const input = ecommercePasswordResetConfirmSchema.parse(await body());
    return apiSuccess(await confirmEcommercePasswordReset(context, input));
  }

  // ------------------------------------------- static pages & banners (§8/§9)

  if (path.length === 1 && path[0] === 'pages' && method === 'GET') {
    requireRead(context);
    return apiEtagSuccess(request, { pages: await listEcommercePublishedPages(context) });
  }

  if (path.length === 2 && path[0] === 'pages' && method === 'GET') {
    requireRead(context);
    const slug = path[1];
    if (!/^[a-z0-9-]{1,160}$/.test(slug)) throw new ApiRequestError(422, 'VALIDATION', 'Invalid page slug.');
    return apiEtagSuccess(request, { page: await getEcommercePublishedPage(context, slug) });
  }

  if (path.length === 1 && path[0] === 'banners' && method === 'GET') {
    requireRead(context);
    const placement = queryString(url.searchParams.get('placement'), 60);
    return apiEtagSuccess(request, await listEcommerceActiveBanners(context, placement));
  }

  if (path.length === 2 && path[0] === 'feeds' && path[1] === 'meta' && method === 'GET') {
    requireRead(context);
    const feed = await buildMetaCommerceFeed(context);
    return new Response(feed.body, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${feed.fileName}"`,
        'cache-control': 'no-store',
      },
    });
  }

  return apiFailure('NOT_FOUND', 'Ecommerce API route not found.', 404);
}

export async function handleEcommerceApiRequest(request: Request, path: string[]): Promise<Response> {
  const startedAt = performance.now();
  const profilingEnabled = process.env.DATABASE_QUERY_PROFILING?.trim().toLowerCase() === 'true';
  try {
    const method = request.method.toUpperCase();
    /*
     * Contract-first routing. Every request is resolved against the canonical
     * route contract before anything else happens, so:
     *
     *   • an operation that is not declared is never served, whatever the
     *     handler body happens to contain; and
     *   • the authentication model enforced below is the one the operation
     *     itself declares, so a route can never accidentally inherit a weaker
     *     (or stronger) credential path than its contract states.
     *
     * This is also what keeps the removed operations removed:
     * `GET /reviews/eligibility/{productId}` and `POST /catalog/ratings` are not
     * declared, so they answer 404 without ever reaching a handler.
     */
    const resolved = resolveEcommerceOperation(method, path);
    if (!resolved) return apiFailure('NOT_FOUND', 'Ecommerce API route not found.', 404);
    const { operation } = resolved;

    try {
      switch (operation.auth) {
        case 'none':
          // The public OpenAPI document. No site data, no credential required.
          return new Response(JSON.stringify(ECOMMERCE_OPENAPI), {
            status: 200,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' },
          });
        case 'provider':
          /*
           * Payment provider callbacks. These are deliberately NOT authenticated
           * with an API key or a customer session — the provider cannot supply
           * either — but they are NOT treated as trusted unauthenticated
           * requests. Each one is guarded by the per-payment callback state
           * (stored only as a hash) plus provider-specific verification:
           * bKash additionally requires a matching provider signature and
           * executes/queries the payment with bKash; SSLCommerz always
           * re-validates val_id/tran_id/amount/currency against the stored
           * payment with the provider's validation API. Browser-supplied
           * parameters alone can never settle an order.
           */
          if (operation.id === 'GET /payments/bkash/callback') return await completeEcommerceBkashCallback(request);
          if (operation.id === 'GET /payments/sslcommerz/callback') return await completeEcommerceSslcommerzCallback(request);
          if (operation.id === 'POST /payments/sslcommerz/ipn') return await handleEcommerceSslcommerzIpn(request);
          return apiFailure('NOT_FOUND', 'Ecommerce API route not found.', 404);
        case 'feedToken': {
          const context = await authenticateEcommerceFeedRequest(request);
          return await dispatch(context, request, path, operation);
        }
        case 'publicTracking': {
          /*
           * Two credentials are legitimate here. A publishable browser tracking
           * key authenticates the browser; anything else must be a full API key,
           * which is authenticated normally and then checked for the `write`
           * scope. Deciding from the header the caller actually sent — rather
           * than from the path — means a browser key can never be used to reach
           * any other operation.
           */
          const context = request.headers.has('x-ecommerce-public-tracking-key')
            ? await authenticateEcommercePublicTrackingRequest(request)
            : await authenticateEcommerceRequest(request);
          return await dispatch(context, request, path, operation);
        }
        default: {
          const context = await authenticateEcommerceRequest(request);
          return await dispatch(context, request, path, operation);
        }
      }
    } catch (error) {
      return domainErrorResponse(error);
    }
  } finally {
    if (profilingEnabled) {
      const rawMethod = request.method.toUpperCase();
      const method = PROFILED_HTTP_METHODS.has(rawMethod) ? rawMethod : 'OTHER';
      const candidateSection = path[0]?.toLowerCase() ?? 'other';
      const section = PROFILED_API_SECTIONS.has(candidateSection) ? candidateSection : 'other';
      recordRuntimeOperation(`ecommerce-api ${method} ${section}`, performance.now() - startedAt);
    }
  }
}
