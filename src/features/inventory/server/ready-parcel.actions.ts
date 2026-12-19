'use server';

import { revalidatePath } from 'next/cache';
import { guardedAction } from '@/lib/action-guard';
import {
  readyParcelBatchActionSchema,
  readyParcelDecisionSchema,
  readyParcelDiscardSchema,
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

export const startReadyParcelBatchAction = guardedAction(
  { permissions: ['inventory.ready_parcel.start'], schema: readyParcelStartSchema, module: 'inventory.ready-parcel', action: 'START_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    const result = await startReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return result;
  },
);

export const setReadyParcelDecisionAction = guardedAction(
  { permissions: ['inventory.ready_parcel.update'], schema: readyParcelDecisionSchema, module: 'inventory.ready-parcel', action: 'UPDATE_DECISION', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    await setReadyParcelDecision(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const skipReadyParcelOrderAction = guardedAction(
  { permissions: ['inventory.ready_parcel.update'], schema: readyParcelSkipSchema, module: 'inventory.ready-parcel', action: 'SKIP_ORDER', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    await skipReadyParcelOrder(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const refreshReadyParcelSuggestionAction = guardedAction(
  { permissions: ['inventory.ready_parcel.update'], schema: readyParcelDecisionSchema.pick({ storeId: true, batchId: true, expectedBatchVersion: true, entryId: true, expectedEntryVersion: true, idempotencyKey: true }), module: 'inventory.ready-parcel', action: 'REFRESH_SUGGESTION', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    await refreshReadyParcelSuggestion(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const resetReadyParcelAllocationAction = guardedAction(
  { permissions: ['inventory.ready_parcel.update'], schema: readyParcelResetSuggestionSchema, module: 'inventory.ready-parcel', action: 'RESET_ALLOCATION', entityType: 'ReadyParcelBatchOrder' },
  async ({ input, user }) => {
    await resetReadyParcelAllocation(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const navigateReadyParcelBatchAction = guardedAction(
  { permissions: ['inventory.ready_parcel.update'], schema: readyParcelNavigateSchema, module: 'inventory.ready-parcel', action: 'NAVIGATE_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await navigateReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const pauseReadyParcelBatchAction = guardedAction(
  { permissions: ['inventory.ready_parcel.update'], schema: readyParcelBatchActionSchema, module: 'inventory.ready-parcel', action: 'PAUSE_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await pauseReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const resumeReadyParcelBatchAction = guardedAction(
  { permissions: ['inventory.ready_parcel.update'], schema: readyParcelBatchActionSchema, module: 'inventory.ready-parcel', action: 'RESUME_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await resumeReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const discardReadyParcelBatchAction = guardedAction(
  { permissions: ['inventory.ready_parcel.discard'], schema: readyParcelDiscardSchema, module: 'inventory.ready-parcel', action: 'DISCARD_BATCH', entityType: 'ReadyParcelBatch' },
  async ({ input, user }) => {
    await discardReadyParcelBatch(user, input);
    revalidateReadyParcel();
    return { saved: true };
  },
);

export const confirmReadyParcelBatchAction = guardedAction(
  { permissions: ['inventory.ready_parcel.confirm', 'inventory.racks.out'], schema: readyParcelBatchActionSchema, module: 'inventory.ready-parcel', action: 'CONFIRM_BATCH', entityType: 'ReadyParcelBatch' },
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
