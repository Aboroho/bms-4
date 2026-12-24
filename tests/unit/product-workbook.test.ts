import { describe, expect, it } from 'vitest';
import { writeXlsx, readXlsx } from '@/lib/xlsx';
import {
  KEY_PREFIX,
  PRODUCT_SHEET_COLUMNS,
  VARIANT_SHEET_COLUMNS,
  WORKSHEET,
  WORKSHEET_COLUMNS,
  WORKSHEET_ORDER,
  columnsFor,
  headersFor,
  localKey,
} from '@/features/catalogue/domain/transfer/workbook-schema';
import { readWorkbookSheets, serializeWorkbook, toTransferWorkbook } from '@/features/catalogue/domain/transfer/workbook-serializer';
import { emptyTransferWorkbook, type TransferWorkbook } from '@/features/catalogue/domain/transfer/transfer-model';

/**
 * The workbook layout itself: which worksheets exist, that every required field
 * has a column, that cost columns exist only when the caller may see costs, and
 * that the model survives a real write/read round-trip.
 */

const fullWorkbook = (): TransferWorkbook => ({
  products: [
    {
      key: 'P001', id: 'prod_1', title: 'Leather tote', slug: 'leather-tote', baseSku: 'TOTE-1', productType: 'VARIANT', status: 'ACTIVE',
      categoryId: 'cat_1', categoryKey: 'C001', categoryName: 'Bags', brandId: 'brand_1', brandKey: 'B001', brandName: 'Acme',
      shortDescription: 'Short.', description: 'Long.', shortDescriptionContent: '{"type":"doc"}', descriptionContent: '{"type":"doc"}',
      sellingPrice: '1500.00', discountPrice: '1400.00', currentCost: '900.00', barcode: null, lowStockThreshold: 3, isFeatured: true,
      primaryImage: '/api/uploads/primary.png', seoTitle: 'SEO', seoDescription: 'SEO desc', socialTitle: 'Social', socialDescription: 'Social desc',
      socialImage: '/api/uploads/social.png', weightGrams: 480, productLengthMm: 300, productWidthMm: 200, productHeightMm: 100,
      capacityMl: 500, strapDropMm: 250, countryOfOrigin: 'Bangladesh', warrantyMonths: 12, warrantyDetails: 'One year',
      sizeGuideOverride: '{"chart":{}}', stockItemId: null,
    },
    {
      key: 'P002', id: 'prod_2', title: 'Simple mug', slug: 'simple-mug', baseSku: 'MUG-1', productType: 'REGULAR', status: 'INACTIVE',
      categoryId: 'cat_1', categoryKey: 'C001', categoryName: 'Bags', brandId: null, brandKey: null, brandName: null,
      shortDescription: null, description: null, shortDescriptionContent: null, descriptionContent: null,
      sellingPrice: '300.00', discountPrice: null, currentCost: '150.00', barcode: '2000000000018', lowStockThreshold: null, isFeatured: false,
      primaryImage: null, seoTitle: null, seoDescription: null, socialTitle: null, socialDescription: null,
      socialImage: null, weightGrams: null, productLengthMm: null, productWidthMm: null, productHeightMm: null,
      capacityMl: null, strapDropMm: null, countryOfOrigin: null, warrantyMonths: null, warrantyDetails: null,
      sizeGuideOverride: null, stockItemId: 'stock_2',
    },
  ],
  variants: [
    { key: 'V001', id: 'var_1', productKey: 'P001', productId: 'prod_1', sku: 'TOTE-1-RED', barcode: '2000000000025', label: 'Red', sellingPrice: '1600.00', discountPrice: null, discountDisabled: false, lowStockThreshold: 2, currentCost: '950.00', isActive: true, position: 0, imageUrl: '/api/uploads/red.png', stockItemId: 'stock_1' },
  ],
  variantAttributes: [
    { variantKey: 'V001', variantId: 'var_1', productKey: 'P001', attributeId: 'attr_colour', attributeKey: 'A001', attributeName: 'Colour', attributeValueId: 'val_red', attributeValueKey: 'AV001', attributeValue: 'Red' },
  ],
  productAttributes: [
    { productKey: 'P001', productId: 'prod_1', attributeId: 'attr_colour', attributeKey: 'A001', attributeName: 'Colour', imagePriority: 0, attributeValueId: 'val_red', attributeValueKey: 'AV001', attributeValue: 'Red', valueImageUrl: '/api/uploads/red.png' },
  ],
  categoryAttributes: [
    { productKey: 'P001', productId: 'prod_1', categoryAttributeId: 'cf_1', categoryFieldKey: 'CF001', name: 'Closure', inputType: 'SELECT', optionId: 'opt_1', optionKey: 'CFO001', optionValue: 'Zip', value: 'Zip' },
  ],
  images: [
    { key: 'IMG001', productKey: 'P001', productId: 'prod_1', role: 'PRIMARY', position: 0, url: '/api/uploads/primary.png', alt: 'Leather tote', variantKey: null, variantId: null, attributeValueId: null, attributeValueKey: null, embedded: false, embeddedFormat: null },
    { key: 'IMG002', productKey: 'P001', productId: 'prod_1', role: 'GALLERY', position: 0, url: 'https://cdn.example.test/side.jpg', alt: 'side', variantKey: null, variantId: null, attributeValueId: null, attributeValueKey: null, embedded: false, embeddedFormat: null },
  ],
  specifications: [{ productKey: 'P001', productId: 'prod_1', label: 'Material', value: 'Leather', position: 0 }],
  tags: [{ productKey: 'P001', productId: 'prod_1', label: 'leather' }],
  categories: [{ key: 'C001', id: 'cat_1', name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }],
  brands: [{ key: 'B001', id: 'brand_1', name: 'Acme', slug: 'acme', isActive: true }],
  attributes: [{ attributeKey: 'A001', attributeId: 'attr_colour', attributeName: 'Colour', attributeSlug: 'colour', supportsImages: true, attributeIsActive: true, attributeValueKey: 'AV001', attributeValueId: 'val_red', attributeValue: 'Red', attributeValueSlug: 'red', attributeValueIsActive: true }],
  categoryFields: [{ fieldKey: 'CF001', categoryAttributeId: 'cf_1', categoryKey: 'C001', categoryId: 'cat_1', categoryName: 'Bags', name: 'Closure', inputType: 'SELECT', isFilterable: true, isActive: true, position: 0, optionKey: 'CFO001', optionId: 'opt_1', optionValue: 'Zip' }],
});

