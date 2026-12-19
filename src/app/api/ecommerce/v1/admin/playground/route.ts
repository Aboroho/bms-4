import { z } from 'zod';
import { apiFailure, apiSuccess, ApiRequestError, requireApiPermission, requireApiUser } from '@/lib/api/http';
import { withApiCors } from '@/lib/api/cors';
import { handleEcommerceApiRequest } from '@/lib/ecommerce/api';
import { createShortLivedPlaygroundCredential, deleteShortLivedPlaygroundCredential } from '@/features/ecommerce/service';
import { getEcommercePlaygroundRoutes } from '@/features/ecommerce/domain/playground-catalog';

export const dynamic = 'force-dynamic';

const playgroundRequestSchema = z.object({
  siteId: z.string().min(1),
  path: z.string().trim().min(1).max(500),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
  body: z.unknown().optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
  apiKey: z.string().trim().max(100).optional(),
  customerToken: z.string().trim().max(200).optional(),
  publicTrackingKey: z.string().trim().max(100).optional(),
  feedToken: z.string().trim().max(200).optional(),
  storefrontOrigin: z.string().trim().max(500).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  confirmedWrite: z.boolean().default(false),
}).strict();

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (!value || typeof value !== 'object') return value;
  const redacted = new Set([
    'token', 'customertoken', 'carttoken', 'feedtoken', 'accesstoken', 'secret', 'secretkey',
    'password', 'passwordhash', 'authorization', 'apikey', 'tokenhash', 'secretciphertext', 'secrethash',
  ]);
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    redacted.has(key.toLowerCase().replaceAll('-', '').replaceAll('_', '')) ? '[redacted]' : sanitize(item),
  ]));
}

const PLAYGROUND_BASE_URL = new URL('https://playground.invalid/');
const SECRET_QUERY_KEYS = new Set(['token', 'apikey', 'accesstoken', 'password', 'secret', 'signature']);
const OPENAPI_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

