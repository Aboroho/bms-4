import type { ApprovalItem } from '@prisma/client';
import { prisma } from '@/lib/db';
import { canGlobal } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { ForbiddenError } from '@/lib/errors';

import {
  ApprovalAlreadyUsedError,
  ApprovalConflictError,
  ApprovalDomainError,
  ApprovalExpiredError,
} from '../domain/errors';
import { requireApprovalHandler } from '../infrastructure/handler-registry';
import { recordApprovalEvent } from './audit';
import { loadFreshApprovalRequest, recomputeRequestStatus, verifyProposalHash } from './request-store';

/**
 * Execution of approved items — one-time, replay-safe, permission-rechecked.
 *
 * Flow per item: load fresh (with lazy expiry) → recheck approvals.approve,
 * the handler's own permissions, and four-eyes against the requester →
 * verify the proposal hash → atomically claim APPROVED → APPLYING → run the
 * handler outside any approval transaction → finalize APPLIED / FAILED /
 * CONFLICTED and stamp the request status. A retry of an APPLIED item
 * returns the stored outcome without re-running the business command.
 */

export type ApplyItemOutcome = {
  itemId: string;
  status: ApprovalItem['status'];
  executionResult: unknown;
  failureCode: string | null;
  failureReason: string | null;
};

export type ApplyRequestOutcome = {
  reference: string;
  requestStatus: string;
  outcomes: ApplyItemOutcome[];
};

function outcomeOf(item: ApprovalItem): ApplyItemOutcome {
  return {
    itemId: item.id,
    status: item.status,
    executionResult: item.executionResult,
    failureCode: item.failureCode,
    failureReason: item.failureReason,
  };
}

async function recordPermissionDenied(requestId: string, actor: SessionUser, correlationId?: string | null): Promise<void> {
  await prisma.$transaction((tx) =>
    recordApprovalEvent(tx, {
      requestId,
      type: 'PERMISSION_DENIED',
      actorType: 'USER',
      actorId: actor.id,
      correlationId: correlationId ?? null,
    }),
  ).catch(() => undefined);
}

async function assertCanApply(actor: SessionUser, requestedById: string, required: readonly string[], requestId: string, correlationId?: string | null): Promise<void> {
  const missing = !canGlobal(actor, 'approvals.approve')
    ? 'approvals.approve'
    : required.find((key) => !canGlobal(actor, key as never));
  if (missing) {
    await recordPermissionDenied(requestId, actor, correlationId);
    throw new ForbiddenError(`This actor cannot execute approved items (requires ${missing}).`);
  }
  if (actor.id === requestedById) {
    await recordPermissionDenied(requestId, actor, correlationId);
    throw new ForbiddenError('The requesting actor cannot execute their own proposal. Another authorized approver must apply it.');
  }
}

