import { z } from 'zod';

/**
 * Input contracts for product export and import.
 *
 * Both workflows are server-authorized and re-validated on the server no matter
 * what the browser already checked, so these schemas are the real boundary —
 * not a convenience.
 */

export const productExportFilterSchema = z.object({
  kind: z.enum(['ALL', 'SELECTED', 'FILTERED']),
  productIds: z.array(z.string().trim().min(1).max(64)).max(2000).optional(),
  q: z.string().trim().max(120).optional(),
  status: z.enum(['ALL', 'ACTIVE', 'INACTIVE', 'ARCHIVED']).optional(),
  productType: z.enum(['ALL', 'REGULAR', 'VARIANT']).optional(),
  categoryId: z.string().trim().min(1).max(64).optional(),
  brandId: z.string().trim().min(1).max(64).optional(),
  includeImages: z.boolean().optional(),
});

export type ProductExportFilterInput = z.infer<typeof productExportFilterSchema>;

/**
 * How a conflict found in the preview is resolved before the import runs.
 *
 * Only resolutions this application can honour are accepted — there is no
 * "force" flag, and nothing here can overwrite an existing record.
 */
export const importResolutionSchema = z.discriminatedUnion('kind', [
  /** Use a different SKU than the one in the workbook. */
  z.object({ kind: z.literal('RENAME_SKU'), productKey: z.string().min(1).max(32), sku: z.string().trim().min(2).max(80).regex(/^[A-Za-z0-9._-]+$/, 'Use letters, numbers, dot, dash or underscore only') }),
  /** Generate a fresh barcode instead of the conflicting or invalid one. */
  z.object({ kind: z.literal('REGENERATE_BARCODE'), productKey: z.string().min(1).max(32), variantKey: z.string().min(1).max(32).nullish() }),
  /** Map a workbook catalogue definition onto an existing one in this database. */
  z.object({
    kind: z.literal('MAP_CATEGORY'),
    productKey: z.string().min(1).max(32),
    categoryId: z.string().trim().min(1).max(64),
  }),
  z.object({ kind: z.literal('MAP_BRAND'), productKey: z.string().min(1).max(32), brandId: z.string().trim().min(1).max(64) }),
  z.object({
    kind: z.literal('MAP_ATTRIBUTE'),
    attributeKey: z.string().trim().min(1).max(32),
    attributeId: z.string().trim().min(1).max(64),
  }),
  z.object({
    kind: z.literal('MAP_ATTRIBUTE_VALUE'),
    attributeValueKey: z.string().trim().min(1).max(32),
    attributeValueId: z.string().trim().min(1).max(64),
  }),
  /** Create a missing shared definition (permission-checked on the server). */
  z.object({ kind: z.literal('CREATE_CATEGORY'), categoryKey: z.string().trim().min(1).max(32) }),
  z.object({ kind: z.literal('CREATE_BRAND'), brandKey: z.string().trim().min(1).max(32) }),
  /** Leave this product out of the import. */
  z.object({ kind: z.literal('SKIP_PRODUCT'), productKey: z.string().min(1).max(32) }),
]);

export type ImportResolution = z.infer<typeof importResolutionSchema>;

export const importOptionsSchema = z.object({
  /** Import products as ACTIVE instead of the safer default INACTIVE. */
  activate: z.boolean().default(false),
  /** Product keys to import; omitted means every product in the workbook. */
  includeProductKeys: z.array(z.string().trim().min(1).max(32)).max(2000).optional(),
  resolutions: z.array(importResolutionSchema).max(2000).default([]),
});

export type ImportOptions = z.infer<typeof importOptionsSchema>;

export const importWorkbookPayloadSchema = z.object({
  /** Base64 workbook bytes. Size is enforced again after decoding. */
  fileName: z.string().trim().min(1).max(200),
  contentBase64: z.string().min(8).max(40 * 1024 * 1024),
  options: importOptionsSchema.default({ activate: false, resolutions: [] }),
});

export const importCommitPayloadSchema = importWorkbookPayloadSchema.extend({
  /**
   * Fingerprint returned by the preview. The server refuses to import a
   * workbook whose content changed after it was previewed, so a stale or
   * swapped file can never slip past the checks the user actually saw.
   */
  previewToken: z.string().min(8).max(200),
});
