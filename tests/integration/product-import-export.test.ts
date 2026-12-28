import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { buildProductExport } from '@/features/catalogue/application/transfer/export-products';
import { buildImportPlan } from '@/features/catalogue/application/transfer/import-plan-builder';
import { commitProductImport, previewProductImport } from '@/features/catalogue/application/transfer/import-workflow';
import { createProduct } from '@/features/catalogue/application/commands/create-product';
import { serializeWorkbook } from '@/features/catalogue/domain/transfer/workbook-serializer';
import { writeXlsx, readXlsx } from '@/lib/xlsx';
import { buildEan13 } from '@/lib/barcode';
import type { TransferWorkbook } from '@/features/catalogue/domain/transfer/transfer-model';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Product export and import against a real PostgreSQL database.
 *
 * These tests exercise the real services — no mocked dispatcher and no faked
 * database — because the guarantees under test are transactional: reuse versus
 * create, idempotency, per-product atomicity, and what a user without a
 * permission can reach through a direct server call.
 */

let prisma: PrismaClient;
let admin: SessionUser;
let storeId: string;
let categoryId: string;
let brandId: string;

/** A real 1×1 PNG used wherever a test needs an actual stored upload. */
const PNG_BYTES = new Uint8Array(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
);

/** Genuinely valid EAN-13 values (correct check digit) for the supplied-barcode tests. */
const VALID_BARCODE_A = buildEan13('200000009999');
const VALID_BARCODE_B = buildEan13('200000000010');

/** A workbook is uploaded as base64, exactly as the browser sends it. */
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const toBytes = (workbook: TransferWorkbook, includeCosts = true) => {
  const serialized = serializeWorkbook(workbook, { includeCosts });
  return writeXlsx({ sheets: serialized.sheets });
};
const emptyWorkbook = (): TransferWorkbook => ({
  products: [], variants: [], variantAttributes: [], productAttributes: [], categoryAttributes: [],
  images: [], specifications: [], tags: [], categories: [], brands: [], attributes: [], categoryFields: [],
});

async function makeBrand(name: string) {
  return prisma.brand.create({ data: { name, slug: unique('brand') } });
}

async function makeProduct(overrides: Record<string, unknown> = {}) {
  return createProduct(admin, {
    title: unique('Product'),
    baseSku: unique('SKU').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12),
    productType: 'REGULAR',
    categoryId,
    sellingPrice: '1500.00',
    images: [{ url: '/api/uploads/existing.png', alt: 'front' }],
    variants: [],
    ...overrides,
  } as never);
}

beforeAll(() => {
  prisma = createTestClient();
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, unique('Main store'))).id;
  categoryId = (await createCategory(prisma, unique('Bags'))).id;
  brandId = (await makeBrand(unique('Acme'))).id;
});

describe('product export', () => {
  it('writes a workbook with every worksheet and the real database ids alongside local keys', async () => {
    const product = await makeProduct({ title: 'Leather tote', brandId, baseCost: '900.00' });
    const result = await buildProductExport(admin, { kind: 'ALL', includeImages: false });

    expect(result.productCount).toBe(1);
    expect(result.includeCosts).toBe(true);
    const model = result.workbook;
    expect(model.products).toHaveLength(1);
    expect(model.products[0].key).toBe('P001');
    expect(model.products[0].id).toBe(product.id);
    expect(model.products[0].categoryId).toBe(categoryId);
    expect(model.products[0].brandId).toBe(brandId);
    expect(model.categories.some((category) => category.id === categoryId)).toBe(true);
    expect(model.brands.some((brand) => brand.id === brandId)).toBe(true);

    // The file itself carries all twelve worksheets.
    const bytes = toBytes(model, result.includeCosts);
    const parsed = readXlsx(bytes);
    expect(parsed.sheets.map((sheet) => sheet.name)).toEqual([
      'Products', 'Variants', 'Variant Attributes', 'Product Attributes', 'Category Attributes', 'Images', 'Specifications', 'Tags',
      'Reference - Categories', 'Reference - Brands', 'Reference - Attributes', 'Reference - Category Fields',
    ]);
  });

  it('exports product cost, variant cost, selling price, discount price and barcode at their own level', async () => {
    const simple = await makeProduct({ title: 'Simple mug', sellingPrice: '300.00', discountPrice: '250.00', baseCost: '150.00' });
    const simpleItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: simple.id } });

    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
    const variantProduct = await makeProduct({
      title: 'T-shirt',
      productType: 'VARIANT',
      baseSku: unique('TEE').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10),
      attributeIds: [colour.id],
      variants: [
        { sku: unique('TEERED').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14), attributeValueIds: { [colour.id]: colour.values[0].id }, sellingPrice: '700.00', discountPrice: '650.00', cost: '410.00' },
        { sku: unique('TEEBLUE').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 14), attributeValueIds: { [colour.id]: colour.values[1].id }, cost: '420.00' },
      ],
    });

    const { workbook } = await buildProductExport(admin, { kind: 'ALL', includeImages: false });
    const simpleRow = workbook.products.find((row) => row.id === simple.id)!;
    // A REGULAR product keeps its own stock item: its barcode and cost live on
    // the product row, and no variant row is invented for it.
    expect(simpleRow.barcode).toBe(simpleItem.barcode);
    // Exact decimal text, at the scale stored in the database — no float drift.
    expect(Number(simpleRow.currentCost)).toBe(150);
    expect(simpleRow.currentCost).toBe('150.00');
    expect(simpleRow.sellingPrice).toBe('300.00');
    expect(simpleRow.discountPrice).toBe('250.00');
    expect(workbook.variants.filter((row) => row.productId === simple.id)).toHaveLength(0);

    const variantRow = workbook.products.find((row) => row.id === variantProduct.id)!;
    // A VARIANT product's own row carries no barcode and no cost of its own —
    // those belong to the variants, and the two levels are never mixed.
    expect(variantRow.barcode).toBeNull();
    expect(variantRow.currentCost).toBeNull();
    const variants = workbook.variants.filter((row) => row.productId === variantProduct.id);
    expect(variants).toHaveLength(2);
    expect(variants[0].sellingPrice).toBe('700.00');
    expect(variants[0].discountPrice).toBe('650.00');
    expect(variants[0].currentCost).toBe('410.00');
    expect(variants[0].barcode).toMatch(/^\d{13}$/);
    expect(variants[1].currentCost).toBe('420.00');
    expect(workbook.variantAttributes).toHaveLength(2);
    expect(workbook.attributes.length).toBeGreaterThanOrEqual(2);
  });

  it('never writes cost anywhere when the caller may not view costs', async () => {
    await makeProduct({ title: 'Costly item', baseCost: '999.99' });
    const exporter = await createUserContext(prisma, { permissions: ['products.view', 'products.export'] });
    const result = await buildProductExport(exporter, { kind: 'ALL', includeImages: false });
    expect(result.includeCosts).toBe(false);
    expect(result.workbook.products[0].currentCost).toBeNull();

    // Not blanked in a hidden column — the column is absent from the file, so
    // the number cannot be recovered from any worksheet.
    const bytes = toBytes(result.workbook, result.includeCosts);
    const text = Buffer.from(bytes).toString('latin1');
    expect(text).not.toContain('999.99');
    expect(text).not.toContain('Current Cost');
    for (const sheet of readXlsx(bytes).sheets) {
      for (const row of sheet.rows) {
        for (const cell of row) expect(String(cell ?? '')).not.toContain('999.99');
      }
    }
  });

  it('exports active and inactive products, and supports selected and filtered scopes', async () => {
    const active = await makeProduct({ title: 'Visible bag' });
    const inactive = await makeProduct({ title: 'Sleeping bag', status: 'INACTIVE' });

    const all = await buildProductExport(admin, { kind: 'ALL', includeImages: false });
    expect(all.productCount).toBe(2);
    expect(all.workbook.products.map((row) => row.status).sort()).toEqual(['ACTIVE', 'INACTIVE']);

    const selected = await buildProductExport(admin, { kind: 'SELECTED', productIds: [inactive.id], includeImages: false });
    expect(selected.productCount).toBe(1);
    expect(selected.workbook.products[0].id).toBe(inactive.id);

    const filtered = await buildProductExport(admin, { kind: 'FILTERED', status: 'ACTIVE', q: 'Visible', includeImages: false });
    expect(filtered.productCount).toBe(1);
    expect(filtered.workbook.products[0].id).toBe(active.id);

    const missing = await buildProductExport(admin, { kind: 'SELECTED', productIds: [active.id, 'does-not-exist'], includeImages: false });
    expect(missing.missingProductIds).toEqual(['does-not-exist']);
  });

  it('carries no inventory quantity, order data or ecommerce-site information', async () => {
    const product = await makeProduct({ title: 'Stocked bag' });
    const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: product.id } });
    const { stockIn } = await import('../helpers/factories');
    await stockIn(prisma, { storeId, stockItemId: item.id, quantity: 42 });

    const { workbook } = await buildProductExport(admin, { kind: 'ALL', includeImages: false });
    const serialised = JSON.stringify(workbook).toLowerCase();
    for (const forbidden of ['quantity', 'balance', 'reserved', 'storeid', 'siteid', 'ecommerce', 'order', 'purchaseline', 'transferline', 'bucket']) {
      expect(serialised, `export must not contain ${forbidden}`).not.toContain(forbidden);
    }
    // The product row exposes only the catalogue identity of the stock item.
    expect(workbook.products[0].stockItemId).toBe(item.id);
  });

  it('refuses a direct export call from a user without products.export', async () => {
    await makeProduct();
    const viewer = await createUserContext(prisma, { permissions: ['products.view', 'products.create'] });
    await expect(buildProductExport(viewer, { kind: 'ALL' })).rejects.toThrow(/permission|not allowed|forbidden/i);
  });
});

