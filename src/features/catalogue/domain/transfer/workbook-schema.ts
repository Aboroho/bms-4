/**
 * The product import/export workbook layout — the single definition of which
 * worksheets exist, which columns they have, and how cells are typed.
 *
 * Export writes exactly this shape and import reads exactly this shape, so a
 * workbook produced by this application always round-trips. The layout is
 * deliberately flat-per-worksheet (never one row per product with the whole
 * relationship graph flattened into it) and every worksheet carries a
 * workbook-local key (`P001`, `V001`, …) so relationships inside the file never
 * depend on database ids alone.
 *
 * Column definitions are data, not code: `PRODUCT_SHEET_COLUMNS` and friends
 * drive both the writer and the reader, which is what makes "the exported
 * workbook contains every required field" a testable statement.
 */

export type WorkbookColumnType =
  | 'text'
  | 'longText'
  | 'number'
  | 'integer'
  | 'money'
  | 'boolean'
  | 'id'
  | 'key';

export type WorkbookColumn = {
  /** Column header, exactly as written and as expected on import. */
  header: string;
  /** Canonical field name used by the parsed model. */
  field: string;
  type: WorkbookColumnType;
  /** Notes shown in the in-app format help. */
  description?: string;
  /** Never written unless the caller may see costs; never read without `costs.edit`. */
  cost?: boolean;
};

const key = (header: string, field = header, description?: string): WorkbookColumn => ({ header, field, type: 'key', description });
const id = (header: string, field: string, description?: string): WorkbookColumn => ({ header, field, type: 'id', description });
const text = (header: string, field: string, description?: string): WorkbookColumn => ({ header, field, type: 'text', description });
const longText = (header: string, field: string, description?: string): WorkbookColumn => ({ header, field, type: 'longText', description });
const number = (header: string, field: string, description?: string): WorkbookColumn => ({ header, field, type: 'number', description });
const integer = (header: string, field: string, description?: string): WorkbookColumn => ({ header, field, type: 'integer', description });
const money = (header: string, field: string, description?: string): WorkbookColumn => ({ header, field, type: 'money', description });
const boolean = (header: string, field: string, description?: string): WorkbookColumn => ({ header, field, type: 'boolean', description });

/** Worksheet names, exported and expected verbatim on import. */
export const WORKSHEET = {
  products: 'Products',
  variants: 'Variants',
  variantAttributes: 'Variant Attributes',
  productAttributes: 'Product Attributes',
  categoryAttributes: 'Category Attributes',
  images: 'Images',
  specifications: 'Specifications',
  tags: 'Tags',
  categories: 'Reference - Categories',
  brands: 'Reference - Brands',
  attributes: 'Reference - Attributes',
  categoryFields: 'Reference - Category Fields',
} as const;

export const WORKSHEET_ORDER: string[] = [
  WORKSHEET.products,
  WORKSHEET.variants,
  WORKSHEET.variantAttributes,
  WORKSHEET.productAttributes,
  WORKSHEET.categoryAttributes,
  WORKSHEET.images,
  WORKSHEET.specifications,
  WORKSHEET.tags,
  WORKSHEET.categories,
  WORKSHEET.brands,
  WORKSHEET.attributes,
  WORKSHEET.categoryFields,
];

/** Key prefixes used inside the workbook. Stable within one file. */
export const KEY_PREFIX = {
  product: 'P',
  variant: 'V',
  image: 'IMG',
  category: 'C',
  brand: 'B',
  attribute: 'A',
  attributeValue: 'AV',
  categoryField: 'CF',
  categoryFieldOption: 'CFO',
} as const;

export const PRODUCT_SHEET_COLUMNS: WorkbookColumn[] = [
  key('Product Key', 'key', 'Workbook-local key used by the other worksheets, e.g. P001.'),
  id('Product ID', 'id', 'Database id of the product in the exporting system. Import uses it as an idempotency check.'),
  text('Title', 'title'),
  text('Slug', 'slug'),
  text('Base SKU', 'baseSku'),
  text('Product Type', 'productType', 'REGULAR or VARIANT.'),
  text('Status', 'status', 'ACTIVE, INACTIVE or ARCHIVED. Imported products are created inactive unless Activate is chosen.'),
  id('Category ID', 'categoryId'),
  key('Category Key', 'categoryKey'),
  text('Category Name', 'categoryName'),
  id('Brand ID', 'brandId'),
  key('Brand Key', 'brandKey'),
  text('Brand Name', 'brandName'),
  longText('Short Description', 'shortDescription'),
  longText('Description', 'description'),
  longText('Short Description Content', 'shortDescriptionContent', 'Rich-text document (TipTap JSON).'),
  longText('Description Content', 'descriptionContent', 'Rich-text document (TipTap JSON).'),
  text('Selling Price', 'sellingPrice'),
  text('Discount Price', 'discountPrice'),
  { header: 'Current Cost', field: 'currentCost', type: 'money', cost: true, description: 'Cost of the product-level stock item. Only exported with costs.view.' },
  text('Barcode', 'barcode', 'Barcode of the product-level stock item (products without variants).'),
  number('Low Stock Threshold', 'lowStockThreshold'),
  boolean('Featured', 'isFeatured'),
  text('Primary Image', 'primaryImage'),
  text('SEO Title', 'seoTitle'),
  longText('SEO Description', 'seoDescription'),
  text('Social Title', 'socialTitle'),
  longText('Social Description', 'socialDescription'),
  text('Social Image', 'socialImage'),
  number('Weight (g)', 'weightGrams'),
  number('Length (mm)', 'productLengthMm'),
  number('Width (mm)', 'productWidthMm'),
  number('Height (mm)', 'productHeightMm'),
  number('Capacity (ml)', 'capacityMl'),
  number('Strap Drop (mm)', 'strapDropMm'),
  text('Country of Origin', 'countryOfOrigin'),
  number('Warranty (months)', 'warrantyMonths'),
  longText('Warranty Details', 'warrantyDetails'),
  longText('Size Guide Override', 'sizeGuideOverride', 'Product-owned size guide (JSON). Category size guides are never imported as product data.'),
  id('Product Stock Item ID', 'stockItemId', 'Database id of the product-level stock item.'),
];

