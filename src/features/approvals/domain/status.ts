import type { ApprovalItemStatus, ApprovalRequestStatus } from '@prisma/client';

/**
 * Request status derivation — the single place request status is computed
 * from item states, so transitions stay consistent everywhere:
 *
 * - Any item APPLYING              → APPLYING
 * - All items decided:
 *   - none approved/applied        → REJECTED (or FAILED if every approved
 *                                    attempt failed through execution errors)
 *   - some applied, some failed/
 *     conflicted                   → PARTIALLY_APPLIED
 *   - applied, none failed         → APPLIED
 *   - approved but not yet applied → APPROVED
 *   - every approved item failed
 *     or conflicted                → FAILED
 * - Some approved, some pending    → PARTIALLY_APPROVED
 * - Nothing decided yet            → PENDING
 *
 * EXPIRED and CANCELLED are set explicitly by the expire/cancel paths and
 * are terminal; derivation never overwrites them.
 */

export type ItemStatusLike = { status: ApprovalItemStatus };

const TERMINAL_REQUEST_STATUSES: ReadonlySet<ApprovalRequestStatus> = new Set(['EXPIRED', 'CANCELLED']);

export function isTerminalRequestStatus(status: ApprovalRequestStatus): boolean {
  return TERMINAL_REQUEST_STATUSES.has(status);
}

/** Statuses in which a request may still be decided or expire. */
export function isOpenRequestStatus(status: ApprovalRequestStatus): boolean {
  return (
    status === 'PENDING' ||
    status === 'PARTIALLY_APPROVED' ||
    status === 'APPROVED' ||
    status === 'REJECTED'
  );
}

export function deriveRequestStatus(items: readonly ItemStatusLike[]): ApprovalRequestStatus {
  if (items.length === 0) return 'PENDING';
  const has = (status: ApprovalItemStatus) => items.some((item) => item.status === status);

  if (has('APPLYING')) return 'APPLYING';

  const undecided = has('PENDING');
  const approved = has('APPROVED');
  const applied = has('APPLIED');
  const failedOrConflicted = has('FAILED') || has('CONFLICTED');

  if (undecided) return approved || applied ? 'PARTIALLY_APPROVED' : 'PENDING';

  // Every item has been decided.
  if (applied && failedOrConflicted) return 'PARTIALLY_APPLIED';
  if (applied) return 'APPLIED';
  if (approved) return 'APPROVED';
  if (failedOrConflicted) return 'FAILED';
  return 'REJECTED';
}

/** Whether a derived status means the request is fully decided and closed. */
export function isCompletedStatus(status: ApprovalRequestStatus): boolean {
  return (
    status === 'REJECTED' ||
    status === 'APPLIED' ||
    status === 'PARTIALLY_APPLIED' ||
    status === 'FAILED' ||
    status === 'EXPIRED' ||
    status === 'CANCELLED'
  );
}
