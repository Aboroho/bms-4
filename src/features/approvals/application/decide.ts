import { prisma } from '@/lib/db';
import { canGlobal } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { ForbiddenError, ValidationError } from '@/lib/errors';

import { isOpenRequestStatus } from '../domain/status';
import { ApprovalDomainError, ApprovalExpiredError } from '../domain/errors';
import { recordApprovalEvent } from './audit';
import { toRequestView, type ApprovalRequestView } from './queries';
import {
  loadFreshApprovalRequest,
  recomputeRequestStatus,
  verifyProposalHash,
} from './request-store';

/**
 * Human decisions on approval requests. Authorization is enforced here, on
 * the server, at decision time: the actor must hold `approvals.approve`,
 * must not be the requester (four-eyes — nobody approves their own
 * proposal), and the request must still be open and unexpired. Telegram
 * buttons or chat messages are transport only; this check is the proof.
 */

type DecisionInput = {
  reference: string;
  correlationId?: string | null;
};

function assertApprover(actor: SessionUser, requestedById: string): void {
  if (!canGlobal(actor, 'approvals.approve')) {
    throw new ForbiddenError('This actor cannot decide approval requests (requires approvals.approve).');
  }
  if (actor.id === requestedById) {
    throw new ForbiddenError('The requesting actor cannot approve their own proposal. Another authorized approver must decide it.');
  }
}

function assertDecidable(requestStatus: string, expiresAt: Date): void {
  if (requestStatus === 'EXPIRED' || expiresAt <= new Date()) {
    throw new ApprovalExpiredError();
  }
  if (!isOpenRequestStatus(requestStatus as never)) {
    throw new ApprovalDomainError(`Request is ${requestStatus} and can no longer be decided.`, 'APPROVAL_NOT_DECIDABLE');
  }
}

async function decideItems(
  actor: SessionUser,
  input: DecisionInput & { itemIds: string[] | 'ALL_PENDING'; verdict: 'APPROVED' | 'REJECTED'; reason?: string | null; batch: boolean },
): Promise<ApprovalRequestView> {
  const { request, items } = await loadFreshApprovalRequest(input.reference);
  assertApprover(actor, request.requestedById);
  assertDecidable(request.status, request.expiresAt);

  const targets = items.filter((item) =>
    input.itemIds === 'ALL_PENDING' ? item.status === 'PENDING' : input.itemIds.includes(item.id),
  );
  if (targets.length === 0) {
    throw new ValidationError('No pending items match the decision.');
  }
  for (const item of targets) {
    if (item.status !== 'PENDING') {
      throw new ApprovalDomainError(`Item ${item.id} is ${item.status} and can no longer be decided.`, 'APPROVAL_NOT_DECIDABLE');
    }
    verifyProposalHash(item);
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    for (const item of targets) {
      const claimed = await tx.approvalItem.updateMany({
        where: { id: item.id, status: 'PENDING' },
        data: {
          status: input.verdict,
          decidedById: actor.id,
          decidedAt: now,
          ...(input.verdict === 'REJECTED' && input.reason
            ? { metadata: { rejectionReason: input.reason.slice(0, 500) } }
            : {}),
        },
      });
      if (claimed.count === 0) {
        throw new ApprovalDomainError(`Item ${item.id} was decided concurrently. Reload and retry.`, 'APPROVAL_CONFLICT');
      }
      await recordApprovalEvent(tx, {
        requestId: request.id,
        itemId: item.id,
        type: input.verdict === 'APPROVED' ? 'ITEM_APPROVED' : 'ITEM_REJECTED',
        actorType: 'USER',
        actorId: actor.id,
        correlationId: input.correlationId ?? null,
        ...(input.verdict === 'REJECTED' && input.reason ? { metadata: { reason: input.reason.slice(0, 500) } } : {}),
      });
    }
    if (input.batch) {
      await recordApprovalEvent(tx, {
        requestId: request.id,
        type: input.verdict === 'APPROVED' ? 'BATCH_APPROVED' : 'BATCH_REJECTED',
        actorType: 'USER',
        actorId: actor.id,
        correlationId: input.correlationId ?? null,
        metadata: { itemIds: targets.map((t) => t.id) },
      });
    }
    await recomputeRequestStatus(tx, request, { decidedById: actor.id, at: now });
  });

  const fresh = await loadFreshApprovalRequest(request.id);
  return toRequestView(actor, fresh.request, fresh.items);
}

