import { z } from 'zod';
import { apiFailure, apiSuccess, ApiRequestError, requireApiPermission, requireApiUser } from '@/lib/api/http';
import { withApiCors } from '@/lib/api/cors';
import { handleEcommerceApiRequest } from '@/lib/ecommerce/api';
import { createShortLivedPlaygroundCredential, deleteShortLivedPlaygroundCredential } from '@/features/ecommerce/service';

export const dynamic = 'force-dynamic';

const playgroundRequestSchema = z.object({
  siteId: z.string().min(1),
  path: z.string().trim().min(1).max(500),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
  body: z.unknown().optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
  apiKey: z.string().trim().max(100).optional(),
  customerToken: z.string().trim().max(200).optional(),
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
const PLAYGROUND_QUERY_KEYS: Array<{ pattern: RegExp; keys: ReadonlySet<string> }> = [
  { pattern: /^catalog\/products$/, keys: new Set(['q', 'category', 'brand', 'featured', 'inStock', 'minPrice', 'maxPrice', 'sort', 'page', 'pageSize']) },
  { pattern: /^catalog\/search\/suggestions$/, keys: new Set(['q']) },
  { pattern: /^catalog\/products\/[A-Za-z0-9_-]+\/related$/, keys: new Set(['limit']) },
  { pattern: /^inventory\/availability$/, keys: new Set(['stockItemId', 'sku']) },
  { pattern: /^locations$/, keys: new Set(['district']) },
  { pattern: /^orders$/, keys: new Set(['page', 'pageSize']) },
  { pattern: /^(?:orders\/track|tracking\/guest)$/, keys: new Set(['code', 'phone']) },
  { pattern: /^tracking\/orders\/[A-Za-z0-9_-]+$/, keys: new Set(['phone']) },
];

function validApiPath(path: string): { relative: string; url: URL } | null {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('#')) return null;
  const rawPath = path.split('?', 1)[0];
  if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(rawPath)) return null;
  let url: URL;
  try { url = new URL(path, PLAYGROUND_BASE_URL); } catch { return null; }
  if (url.origin !== PLAYGROUND_BASE_URL.origin || url.username || url.password || url.hash) return null;
  const relative = url.pathname.replace(/^\//, '');
  if (relative !== rawPath) return null;
  const allowed = /^(?:health|site|config|locations|catalog\/(?:categories|brands|products(?:\/[A-Za-z0-9_-]+(?:\/related)?)?|search\/suggestions)|inventory\/availability(?:\/bulk)?|cart\/quote|checkout(?:\/(?:quote|validate))?|shipping\/(?:methods|quote)|payments\/methods|coupons(?:\/validate)?|carts(?:\/[A-Za-z0-9_-]+(?:\/(?:validate|coupon|merge))?)?|orders(?:\/track|\/[A-Za-z0-9_-]+(?:\/(?:cancel|tracking))?)?|tracking\/(?:guest|orders\/[A-Za-z0-9_-]+|events(?:\/batch)?)|customers\/(?:register|login|logout|auth\/(?:register|login)|me(?:\/(?:password|addresses(?:\/[A-Za-z0-9_-]+)?)?)?))$/;
  if (!allowed.test(relative)) return null;
  const queryKeys = PLAYGROUND_QUERY_KEYS.find((entry) => entry.pattern.test(relative))?.keys ?? new Set<string>();
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!queryKeys.has(key) || seen.has(key)) return null;
    seen.add(key);
  }
  return { relative, url };
}

async function handle(request: Request): Promise<Response> {
  let user: Awaited<ReturnType<typeof requireApiUser>> | null = null;
  let temporaryCredential: { credentialId: string; siteId: string } | null = null;
  try {
    user = await requireApiUser(request);
    requireApiPermission(user, 'ecommerce.playground');
    const input = playgroundRequestSchema.parse(await request.json());
    const resolved = validApiPath(input.path);
    if (!resolved) throw new ApiRequestError(422, 'VALIDATION', 'Choose a documented Ecommerce API route; credentials cannot be placed in the path or query.');
    if (['GET', 'DELETE'].includes(input.method) && input.body !== undefined) {
      throw new ApiRequestError(422, 'VALIDATION', 'GET and DELETE playground calls cannot include a body.');
    }
    if (input.method !== 'GET' && !input.confirmedWrite) {
      throw new ApiRequestError(400, 'WRITE_CONFIRMATION_REQUIRED', 'Confirm this write in the playground before sending it.');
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

    const requestUrl = new URL(`/api/ecommerce/v1/${resolved.relative}${resolved.url.search}`, request.url);
    const headers = new Headers({ authorization: `Bearer ${apiKey}`, accept: 'application/json' });
    if (input.customerToken) headers.set('x-ecommerce-customer-token', input.customerToken);
    if (input.idempotencyKey) headers.set('idempotency-key', input.idempotencyKey);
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

    return apiSuccess({
      status: response.status,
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
