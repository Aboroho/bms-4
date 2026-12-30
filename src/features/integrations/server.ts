/**
 * Public server interface of the integrations feature. Consuming features
 * import ONLY this barrel (plus `domain` types) — never provider adapters,
 * credential utilities, or the application layer directly.
 */

export {
  listAvailableConnections,
  getStorageService,
  getSpreadsheetService,
  getSpreadsheetServiceForSystem,
  getSpreadsheetPickerSession,
  listConnectionSpreadsheets,
  GOOGLE_PICKER_DRIVE_FILE_SCOPE,
  GOOGLE_DRIVE_METADATA_READONLY_SCOPE,
  type AvailableConnection,
  type ListAvailableInput,
  type SpreadsheetPickerSession,
  type ConnectionSpreadsheetsInput,
} from './application/service-resolution';
export { IntegrationDomainError, IntegrationProviderError } from './domain/errors';
export type {
  StorageService,
  StorageFile,
  StorageListRequest,
  StorageListResult,
  StorageUploadRequest,
  StorageDownloadResult,
  SpreadsheetService,
  SpreadsheetInfo,
  SpreadsheetListRequest,
  SpreadsheetListItem,
  SpreadsheetListResult,
  WorksheetInfo,
  SpreadsheetRangeResult,
  SpreadsheetExport,
  SpreadsheetMetadata,
  SpreadsheetBatchMutation,
  SpreadsheetUpdateRowMutation,
  SpreadsheetAppendRowMutation,
  CellValue,
  CellRow,
} from './domain/service-contracts';
export type { IntegrationScope, IntegrationServiceId } from './domain/types';

/**
 * Page-level queries for the integrations UI itself. Kept on this barrel so
 * App Router pages import a single approved entry point; consuming features
 * should restrict themselves to the resolution API above.
 */
export {
  listProviderCredentialViews,
  type ProviderCredentialFieldView,
  type ProviderCredentialView,
  type ProviderConfigurationTest,
} from './application/credentials';
export {
  listProviderCatalog,
  listVisibleConnections,
  listManageableStores,
  type ConnectionView,
  type ProviderCatalogEntry,
  type ManageableStoreOption,
} from './application/connections';
export { INTEGRATION_OAUTH_STATE_COOKIE, completeProviderOAuth } from './application/oauth';
