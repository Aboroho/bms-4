'use server';

import { revalidatePath } from 'next/cache';
import { getOrderVersion } from '@/features/orders/server';

import { DomainError, ValidationError } from '@/lib/errors';

import {
  cancelOrderSchema,
  changeOrderStatusSchema,
  createOrderLabelSchema,
  createOrderSchema,
  markOrderDispatchedSchema,
  recordCollectedSchema,
  recordLineStatusChangesSchema,
  resolveDeliveryAttentionSchema,
  removeOrderLabelSchema,
  removeStoreTransferRequestedLabelSchema,
  transitionOrderLineAllocationSchema,
  updateOrderLinesSchema,
  updateOrderNoteSchema,
  updateOrderSchema,
} from '@/features/orders/schemas/orders.schema';
import { addManualOrderLabel, removeManualOrderLabel, removeStoreTransferRequestedLabel } from '@/features/orders/application/commands/order-labels';
import { assertOrderEditable, updateOrder, updateOrderLines } from '@/features/orders/application/commands/update-order';
import { updateOrderNote } from '@/features/orders/application/commands/update-order-note';
import { changeOrderStatus } from '@/features/orders/application/commands/change-order-status';
import { changeOrderCode } from '@/features/orders/application/commands/change-order-code';
import { createOrder } from '@/features/orders/application/commands/create-order';
import { markOrderDispatched } from '@/features/orders/application/commands/dispatch-order';
import { deleteCancelledOrder } from '@/features/orders/application/commands/cancel-order';
import { recordCollectedAmount } from '@/features/orders/application/commands/order-payments';
import { resolveDeliveryAttention } from '@/features/orders/application/commands/order-delivery-outcomes';
import { stockShortagesFor } from '@/features/orders/application/queries/order-detail';
import { checkPhoneDeliveryHistory } from '@/features/orders/application/queries/phone-delivery-history';
import { bulkBookAllConfirmed, bulkBookCourier, bulkChangeStatus, bulkMarkAllConfirmed, bulkMarkAllDispatched, createStatusWideOperation, getStatusWideOperation, overridePreview, previewBulkStatus, processStatusWideOperationChunk, retryFailedStatusWideOperation, statusWideCandidates } from '@/features/orders/application/commands/order-bulk';
import { recordReturnAwareLineChanges } from '@/features/returns/server';
import { isWorkflowOnlyLineStatus, permissionForLineTransition, permissionForTransition } from '@/features/orders/domain/status';
import { prisma } from '@/lib/db';
import type { PermissionKey } from '@/lib/permissions';

/** The store that owns an order, resolved from the submitted order id. */
async function orderStoreFromId(orderId: unknown): Promise<string | null> {
  if (typeof orderId !== 'string' || orderId.length === 0) return null;
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { storeId: true } });
  return order?.storeId ?? null;
}
import { reasonField } from '@/lib/validation/primitives';
import { z } from 'zod';
import { userFacingError } from '@/lib/user-facing-error';
import { resourceStoreAction, storeAction } from '@/lib/action-guard';
import { can, requirePermission } from '@/lib/auth/authorize';
import { requireStoreAccess } from '@/lib/auth/session';

/**
 * The granular line-outcome permission a requested target status needs. Used by
 * the action guard so the exact permission is enforced against the order's own
 * store before the command ever runs.
 */
function lineTargetPermission(targetStatus: string | null | undefined): PermissionKey {
  if (!targetStatus) return 'orders.view';
  try {
    return permissionForLineTransition(targetStatus as never);
  } catch {
    // Workflow-only targets are refused in the handler; the guard still demands
    // order visibility so an unauthorised caller is denied before that happens.
    return 'orders.view';
  }
}

export const createOrderAction = storeAction({ permissions: ['orders.create'], schema: createOrderSchema, module: 'orders', action: 'CREATE', entityType: 'Order' },
  async ({ input, user }) => {
    await requireStoreAccess(input.storeId, user);
    const result = await createOrder(user, input);
    revalidatePath('/orders');
    revalidatePath('/overview');
    revalidatePath('/inventory');
    return result;
  },
);

/**
 * Full order edit.
 *
 * Authorization is resolved against the store that OWNS the order, never the
 * store selected in the header: `storeAction` without a target store checked
 * `orders.edit` in the active store, so a user holding it there could be let
 * through for an order belonging somewhere else, and a user holding it only
 * where the order lives was wrongly refused. The store is read from the order
 * id on the server; a client-supplied store id is never trusted.
 */
