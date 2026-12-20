/**
 * Typed domain errors. Services throw these; server actions convert them into
 * predictable ActionResult objects so the UI never has to parse messages.
 */
export type FieldErrors = Record<string, string[]>;

export type ActionResult<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: string; fieldErrors?: FieldErrors; details?: unknown };

export class DomainError extends Error {
  readonly code: string;
  readonly fieldErrors?: FieldErrors;
  readonly details?: unknown;
  constructor(message: string, code = 'VALIDATION', options?: { fieldErrors?: FieldErrors; details?: unknown }) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.fieldErrors = options?.fieldErrors;
    this.details = options?.details;
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = 'You do not have permission to perform this action.') {
    super(message, 'FORBIDDEN');
    this.name = 'ForbiddenError';
  }
}

export class NotFoundError extends DomainError {
  constructor(entity = 'Record') {
    super(`${entity} not found.`, 'NOT_FOUND');
    this.name = 'NotFoundError';
  }
}

export class ConflictError extends DomainError {
  constructor(message: string, details?: unknown) {
    super(message, 'CONFLICT', { details });
    this.name = 'ConflictError';
  }
}

export class VersionConflictError extends DomainError {
  constructor(entity = 'Record') {
    super(
      `This ${entity.toLowerCase()} was changed by another user while you were editing. Your changes were not saved — reload to see the latest version.`,
      'VERSION_CONFLICT',
    );
    this.name = 'VersionConflictError';
  }
}

export class ValidationError extends DomainError {
  constructor(message: string, fieldErrors?: FieldErrors) {
    super(message, 'VALIDATION', { fieldErrors });
    this.name = 'ValidationError';
  }
}

export class IntegrationError extends DomainError {
  constructor(message: string, details?: unknown) {
    super(message, 'INTEGRATION', { details });
    this.name = 'IntegrationError';
  }
}

export function isDomainError(error: unknown): error is DomainError {
  return error instanceof DomainError;
}

export function toActionResult(error: unknown): { ok: false; error: string; code?: string; fieldErrors?: FieldErrors; details?: unknown } {
  if (isDomainError(error)) {
    return { ok: false, error: error.message, code: error.code, fieldErrors: error.fieldErrors, details: error.details };
  }
  /*
   * requireUser()/requirePermission() redirect a missing or expired session to
   * /login by throwing Next's redirect error (digest "NEXT_REDIRECT;…").
   * Swallowing it here turned every unauthenticated call into a generic
   * INTERNAL failure and left the client on a dead page — re-throw so the
   * action performs the redirect, exactly like a page load would.
   */
  if (isNextRedirectError(error)) throw error;
  console.error('[unhandled action error]', error);
  return { ok: false, error: 'Something went wrong. Please try again.', code: 'INTERNAL' };
}

/** Next marks redirect() failures with a `NEXT_REDIRECT;…` digest on the Error. */
function isNextRedirectError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const digest = (error as { digest?: unknown }).digest;
  return typeof digest === 'string' && digest.startsWith('NEXT_REDIRECT');
}

export const ok = <T>(data: T): ActionResult<T> => ({ ok: true, data });
