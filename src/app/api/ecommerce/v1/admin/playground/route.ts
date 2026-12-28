import { z } from 'zod';
import { apiFailure, apiSuccess, ApiRequestError, requireApiPermission, requireApiUser } from '@/lib/api/http';
import { withApiCors } from '@/lib/api/cors';
import { readBoundedBody } from '@/lib/api/bounded-body';
import { handleEcommerceApiRequest } from '@/lib/ecommerce/api';
import { createShortLivedPlaygroundCredential, deleteShortLivedPlaygroundCredential, getEcommerceSiteAdmin } from '@/features/ecommerce/server';
import {
  findEcommerceOperation,
  getEcommercePlaygroundRoutes,
  playgroundRouteMatchesPath,
  resolveEcommerceOperation,
  type EcommerceOperation,
  type EcommercePlaygroundRoute,
} from '@/features/ecommerce/shared';

export const dynamic = 'force-dynamic';

/**
 * The Ecommerce API playground proxy.
 *
 * This is deliberately **not** an HTTP proxy. There is no field anywhere in this
 * schema that accepts a URL, a host, an origin for the upstream request, or a
 * scheme: the target is always the in-process `handleEcommerceApiRequest` with a
 * path that has been matched against the canonical route contract. Everything a
 * browser sends is either a path *inside* `/api/ecommerce/v1`, a value for a
 * declared parameter, or a credential for this site.
 *
 * Checks, in order:
 *   1. the caller is signed in and holds `ecommerce.playground`;
 *   2. the site id is one the caller may actually access (resolved server-side,
 *      never trusted as proof of access);
 *   3. the operation exists in the supported public contract and is executable;
 *   4. the method and the concrete path match that exact operation, with every
 *      path parameter present and correctly encoded;
 *   5. every query parameter is one the operation declares, appears once, and
 *      carries no credential-shaped name;
 *   6. extra headers come from a fixed allowlist;
 *   7. the body matches the operation's declared request schema;
 *   8. state-changing requests carry an explicit confirmation;
 *   9. a temporary test credential is refused for operations that must not run
 *      with one.
 *
 * The request then runs through the normal Ecommerce API pipeline, so the API's
 * own authentication, scope, site-isolation and ownership checks apply exactly as
 * they do for a real storefront. The playground can never be a way around them.
 */

const playgroundRequestSchema = z.object({
  siteId: z.string().min(1).max(60),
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

/** Keys whose values are replaced with `[redacted]` in the returned body. */
const REDACTED_KEYS = new Set([
  'token', 'customertoken', 'carttoken', 'feedtoken', 'accesstoken', 'refreshtoken',
  'secret', 'secretkey', 'password', 'passwordhash', 'newpassword', 'currentpassword',
  'authorization', 'apikey', 'tokenhash', 'secretciphertext', 'secrethash',
  'appsecret', 'appkey', 'storepassword', 'transactionid', 'val_id',
]);

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    REDACTED_KEYS.has(key.toLowerCase().replaceAll('-', '').replaceAll('_', '')) ? '[redacted]' : sanitize(item),
  ]));
}

/**
 * Only these response headers are returned. Anything the API sets that could
 * carry a credential, an internal host or an infrastructure detail is dropped.
 */
const RETURNED_RESPONSE_HEADERS = ['content-type', 'cache-control', 'etag', 'content-disposition', 'retry-after', 'vary'] as const;

const PLAYGROUND_BASE_URL = new URL('https://playground.invalid/');
/** Playground payloads are small JSON documents; cap the streamed body at 1 MiB. */
const MAX_PLAYGROUND_BODY_BYTES = 1024 * 1024;
const SECRET_QUERY_KEYS = new Set(['token', 'apikey', 'accesstoken', 'password', 'secret', 'signature', 'key', 'auth', 'authorization']);
const OPENAPI_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const SAFE_CUSTOM_HEADERS = new Set(['if-match', 'if-none-match', 'accept-language', 'x-requested-with']);

type ResolvedPlaygroundRequest = {
  relative: string;
  segments: string[];
  url: URL;
  route: EcommercePlaygroundRoute;
  operation: EcommerceOperation;
};

