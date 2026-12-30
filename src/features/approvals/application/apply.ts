import { randomUUID } from 'node:crypto';
import type { ApprovalItem, Prisma } from '@prisma/client';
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
import type { ApprovalItemForExecution, ImportedAssetRecord } from '../domain/handler';
import { EXECUTION_LEASE_MS, MAX_EXECUTION_ATTEMPTS } from '../infrastructure/config';
import { getApprovalHandler, requireApprovalHandler } from '../infrastructure/handler-registry';
import { recordApprovalEvent } from './audit';
import {
  loadApprovalRequest,
  loadFreshApprovalRequest,
  recomputeRequestStatus,
  verifyProposalHash,
} from './request-store';

/**
 * Execution of approved items — one-time, replay-safe, permission-rechecked,
 * and crash-recoverable.
 *
 * Flow per item: load fresh (with lazy expiry) → recheck approvals.approve,
 * the handler's own permissions, and four-eyes against the requester →
 * verify the proposal hash → atomically claim APPROVED → APPLYING with a
 * random attempt token, a lease expiry, and an incremented attempt counter
 * → run the handler outside any approval transaction → finalize
 * APPLIED / FAILED / CONFLICTED.
 *
 * Fencing: only the worker holding the current attempt token may finalize
 * (conditional update on id + APPLYING + token). If the process crashes
 * after the claim, the lease expires and the item becomes reclaimable:
 * recovery re-verifies the proposal hash and asks the handler whether the
 * target is still exactly as proposed. When it provably is (and attempts
 * remain and the request is unexpired), the item returns to APPROVED for a
 * fresh attempt; handlers record external side effects (media imports) on
 * the item during execution so a retry never duplicates them. When the
 * state cannot be proven untouched — target moved, budget exhausted,
 * request expired, no recovery probe — the item lands in FAILED with code
 * EXECUTION_UNCERTAIN for administrator intervention instead of guessing.
 * A stale worker that wakes up later finds its token superseded and its
 * finalize is a no-op: it can never overwrite a newer attempt's outcome.
 * A retry of an APPLIED item returns the stored outcome without re-running
 * the business command.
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

function readImportedAssets(metadata: unknown): Record<string, ImportedAssetRecord> {
  const record = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>)
    : {};
  const imported = record.importedAssets;
  if (!imported || typeof imported !== 'object' || Array.isArray(imported)) return {};
  const out: Record<string, ImportedAssetRecord> = {};
  for (const [sourceUrl, value] of Object.entries(imported as Record<string, unknown>)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const entry = value as Record<string, unknown>;
      if (typeof entry.assetId === 'string' && typeof entry.url === 'string') {
        out[sourceUrl] = { assetId: entry.assetId, url: entry.url };
      }
    }
  }
  return out;
}

/**
 * Persist one completed external-media import on the item, fenced by the
 * execution token. Called by handlers immediately after each import and
 * BEFORE the catalogue command runs, so a crash between import and product
 * update can be retried without duplicating the library asset. Throws
 * ApprovalConflictError when the lease/token was superseded (stale worker).
 */
async function persistImportedAsset(
  itemId: string,
  executionToken: string,
  sourceUrl: string,
  asset: ImportedAssetRecord,
): Promise<void> {
  const row = await prisma.approvalItem.findUnique({ where: { id: itemId }, select: { metadata: true } });
  const metadata =
    row?.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
      ? (row.metadata as Record<string, unknown>)
      : {};
  const updated = await prisma.approvalItem.updateMany({
    where: { id: itemId, status: 'APPLYING', executionAttemptToken: executionToken },
    data: {
      metadata: {
        ...metadata,
        importedAssets: { ...readImportedAssets(metadata), [sourceUrl]: asset },
      } as unknown as Prisma.InputJsonValue,
    },
  });
  if (updated.count === 0) {
    throw new ApprovalConflictError('This execution attempt was superseded by a newer attempt; aborting before any further changes.');
  }
}

const FINALIZE_EVENT_TYPES = {
  APPLIED: 'APPLICATION_SUCCEEDED',
  FAILED: 'APPLICATION_FAILED',
  CONFLICTED: 'VERSION_CONFLICT',
} as const;

/**
 * Finalize one claimed attempt. The conditional update is the fence: when
 * the token no longer matches (a newer attempt claimed and finished the
 * item), this is a no-op that returns the current stored outcome and
 * records NO event — audit history only ever reflects real transitions.
 */
