import { z } from 'zod';
import { apiFailure, apiSuccess, ApiRequestError, requireApiPermission, requireApiUser } from '@/lib/api/http';
import { withApiCors } from '@/lib/api/cors';
import { handleEcommerceApiRequest } from '@/lib/ecommerce/api';
import { getOrCreatePlaygroundSecret } from '@/features/ecommerce/service';

export const dynamic = 'force-dynamic';

const playgroundRequestSchema = z.object({
  siteId: z.string().min(1),
  path: z.string().trim().min(1).max(500),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
  body: z.unknown().optional(),
  idempotencyKey: z.string().min(8).max(120).optional(),
  useCustomerSession: z.boolean().default(true),
}).strict();

function cookieValue(request: Request, name: string): string | null {
  const cookie = request.headers.get('cookie') ?? '';
  for (const part of cookie.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitize);
  if (!value || typeof value !== 'object') return value;
  const redacted = new Set(['token', 'customertoken', 'secret', 'secretkey', 'password', 'passwordhash', 'authorization', 'apikey', 'secretciphertext', 'secrethash']);
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key,
    redacted.has(key.toLowerCase()) ? '[redacted]' : sanitize(item),
  ]));
}

function validApiPath(path: string): { relative: string; url: URL } | null {
  if (path.startsWith('/') || path.startsWith('//') || path.includes('..') || path.includes('\\')) return null;
  const url = new URL(path, 'https://playground.invalid/');
  const relative = url.pathname.replace(/^\//, '');
  const allowed = /^(?:config|catalog\/products(?:\/[A-Za-z0-9_-]+)?|inventory\/availability|cart\/quote|checkout\/quote|shipping\/quote|orders(?:\/[A-Za-z0-9_-]+(?:\/(?:cancel|tracking))?)?|customers\/(?:register|login|logout|me(?:\/addresses(?:\/[A-Za-z0-9_-]+)?)?)|feeds\/meta|openapi\.json)$/;
  if (!allowed.test(relative)) return null;
  return { relative, url };
}

async function handle(request: Request): Promise<Response> {
  try {
    const user = await requireApiUser(request);
    requireApiPermission(user, 'ecommerce.playground');
    const input = playgroundRequestSchema.parse(await request.json());
    const resolved = validApiPath(input.path);
    if (!resolved) throw new ApiRequestError(422, 'VALIDATION', 'Choose a documented Ecommerce API route.');
    if (['GET', 'DELETE'].includes(input.method) && input.body !== undefined) {
      throw new ApiRequestError(422, 'VALIDATION', 'GET and DELETE playground calls cannot include a body.');
    }
    const secret = await getOrCreatePlaygroundSecret(user, input.siteId);
    const requestUrl = new URL(`/api/ecommerce/v1/${resolved.relative}${resolved.url.search}`, request.url);
    const headers = new Headers({ authorization: `Bearer ${secret}`, accept: 'application/json' });
    let customerCookie = false;
    if (input.useCustomerSession) {
      const customerToken = cookieValue(request, 'bms-ecommerce-playground-customer');
      if (customerToken) {
        headers.set('x-ecommerce-customer-token', customerToken);
        customerCookie = true;
      }
    }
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

    const result = apiSuccess({ status: response.status, body: responseBody, customerSessionActive: Boolean(customerToken) || (customerCookie && !resolved.relative.endsWith('/logout')) });
    if (customerToken) {
      const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
      result.headers.append('set-cookie', `bms-ecommerce-playground-customer=${encodeURIComponent(customerToken)}; HttpOnly; SameSite=Strict; Path=/api/ecommerce/v1/admin/playground; Max-Age=2592000${secure}`);
    } else if (resolved.relative === 'customers/logout') {
      result.headers.append('set-cookie', 'bms-ecommerce-playground-customer=; HttpOnly; SameSite=Strict; Path=/api/ecommerce/v1/admin/playground; Max-Age=0');
    }
    return result;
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
  }
}

export const POST = withApiCors(handle);
