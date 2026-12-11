import { API_BASE_URL, API_V1_BASE } from '@/lib/config';
import { clearToken, loadToken, peekToken } from './token';

/**
 * Central API transport.
 *
 * Every documented v1 route goes through `apiQuery` / `apiAction` so the
 * `{ok,data}` envelope, bearer auth, error mapping, and 401 handling live in
 * exactly one place. Better Auth endpoints (sign-in/sign-out/get-session) keep
 * their own response format and are handled by the auth helpers.
 */

export type ApiFieldErrors = Record<string, string[]>;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors?: ApiFieldErrors;
  readonly details?: unknown;

  constructor(
    status: number,
    code: string,
    message: string,
    fieldErrors?: ApiFieldErrors,
    details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
    this.details = details;
  }

  /** Client-side validation/business-rule failures (4xx except 401/403/404/409). */
  get isValidation(): boolean {
    return this.status === 422 || this.status === 400;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** True when the failure means the session is gone and the user must sign in. */
export function isUnauthorized(error: unknown): boolean {
  return isApiError(error) && error.status === 401;
}

type UnauthorizedHandler = () => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

/** Registered by the auth store so any 401 tears the session down app-wide. */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

type QueryValue = string | number | boolean | null | undefined | Array<string | number>;

export type QueryParams = Record<string, QueryValue>;

function buildUrl(path: string, params?: QueryParams): string {
  if (!params) return path;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(value)) {
      for (const item of value) search.append(key, String(item));
    } else {
      search.append(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}

async function readErrorBody(response: Response): Promise<{ code: string; message: string; fieldErrors?: ApiFieldErrors; details?: unknown }> {
  const fallback = { code: `HTTP_${response.status}`, message: `Request failed (${response.status}).` };
  try {
    const text = await response.text();
    if (!text) return fallback;
    const body = JSON.parse(text) as {
      error?: { code?: string; message?: string; fieldErrors?: ApiFieldErrors; details?: unknown };
      message?: string;
    };
    if (body?.error?.message) {
      return {
        code: body.error.code ?? fallback.code,
        message: body.error.message,
        fieldErrors: body.error.fieldErrors,
        details: body.error.details,
      };
    }
    if (body?.message) return { ...fallback, message: body.message };
    return fallback;
  } catch {
    return fallback;
  }
}

async function handleFailure(response: Response): Promise<ApiError> {
  const body = await readErrorBody(response);
  if (response.status === 401) unauthorizedHandler?.();
  return new ApiError(response.status, body.code, body.message, body.fieldErrors, body.details);
}

async function authorizedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = (await loadToken()) ?? peekToken();
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(`${API_BASE_URL}${path}`, { ...init, headers });
}

function signalFromTimeout(ms: number | undefined): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const timer = ms ? setTimeout(() => controller.abort(), ms) : undefined;
  return {
    signal: controller.signal,
    done: () => (timer ? clearTimeout(timer) : undefined),
  };
}

/**
 * GET a documented `/api/v1/queries/{operation}` route.
 * Returns the unwrapped `data` payload.
 */
export async function apiQuery<T>(
  operation: string,
  params?: QueryParams,
  options: { timeoutMs?: number } = {},
): Promise<T> {
  const url = buildUrl(`${API_V1_BASE}/queries/${operation}`, params);
  const { signal, done } = signalFromTimeout(options.timeoutMs ?? 30_000);
  try {
    const response = await authorizedFetch(url, { method: 'GET', signal });
    if (!response.ok) throw await handleFailure(response);
    const body = (await response.json()) as { ok?: boolean; data?: T; error?: { message?: string } };
    if (body?.ok === false) {
      throw new ApiError(response.status, body.error?.message ? 'ERROR' : 'ERROR', body.error?.message ?? 'Request failed.');
    }
    return body.data as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if ((error as Error)?.name === 'AbortError') {
      throw new ApiError(0, 'TIMEOUT', 'The request timed out. Check your connection and try again.');
    }
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your network connection.');
  } finally {
    done();
  }
}

