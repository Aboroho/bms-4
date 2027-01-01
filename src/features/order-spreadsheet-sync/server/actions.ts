'use server';

import { toActionResult, type ActionResult } from '@/lib/errors';
import { getPermittedUser } from '@/lib/auth/session';
import { storeAction } from '@/lib/action-guard';
import { listConnectionSpreadsheets } from '@/features/integrations/server';
import {
  removeDestination,
  saveDestination,
  setDestinationEnabled,
  setProfileEnabled,
  testDestination,
} from '../application/commands/save-destination';
import { retryFailedSync } from '../application/commands/retry-sync';
import { processSpreadsheetOutboxNow } from '../application/commands/process-now';
import { countHistoricalOrders, triggerHistoricalSync } from '../application/commands/trigger-historical-sync';
import { getSpreadsheetSyncManagerData, listManageableSpreadsheetStores } from '../application/queries/get-profile';
import { getWorkbookWorksheets } from '../application/queries/get-worksheets';
import { getOrderPreview } from '../application/queries/get-order-preview';
import { previewEngineWorksheet } from '../application/queries/preview-engine-worksheet';
import { getSpreadsheetSyncStatus, getSyncHistory } from '../application/queries/get-sync-history';
import {
  historicalSyncSchema,
  managerDataSchema,
  orderPreviewSchema,
  removeDestinationSchema,
  spreadsheetListSchema,
  retrySyncSchema,
  saveDestinationSchema,
  enginePreviewSchema,
  normalizeRowGenerationInput,
  setDestinationEnabledSchema,
  setProfileEnabledSchema,
  syncHistorySchema,
  syncStatusSchema,
  workbookWorksheetsSchema,
} from '../schemas/order-spreadsheet-sync.schema';

/**
 * Every action re-authorizes server-side (the `storeAction` guard checks
 * `orders.spreadsheet.manage` against the target store BEFORE parsing, and
 * each command re-checks). Integration connection `use` permission is
 * enforced inside the integrations framework on every resolution.
 */

export const getSpreadsheetSyncManagerDataAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: managerDataSchema, module: 'orders', action: 'SPREADSHEET_MANAGER_VIEW', entityType: 'OrderSpreadsheetProfile' },
  async ({ input, user }) => getSpreadsheetSyncManagerData(user, input.storeId),
);

export const getWorkbookWorksheetsAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: workbookWorksheetsSchema, module: 'orders', action: 'SPREADSHEET_WORKSHEETS_VIEW', entityType: 'OrderSpreadsheetDestination' },
  async ({ input, user }) => getWorkbookWorksheets(user, input),
);

/**
 * Native spreadsheet listing (Method B). Resolves the connection and its
 * read-only metadata scope inside the integrations framework on every
 * call; Google API details never reach this layer. A connection lacking
 * the metadata scope fails with METADATA_SCOPE_REAUTHORIZATION_REQUIRED.
 */
export const listConnectionSpreadsheetsAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: spreadsheetListSchema, module: 'orders', action: 'SPREADSHEET_LIST_VIEW', entityType: 'OrderSpreadsheetDestination' },
  async ({ input, user }) =>
    listConnectionSpreadsheets(user, {
      connectionId: input.connectionId,
      storeId: input.storeId,
      search: input.search ?? null,
      pageToken: input.pageToken ?? null,
      pageSize: input.pageSize,
    }),
);

export const getOrderPreviewAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: orderPreviewSchema, module: 'orders', action: 'SPREADSHEET_PREVIEW', entityType: 'Order' },
  async ({ input, user }) => getOrderPreview(user, input),
);

export const previewEngineWorksheetAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: enginePreviewSchema, module: 'orders', action: 'SPREADSHEET_PREVIEW', entityType: 'Order' },
  async ({ input, user }) =>
    previewEngineWorksheet(user, { ...input, rowGeneration: normalizeRowGenerationInput(input.rowGeneration) }),
);

export const saveSpreadsheetDestinationAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: saveDestinationSchema, module: 'orders', action: 'SPREADSHEET_DESTINATION_SAVE', entityType: 'OrderSpreadsheetDestination' },
  async ({ input, user }) => saveDestination(user, input),
);

export const setSpreadsheetDestinationEnabledAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: setDestinationEnabledSchema, module: 'orders', action: 'SPREADSHEET_DESTINATION_ENABLED', entityType: 'OrderSpreadsheetDestination' },
  async ({ input, user }) => setDestinationEnabled(user, input),
);

export const setSpreadsheetProfileEnabledAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: setProfileEnabledSchema, module: 'orders', action: 'SPREADSHEET_PROFILE_ENABLED', entityType: 'OrderSpreadsheetProfile' },
  async ({ input, user }) => setProfileEnabled(user, input),
);

export const removeSpreadsheetDestinationAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: removeDestinationSchema, module: 'orders', action: 'SPREADSHEET_DESTINATION_REMOVE', entityType: 'OrderSpreadsheetDestination' },
  async ({ input, user }) => removeDestination(user, input),
);

export const testSpreadsheetDestinationAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: removeDestinationSchema, module: 'orders', action: 'SPREADSHEET_DESTINATION_TEST', entityType: 'OrderSpreadsheetDestination' },
  async ({ input, user }) => testDestination(user, input),
);

export const retrySpreadsheetSyncAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: retrySyncSchema, module: 'orders', action: 'SPREADSHEET_SYNC_RETRY', entityType: 'OrderSpreadsheetDestination' },
  async ({ input, user }) => retryFailedSync(user, input),
);

/**
 * Bounded manual drain of the SELECTED store's queue ("Sync queued orders
 * now"). `orders.spreadsheet.manage` is enforced by the guard AND inside the
 * command; the store restriction is passed into the worker's claim filter so
 * a user can never process another store's queue, and the external scheduler
 * keeps its role for automatic recurring sync.
 */
export const processSpreadsheetOutboxNowAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: managerDataSchema, module: 'orders', action: 'SPREADSHEET_SYNC_PROCESS_NOW', entityType: 'OrderSpreadsheetSyncOutbox' },
  async ({ input, user }) => processSpreadsheetOutboxNow(user, input.storeId),
);

export const countHistoricalOrdersAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: historicalSyncSchema, module: 'orders', action: 'SPREADSHEET_HISTORICAL_COUNT', entityType: 'Order' },
  async ({ input, user }) => ({ count: await countHistoricalOrders(user, input) }),
);

export const triggerHistoricalSyncAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: historicalSyncSchema, module: 'orders', action: 'SPREADSHEET_HISTORICAL_SYNC', entityType: 'Order' },
  async ({ input, user }) => triggerHistoricalSync(user, input),
);

export const getSyncHistoryAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: syncHistorySchema, module: 'orders', action: 'SPREADSHEET_SYNC_HISTORY', entityType: 'OrderSpreadsheetSyncLog' },
  async ({ input, user }) => getSyncHistory(user, input),
);

export const getSpreadsheetSyncStatusAction = storeAction(
  { permissions: ['orders.spreadsheet.manage'], schema: syncStatusSchema, module: 'orders', action: 'SPREADSHEET_SYNC_STATUS', entityType: 'OrderSpreadsheetProfile' },
  async ({ input, user }) => getSpreadsheetSyncStatus(user, input.storeId),
);

/** Stores this user may manage spreadsheet profiles for (All-Stores mode). */
export async function listManageableSpreadsheetStoresAction(): Promise<
  ActionResult<Array<{ id: string; name: string; code: string }>>
> {
  try {
    const user = await getPermittedUser();
    return { ok: true, data: await listManageableSpreadsheetStores(user) };
  } catch (error) {
    return toActionResult(error);
  }
}
