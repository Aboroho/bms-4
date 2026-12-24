/**
 * Converts between the transfer model and worksheet rows.
 *
 * One definition per worksheet, used by the exporter to write rows and by the
 * importer to read them, so a column can never drift between the two
 * directions. Cell typing lives here too: money is written as text with two
 * decimals so no precision is lost through a float, ids and barcodes are
 * written as text so Excel cannot mangle a 13-digit barcode into 2E+12, and
 * booleans are written as TRUE/FALSE.
 */

import type { XlsxCell } from '@/lib/xlsx';
import {
  columnsFor,
  headersFor,
  WORKSHEET,
  WORKSHEET_COLUMNS,
  type WorkbookColumn,
} from './workbook-schema';
import {
  emptyTransferWorkbook,
  type TransferAttributeReference,
  type TransferBrandReference,
  type TransferCategoryAttribute,
  type TransferCategoryFieldReference,
  type TransferCategoryReference,
  type TransferImage,
  type TransferImageRole,
  type TransferProduct,
  type TransferProductAttribute,
  type TransferProductStatus,
  type TransferProductType,
  type TransferSpecification,
  type TransferTag,
  type TransferVariant,
  type TransferVariantAttribute,
  type TransferWorkbook,
} from './transfer-model';

/* -------------------------------------------------------------------------- */
/* Writing                                                                    */
/* -------------------------------------------------------------------------- */

export type SerializedWorkbook = {
  sheets: Array<{ name: string; rows: XlsxCell[][]; columnWidths: number[] }>;
};

/** Text columns are wide enough to read; long text is capped so files stay sane. */
function widthFor(column: WorkbookColumn): number {
  if (column.type === 'longText') return 40;
  if (column.type === 'key') return 14;
  if (column.type === 'id') return 28;
  if (column.type === 'money' || column.type === 'number' || column.type === 'integer') return 16;
  return 24;
}

