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
    const rejectedItemIds: string[] = [];
    for (const item of targets) {
      // Conditional update + row-count check, exactly like decideItems: an
      // ITEM_REJECTED event is recorded ONLY for rows this transaction
      // actually transitioned. If another operation decided the item first,
      // the whole batch aborts (and rolls back) instead of writing audit
      // events for transitions that never happened.
      const claimed = await tx.approvalItem.updateMany({
        where: { id: item.id, status: { in: ['PENDING', 'APPROVED'] } },
        data: {
          status: 'REJECTED',
          decidedById: actor.id,
          decidedAt: now,
          ...(input.reason ? { metadata: { rejectionReason: input.reason.slice(0, 500) } } : {}),
        },
      });
      if (claimed.count === 0) {
        throw new ApprovalDomainError(`Item ${item.id} changed concurrently. Reload and retry.`, 'APPROVAL_CONFLICT');
      }
      rejectedItemIds.push(item.id);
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
      metadata: { itemIds: rejectedItemIds },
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

export type CrossRequestSelection = {
  reference: string;
  itemIds: string[];
};

export type CrossRequestDecisionReport = {
  verdict: 'APPROVED' | 'REJECTED';
  decided: Array<{ reference: string; itemId: string }>;
  skipped: Array<{ reference: string; itemId: string; reason: string }>;
};

/**
 * Cross-request bulk decision for the approval queue: an explicit list of
 * (reference, itemIds) selections decided under exactly the same rules as
 * the single-request paths — approvals.approve permission, four-eyes per
 * request, expiry, hash re-verification, conditional updates, per-item
 * audit events, and request-status recomputation. Eligibility is
 * revalidated inside decideItems at decision time; this layer only groups
 * selections and translates per-request outcomes into an accurate
 * decided/skipped report. A failure on one request never aborts the
 * others, and no unselected item is ever touched.
 */
export async function decideSelectionsAcrossRequests(
  actor: SessionUser,
  input: {
    selections: CrossRequestSelection[];
    verdict: 'APPROVED' | 'REJECTED';
    reason?: string | null;
    correlationId?: string | null;
  },
): Promise<CrossRequestDecisionReport> {
  if (!Array.isArray(input.selections) || input.selections.length === 0) {
    throw new ValidationError('Select at least one request with items to decide.');
  }
  if (input.selections.length > 20) {
    throw new ValidationError('A cross-request decision may cover at most 20 requests.');
  }

  const decided: CrossRequestDecisionReport['decided'] = [];
  const skipped: CrossRequestDecisionReport['skipped'] = [];

  for (const selection of input.selections) {
    const reference = selection.reference.trim();
    const requestedIds = [...new Set((selection.itemIds ?? []).map((id) => id.trim()).filter(Boolean))];
    if (requestedIds.length === 0) continue;
    if (requestedIds.length > 50) {
      for (const itemId of requestedIds) skipped.push({ reference, itemId, reason: 'Selection exceeds the 50-item per-request bound.' });
      continue;
    }

    let loaded: Awaited<ReturnType<typeof loadFreshApprovalRequest>>;
    try {
      loaded = await loadFreshApprovalRequest(reference);
    } catch {
      for (const itemId of requestedIds) skipped.push({ reference, itemId, reason: 'Request not found.' });
      continue;
    }
    const { request, items } = loaded;

    // Request-level guards, reported per item instead of thrown.
    let requestBlocker: string | null = null;
    if (!canGlobal(actor, 'approvals.approve')) {
      requestBlocker = 'Actor lacks the approvals.approve permission.';
    } else if (actor.id === request.requestedById) {
      requestBlocker = 'Four-eyes: the requesting actor cannot decide their own proposal.';
    } else if (request.status === 'EXPIRED' || request.expiresAt <= new Date()) {
      requestBlocker = 'Request has expired.';
    } else if (!isOpenRequestStatus(request.status)) {
      requestBlocker = `Request is ${request.status} and can no longer be decided.`;
    }
    if (requestBlocker) {
      for (const itemId of requestedIds) skipped.push({ reference: request.reference, itemId, reason: requestBlocker });
      continue;
    }

    const byId = new Map(items.map((item) => [item.id, item]));
    const eligible: string[] = [];
    for (const itemId of requestedIds) {
      const item = byId.get(itemId);
      if (!item) {
        skipped.push({ reference: request.reference, itemId, reason: 'Not part of this request.' });
      } else if (item.status !== 'PENDING') {
        skipped.push({ reference: request.reference, itemId, reason: `Item is ${item.status}, no longer pending.` });
      } else {
        try {
          verifyProposalHash(item);
          eligible.push(itemId);
        } catch {
          skipped.push({ reference: request.reference, itemId, reason: 'Proposal integrity check failed.' });
        }
      }
    }
    if (eligible.length === 0) continue;

    try {
      await decideItems(actor, {
        reference: request.reference,
        correlationId: input.correlationId ?? null,
        itemIds: eligible,
        verdict: input.verdict,
        reason: input.reason ?? null,
        batch: eligible.length > 1,
      });
      for (const itemId of eligible) decided.push({ reference: request.reference, itemId });
    } catch (error) {
      const reason =
        error instanceof ApprovalDomainError && error.code === 'APPROVAL_CONFLICT'
          ? 'Item changed concurrently; reload and retry.'
          : error instanceof ForbiddenError
            ? error.message
            : 'Decision failed; no items from this request were decided.';
      for (const itemId of eligible) skipped.push({ reference: request.reference, itemId, reason });
    }
  }

  return { verdict: input.verdict, decided, skipped };
}