export const VARIANT_SHEET_COLUMNS: WorkbookColumn[] = [
  key('Variant Key', 'key', 'Workbook-local key, e.g. V001.'),
  id('Variant ID', 'id', 'Database id of the product variant.'),
  key('Product Key', 'productKey'),
  id('Product ID', 'productId'),
  text('SKU', 'sku'),
  text('Barcode', 'barcode'),
  text('Label', 'label'),
  text('Selling Price', 'sellingPrice', 'Blank means the variant inherits the product selling price.'),
  text('Discount Price', 'discountPrice'),
  boolean('Discount Disabled', 'discountDisabled'),
  number('Low Stock Threshold', 'lowStockThreshold'),
  { header: 'Current Cost', field: 'currentCost', type: 'money', cost: true, description: 'Cost of this variant’s stock item. Only exported with costs.view.' },
  boolean('Active', 'isActive'),
  integer('Position', 'position'),
  text('Image URL', 'imageUrl'),
  id('Stock Item ID', 'stockItemId', 'Database id of the variant’s stock item.'),
];

export const VARIANT_ATTRIBUTE_SHEET_COLUMNS: WorkbookColumn[] = [
  key('Variant Key', 'variantKey'),
  id('Variant ID', 'variantId'),
  key('Product Key', 'productKey'),
  id('Attribute ID', 'attributeId'),
  key('Attribute Key', 'attributeKey'),
  text('Attribute Name', 'attributeName'),
  id('Attribute Value ID', 'attributeValueId'),
  key('Attribute Value Key', 'attributeValueKey'),
  text('Attribute Value', 'attributeValue'),
];

export const PRODUCT_ATTRIBUTE_SHEET_COLUMNS: WorkbookColumn[] = [
  key('Product Key', 'productKey'),
  id('Product ID', 'productId'),
  id('Attribute ID', 'attributeId'),
  key('Attribute Key', 'attributeKey'),
  text('Attribute Name', 'attributeName'),
  integer('Image Priority', 'imagePriority'),
  id('Attribute Value ID', 'attributeValueId'),
  key('Attribute Value Key', 'attributeValueKey'),
  text('Attribute Value', 'attributeValue'),
  text('Value Image URL', 'valueImageUrl'),
];

export const CATEGORY_ATTRIBUTE_SHEET_COLUMNS: WorkbookColumn[] = [
  key('Product Key', 'productKey'),
  id('Product ID', 'productId'),
  id('Category Attribute ID', 'categoryAttributeId'),
  key('Category Field Key', 'categoryFieldKey'),
  text('Field Name', 'name'),
  text('Input Type', 'inputType'),
  id('Selected Option ID', 'optionId'),
  key('Selected Option Key', 'optionKey'),
  text('Selected Option Value', 'optionValue'),
  text('Value', 'value'),
];

export const IMAGE_SHEET_COLUMNS: WorkbookColumn[] = [
  key('Image Key', 'key', 'Workbook-local key, e.g. IMG001.'),
  key('Product Key', 'productKey'),
  id('Product ID', 'productId'),
  text('Role', 'role', 'PRIMARY, GALLERY, VARIANT, ATTRIBUTE_VALUE or SOCIAL.'),
  integer('Position', 'position'),
  text('URL', 'url', 'Original media URL. Kept as a reference even when the image is embedded.'),
  text('Alt Text', 'alt'),
  key('Variant Key', 'variantKey'),
  id('Variant ID', 'variantId'),
  id('Attribute Value ID', 'attributeValueId'),
  key('Attribute Value Key', 'attributeValueKey'),
  text('Embedded', 'embedded', 'YES when the image binary is embedded next to this row.'),
  text('Embedded Format', 'embeddedFormat'),
];