export async function completeItemExecution(args: {
  itemId: string;
  executionToken: string;
  status: 'APPLIED' | 'FAILED' | 'CONFLICTED';
  executionResult?: unknown;
  failureCode?: string;
  failureReason?: string;
  actor: SessionUser;
  correlationId?: string | null;
}): Promise<ApplyItemOutcome> {
  const itemBefore = await prisma.approvalItem.findUniqueOrThrow({ where: { id: args.itemId } });
  const request = await loadApprovalRequest(prisma, itemBefore.requestId);
  const at = new Date();

  const finalized = await prisma.$transaction(async (tx) => {
    const updated = await tx.approvalItem.updateMany({
      where: { id: args.itemId, status: 'APPLYING', executionAttemptToken: args.executionToken },
      data: {
        status: args.status,
        appliedAt: at,
        executionAttemptToken: null,
        executionLeaseExpiresAt: null,
        ...(args.executionResult !== undefined ? { executionResult: args.executionResult as never } : {}),
        ...(args.failureCode ? { failureCode: args.failureCode } : {}),
        ...(args.failureReason ? { failureReason: args.failureReason.slice(0, 500) } : {}),
      },
    });
    if (updated.count === 0) return false;
    await recordApprovalEvent(tx, {
      requestId: request.id,
      itemId: args.itemId,
      type: FINALIZE_EVENT_TYPES[args.status],
      actorType: 'USER',
      actorId: args.actor.id,
      correlationId: args.correlationId ?? null,
      metadata: {
        ...(args.failureCode ? { failureCode: args.failureCode } : {}),
        ...(args.failureReason ? { failureReason: args.failureReason.slice(0, 500) } : {}),
      },
    });
    await recomputeRequestStatus(tx, request);
    return true;
  });

  const fresh = await prisma.approvalItem.findUnique({ where: { id: args.itemId } });
  if (!finalized) {
    console.error('approval execution finalize ignored for superseded attempt', {
      reference: request.reference,
      itemId: args.itemId,
      attemptedStatus: args.status,
      currentStatus: fresh?.status ?? 'missing',
    });
  }
  return outcomeOf(fresh ?? itemBefore);
}

type RecoveryOutcome = 'RECLAIMED' | 'UNCERTAIN' | 'SKIPPED';

function executionItemOf(item: ApprovalItem, reference: string): ApprovalItemForExecution {
  return {
    reference,
    targetEntityId: item.targetEntityId,
    payload: item.proposedPayload as Record<string, unknown>,
    snapshot: item.originalSnapshot as Record<string, unknown> | null,
    expectedVersion: item.expectedVersion,
    fingerprint: item.expectedFingerprint,
  };
}

/**
 * Recover one APPLYING item whose lease has expired, if recovery is safe.
 * Returns RECLAIMED (back to APPROVED), UNCERTAIN (FAILED +
 * EXECUTION_UNCERTAIN for administrator intervention), or SKIPPED (lease
 * still valid / already recovered by someone else).
 */
async function recoverStaleItem(
  item: ApprovalItem,
  actor: SessionUser,
  correlationId?: string | null,
): Promise<RecoveryOutcome> {
  const now = new Date();
  if (
    item.status !== 'APPLYING' ||
    !item.executionLeaseExpiresAt ||
    item.executionLeaseExpiresAt > now ||
    !item.executionAttemptToken
  ) {
    return 'SKIPPED';
  }

  const { request } = await loadFreshApprovalRequest(item.requestId);
  const handler = getApprovalHandler(item.actionType);

  let reclaimable = false;
  let uncertainReason: string;
  if (!handler?.assertStillCurrent) {
    uncertainReason = 'This action type has no automatic recovery probe; the interrupted execution state is uncertain.';
  } else if (item.executionAttempts >= MAX_EXECUTION_ATTEMPTS) {
    uncertainReason = `Execution attempt budget (${MAX_EXECUTION_ATTEMPTS}) exhausted after repeated interruptions.`;
  } else if (request.expiresAt <= now) {
    uncertainReason = 'The approval request expired while execution was interrupted.';
  } else {
    try {
      verifyProposalHash(item);
    } catch {
      uncertainReason = 'The stored proposal failed its integrity check during recovery.';
      return markUncertain(item, actor, correlationId, uncertainReason);
    }
    try {
      await handler.assertStillCurrent(actor, executionItemOf(item, request.reference));
      reclaimable = true;
      uncertainReason = '';
    } catch (error) {
      uncertainReason =
        error instanceof ApprovalConflictError
          ? 'The target changed during the interrupted execution, so completion cannot be proven safe to retry.'
          : 'The interrupted execution could not be verified as untouched.';
    }
  }

  if (!reclaimable) {
    return markUncertain(item, actor, correlationId, uncertainReason);
  }

  const outcome = await prisma.$transaction(async (tx) => {
    const restored = await tx.approvalItem.updateMany({
      where: {
        id: item.id,
        status: 'APPLYING',
        executionAttemptToken: item.executionAttemptToken,
        executionLeaseExpiresAt: { lt: now },
      },
      data: {
        status: 'APPROVED',
        executionAttemptToken: null,
        executionLeaseExpiresAt: null,
        executionStartedAt: null,
        appliedById: null,
      },
    });
    if (restored.count === 0) return 'SKIPPED' as const;
    await recordApprovalEvent(tx, {
      requestId: request.id,
      itemId: item.id,
      type: 'EXECUTION_RECLAIMED',
      actorType: 'USER',
      actorId: actor.id,
      correlationId: correlationId ?? null,
      metadata: { attempts: item.executionAttempts },
    });
    await recomputeRequestStatus(tx, request);
    return 'RECLAIMED' as const;
  });
  return outcome;
}