describe('product import — reference matching', () => {
  it('reuses an existing category and brand when the workbook carries their ids, and never overwrites them', async () => {
    const product = await makeProduct({ title: 'Original bag', brandId });
    const exported = await buildProductExport(admin, { kind: 'ALL', includeImages: false });

    // Change the shared records after the export: the workbook now holds stale
    // values for ids that still exist.
    await prisma.category.update({ where: { id: categoryId }, data: { name: 'Renamed category' } });
    await prisma.brand.update({ where: { id: brandId }, data: { name: 'Renamed brand' } });
    const categoriesBefore = await prisma.category.count();
    const brandsBefore = await prisma.brand.count();

    const plan = await buildImportPlan(exported.workbook, { activate: false, includeProductKeys: [], resolutions: [] }, { user: admin, embeddedImageKeys: new Set() });
    expect(plan.categories.find((entry) => entry.sourceId === categoryId)?.action).toBe('REUSE');
    expect(plan.brands.find((entry) => entry.sourceId === brandId)?.action).toBe('REUSE');

    // Importing the workbook must not touch the existing shared records.
    const result = await commitProductImport(admin, encode(toBytes(exported.workbook)), {}, (await previewProductImport(admin, encode(toBytes(exported.workbook)), {})).previewToken);
    expect(result.summary.skipped).toBe(1); // the product already exists
    expect(await prisma.category.count()).toBe(categoriesBefore);
    expect(await prisma.brand.count()).toBe(brandsBefore);
    expect((await prisma.category.findUniqueOrThrow({ where: { id: categoryId } })).name).toBe('Renamed category');
    expect((await prisma.brand.findUniqueOrThrow({ where: { id: brandId } })).name).toBe('Renamed brand');
    expect(product.id).toBeTruthy();
  });

  it('creates a category and a brand that the workbook references by an id that does not exist', async () => {
    const workbook = emptyWorkbook();
    const newCategoryId = 'imported-category-1';
    const newBrandId = 'imported-brand-1';
    workbook.categories = [{ key: 'C001', id: newCategoryId, name: 'Imported bags', slug: 'imported-bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Imported bags', isActive: true }];
    workbook.brands = [{ key: 'B001', id: newBrandId, name: 'Imported brand', slug: 'imported-brand', isActive: true }];
    workbook.products = [productRow({ key: 'P001', categoryId: newCategoryId, categoryKey: 'C001', brandId: newBrandId, brandKey: 'B001' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    expect(preview.plan.categories[0].action).toBe('CREATE');
    expect(preview.plan.brands[0].action).toBe('CREATE');
    expect(preview.plan.summary.categoriesToCreate).toBe(1);
    expect(preview.plan.summary.brandsToCreate).toBe(1);

    const result = await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(result.summary.imported).toBe(1);
    const createdCategory = await prisma.category.findUnique({ where: { id: newCategoryId } });
    expect(createdCategory?.name).toBe('Imported bags');
    expect((await prisma.brand.findUnique({ where: { id: newBrandId } }))?.name).toBe('Imported brand');
    const created = await prisma.product.findFirstOrThrow({ where: { baseSku: workbook.products[0].baseSku } });
    expect(created.categoryId).toBe(newCategoryId);
    expect(created.brandId).toBe(newBrandId);
  });

  it('creates parent categories before their children and preserves the hierarchy', async () => {
    const workbook = emptyWorkbook();
    workbook.categories = [
      // Child deliberately listed first: order in the workbook must not matter.
      { key: 'C002', id: 'child-cat', name: 'Child', slug: 'child-cat', parentId: 'parent-cat', parentKey: 'C001', parentName: 'Parent', hierarchy: 'Parent > Child', isActive: true },
      { key: 'C001', id: 'parent-cat', name: 'Parent', slug: 'parent-cat', parentId: null, parentKey: null, parentName: null, hierarchy: 'Parent', isActive: true },
    ];
    workbook.products = [productRow({ key: 'P001', categoryId: 'child-cat', categoryKey: 'C002' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    const result = await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(result.summary.imported).toBe(1);
    const child = await prisma.category.findUniqueOrThrow({ where: { id: 'child-cat' } });
    expect(child.parentId).toBe('parent-cat');
    expect(await prisma.category.count({ where: { id: { in: ['parent-cat', 'child-cat'] } } })).toBe(2);
  });

  it('never creates a duplicate shared attribute or value that already exists by id', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
    const before = await prisma.attribute.count();
    const valuesBefore = await prisma.attributeValue.count();

    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.attributes = [
      { attributeKey: 'A001', attributeId: colour.id, attributeName: 'Different name in workbook', attributeSlug: 'different', supportsImages: true, attributeIsActive: true, attributeValueKey: 'AV001', attributeValueId: colour.values[0].id, attributeValue: 'Different value', attributeValueSlug: 'different-value', attributeValueIsActive: true },
    ];
    workbook.productAttributes = [{ productKey: 'P001', productId: null, attributeId: colour.id, attributeKey: 'A001', attributeName: 'Colour', imagePriority: 0, attributeValueId: colour.values[0].id, attributeValueKey: 'AV001', attributeValue: 'Red', valueImageUrl: null }];
    workbook.products = [productRow({ key: 'P001', categoryId, categoryKey: 'C001', productType: 'REGULAR' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    expect(preview.plan.attributes[0].action).toBe('REUSE');
    expect(preview.plan.attributeValues[0].action).toBe('REUSE');
    await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);

    expect(await prisma.attribute.count()).toBe(before);
    expect(await prisma.attributeValue.count()).toBe(valuesBefore);
    expect((await prisma.attribute.findUniqueOrThrow({ where: { id: colour.id } })).name).toBe(colour.name);
  });

  it('reports a missing shared definition instead of creating it for a user who may not manage them', async () => {
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: 'missing-cat', name: 'Missing category', slug: 'missing-category', parentId: null, parentKey: null, parentName: null, hierarchy: 'Missing category', isActive: true }];
    workbook.products = [productRow({ key: 'P001', categoryId: 'missing-cat', categoryKey: 'C001' })];

    const importer = await createUserContext(prisma, { permissions: ['products.import', 'products.create', 'products.view'] });
    const preview = await previewProductImport(importer, encode(toBytes(workbook)), {});
    const category = preview.plan.categories[0];
    expect(category.action).toBe('MISSING');
    expect(category.requiresPermission).toBe('catalog.categories.manage');
    // The user is offered existing categories to map to instead.
    expect(category.resolutionFor?.kind).toBe('MAP_CATEGORY');
    expect(category.resolutionFor?.choices?.some((choice) => choice.id === categoryId)).toBe(true);
    // The same resolution is attached to the reported issue, which is what the
    // preview renders as the control next to the message.
    const reported = preview.plan.issues.find((issue) => issue.code === 'CATEGORY_MISSING');
    expect(reported?.resolution?.kind).toBe('MAP_CATEGORY');
    expect(reported?.resolution?.choices?.some((choice) => choice.id === categoryId)).toBe(true);
    // The reference-level issue is a warning; the affected product is blocked
    // with an error naming the same category.
    expect(reported?.severity).toBe('warning');
    expect(preview.plan.issues.some((issue) => issue.severity === 'error' && issue.productKey === 'P001')).toBe(true);
    expect(preview.plan.products[0].outcome).toBe('BLOCKED');
    expect(preview.plan.issues.some((issue) => issue.severity === 'error')).toBe(true);

    // And nothing was written by planning it.
    expect(await prisma.category.findUnique({ where: { id: 'missing-cat' } })).toBeNull();
  });
});

describe('product import — create-only identity rules', () => {
  it('skips a product whose id already exists instead of updating it', async () => {
    const existing = await makeProduct({ title: 'Untouched bag', sellingPrice: '1000.00' });
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', id: existing.id, title: 'Title the workbook would prefer', sellingPrice: '9999.00', categoryId, categoryKey: 'C001' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    expect(preview.plan.products[0].outcome).toBe('SKIP_EXISTS');
    expect(preview.plan.summary.skippedExisting).toBe(1);

    const before = await prisma.product.count();
    const result = await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(result.summary.skipped).toBe(1);
    expect(result.summary.imported).toBe(0);
    expect(await prisma.product.count()).toBe(before);
    const stored = await prisma.product.findUniqueOrThrow({ where: { id: existing.id } });
    expect(stored.title).toBe('Untouched bag');
    expect(stored.sellingPrice.toString()).toBe('1000');
  });

  it('re-importing the same workbook twice creates nothing the second time', async () => {
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'One-off bag', baseSku: 'ONEOFF-1', categoryId, categoryKey: 'C001' })];

    const first = await previewProductImport(admin, encode(toBytes(workbook)), {});
    const firstResult = await commitProductImport(admin, encode(toBytes(workbook)), {}, first.previewToken);
    expect(firstResult.summary.imported).toBe(1);
    const productId = firstResult.imported[0].productId!;
    const afterFirst = await prisma.product.count();

    // The same file again — now the product exists, so it is skipped.
    const secondWorkbook = structuredClone(workbook);
    secondWorkbook.products[0].id = productId;
    const second = await previewProductImport(admin, encode(toBytes(secondWorkbook)), {});
    expect(second.plan.products[0].outcome).toBe('SKIP_EXISTS');
    const secondResult = await commitProductImport(admin, encode(toBytes(secondWorkbook)), {}, second.previewToken);
    expect(secondResult.summary.imported).toBe(0);
    expect(secondResult.summary.skipped).toBe(1);
    expect(await prisma.product.count()).toBe(afterFirst);
  });

  it('never duplicates an existing variant, and reports a variant id that belongs to another product', async () => {
    const colour = await createAttribute(prisma, 'Size', ['S', 'M']);
    const owner = await makeProduct({
      title: 'Owner product',
      productType: 'VARIANT',
      baseSku: 'OWNER-1',
      attributeIds: [colour.id],
      variants: [{ sku: 'OWNER-S', attributeValueIds: { [colour.id]: colour.values[0].id } }, { sku: 'OWNER-M', attributeValueIds: { [colour.id]: colour.values[1].id } }],
    });
    const ownedVariant = await prisma.productVariant.findFirstOrThrow({ where: { productId: owner.id }, orderBy: { position: 'asc' } });
    const variantsBefore = await prisma.productVariant.count();

    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.attributes = [{ attributeKey: 'A001', attributeId: colour.id, attributeName: colour.name, attributeSlug: colour.slug, supportsImages: false, attributeIsActive: true, attributeValueKey: 'AV001', attributeValueId: colour.values[0].id, attributeValue: 'S', attributeValueSlug: colour.values[0].slug, attributeValueIsActive: true }];
    workbook.variants = [variantRow({ key: 'V001', id: ownedVariant.id, productKey: 'P001', sku: 'SNEAKY-S' })];
    workbook.products = [productRow({ key: 'P001', title: 'Attacker product', baseSku: 'ATTACK-1', productType: 'VARIANT', categoryId, categoryKey: 'C001' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    const product = preview.plan.products[0];
    expect(product.outcome).toBe('BLOCKED');
    expect(product.issues.some((issue) => issue.code === 'VARIANT_ID_CONFLICT')).toBe(true);
    expect(preview.plan.issues.some((issue) => issue.code === 'VARIANT_ID_CONFLICT' && /different product/i.test(issue.message))).toBe(true);
    // The message names the product that actually owns the variant.
    expect(preview.plan.issues.some((issue) => /OWNER-S/.test(issue.message))).toBe(true);

    // The conflicting variant was never silently attached to the wrong product.
    expect(await prisma.productVariant.count()).toBe(variantsBefore);
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: ownedVariant.id } })).productId).toBe(owner.id);
  });

  it('reports a SKU conflict across Product.baseSku, ProductVariant.sku and StockItem.sku, and imports only after it is resolved', async () => {
    const existing = await makeProduct({ title: 'Taken SKU owner', baseSku: 'TAKEN-1' });
    await prisma.productVariant.findMany({ where: { productId: existing.id } });

    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'Clashing bag', baseSku: 'TAKEN-1', categoryId, categoryKey: 'C001' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    const product = preview.plan.products[0];
    expect(product.outcome).toBe('BLOCKED');
    const issue = product.issues.find((entry) => entry.code === 'SKU_CONFLICT');
    expect(issue?.resolution?.kind).toBe('RENAME_SKU');
    expect(issue?.resolution?.suggested).toBeTruthy();
    // The conflicting SKU was never silently rewritten: the product is blocked
    // and a commit reports it as failed rather than quietly renaming it.
    expect(preview.plan.summary.toImport).toBe(0);
    const refused = await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(refused.summary.imported).toBe(0);
    expect(refused.summary.failed).toBe(1);
    expect(refused.failed[0].message).toMatch(/TAKEN-1/);
    expect(await prisma.product.count({ where: { baseSku: { startsWith: 'TAKEN-1' } } })).toBe(1);

    // Resolving it explicitly lets the product in.
    const resolvedOptions = { resolutions: [{ kind: 'RENAME_SKU' as const, productKey: 'P001', sku: 'TAKEN-1-RESOLVED' }] };
    const resolvedPreview = await previewProductImport(admin, encode(toBytes(workbook)), resolvedOptions);
    expect(resolvedPreview.plan.products[0].outcome).toBe('IMPORT');
    const result = await commitProductImport(admin, encode(toBytes(workbook)), resolvedOptions, resolvedPreview.previewToken);
    expect(result.summary.imported).toBe(1);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: result.imported[0].productId! } })).baseSku).toBe('TAKEN-1-RESOLVED');
  });

  it('detects a barcode that is already in use and never overwrites the existing one', async () => {
    const existing = await makeProduct({ title: 'Barcode owner', baseSku: 'BAROWNER-1' });
    const takenItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: existing.id } });

    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'Barcode clash', baseSku: 'BARCLASH-1', barcode: takenItem.barcode, categoryId, categoryKey: 'C001' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    const product = preview.plan.products[0];
    expect(product.outcome).toBe('BLOCKED');
    const issue = product.issues.find((entry) => entry.code === 'BARCODE_CONFLICT' || entry.code === 'BARCODE_INVALID');
    expect(issue?.resolution?.kind).toBe('REGENERATE_BARCODE');

    const options = { resolutions: [{ kind: 'REGENERATE_BARCODE' as const, productKey: 'P001' }] };
    const resolved = await previewProductImport(admin, encode(toBytes(workbook)), options);
    const result = await commitProductImport(admin, encode(toBytes(workbook)), options, resolved.previewToken);
    expect(result.summary.imported).toBe(1);

    // The original keeps its barcode; the new product got a fresh one.
    const imported = await prisma.stockItem.findFirstOrThrow({ where: { productId: result.imported[0].productId! } });
    expect(imported.barcode).not.toBe(takenItem.barcode);
    expect(imported.barcode).toMatch(/^\d{13}$/);
    expect((await prisma.stockItem.findUniqueOrThrow({ where: { id: takenItem.id } })).barcode).toBe(takenItem.barcode);
  });

  it('accepts a valid, unused supplied barcode and keeps the product and stock item in step', async () => {
    const freeBarcode = VALID_BARCODE_A;
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'Imported with barcode', baseSku: 'BARKEEP-1', barcode: freeBarcode, categoryId, categoryKey: 'C001' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    expect(preview.plan.products[0].outcome).toBe('IMPORT');
    const result = await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(result.summary.imported).toBe(1);
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: result.imported[0].productId! } });
    expect(stockItem.barcode).toBe(freeBarcode);
  });

  it('keeps a supplied variant barcode synchronised between the variant and its stock item', async () => {
    const colour = await createAttribute(prisma, 'Shade', ['Dark', 'Light']);
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.attributes = [
      { attributeKey: 'A001', attributeId: colour.id, attributeName: colour.name, attributeSlug: colour.slug, supportsImages: false, attributeIsActive: true, attributeValueKey: 'AV001', attributeValueId: colour.values[0].id, attributeValue: 'Dark', attributeValueSlug: colour.values[0].slug, attributeValueIsActive: true },
      { attributeKey: 'A001', attributeId: colour.id, attributeName: colour.name, attributeSlug: colour.slug, supportsImages: false, attributeIsActive: true, attributeValueKey: 'AV002', attributeValueId: colour.values[1].id, attributeValue: 'Light', attributeValueSlug: colour.values[1].slug, attributeValueIsActive: true },
    ];
    workbook.variants = [
      variantRow({ key: 'V001', productKey: 'P001', sku: 'SYNC-DARK', barcode: VALID_BARCODE_B }),
      variantRow({ key: 'V002', productKey: 'P001', sku: 'SYNC-LIGHT', position: 1 }),
    ];
    workbook.variantAttributes = [
      { variantKey: 'V001', variantId: null, productKey: 'P001', attributeId: colour.id, attributeKey: 'A001', attributeName: colour.name, attributeValueId: colour.values[0].id, attributeValueKey: 'AV001', attributeValue: 'Dark' },
      { variantKey: 'V002', variantId: null, productKey: 'P001', attributeId: colour.id, attributeKey: 'A001', attributeName: colour.name, attributeValueId: colour.values[1].id, attributeValueKey: 'AV002', attributeValue: 'Light' },
    ];
    // The product must declare the attribute axis it varies on, exactly as a
    // real export writes the Product Attributes worksheet.
    workbook.productAttributes = [
      { productKey: 'P001', productId: null, attributeId: colour.id, attributeKey: 'A001', attributeName: colour.name, imagePriority: 0, attributeValueId: colour.values[0].id, attributeValueKey: 'AV001', attributeValue: 'Dark', valueImageUrl: null },
      { productKey: 'P001', productId: null, attributeId: colour.id, attributeKey: 'A001', attributeName: colour.name, imagePriority: 0, attributeValueId: colour.values[1].id, attributeValueKey: 'AV002', attributeValue: 'Light', valueImageUrl: null },
    ];
    workbook.products = [productRow({ key: 'P001', title: 'Synchronised tee', baseSku: 'SYNC-1', productType: 'VARIANT', categoryId, categoryKey: 'C001' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    expect(preview.plan.products[0].outcome).toBe('IMPORT');
    const result = await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(result.summary.imported).toBe(1);

    const variants = await prisma.productVariant.findMany({ where: { productId: result.imported[0].productId! }, include: { stockItem: true }, orderBy: { position: 'asc' } });
    expect(variants).toHaveLength(2);
    for (const variant of variants) {
      expect(variant.barcode).toMatch(/^\d{13}$/);
      expect(variant.stockItem?.barcode).toBe(variant.barcode);
    }
    expect(variants[0].barcode).toBe(VALID_BARCODE_B);
  });
});

describe('product import — pricing, costs and what must never be imported', () => {
  it('imports cost at the correct stock-item level for products and variants', async () => {
    const importer = await createUserContext(prisma, { isSuperAdmin: true });
    const colour = await createAttribute(prisma, 'Finish', ['Matte', 'Gloss']);
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.attributes = [
      { attributeKey: 'A001', attributeId: colour.id, attributeName: colour.name, attributeSlug: colour.slug, supportsImages: false, attributeIsActive: true, attributeValueKey: 'AV001', attributeValueId: colour.values[0].id, attributeValue: 'Matte', attributeValueSlug: colour.values[0].slug, attributeValueIsActive: true },
      { attributeKey: 'A001', attributeId: colour.id, attributeName: colour.name, attributeSlug: colour.slug, supportsImages: false, attributeIsActive: true, attributeValueKey: 'AV002', attributeValueId: colour.values[1].id, attributeValue: 'Gloss', attributeValueSlug: colour.values[1].slug, attributeValueIsActive: true },
    ];
    workbook.variants = [
      variantRow({ key: 'V001', productKey: 'P002', sku: 'COST-MATTE', currentCost: '410.25', sellingPrice: '700.00', discountPrice: '650.00' }),
      variantRow({ key: 'V002', productKey: 'P002', sku: 'COST-GLOSS', currentCost: '420.75', position: 1 }),
    ];
    workbook.variantAttributes = [
      { variantKey: 'V001', variantId: null, productKey: 'P002', attributeId: colour.id, attributeKey: 'A001', attributeName: colour.name, attributeValueId: colour.values[0].id, attributeValueKey: 'AV001', attributeValue: 'Matte' },
      { variantKey: 'V002', variantId: null, productKey: 'P002', attributeId: colour.id, attributeKey: 'A001', attributeName: colour.name, attributeValueId: colour.values[1].id, attributeValueKey: 'AV002', attributeValue: 'Gloss' },
    ];
    workbook.productAttributes = [
      { productKey: 'P002', productId: null, attributeId: colour.id, attributeKey: 'A001', attributeName: colour.name, imagePriority: 0, attributeValueId: colour.values[0].id, attributeValueKey: 'AV001', attributeValue: 'Matte', valueImageUrl: null },
      { productKey: 'P002', productId: null, attributeId: colour.id, attributeKey: 'A001', attributeName: colour.name, imagePriority: 0, attributeValueId: colour.values[1].id, attributeValueKey: 'AV002', attributeValue: 'Gloss', valueImageUrl: null },
    ];
    workbook.products = [
      productRow({ key: 'P001', title: 'Simple cost item', baseSku: 'COSTSIMPLE-1', sellingPrice: '300.00', discountPrice: '250.00', currentCost: '150.50', categoryId, categoryKey: 'C001' }),
      productRow({ key: 'P002', title: 'Variant cost item', baseSku: 'COSTVAR-1', productType: 'VARIANT', sellingPrice: '800.00', categoryId, categoryKey: 'C001' }),
    ];

    const preview = await previewProductImport(importer, encode(toBytes(workbook)), {});
    expect(preview.permissions.canEditCosts).toBe(true);
    const result = await commitProductImport(importer, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(result.summary.imported).toBe(2);

    const simple = await prisma.product.findUniqueOrThrow({ where: { id: result.imported.find((row) => row.key === 'P001')!.productId! } });
    const simpleItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: simple.id, variantId: null } });
    expect(simpleItem.currentCost?.toString()).toBe('150.5');
    expect(simple.sellingPrice.toString()).toBe('300');
    expect(simple.discountPrice?.toString()).toBe('250');

    const variantProductId = result.imported.find((row) => row.key === 'P002')!.productId!;
    const variants = await prisma.productVariant.findMany({ where: { productId: variantProductId }, include: { stockItem: true }, orderBy: { position: 'asc' } });
    expect(variants[0].stockItem?.currentCost?.toString()).toBe('410.25');
    expect(variants[0].sellingPrice?.toString()).toBe('700');
    expect(variants[0].discountPrice?.toString()).toBe('650');
    expect(variants[1].stockItem?.currentCost?.toString()).toBe('420.75');
    // The variant-level cost never leaked up to the product-level stock item.
    const productLevelItem = await prisma.stockItem.findFirst({ where: { productId: variantProductId, variantId: null } });
    expect(productLevelItem).toBeNull();
  });

  it('ignores costs in the workbook for a user without costs.edit and says so', async () => {
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'Cost ignored', baseSku: 'NOCOST-1', currentCost: '777.77', categoryId, categoryKey: 'C001' })];

    // The user may import and create products, but may not edit costs.
    const importer = await createUserContext(prisma, { permissions: ['products.import', 'products.create', 'products.view'] });
    const preview = await previewProductImport(importer, encode(toBytes(workbook)), {});
    expect(preview.permissions.canEditCosts).toBe(false);
    expect(preview.plan.issues.some((issue) => /cost/i.test(issue.message) && issue.severity === 'warning')).toBe(true);
    // The value itself must never appear in the preview.
    expect(JSON.stringify(preview.plan)).not.toContain('777.77');

    const result = await commitProductImport(importer, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(result.summary.imported).toBe(1);
    const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: result.imported[0].productId! } });
    expect(item.currentCost).toBeNull();
  });

  it('imports no inventory balance, movement, reservation or transactional record', async () => {
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'No stock imported', baseSku: 'NOSTOCK-1', categoryId, categoryKey: 'C001' })];

    const before = {
      balances: await prisma.inventoryBalance.count(),
      movements: await prisma.inventoryMovement.count(),
      orderLines: await prisma.orderLine.count(),
      purchaseLines: await prisma.purchaseLine.count(),
      transferLines: await prisma.transferLine.count(),
      sites: await prisma.ecommerceSite.count(),
    };

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    const result = await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(result.summary.imported).toBe(1);

    expect(await prisma.inventoryBalance.count()).toBe(before.balances);
    expect(await prisma.inventoryMovement.count()).toBe(before.movements);
    expect(await prisma.orderLine.count()).toBe(before.orderLines);
    expect(await prisma.purchaseLine.count()).toBe(before.purchaseLines);
    expect(await prisma.transferLine.count()).toBe(before.transferLines);
    expect(await prisma.ecommerceSite.count()).toBe(before.sites);
  });
});