export async function approveApprovalItem(
  actor: SessionUser,
  input: DecisionInput & { itemId: string },
): Promise<ApprovalRequestView> {
  return decideItems(actor, { ...input, itemIds: [input.itemId], verdict: 'APPROVED', batch: false });
}

export async function rejectApprovalItem(
  actor: SessionUser,
  input: DecisionInput & { itemId: string; reason?: string | null },
): Promise<ApprovalRequestView> {
  return decideItems(actor, { ...input, itemIds: [input.itemId], verdict: 'REJECTED', batch: false });
}

export async function approveApprovalRequest(
  actor: SessionUser,
  input: DecisionInput,
): Promise<ApprovalRequestView> {
  return decideItems(actor, { ...input, itemIds: 'ALL_PENDING', verdict: 'APPROVED', batch: true });
}

export type BulkDecisionReport = {
  reference: string;
  decidedItemIds: string[];
  skipped: Array<{ itemId: string; reason: string }>;
  view: ApprovalRequestView;
};

/**
 * Bulk decision over an explicit selection of items (the admin UI's
 * multi-select). Partial-batch semantics: eligible PENDING items are
 * decided together in one transaction per the normal guards (approver
 * permission, four-eyes, expiry, hash re-verification); items that are no
 * longer pending — or not on this request — are reported as skipped rather
 * than silently approved or failing the whole selection. Unselected items
 * are never touched.
 */
async function decideSelectedItems(
  actor: SessionUser,
  input: DecisionInput & { itemIds: string[]; verdict: 'APPROVED' | 'REJECTED'; reason?: string | null },
): Promise<BulkDecisionReport> {
  const requested = [...new Set(input.itemIds.map((id) => id.trim()).filter(Boolean))];
  if (requested.length === 0) throw new ValidationError('Select at least one item to decide.');
  if (requested.length > 50) throw new ValidationError('A bulk decision may cover at most 50 items.');

  const { request, items } = await loadFreshApprovalRequest(input.reference);
  assertApprover(actor, request.requestedById);
  assertDecidable(request.status, request.expiresAt);

  const byId = new Map(items.map((item) => [item.id, item]));
  const eligible: string[] = [];
  const skipped: Array<{ itemId: string; reason: string }> = [];
  for (const itemId of requested) {
    const item = byId.get(itemId);
    if (!item) skipped.push({ itemId, reason: 'Not part of this request.' });
    else if (item.status !== 'PENDING') skipped.push({ itemId, reason: `Item is ${item.status}, no longer pending.` });
    else eligible.push(itemId);
  }
  if (eligible.length === 0) {
    throw new ValidationError(
      `None of the selected items can be decided: ${skipped.map((s) => s.reason).join(' ')}`,
    );
  }

  const view = await decideItems(actor, {
    reference: input.reference,
    correlationId: input.correlationId ?? null,
    itemIds: eligible,
    verdict: input.verdict,
    reason: input.reason ?? null,
    batch: eligible.length > 1,
  });
  return { reference: view.reference, decidedItemIds: eligible, skipped, view };
}

/** Approve an explicit selection of pending items together. */
export async function approveApprovalItems(
  actor: SessionUser,
  input: DecisionInput & { itemIds: string[] },
): Promise<BulkDecisionReport> {
  return decideSelectedItems(actor, { ...input, verdict: 'APPROVED' });
}

/** Reject an explicit selection of pending items together. */
export async function rejectApprovalItems(
  actor: SessionUser,
  input: DecisionInput & { itemIds: string[]; reason?: string | null },
): Promise<BulkDecisionReport> {
  return decideSelectedItems(actor, { ...input, verdict: 'REJECTED' });
}

