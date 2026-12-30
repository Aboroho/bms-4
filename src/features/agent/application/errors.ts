import { ZodError } from 'zod';
import { ApprovalAlreadyUsedError, ApprovalConflictError, ApprovalDomainError, ApprovalExpiredError } from '@/features/approvals/domain/errors';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import type { McpErrorCode } from '../domain/capabilities';

/** Tool-layer error carrying a stable envelope code. */
export class McpToolError extends Error {
  readonly code: McpErrorCode;
  readonly status: number;
  constructor(code: McpErrorCode, message: string, status = 400) {
    super(message);
    this.name = 'McpToolError';
    this.code = code;
    this.status = status;
  }
}

/** Authentication-layer error (before any tool runs). Logged without secrets. */
export class McpAuthError extends Error {
  readonly code: McpErrorCode;
  readonly status: number;
  constructor(code: McpErrorCode, message: string, status: number) {
    super(message);
    this.name = 'McpAuthError';
    this.code = code;
    this.status = status;
  }
}

export type McpEnvelope<T> =
  | { success: true; data: T; request_id: string }
  | { success: false; error: { code: McpErrorCode; message: string }; request_id: string };

/**
 * Map any thrown error to a safe envelope error. Domain/business messages
 * from BMS are safe to surface (they never embed secrets); anything unknown
 * collapses to a generic INTERNAL_ERROR — no stack traces, no internals.
 */
export function toEnvelopeError(error: unknown): { code: McpErrorCode; message: string; status: number } {
  if (error instanceof McpToolError || error instanceof McpAuthError) {
    return { code: error.code, message: error.message, status: error.status };
  }
  if (error instanceof ApprovalExpiredError) return { code: 'APPROVAL_EXPIRED', message: error.message, status: 409 };
  if (error instanceof ApprovalAlreadyUsedError) return { code: 'APPROVAL_ALREADY_USED', message: error.message, status: 409 };
  if (error instanceof ApprovalConflictError) return { code: 'RESOURCE_VERSION_CONFLICT', message: error.message, status: 409 };
  if (error instanceof ApprovalDomainError) {
    const code: McpErrorCode =
      error.code === 'PROPOSAL_HASH_MISMATCH' || error.code === 'VALIDATION_ERROR'
        ? 'VALIDATION_ERROR'
        : error.code === 'APPROVAL_HANDLER_NOT_REGISTERED' || error.code === 'APPROVAL_NOT_APPROVED' || error.code === 'APPROVAL_NOT_DECIDABLE' || error.code === 'APPROVAL_CONFLICT'
          ? 'PROPOSAL_CONFLICT'
          : 'VALIDATION_ERROR';
    return { code, message: error.message, status: 400 };
  }
  if (error instanceof ForbiddenError) return { code: 'FORBIDDEN', message: error.message, status: 403 };
  // Feature services (e.g. the media library) raise DomainError with
  // user-facing messages; surface validation/conflict cases with their
  // message, collapse everything else to the generic internal error.
  if (error instanceof ConflictError) return { code: 'CONFLICT', message: error.message, status: 409 };
  if (error instanceof DomainError) {
    if (error.code === 'VALIDATION') return { code: 'VALIDATION_ERROR', message: error.message, status: 400 };
    if (error.code === 'CONFLICT') return { code: 'PROPOSAL_CONFLICT', message: error.message, status: 409 };
    // Media Manager domain rules (rename type-change guard, trashed-asset
    // guard, invalid folder moves) carry safe, user-facing messages.
    if (error.code.startsWith('MEDIA_')) return { code: 'VALIDATION_ERROR', message: error.message, status: 400 };
  }
  if (error instanceof NotFoundError) return { code: 'NOT_FOUND', message: error.message, status: 404 };
  if (error instanceof ValidationError) return { code: 'VALIDATION_ERROR', message: error.message, status: 400 };
  if (error instanceof ZodError) {
    const first = error.issues[0];
    return {
      code: 'VALIDATION_ERROR',
      message: first ? `Invalid input: ${first.path.join('.') || 'input'} — ${first.message}` : 'Invalid input.',
      status: 400,
    };
  }
  return { code: 'INTERNAL_ERROR', message: 'The request could not be completed.', status: 500 };
}