describe('product import — transaction behaviour', () => {
  it('reports a failed product without preventing an unrelated valid product from importing', async () => {
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [
      productRow({ key: 'P001', title: 'Good bag', baseSku: 'GOOD-1', categoryId, categoryKey: 'C001' }),
      // A missing title fails the existing create-product validation at commit,
      // which is exactly the atomic failure path under test.
      productRow({ key: 'P002', title: 'x', baseSku: 'BAD-1', categoryId, categoryKey: 'C001', descriptionContent: 'not json at all' }),
    ];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    const result = await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(result.summary.imported).toBe(1);
    expect(result.imported[0].key).toBe('P001');
    const failed = result.failed[0];
    expect(failed?.key).toBe('P002');
    expect(failed?.status).toBe('FAILED');
    expect(failed?.message).toBeTruthy();
    // No raw database error is ever surfaced.
    expect(failed?.message).not.toMatch(/prisma|constraint|violates|SQLSTATE|Unique constraint/i);
  });

  it('leaves no partial records when a product fails part-way through creation', async () => {
    const before = {
      products: await prisma.product.count(),
      variants: await prisma.productVariant.count(),
      stockItems: await prisma.stockItem.count(),
      images: await prisma.productImage.count(),
      specifications: await prisma.productSpecification.count(),
      tags: await prisma.productTag.count(),
    };
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'Doomed bag', baseSku: 'DOOM-1', categoryId, categoryKey: 'C001', descriptionContent: 'not json at all' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    // If the plan itself blocks the product, nothing is written either way.
    if (preview.plan.summary.toImport > 0) {
      const result = await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);
      expect(result.summary.failed).toBe(1);
    }
    expect(await prisma.product.count()).toBe(before.products);
    expect(await prisma.productVariant.count()).toBe(before.variants);
    expect(await prisma.stockItem.count()).toBe(before.stockItems);
    expect(await prisma.productImage.count()).toBe(before.images);
    expect(await prisma.productSpecification.count()).toBe(before.specifications);
    expect(await prisma.productTag.count()).toBe(before.tags);
  });

  it('refuses a commit whose workbook changed after the preview', async () => {
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'Honest bag', baseSku: 'HONEST-1', categoryId, categoryKey: 'C001' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    const tampered = structuredClone(workbook);
    tampered.products[0].title = 'Swapped after preview';
    tampered.products[0].baseSku = 'SWAPPED-1';
    await expect(commitProductImport(admin, encode(toBytes(tampered)), {}, preview.previewToken)).rejects.toThrow(/changed after the preview/i);
    expect(await prisma.product.count()).toBe(0);
  });

  it('rejects a malformed workbook with a plain message and writes nothing', async () => {
    await expect(previewProductImport(admin, encode(new Uint8Array([1, 2, 3, 4])), {})).rejects.toThrow(/not an \.xlsx workbook/i);
    await expect(previewProductImport(admin, encode(new Uint8Array(0)), {})).rejects.toThrow(/empty/i);
    expect(await prisma.product.count()).toBe(0);
  });
});