export async function applyApprovedItem(
  actor: SessionUser,
  input: { reference: string; itemId: string; correlationId?: string | null },
): Promise<ApplyItemOutcome> {
  const { request, items } = await loadFreshApprovalRequest(input.reference);
  const item = items.find((i) => i.id === input.itemId);
  if (!item) {
    throw new ApprovalDomainError('No such item on this approval request.', 'VALIDATION_ERROR');
  }
  const handler = requireApprovalHandler(item.actionType);

  // Idempotent replay: an applied item returns its stored outcome.
  if (item.status === 'APPLIED') {
    await assertCanApply(actor, request.requestedById, handler.requiredPermissions, request.id, input.correlationId);
    return outcomeOf(item);
  }

  await assertCanApply(actor, request.requestedById, handler.requiredPermissions, request.id, input.correlationId);

  if (request.status === 'EXPIRED' || request.expiresAt <= new Date()) {
    throw new ApprovalExpiredError();
  }
  if (item.status === 'APPLYING') {
    throw new ApprovalAlreadyUsedError('This item is already being applied by another request.');
  }
  if (item.status !== 'APPROVED') {
    throw new ApprovalDomainError(`Item is ${item.status}; only APPROVED items can be applied.`, 'APPROVAL_NOT_APPROVED');
  }
  verifyProposalHash(item);

  // Atomic claim: exactly one concurrent caller transitions the item.
  const claimed = await prisma.$transaction(async (tx) => {
    const claim = await tx.approvalItem.updateMany({
      where: { id: item.id, status: 'APPROVED' },
      data: { status: 'APPLYING', appliedById: actor.id },
    });
    if (claim.count === 0) return false;
    await recordApprovalEvent(tx, {
      requestId: request.id,
      itemId: item.id,
      type: 'APPLICATION_STARTED',
      actorType: 'USER',
      actorId: actor.id,
      correlationId: input.correlationId ?? null,
    });
    await recomputeRequestStatus(tx, request);
    return true;
  });
  if (!claimed) {
    const fresh = await loadFreshApprovalRequest(request.id);
    const current = fresh.items.find((i) => i.id === item.id);
    if (current?.status === 'APPLIED') return outcomeOf(current);
    throw new ApprovalAlreadyUsedError();
  }

  const finalize = async (
    status: 'APPLIED' | 'FAILED' | 'CONFLICTED',
    data: { executionResult?: unknown; failureCode?: string; failureReason?: string },
    eventType: 'APPLICATION_SUCCEEDED' | 'APPLICATION_FAILED' | 'VERSION_CONFLICT',
  ): Promise<ApplyItemOutcome> => {
    const at = new Date();
    await prisma.$transaction(async (tx) => {
      const updated = await tx.approvalItem.update({
        where: { id: item.id },
        data: {
          status,
          appliedAt: at,
          ...(data.executionResult !== undefined ? { executionResult: data.executionResult as never } : {}),
          ...(data.failureCode ? { failureCode: data.failureCode } : {}),
          ...(data.failureReason ? { failureReason: data.failureReason.slice(0, 500) } : {}),
        },
      });
      await recordApprovalEvent(tx, {
        requestId: request.id,
        itemId: item.id,
        type: eventType,
        actorType: 'USER',
        actorId: actor.id,
        correlationId: input.correlationId ?? null,
        metadata: {
          ...(data.failureCode ? { failureCode: data.failureCode } : {}),
          ...(data.failureReason ? { failureReason: data.failureReason.slice(0, 500) } : {}),
        },
      });
      await recomputeRequestStatus(tx, request);
      return updated;
    });
    const done = await loadFreshApprovalRequest(request.id);
    return outcomeOf(done.items.find((i) => i.id === item.id) ?? item);
  };

  try {
    const result = await handler.execute(actor, {
      reference: request.reference,
      targetEntityId: item.targetEntityId,
      payload: item.proposedPayload as Record<string, unknown>,
      snapshot: item.originalSnapshot as Record<string, unknown> | null,
      expectedVersion: item.expectedVersion,
      fingerprint: item.expectedFingerprint,
    });
    return finalize('APPLIED', { executionResult: result ?? { ok: true } }, 'APPLICATION_SUCCEEDED');
  } catch (error) {
    console.error('approval apply failed', {
      reference: request.reference,
      itemId: item.id,
      actionType: item.actionType,
      error: error instanceof Error ? error.message : 'unknown error',
    });
    if (error instanceof ApprovalConflictError) {
      return finalize('CONFLICTED', { failureCode: error.code, failureReason: error.message }, 'VERSION_CONFLICT');
    }
    const failureReason =
      error instanceof ApprovalDomainError ? error.message : 'Execution failed. The business command reported an error.';
    const failureCode = error instanceof ApprovalDomainError ? error.code : 'APPLICATION_FAILED';
    return finalize('FAILED', { failureCode, failureReason }, 'APPLICATION_FAILED');
  }
}

/**
 * Apply every APPROVED item in order. Per-item failures are recorded on the
 * items (never silently reported as success) and do not stop the batch;
 * authorization failures throw before anything runs.
 */
export async function applyApprovalRequest(
  actor: SessionUser,
  input: { reference: string; correlationId?: string | null },
): Promise<ApplyRequestOutcome> {
  const { request, items } = await loadFreshApprovalRequest(input.reference);
  const handler = requireApprovalHandler(request.actionType);
  await assertCanApply(actor, request.requestedById, handler.requiredPermissions, request.id, input.correlationId);

  const outcomes: ApplyItemOutcome[] = [];
  for (const item of items) {
    if (item.status !== 'APPROVED') continue;
    outcomes.push(await applyApprovedItem(actor, { reference: request.reference, itemId: item.id, correlationId: input.correlationId }));
  }
  const fresh = await loadFreshApprovalRequest(request.id);

  // Idempotent replay: items applied by an earlier call contribute their
  // stored outcomes, so a retry reports the original result instead of an
  // empty success. A request with neither approved nor applied items (e.g.
  // rejected whole) refuses loudly rather than pretending to apply.
  const settled = fresh.items.filter((item) => item.status === 'APPLIED');
  if (outcomes.length === 0 && settled.length === 0) {
    throw new ApprovalDomainError(
      `Request is ${fresh.request.status} and has no approved items to apply.`,
      'APPROVAL_NOT_APPROVED',
    );
  }
  const reported = new Set(outcomes.map((outcome) => outcome.itemId));
  for (const item of settled) {
    if (!reported.has(item.id)) outcomes.push(outcomeOf(item));
  }
  const order = new Map(fresh.items.map((item, index) => [item.id, index]));
  outcomes.sort((a, b) => (order.get(a.itemId) ?? 0) - (order.get(b.itemId) ?? 0));
  return {
    reference: fresh.request.reference,
    requestStatus: fresh.request.status,
    outcomes,
  };
}
