/**
 * Client-safe contracts for the spreadsheet manager UI: the pure field
 * registry, template parser/renderer, and mapping policy, plus type-only
 * view shapes. No server-only module is pulled into client bundles.
 */

export {
  ORDER_SPREADSHEET_FIELDS,
  SPREADSHEET_FIELD_CATEGORIES,
  ORDER_CODE_FIELD_PATH,
  getSpreadsheetField,
  isKnownSpreadsheetField,
  type SpreadsheetFieldDefinition,
  type SpreadsheetFieldValueType,
} from './domain/field-registry';
export {
  parseTemplate,
  validateTemplate,
  templateFieldPaths,
  singleFieldPath,
  templateFieldToken,
  type TemplateSegment,
  type TemplateParseResult,
} from './domain/template-parser';
export { renderTemplate, type OrderSnapshotValues } from './domain/template-renderer';
export {
  columnIndexToLetter,
  columnLetterToIndex,
  isMatchingTemplate,
  sortMappings,
  validateDestinationMapping,
  MAX_COLUMN_INDEX,
  type SpreadsheetColumnMapping,
  type DestinationMappingConfig,
} from './domain/mapping-policy';
export type { SpreadsheetDestinationView, SpreadsheetManagerData } from './application/queries/get-profile';
export type { WorkbookWorksheetView, WorkbookWorksheetsView } from './application/queries/get-worksheets';
export type { OrderPreviewRow } from './application/queries/get-order-preview';
export type { SpreadsheetSyncLogView, SpreadsheetSyncStatus } from './application/queries/get-sync-history';
/** One workbook added to the destination's selection (either add path). */
export type SelectedWorkbook = { id: string; name: string };
export type {
  AvailableConnection,
  SpreadsheetListItem,
  SpreadsheetListResult,
} from '@/features/integrations/server';