export const SPECIFICATION_SHEET_COLUMNS: WorkbookColumn[] = [
  key('Product Key', 'productKey'),
  id('Product ID', 'productId'),
  text('Label', 'label'),
  text('Value', 'value'),
  integer('Position', 'position'),
];

export const TAG_SHEET_COLUMNS: WorkbookColumn[] = [
  key('Product Key', 'productKey'),
  id('Product ID', 'productId'),
  text('Label', 'label'),
];

export const CATEGORY_REFERENCE_COLUMNS: WorkbookColumn[] = [
  key('Category Key', 'key'),
  id('Category ID', 'id'),
  text('Name', 'name'),
  text('Slug', 'slug'),
  id('Parent Category ID', 'parentId'),
  key('Parent Category Key', 'parentKey'),
  text('Parent Category Name', 'parentName'),
  text('Hierarchy', 'hierarchy', 'Full path, e.g. Bags / Tote bags. Informational.'),
  boolean('Active', 'isActive'),
];

export const BRAND_REFERENCE_COLUMNS: WorkbookColumn[] = [
  key('Brand Key', 'key'),
  id('Brand ID', 'id'),
  text('Name', 'name'),
  text('Slug', 'slug'),
  boolean('Active', 'isActive'),
];

export const ATTRIBUTE_REFERENCE_COLUMNS: WorkbookColumn[] = [
  key('Attribute Key', 'attributeKey'),
  id('Attribute ID', 'attributeId'),
  text('Attribute Name', 'attributeName'),
  text('Attribute Slug', 'attributeSlug'),
  boolean('Supports Images', 'supportsImages'),
  boolean('Attribute Active', 'attributeIsActive'),
  key('Attribute Value Key', 'attributeValueKey'),
  id('Attribute Value ID', 'attributeValueId'),
  text('Attribute Value', 'attributeValue'),
  text('Attribute Value Slug', 'attributeValueSlug'),
  boolean('Value Active', 'attributeValueIsActive'),
];

export const CATEGORY_FIELD_REFERENCE_COLUMNS: WorkbookColumn[] = [
  key('Category Field Key', 'fieldKey'),
  id('Category Attribute ID', 'categoryAttributeId'),
  key('Category Key', 'categoryKey'),
  id('Category ID', 'categoryId'),
  text('Category Name', 'categoryName'),
  text('Field Name', 'name'),
  text('Input Type', 'inputType', 'TEXT, SELECT, NUMBER, BOOLEAN or DATE.'),
  boolean('Filterable', 'isFilterable'),
  boolean('Active', 'isActive'),
  integer('Position', 'position'),
  key('Option Key', 'optionKey'),
  id('Option ID', 'optionId'),
  text('Option Value', 'optionValue'),
];

/** Worksheet name -> its column definition, in workbook order. */
export const WORKSHEET_COLUMNS: Record<string, WorkbookColumn[]> = {
  [WORKSHEET.products]: PRODUCT_SHEET_COLUMNS,
  [WORKSHEET.variants]: VARIANT_SHEET_COLUMNS,
  [WORKSHEET.variantAttributes]: VARIANT_ATTRIBUTE_SHEET_COLUMNS,
  [WORKSHEET.productAttributes]: PRODUCT_ATTRIBUTE_SHEET_COLUMNS,
  [WORKSHEET.categoryAttributes]: CATEGORY_ATTRIBUTE_SHEET_COLUMNS,
  [WORKSHEET.images]: IMAGE_SHEET_COLUMNS,
  [WORKSHEET.specifications]: SPECIFICATION_SHEET_COLUMNS,
  [WORKSHEET.tags]: TAG_SHEET_COLUMNS,
  [WORKSHEET.categories]: CATEGORY_REFERENCE_COLUMNS,
  [WORKSHEET.brands]: BRAND_REFERENCE_COLUMNS,
  [WORKSHEET.attributes]: ATTRIBUTE_REFERENCE_COLUMNS,
  [WORKSHEET.categoryFields]: CATEGORY_FIELD_REFERENCE_COLUMNS,
};

/** Image roles written to the Images worksheet. */
export const IMAGE_ROLES = ['PRIMARY', 'GALLERY', 'VARIANT', 'ATTRIBUTE_VALUE', 'SOCIAL'] as const;
export type WorkbookImageRole = (typeof IMAGE_ROLES)[number];

/** Header row for a worksheet, honouring the cost-visibility projection. */
export function headersFor(worksheet: string, options: { includeCosts: boolean }): string[] {
  const columns = WORKSHEET_COLUMNS[worksheet] ?? [];
  return columns.filter((column) => options.includeCosts || !column.cost).map((column) => column.header);
}

export function columnsFor(worksheet: string, options: { includeCosts: boolean }): WorkbookColumn[] {
  const columns = WORKSHEET_COLUMNS[worksheet] ?? [];
  return columns.filter((column) => options.includeCosts || !column.cost);
}

/** `P001`, `V014`, … — stable, zero-padded, workbook-local. */
export function localKey(prefix: string, index: number): string {
  return `${prefix}${String(index + 1).padStart(3, '0')}`;
}