/** Reject the whole request: pending AND approved-but-unapplied items. */
export async function rejectApprovalRequest(
  actor: SessionUser,
  input: DecisionInput & { reason?: string | null },
): Promise<ApprovalRequestView> {
  const { request, items } = await loadFreshApprovalRequest(input.reference);
  assertApprover(actor, request.requestedById);
  assertDecidable(request.status, request.expiresAt);

  const targets = items.filter((item) => item.status === 'PENDING' || item.status === 'APPROVED');
  if (targets.length === 0) {
    throw new ApprovalDomainError('No undecided items remain to reject.', 'APPROVAL_NOT_DECIDABLE');
  }
  const now = new Date();
  await prisma.$transaction(async (tx) => {
    for (const item of targets) {
      await tx.approvalItem.updateMany({
        where: { id: item.id, status: { in: ['PENDING', 'APPROVED'] } },
        data: {
          status: 'REJECTED',
          decidedById: actor.id,
          decidedAt: now,
          ...(input.reason ? { metadata: { rejectionReason: input.reason.slice(0, 500) } } : {}),
        },
      });
      await recordApprovalEvent(tx, {
        requestId: request.id,
        itemId: item.id,
        type: 'ITEM_REJECTED',
        actorType: 'USER',
        actorId: actor.id,
        correlationId: input.correlationId ?? null,
        ...(input.reason ? { metadata: { reason: input.reason.slice(0, 500), batch: true } } : { metadata: { batch: true } }),
      });
    }
    await recordApprovalEvent(tx, {
      requestId: request.id,
      type: 'BATCH_REJECTED',
      actorType: 'USER',
      actorId: actor.id,
      correlationId: input.correlationId ?? null,
      metadata: { itemIds: targets.map((t) => t.id) },
    });
    await recomputeRequestStatus(tx, request, { decidedById: actor.id, at: now });
  });

  const fresh = await loadFreshApprovalRequest(request.id);
  return toRequestView(actor, fresh.request, fresh.items);
}

/** Cancel by the requester or an approver; applied items are untouched. */
export async function cancelApprovalRequest(
  actor: SessionUser,
  input: DecisionInput & { reason?: string | null },
): Promise<ApprovalRequestView> {
  const { request } = await loadFreshApprovalRequest(input.reference);
  const isRequester = actor.id === request.requestedById;
  if (!isRequester && !canGlobal(actor, 'approvals.approve')) {
    throw new ForbiddenError('Only the requester or an authorized approver can cancel this request.');
  }
  if (request.status !== 'PENDING' && request.status !== 'PARTIALLY_APPROVED' && request.status !== 'APPROVED') {
    throw new ApprovalDomainError(`Request is ${request.status} and can no longer be cancelled.`, 'APPROVAL_NOT_DECIDABLE');
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.approvalRequest.updateMany({
      where: { id: request.id, status: { in: ['PENDING', 'PARTIALLY_APPROVED', 'APPROVED'] } },
      data: { status: 'CANCELLED', completedAt: now, decidedById: actor.id, decidedAt: now },
    });
    if (claimed.count === 0) {
      throw new ApprovalDomainError('The request changed concurrently and cannot be cancelled now.', 'APPROVAL_CONFLICT');
    }
    await tx.approvalItem.updateMany({
      where: { requestId: request.id, status: { in: ['PENDING', 'APPROVED'] } },
      data: { status: 'CANCELLED' },
    });
    await recordApprovalEvent(tx, {
      requestId: request.id,
      type: 'REQUEST_CANCELLED',
      actorType: 'USER',
      actorId: actor.id,
      correlationId: input.correlationId ?? null,
      metadata: input.reason ? { reason: input.reason.slice(0, 500) } : null,
    });
  });

  const fresh = await loadFreshApprovalRequest(request.id);
  return toRequestView(actor, fresh.request, fresh.items);
}
