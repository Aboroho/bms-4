import 'server-only';

const PREFLIGHT_ALLOWED_HEADERS = new Set([
  'accept', 'authorization', 'content-type', 'idempotency-key',
  'x-ecommerce-customer-token', 'x-ecommerce-cart-token', 'x-ecommerce-feed-token',
  'x-ecommerce-public-tracking-key',
]);
const EXPOSED_RESPONSE_HEADERS = ['Content-Disposition', 'Content-Length', 'set-auth-token'];
const PREFLIGHT_MAX_AGE_SECONDS = '600';

/**
 * Only explicit HTTP(S) origins are accepted. CORS is a browser transport
 * policy, not API authentication; every protected handler still checks its
 * session, permissions, and store scope.
 */
function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function configuredOrigins(): Set<string> {
  return new Set(
    (process.env.API_CORS_ORIGINS ?? '')
      .split(',')
      .map(normalizeOrigin)
      .filter((origin): origin is string => Boolean(origin)),
  );
}

function allowedOrigin(requestOrigin: string | null): string | null {
  if (!requestOrigin) return null;
  const normalized = normalizeOrigin(requestOrigin);
  if (!normalized || !configuredOrigins().has(normalized)) return null;
  return normalized;
}

function appendVary(headers: Headers, value: string): void {
  const current = headers.get('vary');
  if (current === '*') return;
  const values = current?.split(',').map((entry) => entry.trim()).filter(Boolean) ?? [];
  if (!values.some((entry) => entry.toLowerCase() === value.toLowerCase())) values.push(value);
  headers.set('vary', values.join(', '));
}

/** Add CORS response headers to an API route response without consuming its body. */
export function addApiCorsHeaders(request: Request, response: Response): Response {
  // Mutate the outgoing headers in place so framework response metadata (for
  // example NextResponse cookies) and streamed download bodies are preserved.
  const headers = response.headers;
  appendVary(headers, 'Origin');

  // Enforce this module's explicit origin policy even if an upstream handler
  // happens to set a broader Access-Control-Allow-Origin header.
  headers.delete('Access-Control-Allow-Origin');
  headers.delete('Access-Control-Allow-Credentials');

  const origin = allowedOrigin(request.headers.get('origin'));
  if (origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    const exposed = new Set([
      ...(headers.get('Access-Control-Expose-Headers') ?? '')
        .split(',')
        .map((header) => header.trim())
        .filter(Boolean),
      ...EXPOSED_RESPONSE_HEADERS,
    ]);
    headers.set('Access-Control-Expose-Headers', [...exposed].join(', '));
  }

  return response;
}

/** Wrap a Route Handler so all of its normal responses share the same CORS policy. */
export function withApiCors<Args extends unknown[]>(
  handler: (request: Request, ...args: Args) => Response | Promise<Response>,
): (request: Request, ...args: Args) => Promise<Response> {
  return async (request: Request, ...args: Args) =>
    addApiCorsHeaders(request, await handler(request, ...args));
}

/** Handle browser preflight without authenticating it; the actual request is still guarded. */
export function apiCorsPreflight(request: Request, methods: readonly string[]): Response {
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  appendVary(headers, 'Origin');
  appendVary(headers, 'Access-Control-Request-Method');
  appendVary(headers, 'Access-Control-Request-Headers');

  const origin = allowedOrigin(request.headers.get('origin'));
  const requestedMethod = request.headers.get('access-control-request-method')?.trim().toUpperCase();
  const requestedHeaders = (request.headers.get('access-control-request-headers') ?? '')
    .split(',')
    .map((header) => header.trim().toLowerCase())
    .filter(Boolean);
  const allowedMethods = methods.map((method) => method.toUpperCase());

  if (
    !origin ||
    !requestedMethod ||
    !allowedMethods.includes(requestedMethod) ||
    requestedHeaders.some((header) => !PREFLIGHT_ALLOWED_HEADERS.has(header))
  ) {
    return new Response(null, { status: 403, headers });
  }

  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Methods', allowedMethods.join(', '));
  headers.set('Access-Control-Allow-Headers', 'Accept, Authorization, Content-Type, Idempotency-Key, X-Ecommerce-Customer-Token, X-Ecommerce-Cart-Token, X-Ecommerce-Feed-Token, X-Ecommerce-Public-Tracking-Key');
  headers.set('Access-Control-Max-Age', PREFLIGHT_MAX_AGE_SECONDS);
  return new Response(null, { status: 204, headers });
}