/**
 * Validate a path supplied by the browser and resolve it against the contract.
 *
 * Returns `null` for anything that is not a supported, executable, declared
 * operation — including the two removed endpoints — which is what stops this
 * route from becoming a generic HTTP proxy.
 */
function validApiRequest(method: string, path: string): ResolvedPlaygroundRequest | null {
  if (!OPENAPI_METHODS.has(method) || !path || path.startsWith('/') || path.includes('\\') || path.includes('#') || path.includes('://')) return null;
  const rawPath = path.split('?', 1)[0];
  if (!/^[A-Za-z0-9_./~-]+$/.test(rawPath) || rawPath.includes('..') || rawPath.includes('//')) return null;
  let url: URL;
  try { url = new URL(path, PLAYGROUND_BASE_URL); } catch { return null; }
  // Any attempt to leave the fixed base — an absolute URL, a protocol-relative
  // path, embedded credentials, a fragment — is rejected outright.
  if (url.origin !== PLAYGROUND_BASE_URL.origin || url.username || url.password || url.hash) return null;
  const relative = url.pathname.replace(/^\//, '');
  if (relative !== rawPath) return null;
  const segments = relative.split('/').filter((segment) => segment.length > 0);
  if (!segments.length) return null;

  // The operation must be declared in the canonical contract for this method…
  const resolved = resolveEcommerceOperation(method, segments);
  if (!resolved) return null;
  // …and must be offered by the playground (internal operations are not).
  const routes = getEcommercePlaygroundRoutes();
  const route = routes.find((entry) => entry.id === resolved.operation.id);
  if (!route) return null;
  // …and the concrete path must match the operation's own accepted shapes.
  if (!playgroundRouteMatchesPath(route, relative)) return null;

  const operation = findEcommerceOperation(resolved.operation.id);
  if (!operation) return null;

  // Every path parameter must be present and safely encoded.
  for (const [name, value] of Object.entries(resolved.params)) {
    if (!value || value.length > 120 || /[/\\]/.test(value) || value === '.' || value === '..') return null;
    if (decodeURIComponent(value) !== value && /[^A-Za-z0-9_.~-]/.test(decodeURIComponent(value))) return null;
    void name;
  }

  // Query parameters must be declared by this operation, appear once, and carry
  // no credential-shaped name.
  const queryKeys = new Set((operation.query ?? []).map((parameter) => parameter.name));
  const providerCallback = relative === 'payments/bkash/callback';
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    const normalizedKey = key.toLowerCase().replaceAll('-', '').replaceAll('_', '');
    if ((SECRET_QUERY_KEYS.has(normalizedKey) && !(providerCallback && normalizedKey === 'signature')) || !queryKeys.has(key) || seen.has(key)) return null;
    seen.add(key);
    for (const value of url.searchParams.getAll(key)) if (value.length > 500) return null;
  }

  return { relative, segments, url, route, operation };
}

type BodyValidationIssue = { field: string; message: string };

/**
 * Validate the request body against the operation's declared request schema.
 *
 * The contract declares each field's type, whether it is required, and any
 * enum/length constraints, so the console can reject a malformed body before it
 * is ever sent — and, crucially, before a state-changing request reaches the
 * API. Unknown fields are rejected because the API's own schemas are `.strict()`.
 */
