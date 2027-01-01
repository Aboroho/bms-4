/**
 * Public server interface of the order spreadsheet synchronization feature.
 * Consuming code (pages, cron routes, tests) imports only this barrel.
 */
import 'server-only';

export {
  saveDestination,
  setDestinationEnabled,
  setProfileEnabled,
  removeDestination,
  type SaveDestinationInput,
  type SavedDestination,
  type SpreadsheetCommandDeps,
  testDestination,
  type TestDestinationResult,
} from './application/commands/save-destination';
export { retryFailedSync } from './application/commands/retry-sync';
export {
  countHistoricalOrders,
  triggerHistoricalSync,
  type HistoricalSyncInput,
} from './application/commands/trigger-historical-sync';
export {
  getSpreadsheetSyncManagerData,
  listManageableSpreadsheetStores,
  workerEndpointConfigured,
  type SpreadsheetDestinationView,
  type SpreadsheetManagerData,
} from './application/queries/get-profile';
export { getWorkbookWorksheets, type WorkbookWorksheetView, type WorkbookWorksheetsView } from './application/queries/get-worksheets';
export { getOrderPreview, type OrderPreviewRow } from './application/queries/get-order-preview';
export {
  previewEngineWorksheet,
  type EnginePreviewCell,
  type EnginePreviewResult,
  type EnginePreviewRow,
  type EnginePreviewRowKind,
  type EnginePreviewSample,
} from './application/queries/preview-engine-worksheet';
export {
  getSyncHistory,
  getSpreadsheetSyncStatus,
  type SpreadsheetSyncLogView,
  type SpreadsheetSyncStatus,
} from './application/queries/get-sync-history';
export {
  loadOrderSnapshot,
  buildOrderSnapshotValues,
  ORDER_SNAPSHOT_SELECT,
  type LoadedOrderSnapshot,
  type OrderSnapshotAggregate,
} from './application/services/order-snapshot';
export {
  processOrderSpreadsheetOutbox,
  tryAcquireDestinationLocks,
  spreadsheetSyncBacklog,
  type ProcessOutboxOptions,
  type ProcessOutboxResult,
  type SpreadsheetServiceResolver,
} from './application/services/sync-worker';
export { locateOrderRow, buildAppendRow, buildMappedCells, type RowLocation } from './application/services/spreadsheet-upsert';
export { enqueueOrderSpreadsheetSync } from './infrastructure/sync-outbox';
export * from './server/actions';
