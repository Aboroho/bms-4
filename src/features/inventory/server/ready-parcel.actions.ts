'use server';

import { revalidatePath } from 'next/cache';
import { storeAction } from '@/lib/action-guard';

import {
  readyParcelBatchActionSchema,
  readyParcelDecisionSchema,
  readyParcelDiscardSchema,
  readyParcelHistorySchema,
  readyParcelResetSuggestionSchema,
  readyParcelSkipSchema,
  readyParcelStartSchema,
  readyParcelWorkspaceSchema,
} from '@/features/inventory/schemas/ready-parcel.schema';
import {
  confirmReadyParcelBatch,
  discardReadyParcelBatch,
  pauseReadyParcelBatch,
  resetReadyParcelAllocation,
  refreshReadyParcelSuggestion,
  resumeReadyParcelBatch,
  setReadyParcelDecision,
  skipReadyParcelOrder,
  startReadyParcelBatch,
} from '@/features/inventory/application/workflows/ready-parcel';
import { listReadyParcelBatchHistory, loadReadyParcelWorkspace } from '@/features/inventory/application/queries/ready-parcel-page';

const READY_PARCEL_PATH = '/inventory/racks/ready-parcel';

/** Parcel mutations affect only the Ready Parcel surface. */
function revalidateReadyParcel(): void {
  revalidatePath(READY_PARCEL_PATH);
}

/** Confirming rack-out also changes pending rack work, rack stock and orders. */
function revalidateAfterConfirm(): void {
  revalidatePath(READY_PARCEL_PATH);
  revalidatePath('/inventory/racks/pending');
  revalidatePath('/inventory/racks');
  revalidatePath('/orders');
}

export const startReadyParcelBatchAction = storeAction({ permissions: ['inventory.ready_parcel.start'], schema: readyParcelStartSchema, module: 'inventory.ready-parcel', action: 'START_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    const result = await startReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return result;
  },
);

/**
 * Parcel mutations return the updated entry views so the workspace applies
 * them locally by ID — no page refresh, no follow-up read.
 */
export const setReadyParcelDecisionAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelDecisionSchema, module: 'inventory.ready-parcel', action: 'UPDATE_DECISION', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    const result = await setReadyParcelDecision(user, input);
    revalidateReadyParcel();
    return result;
  },
);

export const skipReadyParcelOrderAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelSkipSchema, module: 'inventory.ready-parcel', action: 'SKIP_ORDER', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    const result = await skipReadyParcelOrder(user, input);
    revalidateReadyParcel();
    return result;
  },
);

export const refreshReadyParcelSuggestionAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelDecisionSchema.pick({ storeId: true, batchId: true, expectedBatchVersion: true, entryId: true, expectedEntryVersion: true, idempotencyKey: true }), module: 'inventory.ready-parcel', action: 'REFRESH_SUGGESTION', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    const result = await refreshReadyParcelSuggestion(user, input);
    revalidateReadyParcel();
    return result;
  },
);

export const resetReadyParcelAllocationAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelResetSuggestionSchema, module: 'inventory.ready-parcel', action: 'RESET_ALLOCATION', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    const result = await resetReadyParcelAllocation(user, input);
    revalidateReadyParcel();
    return result;
  },
);

export const pauseReadyParcelBatchAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelBatchActionSchema, module: 'inventory.ready-parcel', action: 'PAUSE_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await pauseReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true, batchVersion: input.expectedBatchVersion + 1, status: 'PAUSED' as const };
  },
);

export const resumeReadyParcelBatchAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelBatchActionSchema, module: 'inventory.ready-parcel', action: 'RESUME_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await resumeReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true, batchVersion: input.expectedBatchVersion + 1, status: 'IN_PROGRESS' as const };
  },
);

export const discardReadyParcelBatchAction = storeAction({ permissions: ['inventory.ready_parcel.discard'], schema: readyParcelDiscardSchema, module: 'inventory.ready-parcel', action: 'DISCARD_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await discardReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true, batchVersion: input.expectedBatchVersion + 1, status: 'DISCARDED' as const };
  },
);

/**
 * Explicit Resume/View: loads one batch's full workspace (entries + rack
 * state, or its frozen confirmation snapshot) behind the Ready Parcel view
 * permission in the named store. The landing page never calls this on its
 * own — opening the workspace is always a deliberate user action.
 */
export const loadReadyParcelWorkspaceAction = storeAction({ permissions: ['inventory.ready_parcel.view'], schema: readyParcelWorkspaceSchema, module: 'inventory.ready-parcel', action: 'VIEW_BATCH_WORKSPACE', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => loadReadyParcelWorkspace(user, input.storeId, input.batchId),
);

/**
 * Batch history, fetched only when the user asks for it. Reading history is
 * gated by the existing Ready Parcel view permission in the named store — the
 * same permission that reveals the page — so no new permission key is needed
 * and an unauthorised caller can never enumerate another store's batches.
 */
export const loadReadyParcelHistoryAction = storeAction({ permissions: ['inventory.ready_parcel.view'], schema: readyParcelHistorySchema, module: 'inventory.ready-parcel', action: 'VIEW_BATCH_HISTORY', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => listReadyParcelBatchHistory(user, input.storeId, input.limit ?? 30),
);

export const confirmReadyParcelBatchAction = storeAction({ permissions: ['inventory.ready_parcel.confirm', 'inventory.racks.out'], schema: readyParcelBatchActionSchema, module: 'inventory.ready-parcel', action: 'CONFIRM_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    const result = await confirmReadyParcelBatch(user, input);
    revalidateAfterConfirm();
    return result;
  },
);