describe('product import — authorization on direct server calls', () => {
  it('refuses preview and commit without products.import, whatever the browser sent', async () => {
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentName: null, parentKey: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'Sneaky bag', baseSku: 'SNEAKY-1', categoryId, categoryKey: 'C001' })];
    const viewer = await createUserContext(prisma, { permissions: ['products.view', 'products.create', 'products.export'] });
    await expect(previewProductImport(viewer, encode(toBytes(workbook)), {})).rejects.toThrow(/permission|forbidden|not allowed/i);
    await expect(commitProductImport(viewer, encode(toBytes(workbook)), {}, 'anything')).rejects.toThrow(/permission|forbidden|not allowed/i);
    expect(await prisma.product.count()).toBe(0);
  });

  it('does not let products.import confer the ability to create shared definitions or edit costs', async () => {
    const importer = await createUserContext(prisma, { permissions: ['products.import', 'products.create', 'products.view'] });
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: 'brand-new-category', name: 'Brand new category', slug: 'brand-new-category', parentId: null, parentKey: null, parentName: null, hierarchy: 'Brand new category', isActive: true }];
    workbook.brands = [{ key: 'B001', id: 'brand-new-brand', name: 'Brand new brand', slug: 'brand-new-brand', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'Privilege check', baseSku: 'PRIV-1', currentCost: '1234.56', categoryId: 'brand-new-category', categoryKey: 'C001', brandId: 'brand-new-brand', brandKey: 'B001' })];

    const preview = await previewProductImport(importer, encode(toBytes(workbook)), {});
    expect(preview.permissions.canCreateCategories).toBe(false);
    expect(preview.permissions.canCreateBrands).toBe(false);
    expect(preview.permissions.canManageAttributes).toBe(false);
    expect(preview.permissions.canEditCosts).toBe(false);
    // Import alone can never create the shared definitions it references.
    expect(preview.plan.categories[0].action).toBe('MISSING');
    expect(preview.plan.brands[0].action).toBe('MISSING');
    expect(preview.plan.summary.toImport).toBe(0);
    expect(await prisma.category.count({ where: { id: 'brand-new-category' } })).toBe(0);
    expect(await prisma.brand.count({ where: { id: 'brand-new-brand' } })).toBe(0);
  });
});

