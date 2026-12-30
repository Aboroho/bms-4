import { z } from 'zod';
import { MAX_COLUMN_INDEX, MAX_MAPPINGS_PER_WORKSHEET } from '../domain/mapping-policy';

const storeId = z.string().trim().min(1, 'Select a store.').max(60);
const connectionId = z.string().trim().min(1, 'Select a Google Sheets connection.').max(60);

export const mappingSchema = z.object({
  columnIndex: z.number().int().min(0).max(MAX_COLUMN_INDEX),
  template: z.string().max(4000),
});

const mappings = z.array(mappingSchema).min(1).max(MAX_MAPPINGS_PER_WORKSHEET);

export const saveDestinationSchema = z.object({
  storeId,
  destinationId: z.string().trim().max(60).optional().nullable(),
  connectionId,
  spreadsheetId: z.string().trim().min(1, 'Select a workbook.').max(200),
  worksheetId: z.number().int(),
  headerRow: z.number().int().min(0).max(1_000_000),
  dataStartRow: z.number().int().min(1).max(1_000_000),
  matchingColumnIndex: z.number().int().min(0).max(MAX_COLUMN_INDEX),
  mappings,
  isEnabled: z.boolean().optional(),
});

export const setDestinationEnabledSchema = z.object({
  storeId,
  destinationId: z.string().trim().min(1).max(60),
  isEnabled: z.boolean(),
});

export const removeDestinationSchema = z.object({
  storeId,
  destinationId: z.string().trim().min(1).max(60),
});

export const setProfileEnabledSchema = z.object({
  storeId,
  enabled: z.boolean(),
});

export const retrySyncSchema = z.object({
  storeId,
  destinationId: z.string().trim().max(60).optional().nullable(),
});

export const historicalSyncSchema = z.object({
  storeId,
  destinationId: z.string().trim().max(60).optional().nullable(),
  from: z.string().trim().max(40).optional().nullable(),
  to: z.string().trim().max(40).optional().nullable(),
});

export const managerDataSchema = z.object({ storeId });
export const syncStatusSchema = z.object({ storeId });

export const syncHistorySchema = z.object({
  storeId,
  destinationId: z.string().trim().max(60).optional().nullable(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const workbookWorksheetsSchema = z.object({
  storeId,
  connectionId,
  spreadsheetId: z.string().trim().min(1).max(200),
  headerRow: z.number().int().min(1).max(1_000_000).optional(),
});

export const pickerConfigSchema = z.object({ storeId, connectionId });

/**
 * Native spreadsheet listing (Method B): search text, cursor and page size
 * are all bounded; the page token stays opaque (it is echoed back to Google
 * verbatim, never parsed).
 */
export const spreadsheetListSchema = z.object({
  storeId,
  connectionId,
  search: z.string().trim().max(200).optional().nullable(),
  pageToken: z.string().max(2048).optional().nullable(),
  pageSize: z.number().int().min(1).max(50).optional(),
});

export const orderPreviewSchema = z.object({
  storeId,
  orderId: z.string().trim().min(1).max(60),
  mappings: z.array(mappingSchema).max(MAX_MAPPINGS_PER_WORKSHEET),
  matchingColumnIndex: z.number().int().min(0).max(MAX_COLUMN_INDEX),
});
