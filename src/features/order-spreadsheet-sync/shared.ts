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
export {
  // Engine language + validation, client-safe by design: the editor and the
  // manual render from the same registries the worker executes.
  validateCellTemplate,
  renderCellTemplate,
  tryRenderCellTemplate,
  singleVariablePath,
  fieldToken,
} from '@/features/spreadsheet-automation/domain/cell-template';
export { SPREADSHEET_FUNCTIONS, type SpreadsheetFunctionDefinition } from '@/features/spreadsheet-automation/domain/expression/functions';
export {
  validateWorksheetConfig,
  newTemplateId,
  legacyRowGeneration,
  type WorksheetPlanConfig,
  type WorksheetRowGeneration,
  type WorksheetRowTemplate,
} from '@/features/spreadsheet-automation/domain/worksheet-config';
export { MAX_COLUMN_INDEX as ENGINE_MAX_COLUMN_INDEX } from '@/features/spreadsheet-automation/domain/column-policy';
export { MAX_ROW_TEMPLATES, MAX_ROWS_PER_ITEM, MAX_REPEAT_COUNT } from '@/features/spreadsheet-automation/domain/limits';
export {
  ORDERS_SPREADSHEET_ADAPTER,
  ORDERS_ITEM_FIELDS,
  ORDERS_ITEMS_COLLECTION_PATH,
  ORDERS_ITEMS_ALIAS,
} from './domain/orders-adapter';
export type { SpreadsheetModuleField } from '@/features/spreadsheet-automation/domain/adapter';
export type {
  EnginePreviewCell,
  EnginePreviewResult,
  EnginePreviewRow,
  EnginePreviewRowKind,
  EnginePreviewSample,
} from './application/queries/preview-engine-worksheet';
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