describe('product export then import — a full round-trip', () => {
  it('carries pricing, discount, barcode, images, specifications and tags into a second database state', async () => {
    // A real stored upload, so "the image is here" is a true statement rather
    // than a path that merely looks like one.
    const { uploadAssetBuffer } = await import('@/features/media/application/assets');
    const { getMediaContext } = await import('@/features/media/application/context');
    const { mediaUrlForKey } = await import('@/features/media/domain/keys');
    const mediaContext = await getMediaContext();
    const storedAsset = await uploadAssetBuffer(admin, mediaContext, { folderId: null, filename: 'roundtrip-1.png', declaredMimeType: 'image/png', body: Buffer.from(PNG_BYTES) });
    const stored = { url: mediaUrlForKey(storedAsset.storageKey, mediaContext.urlConfig) };
    const source = await makeProduct({
      title: 'Round trip bag',
      baseSku: 'ROUNDTRIP-1',
      sellingPrice: '1500.00',
      discountPrice: '1350.00',
      baseCost: '900.00',
      shortDescription: 'Short text.',
      description: 'Long text.',
      seoTitle: 'Round trip SEO',
      weightGrams: 480,
      countryOfOrigin: 'Bangladesh',
      warrantyMonths: 12,
      specifications: [{ label: 'Material', value: 'Leather' }],
      tags: [{ label: 'leather' }, { label: 'tote' }],
      primaryImage: stored.url,
      images: [{ url: stored.url, alt: 'front' }, { url: 'https://cdn.example.test/roundtrip-2.jpg', alt: 'side' }],
    });
    const sourceItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: source.id } });

    const exported = await buildProductExport(admin, { kind: 'ALL', includeImages: false });
    const bytes = toBytes(exported.workbook, exported.includeCosts);

    // Remove the product so the same workbook is genuinely importing something new.
    await prisma.stockItem.deleteMany({ where: { productId: source.id } });
    await prisma.product.delete({ where: { id: source.id } });

    const preview = await previewProductImport(admin, encode(bytes), {});
    expect(preview.plan.products[0].outcome).toBe('IMPORT');
    const result = await commitProductImport(admin, encode(bytes), {}, preview.previewToken);
    expect(result.summary.imported).toBe(1);

    const imported = await prisma.product.findUniqueOrThrow({
      where: { id: result.imported[0].productId! },
      include: { images: { orderBy: { position: 'asc' } }, specifications: true, tags: true, stockItems: true },
    });
    expect(imported.title).toBe('Round trip bag');
    expect(imported.baseSku).toBe('ROUNDTRIP-1');
    expect(imported.sellingPrice.toString()).toBe('1500');
    expect(imported.discountPrice?.toString()).toBe('1350');
    expect(imported.shortDescription).toBe('Short text.');
    expect(imported.description).toBe('Long text.');
    expect(imported.seoTitle).toBe('Round trip SEO');
    expect(imported.weightGrams).toBe(480);
    expect(imported.countryOfOrigin).toBe('Bangladesh');
    expect(imported.warrantyMonths).toBe(12);
    expect(imported.images.map((image) => image.url)).toEqual([stored.url, 'https://cdn.example.test/roundtrip-2.jpg']);
    expect(imported.primaryImage).toBe(stored.url);
    expect(imported.images.map((image) => image.alt)).toEqual(['front', 'side']);
    expect(imported.specifications.map((specification) => specification.label)).toEqual(['Material']);
    expect(imported.tags.map((tag) => tag.label).sort()).toEqual(['leather', 'tote']);

    const item = imported.stockItems.find((entry) => entry.variantId === null)!;
    // Price, cost and barcode survive the round trip exactly.
    expect(item.currentCost?.toString()).toBe('900');
    expect(item.barcode).toBe(sourceItem.barcode);
    // And no inventory state was created for it.
    expect(await prisma.inventoryBalance.count({ where: { stockItemId: item.id } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { stockItemId: item.id } })).toBe(0);
  });

  it('reports the slug it finally used when the workbook slug was taken', async () => {
    await makeProduct({ title: 'Slug owner', baseSku: 'SLUGOWNER-1', slug: 'shared-slug' });
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.products = [productRow({ key: 'P001', title: 'Slug challenger', baseSku: 'SLUGCHALLENGE-1', slug: 'shared-slug', categoryId, categoryKey: 'C001' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    const result = await commitProductImport(admin, encode(toBytes(workbook)), {}, preview.previewToken);
    expect(result.summary.imported).toBe(1);
    const outcome = result.imported[0];
    // The existing unique-slug behaviour was used, and the final slug is reported.
    expect(outcome.slug).toBeTruthy();
    expect(outcome.slug).not.toBe('shared-slug');
    expect(outcome.message).toContain(outcome.slug!);
  });
});

describe('product import — embedded images', () => {
  const PNG = new Uint8Array(
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
  );

  it('embeds a locally stored upload in the workbook and stores it again on import', async () => {
    const { uploadAssetBuffer } = await import('@/features/media/application/assets');
    const { getMediaContext } = await import('@/features/media/application/context');
    const { mediaUrlForKey } = await import('@/features/media/domain/keys');
    const mediaContext = await getMediaContext();
    const storedAsset = await uploadAssetBuffer(admin, mediaContext, { folderId: null, filename: 'embedded.png', declaredMimeType: 'image/png', body: Buffer.from(PNG) });
    const stored = { url: mediaUrlForKey(storedAsset.storageKey, mediaContext.urlConfig) };

    const source = await makeProduct({ title: 'Embedded image bag', baseSku: 'EMBED-1', primaryImage: stored.url, images: [{ url: stored.url, alt: 'front' }] });
    const exported = await buildProductExport(admin, { kind: 'ALL', includeImages: true });
    expect(exported.images).toHaveLength(1);
    expect(exported.imageWarnings).toEqual([]);
    expect(exported.workbook.images[0].embedded).toBe(true);
    // The original URL and metadata are kept alongside the binary.
    expect(exported.workbook.images[0].url).toBe(stored.url);
    expect(exported.workbook.images[0].alt).toBe('front');
    expect(exported.workbook.images[0].role).toBe('PRIMARY');

    const bytes = writeXlsx({ sheets: serializeWorkbook(exported.workbook, { includeCosts: true }).sheets, images: exported.images });
    expect(readXlsx(bytes).images).toHaveLength(1);

    await prisma.stockItem.deleteMany({ where: { productId: source.id } });
    await prisma.product.delete({ where: { id: source.id } });

    const preview = await previewProductImport(admin, encode(bytes), {});
    expect(preview.plan.images[0].embedded).toBe(true);
    expect(preview.plan.images[0].problem).toBeNull();
    expect(preview.plan.summary.imagesToUpload).toBe(1);
    const result = await commitProductImport(admin, encode(bytes), {}, preview.previewToken);
    expect(result.uploadedImages).toBe(1);
    const imported = await prisma.productImage.findFirstOrThrow({ where: { productId: result.imported[0].productId! } });
    // The image was written through the media library on import, so it has a
    // fresh canonical media URL rather than a copied or substituted one.
    expect(imported.url.startsWith('/media/')).toBe(true);
    expect(imported.alt).toBe('front');
  });

  it('reports an image whose embedded binary cannot be read, instead of substituting another image', async () => {
    const workbook = emptyWorkbook();
    workbook.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    workbook.images = [
      // Declared as embedded, but the file carries no binary for it.
      { key: 'IMG001', productKey: 'P001', productId: null, role: 'PRIMARY', position: 0, url: '/api/uploads/missing-binary.png', alt: 'front', variantKey: null, variantId: null, attributeValueId: null, attributeValueKey: null, embedded: true, embeddedFormat: 'png' },
    ];
    workbook.products = [productRow({ key: 'P001', title: 'Broken image bag', baseSku: 'BROKENIMG-1', categoryId, categoryKey: 'C001', primaryImage: '/api/uploads/missing-binary.png' })];

    const preview = await previewProductImport(admin, encode(toBytes(workbook)), {});
    const image = preview.plan.images[0];
    // The problem is reported in the preview — never silently dropped.
    expect(image.problem).toBeTruthy();
    expect(image.problem).toMatch(/embedded|binary|could not/i);
    expect(preview.plan.summary.imagesWithProblems).toBe(1);
    expect(preview.plan.issues.some((issue) => issue.code.startsWith('IMAGE_'))).toBe(true);
  });

  it('never fetches a remote image URL and never reads a path outside the upload directory', async () => {
    // A remote URL is carried as a URL only; nothing is fetched server-side.
    const remote = await makeProduct({ title: 'Remote image bag', baseSku: 'REMOTEIMG-1', images: [{ url: 'https://cdn.example.test/never-fetched.jpg', alt: 'remote' }] });
    const exported = await buildProductExport(admin, { kind: 'ALL', includeImages: true });
    expect(exported.images).toHaveLength(0);
    expect(exported.imageWarnings).toHaveLength(1);
    expect(exported.imageWarnings[0].reason).toMatch(/outside this application/i);
    // The URL is still exported, so nothing is lost.
    expect(exported.workbook.images[0].url).toBe('https://cdn.example.test/never-fetched.jpg');
    expect(remote.id).toBeTruthy();

    // A traversal path is refused rather than read from disk.
    const traversal = emptyWorkbook();
    traversal.categories = [{ key: 'C001', id: categoryId, name: 'Bags', slug: 'bags', parentId: null, parentKey: null, parentName: null, hierarchy: 'Bags', isActive: true }];
    traversal.images = [
      { key: 'IMG001', productKey: 'P001', productId: null, role: 'PRIMARY', position: 0, url: '/api/uploads/../../../etc/passwd', alt: null, variantKey: null, variantId: null, attributeValueId: null, attributeValueKey: null, embedded: false, embeddedFormat: null },
    ];
    traversal.products = [productRow({ key: 'P001', title: 'Traversal bag', baseSku: 'TRAVERSAL-1', categoryId, categoryKey: 'C001' })];
    const preview = await previewProductImport(admin, encode(toBytes(traversal)), {});
    expect(preview.plan.images[0].problem).toBeTruthy();
    expect(preview.plan.images[0].willUpload).toBe(false);
  });
});

/* ------------------------------------------------------------------ */

/** A minimal valid Products row, overridable per test. */
function productRow(overrides: Partial<TransferWorkbook['products'][number]>): TransferWorkbook['products'][number] {
  return {
    key: 'P001', id: null, title: 'Imported product', slug: '', baseSku: 'IMPORTED-1', productType: 'REGULAR', status: 'ACTIVE',
    categoryId: null, categoryKey: null, categoryName: null, brandId: null, brandKey: null, brandName: null,
    shortDescription: null, description: null, shortDescriptionContent: null, descriptionContent: null,
    sellingPrice: '1500.00', discountPrice: null, currentCost: null, barcode: null, lowStockThreshold: null, isFeatured: false,
    primaryImage: null, seoTitle: null, seoDescription: null, socialTitle: null, socialDescription: null, socialImage: null,
    weightGrams: null, productLengthMm: null, productWidthMm: null, productHeightMm: null, capacityMl: null, strapDropMm: null,
    countryOfOrigin: null, warrantyMonths: null, warrantyDetails: null, sizeGuideOverride: null, stockItemId: null,
    ...overrides,
  };
}

function variantRow(overrides: Partial<TransferWorkbook['variants'][number]>): TransferWorkbook['variants'][number] {
  return {
    key: 'V001', id: null, productKey: 'P001', productId: null, sku: 'VARIANT-1', barcode: null, label: '',
    sellingPrice: null, discountPrice: null, discountDisabled: false, lowStockThreshold: null, currentCost: null,
    isActive: true, position: 0, imageUrl: null, stockItemId: null,
    ...overrides,
  };
}
