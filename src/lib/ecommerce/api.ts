import 'server-only';

import { z } from 'zod';
import { DomainError } from '@/lib/errors';
import { ApiRequestError, apiFailure, apiSuccess, statusForApiCode } from '@/lib/api/http';
import { isUniqueConstraintError } from '@/lib/db-utils';
import {
  authenticateEcommerceRequest,
  requireEcommerceScope,
  type EcommerceApiContext,
} from '@/features/ecommerce/credentials';
import { ECOMMERCE_OPENAPI } from '@/features/ecommerce/openapi';
import {
  ecommerceAddressSchema,
  ecommerceCartQuoteSchema,
  ecommerceInventoryQuerySchema,
  ecommerceLoginSchema,
  ecommerceOrderQuerySchema,
  ecommercePathIdSchema,
  ecommercePlaceOrderSchema,
  ecommerceProfilePatchSchema,
  ecommerceRegisterSchema,
} from '@/features/ecommerce/schemas';
import {
  addEcommerceCustomerAddress,
  buildMetaCommerceFeed,
  cancelEcommerceCustomerOrder,
  deleteEcommerceCustomerAddress,
  getEcommerceCustomerIdentity,
  getEcommerceCustomerOrder,
  getEcommerceCustomerOrderTracking,
  getEcommerceCustomerProfile,
  getEcommerceShippingQuote,
  getPublicEcommerceConfig,
  getPublicEcommerceInventory,
  listEcommerceCustomerOrders,
  listPublicEcommerceProducts,
  loginEcommerceCustomer,
  logoutEcommerceCustomer,
  placeEcommerceOrder,
  quoteEcommerceCart,
  registerEcommerceCustomer,
  updateEcommerceCustomerProfile,
} from '@/features/ecommerce/service';

const MAX_JSON_BYTES = 1_048_576;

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

async function dispatch(context: EcommerceApiContext, request: Request, path: string[]): Promise<Response> {
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const body = () => readJson(request);

  if (path.length === 1 && path[0] === 'config' && method === 'GET') {
    requireRead(context);
    return apiSuccess(getPublicEcommerceConfig(context));
  }

  if (path[0] === 'catalog' && path[1] === 'products') {
    requireRead(context);
    if (path.length === 2 && method === 'GET') {
      const q = queryString(url.searchParams.get('q'), 100);
      const page = intParam(url.searchParams.get('page'), 1, 1, 100_000);
      const pageSize = intParam(url.searchParams.get('pageSize'), 20, 1, 100);
      return apiSuccess(await listPublicEcommerceProducts(context, { q, page, pageSize }));
    }
    if (path.length === 3 && method === 'GET') {
      const productId = ecommercePathIdSchema.parse(path[2]);
      const result = await listPublicEcommerceProducts(context, { productId, page: 1, pageSize: 1 });
      if (!result.items[0]) return apiFailure('NOT_FOUND', 'Product is not published for this storefront.', 404);
      return apiSuccess(result.items[0]);
    }
  }

  if (path.length === 2 && path[0] === 'inventory' && path[1] === 'availability' && method === 'GET') {
    requireRead(context);
    const parsed = ecommerceInventoryQuerySchema.parse({ stockItemId: url.searchParams.get('stockItemId') ?? undefined, sku: url.searchParams.get('sku') ?? undefined });
    return apiSuccess(await getPublicEcommerceInventory(context, parsed));
  }

  if ((path.length === 2 && path[0] === 'cart' && path[1] === 'quote' || path.length === 2 && path[0] === 'checkout' && path[1] === 'quote') && method === 'POST') {
    requireRead(context);
    return apiSuccess(await quoteEcommerceCart(context, ecommerceCartQuoteSchema.parse(await body())));
  }

  if (path.length === 2 && path[0] === 'shipping' && path[1] === 'quote' && method === 'POST') {
    requireRead(context);
    const schema = z.object({ subtotal: z.union([z.string(), z.number()]).refine((value) => Number.isFinite(Number(value)) && Number(value) >= 0), district: z.string().trim().min(2).max(100) }).strict();
    return apiSuccess(await getEcommerceShippingQuote(context, schema.parse(await body())));
  }

  if (path.length === 1 && path[0] === 'orders') {
    if (method === 'POST') {
      requireWrite(context);
      const input = ecommercePlaceOrderSchema.parse(await body());
      const key = request.headers.get('idempotency-key')?.trim();
      if (!key || key.length < 8 || key.length > 120) throw new ApiRequestError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header (8–120 characters).');
      if (request.headers.has('x-ecommerce-customer-token')) requireCustomer(context);
      const customer = await getEcommerceCustomerIdentity(context, request, false);
      return apiSuccess(await placeEcommerceOrder(context, input, key, customer), 201);
    }
    if (method === 'GET') {
      requireRead(context);
      requireCustomer(context);
      const identity = await getEcommerceCustomerIdentity(context, request);
      const query = ecommerceOrderQuerySchema.parse({ page: url.searchParams.get('page') ?? undefined, pageSize: url.searchParams.get('pageSize') ?? undefined });
      return apiSuccess(await listEcommerceCustomerOrders(context, identity!, query.page, query.pageSize));
    }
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

  if (path.length === 2 && path[0] === 'customers' && path[1] === 'logout' && method === 'POST') {
    requireCustomer(context);
    return apiSuccess(await logoutEcommerceCustomer(context, request));
  }

  if (path.length === 2 && path[0] === 'customers' && path[1] === 'me') {
    requireCustomer(context);
    if (method === 'PATCH') requireWrite(context);
    const identity = await getEcommerceCustomerIdentity(context, request);
    if (method === 'GET') return apiSuccess(await getEcommerceCustomerProfile(context, identity!));
    if (method === 'PATCH') return apiSuccess(await updateEcommerceCustomerProfile(context, identity!, ecommerceProfilePatchSchema.parse(await body())));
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
  if (path.length === 1 && path[0] === 'openapi.json' && request.method === 'GET') {
    return new Response(JSON.stringify(ECOMMERCE_OPENAPI), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' } });
  }
  try {
    const context = await authenticateEcommerceRequest(request);
    return await dispatch(context, request, path);
  } catch (error) {
    return domainErrorResponse(error);
  }
}