export const updateOrderAction = resourceStoreAction(
  {
    permissions: ['orders.edit'],
    schema: updateOrderSchema,
    module: 'orders',
    action: 'UPDATE',
    entityType: 'Order',
    resourceStoreFromInput: (input: { orderId?: unknown }) => orderStoreFromId(input?.orderId),
  },
  async ({ input, user }) => {
    // Spec 7.7: editing is its own permission, granted separately from taking
    // orders. Staff may correct an order up to "ready to dispatch"; anything
    // later (dispatched, delivered, returns) additionally needs
    // orders.edit_after_dispatch — also checked in the order's own store, inside
    // the command, so the elevated permission is never super-admin-only. A
    // cancelled order is the exception: it is never editable, by anyone.
    await assertOrderEditable(user, input.orderId);
    await updateOrder(user, input);
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/inventory');
    return { id: input.orderId };
  },
);

/**
 * Focused line-item edit.
 *
 * The line editor used to submit the whole order payload, which requires a
 * delivery address and district — fields a counter sale legitimately leaves
 * empty, so editing the lines of an in-store order failed on something that was
 * not even on screen. This takes only what the line editor shows, authorises it
 * against the order's own store, and leaves every other column untouched.
 */
export const updateOrderLinesAction = resourceStoreAction(
  {
    permissions: ['orders.edit'],
    schema: updateOrderLinesSchema,
    module: 'orders',
    action: 'UPDATE_LINES',
    entityType: 'Order',
    resourceStoreFromInput: (input: { orderId?: unknown }) => orderStoreFromId(input?.orderId),
  },
  async ({ input, user }) => {
    await assertOrderEditable(user, input.orderId);
    await updateOrderLines(user, input);
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/inventory');
    return { id: input.orderId };
  },
);

/**
 * Dedicated note update: writes exactly one of the two existing note fields
 * (`internalNote` or `courierNote`) through its own command — never the whole
 * order payload. Authorization reuses the store-scoped order-edit rules and
 * the existing after-dispatch restriction; the optimistic version and the
 * activity audit are enforced inside the command.
 */
export const updateOrderNoteAction = resourceStoreAction(
  {
    permissions: ['orders.edit'],
    schema: updateOrderNoteSchema,
    module: 'orders',
    action: 'NOTE_UPDATE',
    entityType: 'Order',
    resourceStoreFromInput: (input: { orderId?: unknown }) => orderStoreFromId(input?.orderId),
  },
  async ({ input, user }) => {
    await assertOrderEditable(user, input.orderId);
    const result = await updateOrderNote(user, input);
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/orders');
    return result;
  },
);

export const addOrderLabelAction = storeAction({ permissions: ['orders.labels.manage'], schema: createOrderLabelSchema, module: 'orders', action: 'LABEL_ADD', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await addManualOrderLabel(user, input);
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    return result;
  },
);

export const removeOrderLabelAction = storeAction({ permissions: ['orders.labels.manage'], schema: removeOrderLabelSchema, module: 'orders', action: 'LABEL_REMOVE', entityType: 'Order' },
  async ({ input, user }) => {
    await removeManualOrderLabel(user, input);
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    return { id: input.labelId };
  },
);

/**
 * Removes exactly one system label — "Store transfer requested" — and nothing
 * else. Manual labels keep using `removeOrderLabelAction`, which still refuses
 * every system label, so this command cannot be pointed at another annotation.
 */
export const removeStoreTransferRequestedLabelAction = storeAction({
    permissions: ['orders.labels.manage'],
    schema: removeStoreTransferRequestedLabelSchema,
    module: 'orders',
    action: 'LABEL_REMOVE',
    entityType: 'Order',
  },
  async ({ input, user }) => {
    const result = await removeStoreTransferRequestedLabel(user, input);
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    return result;
  },
);