/** Write with the real writer, read with the real reader, then parse the layout. */
function roundTrip(workbook: TransferWorkbook, includeCosts: boolean) {
  const serialized = serializeWorkbook(workbook, { includeCosts });
  const parsed = readXlsx(writeXlsx({ sheets: serialized.sheets }));
  const sheets = readWorkbookSheets(parsed.sheets, { includeCosts });
  return { sheets, model: toTransferWorkbook(sheets) };
}

describe('workbook layout', () => {
  it('declares the twelve required worksheets in a stable order', () => {
    expect(WORKSHEET_ORDER).toEqual([
      'Products', 'Variants', 'Variant Attributes', 'Product Attributes', 'Category Attributes', 'Images', 'Specifications', 'Tags',
      'Reference - Categories', 'Reference - Brands', 'Reference - Attributes', 'Reference - Category Fields',
    ]);
    for (const name of WORKSHEET_ORDER) expect(WORKSHEET_COLUMNS[name]).toBeDefined();
  });

  it('gives every relationship a workbook-local key column and a separate database id column', () => {
    expect(PRODUCT_SHEET_COLUMNS[0]).toMatchObject({ header: 'Product Key', type: 'key' });
    expect(PRODUCT_SHEET_COLUMNS[1]).toMatchObject({ header: 'Product ID', type: 'id' });
    expect(VARIANT_SHEET_COLUMNS[0]).toMatchObject({ header: 'Variant Key', type: 'key' });
    expect(VARIANT_SHEET_COLUMNS[1]).toMatchObject({ header: 'Variant ID', type: 'id' });
    for (const worksheet of [WORKSHEET.variantAttributes, WORKSHEET.productAttributes, WORKSHEET.categoryAttributes, WORKSHEET.images, WORKSHEET.specifications, WORKSHEET.tags]) {
      const headers = headersFor(worksheet, { includeCosts: true });
      expect(headers.some((header) => /Key$/.test(header)), `${worksheet} needs a key column`).toBe(true);
    }
  });

  it('includes every required product field', () => {
    const headers = headersFor(WORKSHEET.products, { includeCosts: true });
    for (const required of [
      'Product Key', 'Product ID', 'Title', 'Slug', 'Base SKU', 'Product Type', 'Status',
      'Category ID', 'Category Key', 'Brand ID', 'Brand Key', 'Short Description', 'Description',
      'Short Description Content', 'Description Content', 'Selling Price', 'Discount Price', 'Current Cost', 'Barcode',
      'Low Stock Threshold', 'Featured', 'Primary Image', 'SEO Title', 'SEO Description', 'Social Title', 'Social Description', 'Social Image',
      'Weight (g)', 'Length (mm)', 'Width (mm)', 'Height (mm)', 'Capacity (ml)', 'Strap Drop (mm)',
      'Country of Origin', 'Warranty (months)', 'Warranty Details', 'Size Guide Override',
    ]) {
      expect(headers, `${required} must be exported`).toContain(required);
    }
  });

  it('includes every required variant field', () => {
    const headers = headersFor(WORKSHEET.variants, { includeCosts: true });
    for (const required of ['Variant Key', 'Variant ID', 'Product Key', 'SKU', 'Barcode', 'Label', 'Selling Price', 'Discount Price', 'Discount Disabled', 'Low Stock Threshold', 'Current Cost', 'Active', 'Position', 'Image URL']) {
      expect(headers, `${required} must be exported`).toContain(required);
    }
  });

  it('omits the cost columns entirely when the caller may not see costs', () => {
    const withCosts = headersFor(WORKSHEET.products, { includeCosts: true });
    const withoutCosts = headersFor(WORKSHEET.products, { includeCosts: false });
    expect(withCosts).toContain('Current Cost');
    expect(withoutCosts).not.toContain('Current Cost');
    expect(withoutCosts).toHaveLength(withCosts.length - 1);
    expect(headersFor(WORKSHEET.variants, { includeCosts: false })).not.toContain('Current Cost');
    // No other worksheet declares a cost column, so a cost cannot leak anywhere.
    const costColumns = WORKSHEET_ORDER.flatMap((name) => columnsFor(name, { includeCosts: false }).filter((column) => column.cost));
    expect(costColumns).toEqual([]);
  });

  it('builds workbook-local keys that are stable and zero padded', () => {
    expect(localKey(KEY_PREFIX.product, 0)).toBe('P001');
    expect(localKey(KEY_PREFIX.variant, 13)).toBe('V014');
    expect(localKey(KEY_PREFIX.image, 2)).toBe('IMG003');
    expect(localKey(KEY_PREFIX.attributeValue, 9)).toBe('AV010');
  });

  it('never declares an ecommerce-site column anywhere in the workbook', () => {
    const allHeaders = WORKSHEET_ORDER.flatMap((name) => headersFor(name, { includeCosts: true }));
    for (const header of allHeaders) {
      expect(header.toLowerCase()).not.toContain('ecommerce');
      expect(header.toLowerCase()).not.toContain('storefront');
      expect(header.toLowerCase()).not.toContain('site');
    }
  });
});