function toCell(column: WorkbookColumn, value: unknown): XlsxCell {
  if (value === null || value === undefined) return null;
  switch (column.type) {
    case 'number':
    case 'integer': {
      const parsed = typeof value === 'number' ? value : Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
    case 'boolean':
      return value === true || value === 'TRUE' || value === 'true' || value === 1 ? 'TRUE' : 'FALSE';
    // Money, ids, barcodes and keys are always written as text: a numeric cell
    // would drop a trailing zero from 750.00 and turn a barcode into 2.0E+12.
    default: {
      const text = typeof value === 'string' ? value : String(value);
      return text.length === 0 ? null : text;
    }
  }
}

function sheetFor(
  worksheet: string,
  records: Array<Record<string, unknown>>,
  includeCosts: boolean,
): { name: string; rows: XlsxCell[][]; columnWidths: number[] } {
  const columns = columnsFor(worksheet, { includeCosts });
  const rows: XlsxCell[][] = [headersFor(worksheet, { includeCosts })];
  for (const record of records) {
    rows.push(columns.map((column) => toCell(column, record[column.field])));
  }
  return { name: worksheet, rows, columnWidths: columns.map(widthFor) };
}

/** Model -> worksheet rows, in the fixed worksheet order. */
export function serializeWorkbook(workbook: TransferWorkbook, options: { includeCosts: boolean }): SerializedWorkbook {
  const includeCosts = options.includeCosts;
  return {
    sheets: [
      sheetFor(WORKSHEET.products, workbook.products as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.variants, workbook.variants as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.variantAttributes, workbook.variantAttributes as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.productAttributes, workbook.productAttributes as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.categoryAttributes, workbook.categoryAttributes as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.images, workbook.images as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.specifications, workbook.specifications as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.tags, workbook.tags as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.categories, workbook.categories as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.brands, workbook.brands as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.attributes, workbook.attributes as unknown as Array<Record<string, unknown>>, includeCosts),
      sheetFor(WORKSHEET.categoryFields, workbook.categoryFields as unknown as Array<Record<string, unknown>>, includeCosts),
    ],
  };
}

/* -------------------------------------------------------------------------- */
/* Reading                                                                    */
/* -------------------------------------------------------------------------- */

export type WorksheetRow = Record<string, string | null>;

/** A structural problem found while reading a workbook, before any domain rule. */
export type WorkbookStructureIssue = {
  severity: 'error' | 'warning';
  worksheet: string | null;
  message: string;
  /** Set when the issue has a meaning beyond "this column is odd", e.g. COST_PERMISSION. */
  code?: string;
};

export type ParsedWorksheet = {
  name: string;
  /** Field name -> raw cell text, one entry per data row (header excluded). */
  rows: Array<{ rowNumber: number; values: WorksheetRow }>;
  /** Columns the file declared that this application does not know about. */
  unknownColumns: string[];
  /** Columns this application expects that the file does not declare. */
  missingColumns: string[];
};

export type ParsedWorkbookSheets = {
  worksheets: Map<string, ParsedWorksheet>;
  issues: WorkbookStructureIssue[];
};

function cellText(cell: XlsxCell): string | null {
  if (cell === null || cell === undefined) return null;
  if (typeof cell === 'number') {
    // Numbers come back from the workbook as IEEE doubles. Rendering them with
    // up to 10 significant fraction digits preserves every value the exporter
    // writes and the decimals a person types into a price column.
    const text = Number.isInteger(cell) ? String(cell) : cell.toFixed(10).replace(/\.?0+$/, '');
    return text;
  }
  if (typeof cell === 'boolean') return cell ? 'TRUE' : 'FALSE';
  const text = String(cell).trim();
  return text.length === 0 ? null : text;
}

function normalizeHeader(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Reads every known worksheet out of the parsed workbook, reporting structure issues. */
export function readWorkbookSheets(sheets: Array<{ name: string; rows: XlsxCell[][] }>, options: { includeCosts: boolean }): ParsedWorkbookSheets {
  const issues: WorkbookStructureIssue[] = [];
  const worksheets = new Map<string, ParsedWorksheet>();
  const byName = new Map(sheets.map((sheet) => [normalizeHeader(sheet.name), sheet]));

  const productsSheet = byName.get(normalizeHeader(WORKSHEET.products));
  if (!productsSheet) {
    issues.push({ severity: 'error', worksheet: null, message: `The workbook must contain a worksheet named “${WORKSHEET.products}”.` });
  }

  for (const worksheet of Object.values(WORKSHEET)) {
    const sheet = byName.get(normalizeHeader(worksheet));
    if (!sheet) {
      // Only the Products worksheet is mandatory; the rest may legitimately be
      // absent in a workbook a person built by hand.
      if (worksheet !== WORKSHEET.products) continue;
      continue;
    }
    const expected = columnsFor(worksheet, { includeCosts: options.includeCosts });
    const headerRow = (sheet.rows[0] ?? []).map((cell) => (cellText(cell) ?? ''));
    const headerIndex = new Map<string, number>();
    headerRow.forEach((header, index) => {
      if (header) headerIndex.set(normalizeHeader(header), index);
    });

    const known = new Set(expected.map((column) => normalizeHeader(column.header)));
    /*
     * A cost column is a *declared* column that this reader deliberately does not
     * read when the caller may not edit costs. It must never be reported as an
     * "unrecognised column": that would imply the format is broken, when in fact
     * the value was withheld on purpose and the user needs to be told why.
     */
    const withheldCostColumns = options.includeCosts
      ? []
      : WORKSHEET_COLUMNS[worksheet].filter((column) => column.cost).map((column) => column.header);
    const withheldSet = new Set(withheldCostColumns.map(normalizeHeader));
    const costColumnsPresent = headerRow.filter((header) => header && withheldSet.has(normalizeHeader(header)));
    const unknownColumns = headerRow.filter((header) => header && !known.has(normalizeHeader(header)) && !withheldSet.has(normalizeHeader(header)));
    const missingColumns = expected
      // The cost column is optional: a workbook exported without costs is valid.
      .filter((column) => !column.cost)
      .filter((column) => !headerIndex.has(normalizeHeader(column.header)))
      .map((column) => column.header);

    if (worksheet === WORKSHEET.products) {
      for (const required of ['Product Key', 'Title', 'Base SKU', 'Product Type']) {
        if (!headerIndex.has(normalizeHeader(required))) {
          issues.push({ severity: 'error', worksheet, message: `The “${worksheet}” worksheet is missing the required column “${required}”.` });
        }
      }
    }
    if (unknownColumns.length > 0) {
      issues.push({
        severity: 'warning',
        worksheet,
        message: `Ignored ${unknownColumns.length} unrecognised column(s): ${unknownColumns.slice(0, 6).join(', ')}${unknownColumns.length > 6 ? '…' : ''}.`,
      });
    }
    if (costColumnsPresent.length > 0) {
      issues.push({
        severity: 'warning',
        worksheet,
        code: 'COST_PERMISSION',
        message: `Cost values in this workbook were ignored: setting a cost needs the “Edit current cost” permission. The products will be imported without costs.`,
      });
    }

    const rows: ParsedWorksheet['rows'] = [];
    for (let index = 1; index < sheet.rows.length; index += 1) {
      const source = sheet.rows[index] ?? [];
      const values: WorksheetRow = {};
      let hasValue = false;
      for (const column of expected) {
        const position = headerIndex.get(normalizeHeader(column.header));
        if (position === undefined) {
          values[column.field] = null;
          continue;
        }
        const text = cellText(source[position] ?? null);
        values[column.field] = text;
        if (text !== null) hasValue = true;
      }
      if (!hasValue) continue; // blank row
      rows.push({ rowNumber: index + 1, values });
    }
    worksheets.set(worksheet, { name: worksheet, rows, unknownColumns, missingColumns });
  }

  for (const sheet of sheets) {
    const known = Object.values(WORKSHEET).some((worksheet) => normalizeHeader(worksheet) === normalizeHeader(sheet.name));
    if (!known) {
      issues.push({ severity: 'warning', worksheet: sheet.name, message: `Worksheet “${sheet.name}” is not part of the product workbook format and was ignored.` });
    }
  }

  return { worksheets, issues };
}

/* -------------------------------------------------------------------------- */
/* Row -> model coercion                                                      */
/* -------------------------------------------------------------------------- */

function textOf(row: WorksheetRow, field: string): string | null {
  const value = row[field];
  return value === null || value === undefined || value === '' ? null : value;
}

function requiredText(row: WorksheetRow, field: string): string {
  return textOf(row, field) ?? '';
}

function requiredTextOrNull(row: WorksheetRow, field: string): string | null {
  return textOf(row, field);
}

function numberOf(row: WorksheetRow, field: string): number | null {
  const value = textOf(row, field);
  if (value === null) return null;
  const parsed = Number(value.replace(/,/g, ''));
  return Number.isFinite(parsed) ? parsed : null;
}

function integerOf(row: WorksheetRow, field: string, fallback = 0): number {
  const value = numberOf(row, field);
  return value === null ? fallback : Math.trunc(value);
}

function booleanOf(row: WorksheetRow, field: string, fallback = false): boolean {
  const value = textOf(row, field);
  if (value === null) return fallback;
  const normalized = value.toLowerCase();
  if (['true', 'yes', 'y', '1'].includes(normalized)) return true;
  if (['false', 'no', 'n', '0'].includes(normalized)) return false;
  return fallback;
}

function moneyText(row: WorksheetRow, field: string): string | null {
  const value = textOf(row, field);
  if (value === null) return null;
  const cleaned = value.replace(/[,\s]/g, '');
  return cleaned.length === 0 ? null : cleaned;
}

function jsonText(row: WorksheetRow, field: string): string | null {
  const value = textOf(row, field);
  return value === null ? null : value;
}

/** Builds the transfer model from parsed worksheets. */
export function toTransferWorkbook(parsed: ParsedWorkbookSheets): TransferWorkbook {
  const workbook = emptyTransferWorkbook();
  const rowsOf = (worksheet: string) => parsed.worksheets.get(worksheet)?.rows ?? [];

  workbook.products = rowsOf(WORKSHEET.products).map(({ values }): TransferProduct => ({
    key: requiredText(values, 'key'),
    id: textOf(values, 'id'),
    title: requiredText(values, 'title'),
    slug: textOf(values, 'slug') ?? '',
    baseSku: requiredText(values, 'baseSku'),
    productType: (textOf(values, 'productType') ?? '').toUpperCase() as TransferProductType | '',
    status: (textOf(values, 'status') ?? '').toUpperCase() as TransferProductStatus | '',
    categoryId: textOf(values, 'categoryId'),
    categoryKey: textOf(values, 'categoryKey'),
    categoryName: textOf(values, 'categoryName'),
    brandId: textOf(values, 'brandId'),
    brandKey: textOf(values, 'brandKey'),
    brandName: textOf(values, 'brandName'),
    shortDescription: textOf(values, 'shortDescription'),
    description: textOf(values, 'description'),
    shortDescriptionContent: jsonText(values, 'shortDescriptionContent'),
    descriptionContent: jsonText(values, 'descriptionContent'),
    sellingPrice: moneyText(values, 'sellingPrice') ?? '',
    discountPrice: moneyText(values, 'discountPrice'),
    currentCost: moneyText(values, 'currentCost'),
    barcode: textOf(values, 'barcode'),
    lowStockThreshold: numberOf(values, 'lowStockThreshold'),
    isFeatured: booleanOf(values, 'isFeatured', false),
    primaryImage: textOf(values, 'primaryImage'),
    seoTitle: textOf(values, 'seoTitle'),
    seoDescription: textOf(values, 'seoDescription'),
    socialTitle: textOf(values, 'socialTitle'),
    socialDescription: textOf(values, 'socialDescription'),
    socialImage: textOf(values, 'socialImage'),
    weightGrams: numberOf(values, 'weightGrams'),
    productLengthMm: numberOf(values, 'productLengthMm'),
    productWidthMm: numberOf(values, 'productWidthMm'),
    productHeightMm: numberOf(values, 'productHeightMm'),
    capacityMl: numberOf(values, 'capacityMl'),
    strapDropMm: numberOf(values, 'strapDropMm'),
    countryOfOrigin: textOf(values, 'countryOfOrigin'),
    warrantyMonths: numberOf(values, 'warrantyMonths'),
    warrantyDetails: textOf(values, 'warrantyDetails'),
    sizeGuideOverride: jsonText(values, 'sizeGuideOverride'),
    stockItemId: textOf(values, 'stockItemId'),
  }));

  workbook.variants = rowsOf(WORKSHEET.variants).map(({ values }): TransferVariant => ({
    key: requiredText(values, 'key'),
    id: textOf(values, 'id'),
    productKey: requiredText(values, 'productKey'),
    productId: textOf(values, 'productId'),
    sku: requiredText(values, 'sku'),
    barcode: textOf(values, 'barcode'),
    label: textOf(values, 'label') ?? '',
    sellingPrice: moneyText(values, 'sellingPrice'),
    discountPrice: moneyText(values, 'discountPrice'),
    discountDisabled: booleanOf(values, 'discountDisabled', false),
    lowStockThreshold: numberOf(values, 'lowStockThreshold'),
    currentCost: moneyText(values, 'currentCost'),
    isActive: booleanOf(values, 'isActive', true),
    position: integerOf(values, 'position', 0),
    imageUrl: textOf(values, 'imageUrl'),
    stockItemId: textOf(values, 'stockItemId'),
  }));

  workbook.variantAttributes = rowsOf(WORKSHEET.variantAttributes).map(({ values }): TransferVariantAttribute => ({
    variantKey: requiredText(values, 'variantKey'),
    variantId: textOf(values, 'variantId'),
    productKey: requiredText(values, 'productKey'),
    attributeId: textOf(values, 'attributeId'),
    attributeKey: textOf(values, 'attributeKey'),
    attributeName: textOf(values, 'attributeName'),
    attributeValueId: textOf(values, 'attributeValueId'),
    attributeValueKey: textOf(values, 'attributeValueKey'),
    attributeValue: textOf(values, 'attributeValue'),
  }));

  workbook.productAttributes = rowsOf(WORKSHEET.productAttributes).map(({ values }): TransferProductAttribute => ({
    productKey: requiredText(values, 'productKey'),
    productId: textOf(values, 'productId'),
    attributeId: textOf(values, 'attributeId'),
    attributeKey: textOf(values, 'attributeKey'),
    attributeName: textOf(values, 'attributeName'),
    imagePriority: integerOf(values, 'imagePriority', 0),
    attributeValueId: textOf(values, 'attributeValueId'),
    attributeValueKey: textOf(values, 'attributeValueKey'),
    attributeValue: textOf(values, 'attributeValue'),
    valueImageUrl: textOf(values, 'valueImageUrl'),
  }));

  workbook.categoryAttributes = rowsOf(WORKSHEET.categoryAttributes).map(({ values }): TransferCategoryAttribute => ({
    productKey: requiredText(values, 'productKey'),
    productId: textOf(values, 'productId'),
    categoryAttributeId: textOf(values, 'categoryAttributeId'),
    categoryFieldKey: textOf(values, 'categoryFieldKey'),
    name: textOf(values, 'name'),
    inputType: textOf(values, 'inputType'),
    optionId: textOf(values, 'optionId'),
    optionKey: textOf(values, 'optionKey'),
    optionValue: textOf(values, 'optionValue'),
    value: textOf(values, 'value') ?? '',
  }));

  workbook.images = rowsOf(WORKSHEET.images).map(({ values }): TransferImage => ({
    key: requiredText(values, 'key'),
    productKey: requiredText(values, 'productKey'),
    productId: textOf(values, 'productId'),
    role: (textOf(values, 'role') ?? '').toUpperCase() as TransferImageRole,
    position: integerOf(values, 'position', 0),
    url: textOf(values, 'url') ?? '',
    alt: textOf(values, 'alt'),
    variantKey: textOf(values, 'variantKey'),
    variantId: textOf(values, 'variantId'),
    attributeValueId: textOf(values, 'attributeValueId'),
    attributeValueKey: textOf(values, 'attributeValueKey'),
    embedded: booleanOf(values, 'embedded', false),
    embeddedFormat: textOf(values, 'embeddedFormat'),
  }));

  workbook.specifications = rowsOf(WORKSHEET.specifications).map(({ values }): TransferSpecification => ({
    productKey: requiredText(values, 'productKey'),
    productId: textOf(values, 'productId'),
    label: requiredText(values, 'label'),
    value: requiredText(values, 'value'),
    position: integerOf(values, 'position', 0),
  }));

  workbook.tags = rowsOf(WORKSHEET.tags).map(({ values }): TransferTag => ({
    productKey: requiredText(values, 'productKey'),
    productId: textOf(values, 'productId'),
    label: requiredText(values, 'label'),
  }));

  workbook.categories = rowsOf(WORKSHEET.categories).map(({ values }): TransferCategoryReference => ({
    key: requiredText(values, 'key'),
    id: textOf(values, 'id'),
    name: requiredText(values, 'name'),
    slug: textOf(values, 'slug') ?? '',
    parentId: textOf(values, 'parentId'),
    parentKey: textOf(values, 'parentKey'),
    parentName: textOf(values, 'parentName'),
    hierarchy: textOf(values, 'hierarchy'),
    isActive: booleanOf(values, 'isActive', true),
  }));

  workbook.brands = rowsOf(WORKSHEET.brands).map(({ values }): TransferBrandReference => ({
    key: requiredText(values, 'key'),
    id: textOf(values, 'id'),
    name: requiredText(values, 'name'),
    slug: textOf(values, 'slug') ?? '',
    isActive: booleanOf(values, 'isActive', true),
  }));

  workbook.attributes = rowsOf(WORKSHEET.attributes).map(({ values }): TransferAttributeReference => ({
    attributeKey: textOf(values, 'attributeKey'),
    attributeId: textOf(values, 'attributeId'),
    attributeName: requiredText(values, 'attributeName'),
    attributeSlug: textOf(values, 'attributeSlug') ?? '',
    supportsImages: booleanOf(values, 'supportsImages', false),
    attributeIsActive: booleanOf(values, 'attributeIsActive', true),
    attributeValueKey: textOf(values, 'attributeValueKey') ?? '',
    attributeValueId: textOf(values, 'attributeValueId'),
    attributeValue: textOf(values, 'attributeValue') ?? '',
    attributeValueSlug: textOf(values, 'attributeValueSlug') ?? '',
    attributeValueIsActive: booleanOf(values, 'attributeValueIsActive', true),
  }));

  workbook.categoryFields = rowsOf(WORKSHEET.categoryFields).map(({ values }): TransferCategoryFieldReference => ({
    fieldKey: requiredText(values, 'fieldKey'),
    categoryAttributeId: textOf(values, 'categoryAttributeId'),
    categoryKey: textOf(values, 'categoryKey'),
    categoryId: textOf(values, 'categoryId'),
    categoryName: textOf(values, 'categoryName'),
    name: requiredText(values, 'name'),
    inputType: (textOf(values, 'inputType') ?? 'TEXT').toUpperCase(),
    isFilterable: booleanOf(values, 'isFilterable', true),
    isActive: booleanOf(values, 'isActive', true),
    position: integerOf(values, 'position', 0),
    optionKey: textOf(values, 'optionKey'),
    optionId: textOf(values, 'optionId'),
    optionValue: textOf(values, 'optionValue'),
  }));

  return workbook;
}