export const changeOrderStatusAction = storeAction({ permissions: ['orders.view'], schema: changeOrderStatusSchema, module: 'orders', action: 'STATUS', entityType: 'Order' },
  async ({ input, user }) => {
    const canOverride = user.isSuperAdmin || can(user, 'orders.status.override');
    if (input.override && !canOverride) throw new DomainError('You do not have permission to override order status.', 'FORBIDDEN');
    // Override is authorised directly so legacy underscore grants remain valid;
    // normal operations still require the exact target permission.
    if (!input.override) await requirePermission(permissionForTransition(input.status));
    const result = await changeOrderStatus(user, {
      orderId: input.orderId,
      status: input.status,
      reason: input.reason,
      override: input.override && canOverride,
      confirmRackOutWarning: input.confirmRackOutWarning,
    });
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/overview');
    revalidatePath('/inventory');
    return result;
  },
);

/**
 * Rename an order code before dispatch. The dedicated
 * `orders.change_code` permission is enforced in the command against the
 * store that owns the order; the existing courier booking invoice and all
 * audit history stay untouched.
 */
export const changeOrderCodeAction = storeAction({
  permissions: ['orders.view'],
  schema: z.object({
    orderId: z.string().min(1),
    newCode: z.string().trim().min(3).max(30).regex(/^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/, 'Letters, digits, "-" and "_" only'),
    expectedVersion: z.number().int().min(0),
  }),
  module: 'orders',
  action: 'ORDER_CODE_CHANGED',
  entityType: 'Order',
}, async ({ input, user }) => {
  const result = await changeOrderCode(user, input);
  revalidatePath('/orders');
  revalidatePath(`/orders/${input.orderId}`);
  revalidatePath('/overview');
  return result;
});

export const cancelOrderAction = storeAction({ permissions: ['orders.cancel'], schema: cancelOrderSchema, module: 'orders', action: 'CANCEL', entityType: 'Order' },
  async ({ input, user }) => {
    await changeOrderStatus(user, { orderId: input.orderId, status: 'CANCELLED', reason: input.reason });
    revalidatePath('/orders');
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/overview');
    revalidatePath('/inventory');
    return { id: input.orderId };
  },
);

/**
 * Permanent removal of a cancelled order. Separate permission from cancelling:
 * cancelling is a business decision staff make daily, deleting is housekeeping
 * that removes the paperwork.
 */
export const deleteOrderAction = storeAction({ permissions: ['orders.delete'], schema: z.object({ orderId: z.string().min(1), reason: reasonField }), module: 'orders', action: 'DELETE', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await deleteCancelledOrder(user, { orderId: input.orderId, reason: input.reason });
    if (result.originalOrderId) revalidatePath(`/orders/${result.originalOrderId}`);
    revalidatePath('/orders');
    revalidatePath('/overview');
    revalidatePath('/activity');
    return { id: input.orderId };
  },
);

/**
 * Pre-flight for confirming an order (spec 7.6): the dialog shows Required /
 * Available / Short by per line instead of letting the confirm fail obscurely.
 */
export const changeOrderLineAllocationAction = resourceStoreAction({
    // Viewing the order is the floor; the exact line-outcome permission for the
    // requested target is derived from the payload and enforced in the store
    // that owns this order, never in whichever store is selected.
    permissions: ['orders.view'],
    schema: transitionOrderLineAllocationSchema,
    module: 'orders',
    action: 'LINE_ALLOCATION_TRANSITION',
    entityType: 'Order',
    resourceStoreFromInput: (input: { orderId?: unknown }) => orderStoreFromId(input?.orderId),
    permissionsFromInput: (input: { targetStatus?: string }) => [lineTargetPermission(input?.targetStatus)],
  },
  async ({ input, user }) => {
    /*
     * Exchange processing only begins through the exchange creation workflow and
     * Exchanged is only recorded through the exchange receipt workflow. Neither
     * is available here as a generic line-status action, no matter what the
     * request body says.
     */
    const requestedTarget: string = input.targetStatus;
    if (isWorkflowOnlyLineStatus(requestedTarget)) {
      throw new DomainError(
        requestedTarget === 'EXCHANGE_PROCESSING'
          ? 'Exchange processing only begins through the exchange creation workflow.'
          : requestedTarget === 'EXCHANGED'
            ? 'Use the linked exchange receipt action in Return & Delivery, not a generic line status change.'
            : 'Ready Parcel packaging is the only workflow that can assign Packaged.',
        requestedTarget === 'PACKAGED' ? 'WORKFLOW_ONLY' : 'EXCHANGE_MANAGED',
      );
    }
    const reason = input.reason?.trim() || input.note?.trim() || `Quantity marked ${input.targetStatus.replaceAll('_', ' ').toLowerCase()}`;
    if (reason.length < 5) throw new ValidationError('Describe the reason for this change.', { reason: ['Required'] });
    const result = await recordReturnAwareLineChanges(user, {
      orderId: input.orderId,
      expectedVersion: input.expectedVersion,
      idempotencyKey: input.idempotencyKey,
      reason,
      reasonKind: 'OTHER',
      note: input.note ?? null,
      changes: [{
        lineId: input.orderLineId,
        quantity: input.quantity,
        targetStatus: input.targetStatus,
        transitStoreId: input.storeId ?? null,
        physicallyReceivedAndInspected: input.physicallyReceivedAndInspected,
      }],
    });
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/orders');
    revalidatePath('/inventory');
    revalidatePath('/returns');
    revalidatePath('/notifications');
    revalidatePath('/overview');
    return { ...result, relatedOrderIds: [input.orderId] };
  },
);