describe('workbook round-trip', () => {
  it('carries every product, variant and relationship through a real .xlsx file', () => {
    const { model, sheets } = roundTrip(fullWorkbook(), true);
    expect(sheets.issues).toEqual([]);
    expect(model.products).toHaveLength(2);
    expect(model.variants).toHaveLength(1);
    expect(model.variantAttributes).toHaveLength(1);
    expect(model.productAttributes).toHaveLength(1);
    expect(model.categoryAttributes).toHaveLength(1);
    expect(model.images).toHaveLength(2);
    expect(model.specifications).toHaveLength(1);
    expect(model.tags).toHaveLength(1);
    expect(model.categories).toHaveLength(1);
    expect(model.brands).toHaveLength(1);
    expect(model.attributes).toHaveLength(1);
    expect(model.categoryFields).toHaveLength(1);

    const [first, second] = model.products;
    expect(first.key).toBe('P001');
    expect(first.id).toBe('prod_1');
    expect(first.title).toBe('Leather tote');
    expect(first.baseSku).toBe('TOTE-1');
    expect(first.productType).toBe('VARIANT');
    expect(first.status).toBe('ACTIVE');
    expect(first.categoryKey).toBe('C001');
    expect(first.brandKey).toBe('B001');
    expect(first.descriptionContent).toBe('{"type":"doc"}');
    expect(first.isFeatured).toBe(true);
    expect(first.weightGrams).toBe(480);
    expect(first.warrantyMonths).toBe(12);
    expect(first.sizeGuideOverride).toBe('{"chart":{}}');
    expect(second.brandId).toBeNull();
    expect(second.status).toBe('INACTIVE');
  });

  it('keeps money, cost and barcode values exactly as exported', () => {
    const { model } = roundTrip(fullWorkbook(), true);
    const [first, second] = model.products;
    // Text cells, so no float rounding and no scientific notation.
    expect(first.sellingPrice).toBe('1500.00');
    expect(first.discountPrice).toBe('1400.00');
    expect(first.currentCost).toBe('900.00');
    expect(second.currentCost).toBe('150.00');
    expect(second.barcode).toBe('2000000000018');
    const [variant] = model.variants;
    expect(variant.currentCost).toBe('950.00');
    expect(variant.sellingPrice).toBe('1600.00');
    expect(variant.barcode).toBe('2000000000025');
    expect(variant.discountDisabled).toBe(false);
    expect(variant.lowStockThreshold).toBe(2);
  });

  it('loses no cost when the workbook is written without cost columns', () => {
    const { model } = roundTrip(fullWorkbook(), false);
    // The column is absent, so the value can never reach the file or the model.
    expect(model.products[0].currentCost).toBeNull();
    expect(model.variants[0].currentCost).toBeNull();
    // Everything else survives untouched.
    expect(model.products[0].sellingPrice).toBe('1500.00');
    expect(model.variants[0].barcode).toBe('2000000000025');
  });

  it('reads an empty workbook structure without inventing rows', () => {
    const { model } = roundTrip(emptyTransferWorkbook(), true);
    expect(model.products).toEqual([]);
    expect(model.variants).toEqual([]);
  });

  it('reports a workbook with no Products worksheet instead of guessing', () => {
    const parsed = readWorkbookSheets([{ name: 'Sheet1', rows: [['anything']] }], { includeCosts: true });
    expect(parsed.issues.some((issue) => issue.severity === 'error' && /Products/.test(issue.message))).toBe(true);
  });

  it('reports unknown and missing columns without failing the whole workbook', () => {
    const parsed = readWorkbookSheets(
      [{ name: 'Products', rows: [['Product Key', 'Title', 'Base SKU', 'Product Type', 'Brand New Column'], ['P001', 'A bag', 'BAG-1', 'REGULAR', 'x']] }],
      { includeCosts: true },
    );
    const products = parsed.worksheets.get('Products');
    expect(products?.rows).toHaveLength(1);
    expect(products?.unknownColumns).toEqual(['Brand New Column']);
    expect(products?.missingColumns).toContain('Selling Price');
    expect(parsed.issues.some((issue) => issue.severity === 'warning' && /unrecognised column/.test(issue.message))).toBe(true);
  });

  it('ignores worksheets that are not part of the product workbook format', () => {
    const parsed = readWorkbookSheets(
      [
        { name: 'Products', rows: [['Product Key', 'Title', 'Base SKU', 'Product Type'], ['P001', 'A bag', 'BAG-1', 'REGULAR']] },
        { name: 'Notes', rows: [['just something a person added']] },
      ],
      { includeCosts: true },
    );
    expect(parsed.issues.some((issue) => /Notes/.test(issue.message) && issue.severity === 'warning')).toBe(true);
    expect(parsed.worksheets.get('Products')?.rows).toHaveLength(1);
  });
});
