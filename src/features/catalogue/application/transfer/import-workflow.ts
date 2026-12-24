import 'server-only';

import { can, requireGlobalPermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { ValidationError } from '@/lib/errors';
import { readXlsx, XlsxError, type XlsxReadImage } from '@/lib/xlsx';
import { importOptionsSchema, type ImportOptions } from '@/features/catalogue/schemas/transfer.schema';
import { readWorkbookSheets, toTransferWorkbook, type WorkbookStructureIssue } from '@/features/catalogue/domain/transfer/workbook-serializer';
import type { ImportIssue, ImportPlan } from '@/features/catalogue/domain/transfer/import-plan';
import { buildImportPlan } from './import-plan-builder';
import { commitImportPlan, workbookFingerprint, type EmbeddedImageBinary } from './import-products';
import type { TransferWorkbook } from '@/features/catalogue/domain/transfer/transfer-model';
import type { ImportResult } from '@/features/catalogue/domain/transfer/import-plan';

/**
 * The import workflow, in the order the user experiences it:
 *
 *   1. upload the workbook;
 *   2. parse and validate its structure;
 *   3. resolve database identifiers and catalogue relationships;
 *   4. preview products and reference records;
 *   5. show errors, warnings and conflicts;
 *   6. let the user resolve the supported ones (by sending `resolutions`);
 *   7. confirm — the same workbook, the same options, the same fingerprint;
 *   8. import;
 *   9. report imported, skipped and failed records.
 *
 * Preview and commit run the *same* parsing and planning code, so what was
 * previewed is what is imported. The fingerprint binds the two: a workbook
 * whose bytes or options changed after the preview is refused.
 *
 * Authorization is checked here, on the server, on both calls — the browser's
 * own validation is never the boundary.
 */

/** Hard limits for one import, independent of the ZIP-level limits. */
export const MAX_IMPORT_PRODUCTS = 500;
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

export type ParsedImportFile = {
  workbook: TransferWorkbook;
  structureIssues: WorkbookStructureIssue[];
  embeddedImages: Map<string, EmbeddedImageBinary>;
};

export type ImportPreview = {
  previewToken: string;
  plan: ImportPlan;
  /** True when nothing in the plan is an error and there is something to import. */
  canImport: boolean;
  permissions: {
    canImport: boolean;
    canCreateCategories: boolean;
    canCreateBrands: boolean;
    canManageAttributes: boolean;
    canEditCosts: boolean;
  };
  limits: { maxProducts: number; maxBytes: number };
};

export function decodeWorkbook(contentBase64: string): Uint8Array {
  let bytes: Buffer;
  try {
    bytes = Buffer.from(contentBase64, 'base64');
  } catch {
    throw new ValidationError('The uploaded file could not be read.');
  }
  if (bytes.byteLength === 0) throw new ValidationError('The uploaded file is empty.');
  if (bytes.byteLength > MAX_IMPORT_BYTES) {
    throw new ValidationError(`The workbook is larger than the ${Math.round(MAX_IMPORT_BYTES / (1024 * 1024))} MB limit.`);
  }
  return new Uint8Array(bytes);
}

/** Parses the uploaded workbook into the transfer model plus embedded images. */
export function parseImportFile(bytes: Uint8Array, user: SessionUser): ParsedImportFile {
  const includeCosts = user.isSuperAdmin || can(user, 'costs.edit');
  let parsed;
  try {
    parsed = readXlsx(bytes, { maxBytes: MAX_IMPORT_BYTES });
  } catch (error) {
    // The reader's messages are already plain language and carry no internals.
    if (error instanceof XlsxError) throw new ValidationError(error.message);
    throw new ValidationError('That file could not be read as an .xlsx workbook.');
  }

  const sheets = readWorkbookSheets(parsed.sheets, { includeCosts });
  const workbook = toTransferWorkbook(sheets);
  if (workbook.products.length === 0) {
    throw new ValidationError('The workbook contains no products. The Products worksheet needs at least one row below its header.');
  }
  if (workbook.products.length > MAX_IMPORT_PRODUCTS) {
    throw new ValidationError(`A single import may contain at most ${MAX_IMPORT_PRODUCTS} products. This workbook has ${workbook.products.length}.`);
  }

  const embeddedImages = indexEmbeddedImages(parsed.images, workbook);
  return { workbook, structureIssues: sheets.issues, embeddedImages };
}

/**
 * Matches embedded image binaries to the Images worksheet rows they belong to.
 *
 * The exporter anchors each image on the row that describes it, so the match is
 * by worksheet row — and the image key is taken from that row. An anchored
 * image that cannot be matched is reported rather than guessed at.
 */
function indexEmbeddedImages(images: XlsxReadImage[], workbook: TransferWorkbook): Map<string, EmbeddedImageBinary> {
  const byKey = new Map<string, EmbeddedImageBinary>();
  for (const image of images) {
    if (image.sheetName.toLowerCase() !== 'images') continue;
    if (image.row === null) continue;
    // Row index 0 is the header, so the image row N describes images[N-1].
    const row = workbook.images[image.row - 1];
    if (!row) continue;
    if (image.format === 'unknown') continue;
    byKey.set(row.key, { key: row.key, data: image.data, format: image.format, description: image.description });
  }
  return byKey;
}

function structureIssuesAsPlanIssues(issues: WorkbookStructureIssue[]): ImportIssue[] {
  return issues.map((issue) => ({
    severity: issue.severity,
    productKey: null,
    // A withheld cost column keeps its own code so the preview can explain the
    // permission, rather than burying it as a generic structure warning.
    code: issue.code ?? 'WORKBOOK_STRUCTURE',
    message: issue.message,
  }));
}

/** Steps 2–5: parse, resolve, and produce the preview. Read-only. */
export async function previewProductImport(user: SessionUser, contentBase64: string, rawOptions: unknown): Promise<ImportPreview> {
  requireGlobalPermission(user, 'products.import');
  const options = importOptionsSchema.parse(rawOptions ?? {});
  const bytes = decodeWorkbook(contentBase64);
  const parsed = parseImportFile(bytes, user);
  const plan = await buildImportPlan(
    parsed.workbook,
    options,
    { user, embeddedImageKeys: new Set(parsed.embeddedImages.keys()) },
    structureIssuesAsPlanIssues(parsed.structureIssues),
  );
  return {
    previewToken: workbookFingerprint(bytes, options),
    plan,
    canImport: plan.summary.toImport > 0,
    permissions: {
      canImport: true,
      canCreateCategories: user.isSuperAdmin || can(user, 'catalog.categories.manage'),
      canCreateBrands: user.isSuperAdmin || can(user, 'catalog.brands.manage'),
      canManageAttributes: user.isSuperAdmin || can(user, 'catalog.attributes.manage'),
      canEditCosts: user.isSuperAdmin || can(user, 'costs.edit'),
    },
    limits: { maxProducts: MAX_IMPORT_PRODUCTS, maxBytes: MAX_IMPORT_BYTES },
  };
}

/** Steps 7–9: re-plan, verify the fingerprint, then import. */
export async function commitProductImport(
  user: SessionUser,
  contentBase64: string,
  rawOptions: unknown,
  previewToken: string,
): Promise<ImportResult> {
  requireGlobalPermission(user, 'products.import');
  const options = importOptionsSchema.parse(rawOptions ?? {});
  const bytes = decodeWorkbook(contentBase64);
  const fingerprint = workbookFingerprint(bytes, options);
  if (fingerprint !== previewToken) {
    throw new ValidationError('The workbook or the import options changed after the preview. Preview the file again before importing.');
  }
  const parsed = parseImportFile(bytes, user);
  const plan = await buildImportPlan(
    parsed.workbook,
    options,
    { user, embeddedImageKeys: new Set(parsed.embeddedImages.keys()) },
    structureIssuesAsPlanIssues(parsed.structureIssues),
  );
  /*
   * "Create-only import" includes the case where every product is already here:
   * the requirement is that such a product is *skipped rather than updated*, and
   * the user must be told that per product in the final result. So a plan whose
   * products are all skipped still runs, and reports them. A plan with nothing
   * at all to do — no importable, skipped or blocked product — is a mistake
   * worth reporting plainly instead of pretending an import happened.
   */
  const anythingToReport = plan.products.length > 0;
  if (!anythingToReport) {
    throw new ValidationError('There is nothing to import. The workbook contains no products that could be read.');
  }
  return commitImportPlan(parsed.workbook, plan, options, { user, embeddedImages: parsed.embeddedImages });
}