export const stockShortagesAction = storeAction({ permissions: ['orders.view'], schema: z.object({ orderId: z.string().min(1) }), module: 'orders', action: 'STOCK_CHECK', entityType: 'Order' },
  async ({ input, user }) => ({ shortages: await stockShortagesFor(input.orderId, user) }),
);

export const recordLineStatusChangesAction = resourceStoreAction({
    // Bulk and single-line submissions run through the same writer and the same
    // rule: every requested target status needs its own granular permission in
    // the order's store. A caller cannot widen access by adding a line.
    permissions: ['orders.view'],
    schema: recordLineStatusChangesSchema,
    module: 'orders',
    action: 'LINE_STATUS_CHANGE',
    entityType: 'Order',
    resourceStoreFromInput: (input: { orderId?: unknown }) => orderStoreFromId(input?.orderId),
    permissionsFromInput: (input: { changes?: Array<{ status?: string }> }) =>
      [...new Set((input?.changes ?? []).map((change) => lineTargetPermission(change?.status)))],
  },
  async ({ input, user }) => {
    const result = await recordReturnAwareLineChanges(user, {
      orderId: input.orderId,
      expectedVersion: input.expectedVersion,
      idempotencyKey: input.idempotencyKey,
      reason: input.reason,
      reasonKind: input.reasonKind,
      changes: input.changes.map((change) => ({
        lineId: change.orderLineId,
        quantity: change.quantity,
        targetStatus: change.status,
        physicallyReceivedAndInspected: change.physicallyReceivedAndInspected,
      })),
    });
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/orders');
    revalidatePath('/inventory');
    revalidatePath('/returns');
    revalidatePath('/notifications');
    revalidatePath('/overview');
    return result;
  },
);

/**
 * The physical handover: the parcel leaves the shop. Dispatch is an order-level
 * fact, so it is recorded once here — from the courier card, where the booking
 * it depends on already lives — and never as a line or status edit.
 */
export const markOrderDispatchedAction = storeAction({ permissions: ['orders.mark_dispatched'], schema: markOrderDispatchedSchema, module: 'orders', action: 'DISPATCH', entityType: 'Order' },
  async ({ input, user }) => {
    const result = await markOrderDispatched(user, {
      orderId: input.orderId,
      note: input.note ?? null,
      confirmRackOutWarning: input.confirmRackOutWarning,
    });
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/orders');
    revalidatePath('/inventory');
    revalidatePath('/reports');
    revalidatePath('/overview');
    return { ...result, orderId: input.orderId };
  },
);

export const resolveDeliveryAttentionAction = resourceStoreAction({
    permissions: ['orders.view'],
    schema: resolveDeliveryAttentionSchema,
    module: 'orders',
    action: 'RESOLVE_DELIVERY_ATTENTION',
    entityType: 'Order',
    resourceStoreFromInput: (input: { orderId?: unknown }) => orderStoreFromId(input?.orderId),
  },
  async ({ input, user }) => {
    await resolveDeliveryAttention(user, input.orderId, input.reason);
    revalidatePath(`/orders/${input.orderId}`);
    revalidatePath('/orders');
    revalidatePath('/notifications');
    revalidatePath('/overview');
    return { orderId: input.orderId };
  },
);

export const recordCollectedAction = storeAction({ permissions: ['payments.match', 'orders.edit'], schema: recordCollectedSchema, module: 'orders', action: 'COLLECTED', entityType: 'Order' },
  async ({ input, user }) => {
    await recordCollectedAmount(user, input.orderId, input.collectedAmount, input.note);
    revalidatePath(`/orders/${input.orderId}`);
    return { id: input.orderId };
  },
);