/**
 * POST a documented `/api/v1/actions/{action}` route.
 * Returns the unwrapped `data` payload (may be null).
 */
export async function apiAction<T>(
  action: string,
  body: unknown = {},
  options: { timeoutMs?: number } = {},
): Promise<T> {
  const { signal, done } = signalFromTimeout(options.timeoutMs ?? 60_000);
  try {
    const response = await authorizedFetch(`${API_V1_BASE}/actions/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
      signal,
    });
    if (!response.ok) throw await handleFailure(response);
    const envelope = (await response.json()) as { ok?: boolean; data?: T; error?: { message?: string } };
    if (envelope?.ok === false) {
      throw new ApiError(response.status, 'ERROR', envelope.error?.message ?? 'Request failed.');
    }
    return envelope.data as T;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if ((error as Error)?.name === 'AbortError') {
      throw new ApiError(0, 'TIMEOUT', 'The request timed out. The action may or may not have been applied — refresh before retrying.');
    }
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your network connection.');
  } finally {
    done();
  }
}

/**
 * Multipart image upload to `POST /api/uploads` (requires products.create and
 * products.edit). Returns the stored image URL — a plain `{url, bytes}` body,
 * not the v1 envelope.
 */
export async function uploadImage(uri: string): Promise<{ url: string; bytes: number }> {
  const token = (await loadToken()) ?? peekToken();
  const form = new FormData();
  const name = uri.split('/').pop() ?? 'photo.jpg';
  const type = name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  form.append('file', { uri, name, type } as unknown as Blob);
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/uploads`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach the server to upload the image.');
  }
  if (!response.ok) throw await handleFailure(response);
  const body = (await response.json()) as { url?: string; bytes?: number };
  if (!body.url) throw new ApiError(response.status, 'UPLOAD_FAILED', 'Upload succeeded but no URL was returned.');
  return { url: body.url, bytes: body.bytes ?? 0 };
}

export type SignInResult = { token: string; user?: { id?: string; name?: string; email?: string } };

/**
 * Better Auth email sign-in. Not the v1 envelope: success is signalled by a
 * `set-auth-token` response header (preferred) or a `token` body field.
 */
export async function signInRequest(email: string, password: string): Promise<SignInResult> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your network connection.');
  }
  const headerToken = response.headers.get('set-auth-token');
  let body: { token?: string; message?: string; code?: string; user?: SignInResult['user'] } | null = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    throw new ApiError(
      response.status,
      body?.code ?? 'SIGN_IN_FAILED',
      body?.message ?? 'Sign-in failed. Check your email and password.',
    );
  }
  const token = headerToken ?? body?.token;
  if (!token) {
    throw new ApiError(response.status, 'NO_TOKEN', 'Sign-in succeeded but no session token was returned.');
  }
  return { token, user: body?.user };
}

/** Revokes the current session server-side. Failures are ignored on sign-out. */
export async function signOutRequest(): Promise<void> {
  const token = (await loadToken()) ?? peekToken();
  if (!token) return;
  try {
    await fetch(`${API_BASE_URL}/api/auth/sign-out`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: '{}',
    });
  } catch {
    // Local session removal is what protects the device; revocation is best effort.
  }
}

/**
 * Checks the current session and adopts a rotated token when Better Auth
 * returns one (24-hour update age). Returns false when the session is gone.
 */
export async function getSessionRequest(): Promise<{ token?: string } | null> {
  const token = (await loadToken()) ?? peekToken();
  if (!token) return null;
  try {
    const response = await fetch(`${API_BASE_URL}/api/auth/get-session`, {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    if (response.status === 401) {
      unauthorizedHandler?.();
      return null;
    }
    if (!response.ok) {
      // Server-side trouble (5xx etc.) must not lock the user out of the app.
      return {};
    }
    const rotated = response.headers.get('set-auth-token');
    const body = (await response.json().catch(() => null)) as { session?: unknown } | null;
    if (!body?.session) return null;
    return rotated ? { token: rotated } : {};
  } catch {
    // Offline: keep the cached session; query retries will surface connectivity.
    return {};
  }
}
