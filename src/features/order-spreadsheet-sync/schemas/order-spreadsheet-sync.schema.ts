import { z } from 'zod';
import { MAX_COLUMN_INDEX, MAX_MAPPINGS_PER_WORKSHEET } from '../domain/mapping-policy';
import type { WorksheetRowGeneration } from '@/features/spreadsheet-automation/domain/worksheet-config';

const storeId = z.string().trim().min(1, 'Select a store.').max(60);
const connectionId = z.string().trim().min(1, 'Select a Google Sheets connection.').max(60);

export const mappingSchema = z.object({
  columnIndex: z.number().int().min(0).max(MAX_COLUMN_INDEX),
  template: z.string().max(4000),
});

export const rowTemplateSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/),
    label: z.string().trim().min(1).max(80),
    // Canonical source shape — what the engine, the DB and the UI editor
    // use end to end.
    source: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('record') }),
        z.object({ kind: z.literal('collection'), path: z.string().trim().min(1).max(100) }),
      ])
      .optional(),
    // Legacy wire shape (sourceKind + collectionPath) — still accepted so
    // callers built against the original contract keep working.
    sourceKind: z.enum(['record', 'collection']).optional(),
    collectionPath: z.string().trim().max(100).optional().nullable(),
    unitExpression: z.string().max(600).optional().nullable(),
    mappings: z.array(mappingSchema).max(MAX_MAPPINGS_PER_WORKSHEET),
  })
  .refine((template) => template.source !== undefined || template.sourceKind != null, {
    message: 'Row template needs a source.',
  });

export const rowGenerationSchema = z.object({
  mode: z.enum(['RECORD', 'ITEMS', 'UNITS', 'CUSTOM']),
  templates: z.array(rowTemplateSchema).min(1).max(10),
});

export type RowTemplateInput = z.infer<typeof rowTemplateSchema>;
export type RowGenerationInput = z.infer<typeof rowGenerationSchema>;

/**
 * Converts the wire shape (sourceKind + collectionPath) into the engine's
 * canonical row-generation configuration. Pure; shared by the save command
 * and the preview query.
 */
export function normalizeRowGenerationInput(raw: RowGenerationInput): WorksheetRowGeneration {
  return {
    mode: raw.mode,
    templates: raw.templates.map((template) => ({
      id: template.id,
      label: template.label,
      // Canonical `source` passes through; the legacy wire shape converts.
      source: template.source
        ? template.source.kind === 'collection'
          ? { kind: 'collection', path: template.source.path }
          : { kind: 'record' }
        : template.sourceKind === 'collection'
          ? { kind: 'collection', path: template.collectionPath ?? '' }
          : { kind: 'record' },
      unitExpression: template.unitExpression && template.unitExpression.trim() !== '' ? template.unitExpression : null,
      mappings: template.mappings,
    })),
  };
}

export const saveDestinationSchema = z.object({
  storeId,
  destinationId: z.string().trim().max(60).optional().nullable(),
  connectionId,
  spreadsheetId: z.string().trim().min(1, 'Select a workbook.').max(200),
  worksheetId: z.number().int(),
  headerRow: z.number().int().min(0).max(1_000_000),
  dataStartRow: z.number().int().min(1).max(1_000_000),
  matchingColumnIndex: z.number().int().min(0).max(MAX_COLUMN_INDEX),
  mappings: z.array(mappingSchema).max(MAX_MAPPINGS_PER_WORKSHEET),
  keyColumnIndex: z.number().int().min(0).max(MAX_COLUMN_INDEX).optional().nullable(),
  rowGeneration: rowGenerationSchema.optional().nullable(),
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

export const enginePreviewSchema = z.object({
  storeId,
  connectionId,
  spreadsheetId: z.string().trim().min(1).max(200),
  worksheetId: z.number().int(),
  headerRow: z.number().int().min(0).max(1_000_000),
  dataStartRow: z.number().int().min(1).max(1_000_000),
  matchingColumnIndex: z.number().int().min(0).max(MAX_COLUMN_INDEX),
  keyColumnIndex: z.number().int().min(0).max(MAX_COLUMN_INDEX),
  rowGeneration: rowGenerationSchema,
  sampleOrderId: z.string().trim().min(1).max(60).optional().nullable(),
});