const bulkIds = z.array(z.string().min(1)).min(1, 'Select at least one order').max(100, 'Select at most 100 orders');
const bulkConsignmentIds = z.record(z.string().min(1), z.string().trim().max(80)).optional();
const orderStatusEnum = z.enum([
  'PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED',
  'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING',
  'PARTIALLY_EXCHANGED', 'EXCHANGED', 'MIXED', 'CANCELLED',
]);

/**
 * Spec 7.6: an override is the one action that can move stock or money in a way
 * the workflow would otherwise refuse, so the dialog previews every line's
 * effect before it runs.
 */
export const overridePreviewAction = storeAction({ permissions: ['orders.view'], schema: z.object({ orderId: z.string().min(1), target: orderStatusEnum }), module: 'orders', action: 'OVERRIDE_PREVIEW', entityType: 'Order' },
  async ({ input, user }) => {
    if (!user.isSuperAdmin && !can(user, 'orders.status.override')) {
      throw new DomainError('You do not have permission to override order status.', 'FORBIDDEN');
    }
    return overridePreview(input.orderId, input.target);
  },
);


/** Eligibility preview for the bulk Change Status dialog (spec 7.2). */
export const previewBulkStatusAction = storeAction({
    permissions: ['orders.view'],
    schema: z.object({ orderIds: bulkIds, target: orderStatusEnum, override: z.boolean().optional() }),
    module: 'orders',
    action: 'BULK_PREVIEW',
    entityType: 'Order',
  },
  async ({ input, user }) => {
    if (input.override && !user.isSuperAdmin && !can(user, 'orders.status.override')) {
      throw new DomainError('You do not have permission to override order status.', 'FORBIDDEN');
    }
    return previewBulkStatus(user, input);
  }
);

export const bulkOrderStatusAction = storeAction({
    permissions: ['orders.view'],
    schema: z.object({
      orderIds: bulkIds,
      target: orderStatusEnum,
      reason: z.string().trim().max(500).nullish(),
      override: z.boolean().optional(),
      confirmRackOutWarning: z.boolean().optional().default(false),
    }),
    module: 'orders',
    action: 'BULK_STATUS',
    entityType: 'Order',
  },
  async ({ input, user }) => {
    // An override is an administrator power; the flag is dropped otherwise.
    const canOverride = user.isSuperAdmin || can(user, 'orders.status.override');
    // A normal workflow move needs no reason; only an override or a cancellation.
    const reasonRequired = input.override || input.target === 'CANCELLED';
    if (input.override && !canOverride) {
      throw new DomainError('You do not have permission to override order status.', 'FORBIDDEN');
    }
    if (!input.override) await requirePermission(permissionForTransition(input.target));
    if (reasonRequired && (!input.reason || input.reason.trim().length < 5)) {
      throw new ValidationError('A reason of at least 5 characters is required.', { reason: ['Required'] });
    }
    const result = await bulkChangeStatus(user, { ...input, override: input.override && canOverride });
    revalidatePath('/orders');
    revalidatePath('/overview');
    revalidatePath('/inventory');
    return result;
  },
);

export const bulkCourierBookingAction = storeAction({
    permissions: ['courier.booking.create'],
    schema: z.object({
      orderIds: bulkIds,
      provider: z.string().trim().max(40).optional(),
      consignmentIds: bulkConsignmentIds,
    }),
    module: 'orders',
    action: 'BULK_COURIER',
    entityType: 'Order',
  },
  async ({ input, user }) => {
    const result = await bulkBookCourier(user, input);
    revalidatePath('/orders');
    revalidatePath('/overview');
    return result;
  },
);

/**
 * "Send all to courier" — the status-wide sweep: every Confirmed order
 * without a consignment in the caller's store scope, booked through the
 * provider bulk endpoint. List filters never narrow the candidate set.
 */
/*
 * The refined schemas live outside the action exports: the server-actions
 * transform rejects an exported wrapper whose configuration contains a
 * nested non-async callback ("Server Actions must be async functions").
 */