async function markUncertain(
  item: ApprovalItem,
  actor: SessionUser,
  correlationId: string | null | undefined,
  reason: string,
): Promise<RecoveryOutcome> {
  const now = new Date();
  const outcome = await prisma.$transaction(async (tx) => {
    const failed = await tx.approvalItem.updateMany({
      where: {
        id: item.id,
        status: 'APPLYING',
        executionAttemptToken: item.executionAttemptToken,
        executionLeaseExpiresAt: { lt: now },
      },
      data: {
        status: 'FAILED',
        failureCode: 'EXECUTION_UNCERTAIN',
        failureReason: `${reason} Verify the target record before proposing a fresh change.`.slice(0, 500),
        appliedAt: now,
        executionAttemptToken: null,
        executionLeaseExpiresAt: null,
      },
    });
    if (failed.count === 0) return 'SKIPPED' as const;
    const request = await loadApprovalRequest(tx, item.requestId);
    await recordApprovalEvent(tx, {
      requestId: request.id,
      itemId: item.id,
      type: 'EXECUTION_UNCERTAIN',
      actorType: 'USER',
      actorId: actor.id,
      correlationId: correlationId ?? null,
      metadata: { attempts: item.executionAttempts, reason: reason.slice(0, 500) },
    });
    await recomputeRequestStatus(tx, request);
    return 'UNCERTAIN' as const;
  });
  return outcome;
}

export type RecoverStaleExecutionsReport = {
  scanned: number;
  reclaimedItemIds: string[];
  uncertainItemIds: string[];
};

/**
 * Administrator-triggered recovery sweep for items stuck in APPLYING with
 * an expired lease. Requires approvals.approve. Safe items return to
 * APPROVED for re-application; uncertain ones are failed loudly for
 * administrator verification — never blindly reset or blindly rerun.
 */
export async function recoverStaleExecutions(
  actor: SessionUser,
  input: { correlationId?: string | null; limit?: number } = {},
): Promise<RecoverStaleExecutionsReport> {
  if (!canGlobal(actor, 'approvals.approve')) {
    throw new ForbiddenError('Recovering stuck executions requires approvals.approve.');
  }
  const limit = Math.min(Math.max(1, input.limit ?? 100), 500);
  const stale = await prisma.approvalItem.findMany({
    where: { status: 'APPLYING', executionLeaseExpiresAt: { lt: new Date() } },
    orderBy: { executionLeaseExpiresAt: 'asc' },
    take: limit,
  });

  const reclaimedItemIds: string[] = [];
  const uncertainItemIds: string[] = [];
  for (const item of stale) {
    const outcome = await recoverStaleItem(item, actor, input.correlationId ?? null);
    if (outcome === 'RECLAIMED') reclaimedItemIds.push(item.id);
    else if (outcome === 'UNCERTAIN') uncertainItemIds.push(item.id);
  }
  return { scanned: stale.length, reclaimedItemIds, uncertainItemIds };
}

