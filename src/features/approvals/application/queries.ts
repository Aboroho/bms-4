import type { ApprovalEvent, ApprovalItem, ApprovalRequest } from '@prisma/client';
import { prisma } from '@/lib/db';
import { canGlobal } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { ForbiddenError } from '@/lib/errors';

import { expireApprovalRequests } from './expire';
import { loadApprovalItems, loadFreshApprovalRequest } from './request-store';

/**
 * Read models for approvals. Visibility rule: holders of `approvals.view`
 * see everything; the requesting actor can always read their own request
 * (the agent service account reports status on proposals it created).
 */

export type ApprovalItemView = {
  id: string;
  targetEntityType: string;
  targetEntityId: string;
  actionType: string;
  title: string | null;
  status: ApprovalItem['status'];
  proposedPayload: unknown;
  preview: unknown;
  expectedVersion: number | null;
  decidedById: string | null;
  decidedAt: string | null;
  appliedById: string | null;
  appliedAt: string | null;
  failureCode: string | null;
  failureReason: string | null;
  executionResult: unknown;
  executionAttempts: number;
  executionStartedAt: string | null;
  executionLeaseExpiresAt: string | null;
  createdAt: string;
};

export type ApprovalRequestView = {
  id: string;
  reference: string;
  feature: string;
  actionType: string;
  source: string;
  status: ApprovalRequest['status'];
  requestedById: string;
  requestedByLabel: string | null;
  expiresAt: string;
  decidedById: string | null;
  decidedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  itemCounts: { total: number; pending: number; approved: number; applied: number; failed: number };
  items: ApprovalItemView[];
  /** Actions the CURRENT reader may still take (advisory; enforced server-side). */
  availableActions: ('APPROVE' | 'REJECT' | 'EXECUTE' | 'CANCEL')[];
};

export type ApprovalEventView = {
  id: string;
  type: ApprovalEvent['type'];
  itemId: string | null;
  actorType: string;
  actorId: string | null;
  correlationId: string | null;
  metadata: unknown;
  createdAt: string;
};

function toItemView(item: ApprovalItem): ApprovalItemView {
  return {
    id: item.id,
    targetEntityType: item.targetEntityType,
    targetEntityId: item.targetEntityId,
    actionType: item.actionType,
    title: item.title,
    status: item.status,
    proposedPayload: item.proposedPayload,
    preview: item.preview,
    expectedVersion: item.expectedVersion,
    decidedById: item.decidedById,
    decidedAt: item.decidedAt?.toISOString() ?? null,
    appliedById: item.appliedById,
    appliedAt: item.appliedAt?.toISOString() ?? null,
    failureCode: item.failureCode,
    failureReason: item.failureReason,
    executionResult: item.executionResult,
    executionAttempts: item.executionAttempts,
    executionStartedAt: item.executionStartedAt?.toISOString() ?? null,
    executionLeaseExpiresAt: item.executionLeaseExpiresAt?.toISOString() ?? null,
    createdAt: item.createdAt.toISOString(),
  };
}

export function toRequestView(
  viewer: SessionUser,
  request: ApprovalRequest,
  items: ApprovalItem[],
): ApprovalRequestView {
  const canDecide =
    canGlobal(viewer, 'approvals.approve') && viewer.id !== request.requestedById;
  const open = request.status === 'PENDING' || request.status === 'PARTIALLY_APPROVED' || request.status === 'APPROVED';
  const hasPending = items.some((i) => i.status === 'PENDING');
  const hasApproved = items.some((i) => i.status === 'APPROVED');
  const availableActions: ApprovalRequestView['availableActions'] = [];
  if (open && canDecide && hasPending) availableActions.push('APPROVE', 'REJECT');
  if (open && canDecide && hasApproved) availableActions.push('EXECUTE');
  if (open && (canDecide || viewer.id === request.requestedById)) availableActions.push('CANCEL');

  return {
    id: request.id,
    reference: request.reference,
    feature: request.feature,
    actionType: request.actionType,
    source: request.source,
    status: request.status,
    requestedById: request.requestedById,
    requestedByLabel: request.requestedByLabel,
    expiresAt: request.expiresAt.toISOString(),
    decidedById: request.decidedById,
    decidedAt: request.decidedAt?.toISOString() ?? null,
    completedAt: request.completedAt?.toISOString() ?? null,
    createdAt: request.createdAt.toISOString(),
    updatedAt: request.updatedAt.toISOString(),
    itemCounts: {
      total: items.length,
      pending: items.filter((i) => i.status === 'PENDING').length,
      approved: items.filter((i) => i.status === 'APPROVED').length,
      applied: items.filter((i) => i.status === 'APPLIED').length,
      failed: items.filter((i) => i.status === 'FAILED' || i.status === 'CONFLICTED').length,
    },
    items: items.map(toItemView),
    availableActions,
  };
}

function assertCanView(viewer: SessionUser, request: ApprovalRequest): void {
  if (viewer.id === request.requestedById) return;
  if (!canGlobal(viewer, 'approvals.view')) {
    throw new ForbiddenError('You do not have permission to view approval requests.');
  }
}

export async function getApprovalRequest(
  viewer: SessionUser,
  referenceOrId: string,
): Promise<ApprovalRequestView> {
  const { request, items } = await loadFreshApprovalRequest(referenceOrId);
  assertCanView(viewer, request);
  return toRequestView(viewer, request, items);
}

export async function listPendingApprovals(
  viewer: SessionUser,
  input: {
    status?: ApprovalRequest['status'] | null;
    feature?: string | null;
    actionType?: string | null;
    page?: number;
    pageSize?: number;
  } = {},
): Promise<{ rows: ApprovalRequestView[]; total: number; page: number; pageSize: number }> {
  if (!canGlobal(viewer, 'approvals.view')) {
    throw new ForbiddenError('You do not have permission to view approval requests.');
  }
  // Opportunistic lazy expiration so the queue never shows dead requests.
  await expireApprovalRequests(20);

  const page = Math.max(1, input.page ?? 1);
  const pageSize = Math.min(Math.max(1, input.pageSize ?? 20), 100);
  const where = {
    ...(input.status
      ? { status: input.status }
      : { status: { in: ['PENDING', 'PARTIALLY_APPROVED', 'APPROVED'] as ApprovalRequest['status'][] } }),
    ...(input.feature ? { feature: input.feature } : {}),
    ...(input.actionType ? { actionType: input.actionType } : {}),
  };
  const [requests, total] = await Promise.all([
    prisma.approvalRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    prisma.approvalRequest.count({ where }),
  ]);
  const rows: ApprovalRequestView[] = [];
  for (const request of requests) {
    const items = await loadApprovalItems(prisma, request.id);
    rows.push(toRequestView(viewer, request, items));
  }
  return { rows, total, page, pageSize };
}

export async function getApprovalHistory(
  viewer: SessionUser,
  referenceOrId: string,
): Promise<{ reference: string; events: ApprovalEventView[] }> {
  const { request } = await loadFreshApprovalRequest(referenceOrId);
  assertCanView(viewer, request);
  const events = await prisma.approvalEvent.findMany({
    where: { requestId: request.id },
    orderBy: { createdAt: 'asc' },
    take: 500,
  });
  return {
    reference: request.reference,
    events: events.map((event) => ({
      id: event.id,
      type: event.type,
      itemId: event.itemId,
      actorType: event.actorType,
      actorId: event.actorId,
      correlationId: event.correlationId,
      metadata: event.metadata,
      createdAt: event.createdAt.toISOString(),
    })),
  };
}
