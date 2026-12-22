import 'server-only';

import { DomainError, ForbiddenError, type ActionResult } from '@/lib/errors';

import type { PermissionKey } from '@/lib/permissions';
import { can, requirePermission } from '@/lib/auth/authorize';
import { getApiSessionUser } from '@/lib/auth/session';
import { type SessionUser } from '@/lib/auth/session';

export type ApiErrorPayload = {
  code: string;
  message: string;
  fieldErrors?: Record<string, string[]>;
  details?: unknown;
};

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fieldErrors?: Record<string, string[]>,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

/**
 * Stable HTTP mapping for existing domain errors. Validation and business-rule
 * failures are 422, state/version conflicts are 409, and unexpected failures
 * never leak exception text to a client.
 */
export function statusForApiCode(code: string | undefined): number {
  switch (code) {
    case 'UNAUTHENTICATED':
    case 'INVALID_CREDENTIALS':
      return 401;
    case 'FORBIDDEN':
      return 403;
    case 'NOT_FOUND':
      return 404;
    case 'CONFLICT':
    case 'VERSION_CONFLICT':
    case 'INVALID_TRANSITION':
    case 'INVALID_STATUS':
    case 'ALREADY_BOOKED':
    case 'ALREADY_CANCELLED':
    case 'ALREADY_RECEIVED':
    case 'ALREADY_REVERSED':
    case 'ADMIN_ROLE_LOCKED':
    case 'COURIER_FINISHED':
    case 'EDIT_AFTER_DISPATCH':
    case 'EXCHANGE_ALREADY_DISPATCHED':
    case 'EXCHANGE_CANCELLATION_REQUIRED':
    case 'EXCHANGE_COMPLETED':
    case 'EXCHANGE_GOODS_ALREADY_RECEIVED':
    case 'EXCHANGE_RELATIONSHIP_ACTIVE':
    case 'HAS_CONSIGNMENT':
    case 'HAS_INVENTORY_HISTORY':
    case 'HAS_MONEY':
    case 'HAS_ORDERS':
    case 'HAS_RECEIPTS':
    case 'HAS_RETURNS':
    case 'HISTORICAL_LINE_LOCKED':
    case 'INSUFFICIENT_STOCK':
    case 'LAST_ADMINISTRATOR':
    case 'LINE_LOCKED':
    case 'LINE_NOT_DELIVERED':
    case 'LINE_NOT_DISPATCHED':
    case 'LINE_NOT_RETURNABLE':
    case 'NOT_APPLICABLE':
    case 'NOT_BOOKED_TO_COURIER':
    case 'NOT_CANCELLED':
    case 'ORDER_NOT_CONFIRMED':
    case 'ORDER_NOT_DELIVERED':
    case 'ORDER_NOT_REFUNDABLE':
    case 'OVER_ALLOCATION':
    case 'OVER_COLLECTION':
    case 'PAYMENT_CANCELLED':
    case 'PAYMENT_EXHAUSTED':
    case 'REFUND_EXCEEDS_COLLECTED':
    case 'RESERVED_EXCEEDS':
    case 'RETURN_ALREADY_RECEIVED':
    case 'RETURN_EXCEEDS_QUANTITY':
    case 'SELF_LOCKOUT':
    case 'SETTLED_LOCKED':
    case 'TRACKING_ALREADY_RECORDED':
    case 'TRACKING_IN_USE':
      return 409;
    case 'COURIER_UNAVAILABLE':
      return 503;
    case 'INTEGRATION':
      return 502;
    case 'INTERNAL':
    case 'DATA_INTEGRITY':
      return 500;
    default:
      return 422;
  }
}

function jsonResponse(payload: unknown, status: number): Response {
  const json = JSON.stringify(payload, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );
  return new Response(json, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export function apiSuccess<T>(data: T, status = 200): Response {
  return jsonResponse({ ok: true, data: data === undefined ? null : data }, status);
}

export function apiFailure(
  code: string,
  message: string,
  status = statusForApiCode(code),
  options?: { fieldErrors?: Record<string, string[]>; details?: unknown },
): Response {
  const error: ApiErrorPayload = { code, message };
  if (options?.fieldErrors && Object.keys(options.fieldErrors).length > 0) error.fieldErrors = options.fieldErrors;
  if (options?.details !== undefined) error.details = options.details;
  return jsonResponse({ ok: false, error }, status);
}

export function apiActionResponse<T>(result: ActionResult<T>): Response {
  if (result.ok) return apiSuccess(result.data);
  return apiFailure(result.code ?? 'VALIDATION', result.error, statusForApiCode(result.code), {
    fieldErrors: result.fieldErrors,
    details: result.details,
  });
}

export function apiErrorResponse(error: unknown): Response {
  if (error instanceof ApiRequestError) {
    return apiFailure(error.code, error.message, error.status, { fieldErrors: error.fieldErrors });
  }
  if (error instanceof DomainError) {
    return apiFailure(error.code, error.message, statusForApiCode(error.code), {
      fieldErrors: error.fieldErrors,
      details: error.details,
    });
  }
  if (error && typeof error === 'object' && 'issues' in error && Array.isArray(error.issues)) {
    const fieldErrors: Record<string, string[]> = {};
    for (const issue of error.issues as Array<{ path?: Array<string | number>; message?: string }>) {
      const key = issue.path?.join('.') || '_form';
      fieldErrors[key] = [...(fieldErrors[key] ?? []), issue.message ?? 'Invalid value'];
    }
    return apiFailure('VALIDATION', 'Please check the request parameters.', 422, { fieldErrors });
  }
  console.error('[api] unhandled request error', error);
  return apiFailure('INTERNAL', 'Something went wrong. Please try again.', 500);
}

export async function requireApiUser(request: Request): Promise<SessionUser> {
  let user: SessionUser | null = null;
  try {
    user = await getApiSessionUser(request.headers);
  } catch {
    // Bad, expired, or revoked credentials are all unauthenticated to clients.
  }
  if (!user) throw new ApiRequestError(401, 'UNAUTHENTICATED', 'A valid sign-in session is required.');
  return user;
}

/** Matches requirePermission(...keys): every listed permission is required. */
export function requireApiPermission(user: SessionUser, ...keys: PermissionKey[]): void {
  if (user.isSuperAdmin) return;
  for (const key of keys) {
    if (!can(user, key)) {
      throw new ForbiddenError(`You need the "${key}" permission to perform this action.`);
    }
  }
}

/** Explicitly named helper for read endpoints that grant either of two roles. */
export function requireAnyApiPermission(user: SessionUser, keys: PermissionKey[]): void {
  if (user.isSuperAdmin || keys.some((key) => can(user, key))) return;
  throw new ForbiddenError(`You need one of these permissions: ${keys.join(', ')}.`);
}

export function isActionResult(value: unknown): value is ActionResult<unknown> {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'ok' in value &&
      typeof (value as { ok?: unknown }).ok === 'boolean' &&
      ((value as { ok: boolean }).ok
        ? 'data' in value
        : 'error' in value),
  );
}
