'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';

import { globalAction } from '@/lib/action-guard';
import { applyApprovalRequest, applyApprovedItem } from '../application/apply';
import {
  approveApprovalItem,
  approveApprovalItems,
  approveApprovalRequest,
  cancelApprovalRequest,
  rejectApprovalItem,
  rejectApprovalItems,
  rejectApprovalRequest,
} from '../application/decide';
import { approvalBulkDecisionSchema, approvalItemDecisionSchema, approvalDecisionSchema, approvalReferenceSchema } from '../schemas/approvals.schema';

const MODULE = 'Approvals';

async function correlationId(): Promise<string | null> {
  const hdrs = await headers();
  return hdrs.get('x-request-id');
}

/** Approve every pending item in the request (human UI action). */
export const approveApprovalRequestAction = globalAction(
  { permissions: ['approvals.approve'], schema: approvalReferenceSchema, module: MODULE, action: 'approve_request', entityType: 'ApprovalRequest' },
  async ({ user, input }) => {
    await approveApprovalRequest(user, { reference: input, correlationId: await correlationId() });
    revalidatePath(`/approvals/${input}`);
    return { reference: input };
  },
);

/** Approve one item (human UI action). */
export const approveApprovalItemAction = globalAction(
  { permissions: ['approvals.approve'], schema: approvalItemDecisionSchema, module: MODULE, action: 'approve_item', entityType: 'ApprovalRequest' },
  async ({ user, input }) => {
    await approveApprovalItem(user, {
      reference: input.reference,
      itemId: input.itemId,
      correlationId: await correlationId(),
    });
    revalidatePath(`/approvals/${input.reference}`);
    return { reference: input.reference, itemId: input.itemId };
  },
);

/** Reject a whole request (human UI action). */
export const rejectApprovalRequestAction = globalAction(
  { permissions: ['approvals.approve'], schema: approvalDecisionSchema, module: MODULE, action: 'reject_request', entityType: 'ApprovalRequest' },
  async ({ user, input }) => {
    await rejectApprovalRequest(user, {
      reference: input.reference,
      reason: input.reason ?? null,
      correlationId: await correlationId(),
    });
    revalidatePath(`/approvals/${input.reference}`);
    return { reference: input.reference };
  },
);

/** Reject one item (human UI action). */
export const rejectApprovalItemAction = globalAction(
  { permissions: ['approvals.approve'], schema: approvalItemDecisionSchema, module: MODULE, action: 'reject_item', entityType: 'ApprovalRequest' },
  async ({ user, input }) => {
    await rejectApprovalItem(user, {
      reference: input.reference,
      itemId: input.itemId,
      reason: input.reason ?? null,
      correlationId: await correlationId(),
    });
    revalidatePath(`/approvals/${input.reference}`);
    return { reference: input.reference, itemId: input.itemId };
  },
);

/** Cancel a request (requester or approver; human UI action). */
export const cancelApprovalRequestAction = globalAction(
  { permissions: ['approvals.view'], schema: approvalDecisionSchema, module: MODULE, action: 'cancel_request', entityType: 'ApprovalRequest' },
  async ({ user, input }) => {
    await cancelApprovalRequest(user, {
      reference: input.reference,
      reason: input.reason ?? null,
      correlationId: await correlationId(),
    });
    revalidatePath(`/approvals/${input.reference}`);
    return { reference: input.reference };
  },
);

/** Execute one approved item (human UI action). */
export const applyApprovalItemAction = globalAction(
  { permissions: ['approvals.approve'], schema: approvalItemDecisionSchema, module: MODULE, action: 'apply_item', entityType: 'ApprovalRequest' },
  async ({ user, input }) => {
    const outcome = await applyApprovedItem(user, {
      reference: input.reference,
      itemId: input.itemId,
      correlationId: await correlationId(),
    });
    revalidatePath(`/approvals/${input.reference}`);
    return outcome;
  },
);

/** Execute all approved items in the request (human UI action). */
export const applyApprovalRequestAction = globalAction(
  { permissions: ['approvals.approve'], schema: approvalReferenceSchema, module: MODULE, action: 'apply_request', entityType: 'ApprovalRequest' },
  async ({ user, input }) => {
    const result = await applyApprovalRequest(user, { reference: input, correlationId: await correlationId() });
    revalidatePath(`/approvals/${input}`);
    return result;
  },
);

/** Approve an explicit selection of pending items together (bulk UI). */
export const approveSelectedItemsAction = globalAction(
  { permissions: ['approvals.approve'], schema: approvalBulkDecisionSchema, module: MODULE, action: 'approve_selected', entityType: 'ApprovalRequest' },
  async ({ user, input }) => {
    const report = await approveApprovalItems(user, {
      reference: input.reference,
      itemIds: input.itemIds,
      correlationId: await correlationId(),
    });
    revalidatePath(`/approvals/${input.reference}`);
    return { reference: report.reference, decidedItemIds: report.decidedItemIds, skipped: report.skipped };
  },
);

/** Reject an explicit selection of pending items together (bulk UI). */
export const rejectSelectedItemsAction = globalAction(
  { permissions: ['approvals.approve'], schema: approvalBulkDecisionSchema, module: MODULE, action: 'reject_selected', entityType: 'ApprovalRequest' },
  async ({ user, input }) => {
    const report = await rejectApprovalItems(user, {
      reference: input.reference,
      itemIds: input.itemIds,
      reason: input.reason ?? null,
      correlationId: await correlationId(),
    });
    revalidatePath(`/approvals/${input.reference}`);
    return { reference: report.reference, decidedItemIds: report.decidedItemIds, skipped: report.skipped };
  },
);