function validateBody(operation: EcommerceOperation, body: unknown): BodyValidationIssue[] {
  const fields = operation.body?.fields ?? [];
  const issues: BodyValidationIssue[] = [];
  if (!fields.length) {
    if (body !== undefined && body !== null && !(typeof body === 'object' && !Object.keys(body as object).length)) {
      issues.push({ field: '_form', message: 'This operation does not accept a request body.' });
    }
    return issues;
  }
  if (body === undefined || body === null) {
    if (fields.some((field) => field.required)) issues.push({ field: '_form', message: 'This operation requires a JSON request body.' });
    return issues;
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    return [{ field: '_form', message: 'The request body must be a JSON object.' }];
  }
  const record = body as Record<string, unknown>;
  const known = new Map(fields.map((field) => [field.name, field]));
  for (const key of Object.keys(record)) {
    if (!known.has(key)) issues.push({ field: key, message: `Unknown field. This operation accepts: ${fields.map((field) => field.name).join(', ')}.` });
  }
  for (const field of fields) {
    const value = record[field.name];
    if (value === undefined || value === null || value === '') {
      if (field.required) issues.push({ field: field.name, message: 'This field is required.' });
      continue;
    }
    const type = field.type;
    if (type.startsWith('string') && typeof value !== 'string' && !type.startsWith('string[]')) {
      issues.push({ field: field.name, message: `Expected a string (${type}).` });
    } else if ((type.startsWith('integer') || type.startsWith('number')) && typeof value !== 'number') {
      issues.push({ field: field.name, message: `Expected a number (${type}).` });
    } else if (type.startsWith('boolean') && typeof value !== 'boolean') {
      issues.push({ field: field.name, message: 'Expected true or false.' });
    } else if (type.endsWith('[]') && !Array.isArray(value)) {
      issues.push({ field: field.name, message: `Expected an array (${type}).` });
    } else if (type === 'object' && (typeof value !== 'object' || Array.isArray(value))) {
      issues.push({ field: field.name, message: 'Expected an object.' });
    }
    if (typeof value === 'string' && type.includes('<=') ) {
      const max = Number(type.match(/<=\s*(\d+)/)?.[1] ?? NaN);
      if (Number.isFinite(max) && value.length > max) issues.push({ field: field.name, message: `Must be at most ${max} characters.` });
    }
    const enumValues = type.match(/:\s*([A-Z_]+(?:\|[A-Z_]+)+)/)?.[1];
    if (enumValues && typeof value === 'string' && !enumValues.split('|').includes(value)) {
      issues.push({ field: field.name, message: `Must be one of: ${enumValues.split('|').join(', ')}.` });
    }
  }
  return issues;
}