export async function applyApprovedItem(
  actor: SessionUser,
  input: { reference: string; itemId: string; correlationId?: string | null },
): Promise<ApplyItemOutcome> {
  const loaded = await loadFreshApprovalRequest(input.reference);
  const request = loaded.request;
  let item = loaded.items.find((i) => i.id === input.itemId);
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
    // A previous attempt crashed after claiming: recover it first when the
    // lease has expired and safety can be proven; otherwise it is genuinely
    // in flight under a live lease.
    const recovered = await recoverStaleItem(item, actor, input.correlationId);
    if (recovered === 'RECLAIMED') {
      const fresh = await loadFreshApprovalRequest(request.id);
      item = fresh.items.find((i) => i.id === input.itemId) ?? item;
    } else if (recovered === 'UNCERTAIN') {
      const fresh = await loadFreshApprovalRequest(request.id);
      const done = fresh.items.find((i) => i.id === input.itemId);
      if (done) return outcomeOf(done);
      throw new ApprovalAlreadyUsedError('This item is already being applied by another request.');
    } else {
      throw new ApprovalAlreadyUsedError('This item is already being applied by another request.');
    }
  }
  if (item.status !== 'APPROVED') {
    throw new ApprovalDomainError(`Item is ${item.status}; only APPROVED items can be applied.`, 'APPROVAL_NOT_APPROVED');
  }
  verifyProposalHash(item);

  // Atomic claim with fencing token + lease: exactly one concurrent caller
  // transitions the item, and only that caller can finalize it.
  const executionToken = randomUUID();
  const claimedAt = new Date();
  const claimed = await prisma.$transaction(async (tx) => {
    const claim = await tx.approvalItem.updateMany({
      where: { id: item.id, status: 'APPROVED' },
      data: {
        status: 'APPLYING',
        appliedById: actor.id,
        executionAttemptToken: executionToken,
        executionStartedAt: claimedAt,
        executionLeaseExpiresAt: new Date(claimedAt.getTime() + EXECUTION_LEASE_MS),
        executionAttempts: { increment: 1 },
      },
    });
    if (claim.count === 0) return false;
    await recordApprovalEvent(tx, {
      requestId: request.id,
      itemId: item.id,
      type: 'APPLICATION_STARTED',
      actorType: 'USER',
      actorId: actor.id,
      correlationId: input.correlationId ?? null,
      metadata: { attempt: item.executionAttempts + 1 },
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

  const finalize = (
    status: 'APPLIED' | 'FAILED' | 'CONFLICTED',
    data: { executionResult?: unknown; failureCode?: string; failureReason?: string },
  ): Promise<ApplyItemOutcome> =>
    completeItemExecution({
      itemId: item.id,
      executionToken,
      status,
      executionResult: data.executionResult,
      failureCode: data.failureCode,
      failureReason: data.failureReason,
      actor,
      correlationId: input.correlationId ?? null,
    });

  try {
    const result = await handler.execute(actor, {
      reference: request.reference,
      targetEntityId: item.targetEntityId,
      payload: item.proposedPayload as Record<string, unknown>,
      snapshot: item.originalSnapshot as Record<string, unknown> | null,
      expectedVersion: item.expectedVersion,
      fingerprint: item.expectedFingerprint,
      itemId: item.id,
      executionToken,
      importedAssets: readImportedAssets(item.metadata),
      recordImportedAsset: (sourceUrl, asset) => persistImportedAsset(item.id, executionToken, sourceUrl, asset),
    });
    return finalize('APPLIED', { executionResult: result ?? { ok: true } });
  } catch (error) {
    console.error('approval apply failed', {
      reference: request.reference,
      itemId: item.id,
      actionType: item.actionType,
      error: error instanceof Error ? error.message : 'unknown error',
    });
    if (error instanceof ApprovalConflictError) {
      return finalize('CONFLICTED', { failureCode: error.code, failureReason: error.message });
    }
    const failureReason =
      error instanceof ApprovalDomainError ? error.message : 'Execution failed. The business command reported an error.';
    const failureCode = error instanceof ApprovalDomainError ? error.code : 'APPLICATION_FAILED';
    return finalize('FAILED', { failureCode, failureReason });
  }
}

/**
 * Apply every APPROVED item in order (plus any APPLYING item whose lease
 * expired, which is recovered first). Per-item failures are recorded on
 * the items (never silently reported as success) and do not stop the
 * batch; authorization failures throw before anything runs.
 */
export async function applyApprovalRequest(
  actor: SessionUser,
  input: { reference: string; correlationId?: string | null },
): Promise<ApplyRequestOutcome> {
  const { request, items } = await loadFreshApprovalRequest(input.reference);
  const handler = requireApprovalHandler(request.actionType);
  await assertCanApply(actor, request.requestedById, handler.requiredPermissions, request.id, input.correlationId);

  const now = new Date();
  const outcomes: ApplyItemOutcome[] = [];
  for (const item of items) {
    const expiredLease =
      item.status === 'APPLYING' && item.executionLeaseExpiresAt !== null && item.executionLeaseExpiresAt <= now;
    if (item.status !== 'APPROVED' && !expiredLease) continue;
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
