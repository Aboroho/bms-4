import type { ApprovalRequest } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { recordApprovalEvent } from './audit';

/**
 * Expiration. There is no background worker: expiry is applied lazily on
 * every read/decision/execution path (`expireRequestIfNeeded`) plus a
 * bounded bulk sweep (`expireApprovalRequests`) that list endpoints run
 * opportunistically. Pending items become EXPIRED; already-approved items
 * keep their decision history, but the expired request can no longer be
 * applied (apply checks expiry before anything else).
 */
const EXPIRABLE_STATUSES = ['PENDING', 'PARTIALLY_APPROVED', 'APPROVED'] as const;

export async function expireRequestIfNeeded(
  tx: Tx,
  request: Pick<ApprovalRequest, 'id' | 'status' | 'expiresAt'>,
  now: Date = new Date(),
): Promise<boolean> {
  if (!(EXPIRABLE_STATUSES as readonly string[]).includes(request.status)) return false;
  if (request.expiresAt > now) return false;

  const claimed = await tx.approvalRequest.updateMany({
    where: { id: request.id, status: { in: [...EXPIRABLE_STATUSES] } },
    data: { status: 'EXPIRED', completedAt: now },
  });
  if (claimed.count === 0) return false;

  await tx.approvalItem.updateMany({
    where: { requestId: request.id, status: 'PENDING' },
    data: { status: 'EXPIRED' },
  });
  await recordApprovalEvent(tx, {
    requestId: request.id,
    type: 'REQUEST_EXPIRED',
    actorType: 'SYSTEM',
    metadata: { expiresAt: request.expiresAt.toISOString() },
  });
  return true;
}

/** Bounded sweep used by list endpoints; returns how many requests expired. */
export async function expireApprovalRequests(limit = 50): Promise<number> {
  const stale = await prisma.approvalRequest.findMany({
    where: { status: { in: [...EXPIRABLE_STATUSES] }, expiresAt: { lte: new Date() } },
    orderBy: { expiresAt: 'asc' },
    take: Math.min(Math.max(limit, 1), 500),
    select: { id: true, status: true, expiresAt: true },
  });
  let expired = 0;
  for (const request of stale) {
    const did = await prisma.$transaction((tx) => expireRequestIfNeeded(tx, request));
    if (did) expired += 1;
  }
  return expired;
}
