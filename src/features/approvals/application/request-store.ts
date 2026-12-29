import type { ApprovalItem, ApprovalRequest, Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { canonicalProposal } from '../domain/canonical';
import { ApprovalDomainError } from '../domain/errors';
import { deriveRequestStatus, isCompletedStatus, isTerminalRequestStatus } from '../domain/status';
import { sha256Hex } from '../infrastructure/hash';
import { recordApprovalEvent } from './audit';
import { expireRequestIfNeeded } from './expire';

/** Load a request by id or human reference (404 when unknown). */
export async function loadApprovalRequest(
  db: Tx | typeof prisma,
  referenceOrId: string,
): Promise<ApprovalRequest> {
  const request = await db.approvalRequest.findFirst({
    where: { OR: [{ id: referenceOrId }, { reference: referenceOrId }] },
  });
  if (!request) throw new NotFoundError('Approval request');
  return request;
}

export async function loadApprovalItems(db: Tx | typeof prisma, requestId: string): Promise<ApprovalItem[]> {
  return db.approvalItem.findMany({ where: { requestId }, orderBy: { createdAt: 'asc' } });
}

/**
 * Re-verify the proposal hash against the stored payload/snapshot/fingerprint.
 * Detects any out-of-band tampering with the immutable proposal.
 */
export function verifyProposalHash(item: ApprovalItem): void {
  const recomputed = sha256Hex(
    canonicalProposal({
      actionType: item.actionType,
      targetEntityType: item.targetEntityType,
      targetEntityId: item.targetEntityId,
      payload: item.proposedPayload,
      snapshot: item.originalSnapshot,
      expectedVersion: item.expectedVersion,
      fingerprint: item.expectedFingerprint,
    }),
  );
  if (recomputed !== item.proposalHash) {
    throw new ApprovalDomainError(
      'The stored proposal does not match its integrity hash and cannot be executed.',
      'PROPOSAL_HASH_MISMATCH',
    );
  }
}

/**
 * Recompute and persist the request status from its items (skipped for the
 * terminal EXPIRED/CANCELLED states managed by their own paths). Also stamps
 * decidedBy/decidedAt when a decision actor is supplied, and completedAt
 * when the request reaches a completed status.
 */
export async function recomputeRequestStatus(
  tx: Tx,
  request: Pick<ApprovalRequest, 'id' | 'status'>,
  decision?: { decidedById: string; at?: Date },
): Promise<ApprovalRequest> {
  if (isTerminalRequestStatus(request.status)) {
    return tx.approvalRequest.findUniqueOrThrow({ where: { id: request.id } });
  }
  const items = await tx.approvalItem.findMany({
    where: { requestId: request.id },
    select: { status: true },
  });
  const status = deriveRequestStatus(items);
  const at = decision?.at ?? new Date();
  const updated = await tx.approvalRequest.update({
    where: { id: request.id },
    data: {
      status,
      ...(decision ? { decidedById: decision.decidedById, decidedAt: at } : {}),
      ...(isCompletedStatus(status) ? { completedAt: at } : {}),
    },
  });
  return updated;
}

/**
 * Load a request, apply lazy expiration in its own transaction when due,
 * and return the fresh row plus its items.
 */
export async function loadFreshApprovalRequest(
  referenceOrId: string,
): Promise<{ request: ApprovalRequest; items: ApprovalItem[] }> {
  let request = await loadApprovalRequest(prisma, referenceOrId);
  if (await expireRequestIfNeededOnOwn(request)) {
    request = await loadApprovalRequest(prisma, request.id);
  }
  const items = await loadApprovalItems(prisma, request.id);
  return { request, items };
}

async function expireRequestIfNeededOnOwn(request: ApprovalRequest): Promise<boolean> {
  return prisma.$transaction((tx) => expireRequestIfNeeded(tx, request));
}

export function actorLabel(user: { name: string; email: string }): string {
  return `${user.name} <${user.email}>`.slice(0, 200);
}

export function jsonValue(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

export async function appendEvent(
  tx: Tx,
  input: Parameters<typeof recordApprovalEvent>[1],
): Promise<void> {
  await recordApprovalEvent(tx, input);
}