const bulkBookAllConfirmedInput = z.object({
  // Explicit mode: status-wide intent is never inferred from a missing
  // or empty orderIds list. SELECTED requires a non-empty list.
  mode: z.enum(['SELECTED', 'ALL_CONFIRMED']),
  provider: z.string().trim().max(40).optional(),
  orderIds: z.array(z.string().min(1)).max(200).optional(),
  consignmentIds: bulkConsignmentIds,
}).superRefine((input, ctx) => {
  if (input.mode === 'SELECTED' && (!input.orderIds || input.orderIds.length === 0)) {
    ctx.addIssue({ code: 'custom', path: ['orderIds'], message: 'Select at least one order for selected courier booking.' });
  }
});

export const bulkBookAllConfirmedAction = storeAction({
    permissions: ['courier.booking.create'],
    schema: bulkBookAllConfirmedInput,
    module: 'orders',
    action: 'BULK_COURIER_ALL',
    entityType: 'Order',
  },
  async ({ input, user }) => {
    const result = await bulkBookAllConfirmed(user, {
      mode: input.mode,
      provider: input.provider,
      orderIds: input.orderIds,
      consignmentIds: input.consignmentIds,
    });
    revalidatePath('/orders');
    revalidatePath('/overview');
    return result;
  },
);

/*
 * Durable status-wide operations: create freezes the candidate snapshot and
 * the resolved selected-store scope; process settles one bounded chunk;
 * progress is read back from the persisted candidates. The client drives
 * repeated process calls because there is no background worker — closing
 * the tab mid-sweep leaves a resumable operation, never lost progress.
 */
const bulkOperationInput = z.object({ operationId: z.string().min(1) });

const createBulkOperationInput = z.object({
  type: z.enum(['CONFIRM_ALL', 'DISPATCH_ALL', 'COURIER_ALL']),
  provider: z.string().trim().max(40).optional(),
  // Explicit selection (preview dialogs / selected-order flows). The cap is a
  // payload sanity bound only — large sweeps use deselectedOrderIds instead.
  orderIds: z.array(z.string().min(1)).max(2000).optional(),
  // "All eligible minus these" — the preview dialogs' default representation.
  deselectedOrderIds: z.array(z.string().min(1)).max(2000).optional(),
  consignmentIds: bulkConsignmentIds,
}).superRefine((input, ctx) => {
  if (input.orderIds !== undefined && input.orderIds.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['orderIds'],
      message: input.type === 'COURIER_ALL' ? 'Select at least one order for selected courier booking.' : 'Select at least one order to continue.',
    });
  }
  if (input.orderIds !== undefined && input.deselectedOrderIds !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['deselectedOrderIds'], message: 'Provide either an explicit selection or a deselected set, not both.' });
  }
});

export const createBulkOperationAction = storeAction({
    permissions: ['orders.view'],
    schema: createBulkOperationInput,
    module: 'orders',
    action: 'BULK_OPERATION_CREATE',
    entityType: 'Order',
  },
  async ({ input, user }) => {
    if (input.type === 'CONFIRM_ALL') await requirePermission(permissionForTransition('CONFIRMED'));
    if (input.type === 'DISPATCH_ALL') await requirePermission(permissionForTransition('DISPATCHED'));
    if (input.type === 'COURIER_ALL') await requirePermission('courier.booking.create');
    return createStatusWideOperation(user, input.type, {
      provider: input.provider,
      orderIds: input.orderIds,
      deselectedOrderIds: input.deselectedOrderIds,
      consignmentIds: input.consignmentIds,
    });
  },
);

/** The server-authorized candidate list (id/code/status only) for a bulk preview dialog. */
export const getStatusWideCandidatesAction = storeAction({
    permissions: ['orders.view'],
    schema: z.object({ type: z.enum(['CONFIRM_ALL', 'DISPATCH_ALL', 'COURIER_ALL']) }),
    module: 'orders',
    action: 'BULK_OPERATION_CANDIDATES',
    entityType: 'Order',
  },
  async ({ input, user }) => {
    if (input.type === 'CONFIRM_ALL') await requirePermission(permissionForTransition('CONFIRMED'));
    if (input.type === 'DISPATCH_ALL') await requirePermission(permissionForTransition('DISPATCHED'));
    if (input.type === 'COURIER_ALL') await requirePermission('courier.booking.create');
    return statusWideCandidates(user, input.type);
  },
);

