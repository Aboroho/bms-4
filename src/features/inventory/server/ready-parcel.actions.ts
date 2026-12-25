'use server';

import { revalidatePath } from 'next/cache';
import { storeAction } from '@/lib/action-guard';

import {
  readyParcelBatchActionSchema,
  readyParcelDecisionSchema,
  readyParcelDiscardSchema,
  readyParcelHistorySchema,
  readyParcelNavigateSchema,
  readyParcelResetSuggestionSchema,
  readyParcelSkipSchema,
  readyParcelStartSchema,
} from '@/features/inventory/schemas/ready-parcel.schema';
import {
  confirmReadyParcelBatch,
  discardReadyParcelBatch,
  navigateReadyParcelBatch,
  pauseReadyParcelBatch,
  resetReadyParcelAllocation,
  refreshReadyParcelSuggestion,
  resumeReadyParcelBatch,
  setReadyParcelDecision,
  skipReadyParcelOrder,
  startReadyParcelBatch,
} from '@/features/inventory/application/workflows/ready-parcel';
import { listReadyParcelBatchHistory } from '@/features/inventory/application/queries/ready-parcel-page';

export const startReadyParcelBatchAction = storeAction({ permissions: ['inventory.ready_parcel.start'], schema: readyParcelStartSchema, module: 'inventory.ready-parcel', action: 'START_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    const result = await startReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return result;
  },
);

export const setReadyParcelDecisionAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelDecisionSchema, module: 'inventory.ready-parcel', action: 'UPDATE_DECISION', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    await setReadyParcelDecision(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const skipReadyParcelOrderAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelSkipSchema, module: 'inventory.ready-parcel', action: 'SKIP_ORDER', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    await skipReadyParcelOrder(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const refreshReadyParcelSuggestionAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelDecisionSchema.pick({ storeId: true, batchId: true, expectedBatchVersion: true, entryId: true, expectedEntryVersion: true, idempotencyKey: true }), module: 'inventory.ready-parcel', action: 'REFRESH_SUGGESTION', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    await refreshReadyParcelSuggestion(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const resetReadyParcelAllocationAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelResetSuggestionSchema, module: 'inventory.ready-parcel', action: 'RESET_ALLOCATION', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    await resetReadyParcelAllocation(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const navigateReadyParcelBatchAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelNavigateSchema, module: 'inventory.ready-parcel', action: 'NAVIGATE_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await navigateReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const pauseReadyParcelBatchAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelBatchActionSchema, module: 'inventory.ready-parcel', action: 'PAUSE_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await pauseReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const resumeReadyParcelBatchAction = storeAction({ permissions: ['inventory.ready_parcel.update'], schema: readyParcelBatchActionSchema, module: 'inventory.ready-parcel', action: 'RESUME_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await resumeReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const discardReadyParcelBatchAction = storeAction({ permissions: ['inventory.ready_parcel.discard'], schema: readyParcelDiscardSchema, module: 'inventory.ready-parcel', action: 'DISCARD_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await discardReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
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
    revalidateReadyParcel();
    return result;
  },
);

function revalidateReadyParcel(): void {
  revalidatePath('/inventory/racks/ready-parcel');
  revalidatePath('/inventory/racks/pending');
  revalidatePath('/inventory/racks');
  revalidatePath('/orders');
}