async function handle(request: Request): Promise<Response> {
  let user: Awaited<ReturnType<typeof requireApiUser>> | null = null;
  let temporaryCredential: { credentialId: string; siteId: string } | null = null;
  try {
    user = await requireApiUser(request);
    requireApiPermission(user, 'ecommerce.playground');
    // Stream-cap the body before parsing: `request.json()` would buffer an
    // arbitrarily large payload whole. The cap mirrors the Meta webhook.
    const rawBody = await readBoundedBody(request, MAX_PLAYGROUND_BODY_BYTES);
    if (!rawBody.ok) {
      throw rawBody.reason === 'too-large'
        ? new ApiRequestError(413, 'PAYLOAD_TOO_LARGE', 'The playground request body exceeds 1 MiB.')
        : new ApiRequestError(400, 'VALIDATION', 'The playground request body could not be read completely.');
    }
    let jsonBody: unknown;
    try {
      jsonBody = JSON.parse(new TextDecoder().decode(rawBody.body)) as unknown;
    } catch {
      throw new ApiRequestError(422, 'VALIDATION', 'The playground request body must be valid JSON.');
    }
    const input = playgroundRequestSchema.parse(jsonBody);

    // The site must be one this user may access. This is resolved and
    // authorized server-side — a site id in the request is never proof of access.
    try {
      await getEcommerceSiteAdmin(user, input.siteId);
    } catch {
      throw new ApiRequestError(404, 'NOT_FOUND', 'Ecommerce site not found, or you do not have access to it.');
    }

    const resolved = validApiRequest(input.method, input.path);
    if (!resolved) {
      throw new ApiRequestError(422, 'VALIDATION', 'Choose a supported Ecommerce API operation from the list. Arbitrary URLs, undeclared routes and credentials in the path or query are rejected.');
    }
    const { operation, route } = resolved;

    if (['GET', 'DELETE'].includes(input.method) && input.body !== undefined) {
      throw new ApiRequestError(422, 'VALIDATION', 'GET and DELETE playground calls cannot include a body.');
    }
    if ((input.method !== 'GET' || route.requiresConfirmation) && !input.confirmedWrite) {
      throw new ApiRequestError(400, 'WRITE_CONFIRMATION_REQUIRED', 'Confirm this request in the playground before sending it. It can change live data.');
    }
    if (input.apiKey && !/^ec_(?:live|test)_[A-Za-z0-9_-]{43}$/.test(input.apiKey)) {
      throw new ApiRequestError(422, 'VALIDATION', 'Paste a valid Ecommerce API key, or leave the field blank to use a temporary site test credential.');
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

    // The body must match the operation's declared schema before it is sent.
    const bodyIssues = validateBody(operation, input.body);
    if (bodyIssues.length) {
      const fieldErrors: Record<string, string[]> = {};
      for (const issue of bodyIssues) fieldErrors[issue.field] = [...(fieldErrors[issue.field] ?? []), issue.message];
      throw new ApiRequestError(422, 'VALIDATION', 'The request body does not match this operation’s schema.', fieldErrors);
    }

    /*
     * A temporary test credential is refused where it must not be used. This is
     * the single place the "unavailable with a test credential" rule is enforced
     * server-side, so the console cannot be talked into it.
     */
    const wantsTemporaryCredential = !input.apiKey && operation.auth !== 'none' && operation.auth !== 'provider';
    if (wantsTemporaryCredential && route.unavailableWithTestCredential) {
      throw new ApiRequestError(403, 'FORBIDDEN', `${operation.id} cannot be run with a temporary test credential. Paste a live API key for this site instead — and note that the request will then act on live data with that key's real permissions.`);
    }
    if (operation.auth === 'none' && (input.apiKey || input.customerToken || input.publicTrackingKey || input.feedToken)) {
      throw new ApiRequestError(422, 'VALIDATION', 'This operation is public and takes no credential. Clear the credential fields.');
    }

    let apiKey = input.apiKey;
    if (wantsTemporaryCredential) {
      const created = await createShortLivedPlaygroundCredential(user, input.siteId);
      apiKey = created.secret;
      temporaryCredential = { credentialId: created.credentialId, siteId: input.siteId };
    }

    const requestUrl = new URL(`/api/ecommerce/v1/${resolved.relative}${resolved.url.search}`, request.url);
    const headers = new Headers({ accept: 'application/json' });
    // Only send an Authorization header when the operation's security model uses one.
    if (apiKey && operation.auth !== 'none' && operation.auth !== 'provider') headers.set('authorization', `Bearer ${apiKey}`);
    if (input.customerToken) headers.set('x-ecommerce-customer-token', input.customerToken);
    if (input.publicTrackingKey) headers.set('x-ecommerce-public-tracking-key', input.publicTrackingKey);
    if (input.feedToken) headers.set('x-ecommerce-feed-token', input.feedToken);
    if (input.storefrontOrigin) headers.set('origin', input.storefrontOrigin);
    if (input.idempotencyKey) headers.set('idempotency-key', input.idempotencyKey);
    for (const [name, value] of Object.entries(input.headers ?? {})) {
      if (!SAFE_CUSTOM_HEADERS.has(name.toLowerCase()) || value.length > 500) {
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
    // In-process, against the real dispatcher. The API's own authorization runs.
    const response = await handleEcommerceApiRequest(upstream, resolved.segments);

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

    const responseHeaders = Object.fromEntries(RETURNED_RESPONSE_HEADERS
      .flatMap((name) => response.headers.has(name) ? [[name, response.headers.get(name)]] : []));
    return apiSuccess({
      operation: { id: operation.id, auth: operation.auth, scopes: operation.scopes, stateChanging: operation.stateChanging },
      status: response.status,
      headers: responseHeaders,
      body: responseBody,
      customerToken,
      customerSessionActive: Boolean(customerToken) || Boolean(response.ok && input.customerToken && !resolved.relative.endsWith('/logout')),
      usedTemporaryTestCredential: Boolean(temporaryCredential),
      // Stated explicitly on every response so the console can never imply that
      // a temporary credential isolated the request from live data.
      temporaryCredentialNotice: temporaryCredential
        ? 'This request used a temporary test credential. It is a short-lived, limited key against the same live data — it does not create an isolated database or a sandboxed inventory, and any change it made is real and permanent.'
        : null,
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
    // Cleanup runs on every exit path — success, validation failure or thrown
    // error — and is scoped to this user, this site and this exact credential.
    if (temporaryCredential && user) {
      await deleteShortLivedPlaygroundCredential(user, temporaryCredential.siteId, temporaryCredential.credentialId).catch(() => undefined);
    }
  }
}

export const POST = withApiCors(handle);