function templateRegex(template: string): RegExp {
  const parts = template.split(/(\{[^}]+\})/g).map((part) => part.startsWith('{') && part.endsWith('}')
    ? '[A-Za-z0-9_-]+'
    : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('')}$`);
}

function validApiPath(method: string, path: string): { relative: string; url: URL; requiresConfirmation: boolean } | null {
  if (!OPENAPI_METHODS.has(method) || !path || path.startsWith('/') || path.includes('\\') || path.includes('#')) return null;
  const rawPath = path.split('?', 1)[0];
  if (!/^[A-Za-z0-9_./-]+$/.test(rawPath) || rawPath.includes('..')) return null;
  let url: URL;
  try { url = new URL(path, PLAYGROUND_BASE_URL); } catch { return null; }
  if (url.origin !== PLAYGROUND_BASE_URL.origin || url.username || url.password || url.hash) return null;
  const relative = url.pathname.replace(/^\//, '');
  if (relative !== rawPath) return null;
  const routes = getEcommercePlaygroundRoutes().filter((entry) => entry.method === method);
  const route = routes.find((entry) => entry.template.replace(/^\//, '') === relative)
    ?? routes.find((entry) => templateRegex(entry.template.replace(/^\//, '')).test(relative));
  if (!route) return null;
  const queryKeys = new Set(route.parameters.filter((parameter) => parameter.in === 'query').map((parameter) => parameter.name));
  const providerCallback = relative === 'payments/bkash/callback';
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    const normalizedKey = key.toLowerCase().replaceAll('-', '').replaceAll('_', '');
    if ((SECRET_QUERY_KEYS.has(normalizedKey) && !(providerCallback && normalizedKey === 'signature')) || !queryKeys.has(key) || seen.has(key)) return null;
    seen.add(key);
  }
  return { relative, url, requiresConfirmation: route.requiresConfirmation };
}
async function handle(request: Request): Promise<Response> {
  let user: Awaited<ReturnType<typeof requireApiUser>> | null = null;
  let temporaryCredential: { credentialId: string; siteId: string } | null = null;
  try {
    user = await requireApiUser(request);
    requireApiPermission(user, 'ecommerce.playground');
    const input = playgroundRequestSchema.parse(await request.json());
    const resolved = validApiPath(input.method, input.path);
    if (!resolved) throw new ApiRequestError(422, 'VALIDATION', 'Choose a documented Ecommerce API route; credentials cannot be placed in the path or query.');
    if (['GET', 'DELETE'].includes(input.method) && input.body !== undefined) {
      throw new ApiRequestError(422, 'VALIDATION', 'GET and DELETE playground calls cannot include a body.');
    }
    if ((input.method !== 'GET' || resolved.requiresConfirmation) && !input.confirmedWrite) {
      throw new ApiRequestError(400, 'WRITE_CONFIRMATION_REQUIRED', 'Confirm this state-changing request in the playground before sending it.');
    }
    if (input.apiKey && !/^ec_(?:live|test)_[A-Za-z0-9_-]{43}$/.test(input.apiKey)) {
      throw new ApiRequestError(422, 'VALIDATION', 'Paste a valid Ecommerce API key or leave the field blank to use a temporary site test key.');
    }
    let apiKey = input.apiKey;
    if (!apiKey) {
      const created = await createShortLivedPlaygroundCredential(user, input.siteId);
      apiKey = created.secret;
      temporaryCredential = { credentialId: created.credentialId, siteId: input.siteId };
    }

    if (input.publicTrackingKey && !/^ec_track_[A-Za-z0-9_-]{43}$/.test(input.publicTrackingKey)) {
      throw new ApiRequestError(422, 'VALIDATION', 'Enter a valid site public tracking key.');
    }
    if (input.storefrontOrigin) {
      let origin: URL;
      try { origin = new URL(input.storefrontOrigin); } catch { throw new ApiRequestError(422, 'VALIDATION', 'Storefront Origin must be a valid HTTPS origin.'); }
      if (origin.protocol !== 'https:' || origin.origin !== input.storefrontOrigin || origin.username || origin.password) {
        throw new ApiRequestError(422, 'VALIDATION', 'Storefront Origin must be an HTTPS origin without a path or credentials.');
      }
    }
    if (resolved.relative === 'feeds/meta' && !input.feedToken) {
      throw new ApiRequestError(422, 'VALIDATION', 'Enter the site feed token in the dedicated header field.');
    }
    if (input.feedToken && !/^ec_feed_[A-Za-z0-9_-]{43}$/.test(input.feedToken)) {
      throw new ApiRequestError(422, 'VALIDATION', 'Enter a valid site feed token.');
    }
    const requestUrl = new URL(`/api/ecommerce/v1/${resolved.relative}${resolved.url.search}`, request.url);
    const headers = new Headers({ authorization: `Bearer ${apiKey}`, accept: 'application/json' });
    if (input.customerToken) headers.set('x-ecommerce-customer-token', input.customerToken);
    if (input.publicTrackingKey) headers.set('x-ecommerce-public-tracking-key', input.publicTrackingKey);
    if (input.feedToken) headers.set('x-ecommerce-feed-token', input.feedToken);
    if (input.storefrontOrigin) headers.set('origin', input.storefrontOrigin);
    if (input.idempotencyKey) headers.set('idempotency-key', input.idempotencyKey);
    const safeCustomHeaders = new Set(['if-match', 'if-none-match', 'accept-language', 'x-requested-with']);
    for (const [name, value] of Object.entries(input.headers ?? {})) {
      if (!safeCustomHeaders.has(name.toLowerCase()) || value.length > 500) {
        throw new ApiRequestError(422, 'VALIDATION', 'Additional headers are limited to If-Match, If-None-Match, Accept-Language and X-Requested-With.');
      }
      headers.set(name, value);
    }
    if (input.body !== undefined) headers.set('content-type', 'application/json');
    const upstream = new Request(requestUrl, {
      method: input.method,
      headers,
      ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
    });
    const response = await handleEcommerceApiRequest(upstream, resolved.relative.split('/'));
    const contentType = response.headers.get('content-type') ?? '';
    let responseBody: unknown;
    let customerToken: string | null = null;
    if (contentType.includes('application/json')) {
      const payload = await response.json() as unknown;
      if (payload && typeof payload === 'object' && 'data' in payload) {
        const data = (payload as { data?: unknown }).data;
        if (data && typeof data === 'object' && 'customerToken' in data && typeof (data as { customerToken?: unknown }).customerToken === 'string') {
          customerToken = (data as { customerToken: string }).customerToken;
        }
      }
      responseBody = sanitize(payload);
    } else {
      responseBody = { contentType, body: (await response.text()).slice(0, 100_000) };
    }

    const responseHeaders = Object.fromEntries(['content-type', 'cache-control', 'etag', 'content-disposition', 'retry-after', 'vary']
      .flatMap((name) => response.headers.has(name) ? [[name, response.headers.get(name)]] : []));
    return apiSuccess({
      status: response.status,
      headers: responseHeaders,
      body: responseBody,
      customerToken,
      customerSessionActive: Boolean(customerToken) || Boolean(response.ok && input.customerToken && !resolved.relative.endsWith('/logout')),
      usedTemporaryTestCredential: Boolean(temporaryCredential),
    });
  } catch (error) {
    if (error instanceof ApiRequestError) return apiFailure(error.code, error.message, error.status, { fieldErrors: error.fieldErrors });
    if (error instanceof z.ZodError) {
      const fieldErrors: Record<string, string[]> = {};
      for (const issue of error.issues) {
        const key = issue.path.join('.') || '_form';
        fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message];
      }
      return apiFailure('VALIDATION', 'Check the playground request.', 422, { fieldErrors });
    }
    return apiFailure('INTERNAL', 'The playground request could not be completed.', 500);
  } finally {
    if (temporaryCredential && user) {
      await deleteShortLivedPlaygroundCredential(user, temporaryCredential.siteId, temporaryCredential.credentialId).catch(() => undefined);
    }
  }
}

export const POST = withApiCors(handle);