export const processBulkOperationAction = storeAction({
    permissions: ['orders.view'],
    schema: bulkOperationInput.extend({ limit: z.number().int().min(1).max(500).optional() }),
    module: 'orders',
    action: 'BULK_OPERATION_PROCESS',
    entityType: 'Order',
  },
  async ({ input, user }) => {
    const operation = await getStatusWideOperation(user, input.operationId, 1, 1);
    if (operation.operation.type === 'CONFIRM_ALL') await requirePermission(permissionForTransition('CONFIRMED'));
    if (operation.operation.type === 'DISPATCH_ALL') await requirePermission(permissionForTransition('DISPATCHED'));
    if (operation.operation.type === 'COURIER_ALL') await requirePermission('courier.booking.create');
    const summary = await processStatusWideOperationChunk(user, input.operationId, input.limit);
    revalidatePath('/orders');
    revalidatePath('/overview');
    revalidatePath('/inventory');
    return summary;
  },
);

export const getBulkOperationAction = storeAction({
    permissions: ['orders.view'],
    schema: bulkOperationInput.extend({
      page: z.number().int().min(1).optional(),
      pageSize: z.number().int().min(1).max(500).optional(),
    }),
    module: 'orders',
    action: 'BULK_OPERATION_PROGRESS',
    entityType: 'Order',
  },
  async ({ input, user }) => getStatusWideOperation(user, input.operationId, input.page ?? 1, input.pageSize ?? 100),
);

export const retryBulkOperationAction = storeAction({
    permissions: ['orders.view'],
    schema: bulkOperationInput,
    module: 'orders',
    action: 'BULK_OPERATION_RETRY_FAILED',
    entityType: 'Order',
  },
  async ({ input, user }) => retryFailedStatusWideOperation(user, input.operationId),
);

/*
 * Status-wide sweeps. No candidate selection travels from the browser: the
 * server resolves the authorized store scope itself, processes every
 * candidate sequentially through the existing transition service, and
 * returns per-order successes, failures and skips. Permissions mirror the
 * target transition and are re-checked per order inside the service.
 */
const emptyInput = z.object({});

export const bulkMarkAllConfirmedAction = storeAction({
    permissions: ['orders.view'],
    schema: emptyInput,
    module: 'orders',
    action: 'BULK_CONFIRM_ALL',
    entityType: 'Order',
  },
  async ({ user }) => {
    await requirePermission(permissionForTransition('CONFIRMED'));
    const result = await bulkMarkAllConfirmed(user);
    revalidatePath('/orders');
    revalidatePath('/overview');
    revalidatePath('/inventory');
    return result;
  },
);

export const bulkMarkAllDispatchedAction = storeAction({
    permissions: ['orders.view'],
    schema: emptyInput,
    module: 'orders',
    action: 'BULK_DISPATCH_ALL',
    entityType: 'Order',
  },
  async ({ user }) => {
    await requirePermission(permissionForTransition('DISPATCHED'));
    const result = await bulkMarkAllDispatched(user);
    revalidatePath('/orders');
    revalidatePath('/overview');
    revalidatePath('/inventory');
    return result;
  },
);

const idInput = z.object({ orderId: z.string().min(1) });

/**
 * Steadfast delivery history + BMS's own record for a phone number, for the
 * order-entry panel. Read-only and informational: it never blocks or alters
 * the order being taken. The store is taken from the parsed input and
 * authorized with the standard store guard, so the check always uses the
 * selected store's own Steadfast account — never another store's.
 */
export const checkOrderPhoneDeliveryHistoryAction = storeAction(
  {
    permissions: ['orders.create'],
    schema: z.object({
      storeId: z.string().min(1),
      phone: z.string().trim().min(1).max(30),
    }),
    module: 'orders',
    action: 'PHONE_DELIVERY_HISTORY',
    entityType: 'Order',
    targetStoreFromInput: (input) => input.storeId,
  },
  async ({ input, user }) => checkPhoneDeliveryHistory(user, input),
);

/** Fetches an order's current server version so forms can detect conflicts. */
export async function refreshOrderVersionAction(rawInput: unknown) {
  try {
    return await storeAction({ permissions: ['orders.view'], schema: idInput, module: 'orders', action: 'VERSION', entityType: 'Order' },
      async ({ input }) => {
        return { version: await getOrderVersion(input.orderId) };
      },
    )(rawInput);
  } catch (error) {
    return { ok: false as const, error: userFacingError(error, 'Could not check for a newer version of this order.') };
  }
}
