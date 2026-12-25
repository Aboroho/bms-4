import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { listOrderPickerProducts, orderPickerProduct } from '@/features/orders/application/queries/picker';
import {
  listPurchasePickerProducts,
  purchasePickerProduct,
  purchasePickerProducts,
} from '@/features/purchases/application/queries/picker';
import { getRequestProfileSnapshot, profileOperation } from '@/lib/db-query-profiler';

/**
 * Picker list summaries vs full detail (§5F).
 *
 * Both pickers used to return every row's complete variant matrix — attribute
 * links, value images, stock items and (for purchases) current costs — even
 * though a collapsed row renders a title/SKU, one image, a price and a unit
 * count. The lists now return summaries and the detail is loaded on expansion
 * (`orderPickerProduct`) or on confirm (`purchasePickerProducts`, one batched
 * read). These tests pin:
 *
 *   - summary/detail parity: the collapsed price range, unit count, single-
 *     unit price and image the summary computes are the ones the full detail
 *     mapping produces today;
 *   - purchases: the list carries no variant rows and no costs at all, and
 *     the detail reads `currentCost` only when the caller is authorized to
 *     see costs (the server action decides; filtering after retrieval was
 *     not sufficient);
 *   - batched hydration returns full products in request order;
 *   - list reads stay bounded in round trips.
 */

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let categoryId: string;
let colourId: string;
let redId: string;
let blueId: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  actor = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma)).id;
  categoryId = (await createCategory(prisma)).id;
  const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
  colourId = colour.id;
  redId = colour.values[0]!.id;
  blueId = colour.values[1]!.id;
});

function productInput(overrides: Record<string, unknown> = {}) {
  return {
    title: unique('Picker item'),
    baseSku: unique('PKR').toUpperCase(),
    productType: 'REGULAR' as const,
    categoryId,
    brandId: null,
    description: null,
    sellingPrice: '1000.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
    ...overrides,
  };
}

async function makeProduct(overrides: Record<string, unknown> = {}): Promise<string> {
  const { id } = await createProduct(actor, productInput(overrides) as never);
  return id;
}

describe('order picker summaries match the full detail', () => {
  it('regular product: single loose item drives count, price and image', async () => {
    const id = await makeProduct({ sellingPrice: '1500.00', discountPrice: '1200.00', primaryImage: 'https://cdn/p.jpg' });
    await prisma.stockItem.updateMany({ where: { productId: id }, data: { imageUrl: 'https://cdn/item.jpg' } });

    const detail = await orderPickerProduct(id);
    const list = await listOrderPickerProducts({ storeId, page: 1, pageSize: 50 });
    const summary = list.rows.find((row) => row.id === id)!;

    expect(summary.variantCount).toBe(detail!.variants.length);
    expect(summary.priceRange).toEqual(detail!.priceRange);
    expect(summary.singleVariantPrice).toEqual({
      unitPrice: detail!.variants[0]!.unitPrice,
      sellingPrice: detail!.variants[0]!.sellingPrice,
      discountPrice: detail!.variants[0]!.discountPrice,
    });
    // The loose item's own photo is the collapsed image, as the full mapping resolves it.
    expect(summary.imageUrl).toBe(detail!.variants[0]!.imageUrl);
    // Collapsed shape only.
    expect(summary).not.toHaveProperty('variants');
    expect(summary).not.toHaveProperty('axes');
    expect(summary).not.toHaveProperty('attributes');
  });

  it('variant product: price range spans variants, inactive ones excluded', async () => {
    const id = await makeProduct({
      productType: 'VARIANT',
      attributeIds: [colourId],
      variants: [
        { sku: unique('PKA').toUpperCase(), label: 'Red', attributeValueIds: { [colourId]: redId }, sellingPrice: '800.00', discountPrice: '700.00', cost: '400.00', isActive: true },
        { sku: unique('PKB').toUpperCase(), label: 'Blue', attributeValueIds: { [colourId]: blueId }, sellingPrice: '1200.00', cost: '400.00', isActive: true },
      ],
    });

    const detail = await orderPickerProduct(id);
    const list = await listOrderPickerProducts({ storeId, page: 1, pageSize: 50 });
    const summary = list.rows.find((row) => row.id === id)!;

    expect(summary.variantCount).toBe(2);
    expect(summary.variantCount).toBe(detail!.variants.length);
    expect(summary.priceRange).toEqual({ min: '700.00', max: '1200.00' });
    expect(summary.priceRange).toEqual(detail!.priceRange);
    expect(summary.singleVariantPrice).toBeNull();
    // Multi-unit rows show the product photo, not a variant's.
    expect(summary.imageUrl).toBe(detail!.imageUrl);
  });

  it('a variant with no active stock item still counts and prices the row the same', async () => {
    const id = await makeProduct({
      productType: 'VARIANT',
      attributeIds: [colourId],
      variants: [
        { sku: unique('PKC').toUpperCase(), label: 'Red', attributeValueIds: { [colourId]: redId }, sellingPrice: '800.00', cost: '400.00', isActive: true },
        { sku: unique('PKD').toUpperCase(), label: 'Blue', attributeValueIds: { [colourId]: blueId }, sellingPrice: '300.00', cost: '400.00', isActive: true },
      ],
    });
    // The cheaper blue variant's stock item is inactive: the variant row still
    // exists in the full mapping (with no stock item), so both shapes count it.
    await prisma.stockItem.updateMany({ where: { productId: id, sellingPrice: '300.00' }, data: { isActive: false } });

    const detail = await orderPickerProduct(id);
    const list = await listOrderPickerProducts({ storeId, page: 1, pageSize: 50 });
    const summary = list.rows.find((row) => row.id === id)!;

    expect(detail!.variants).toHaveLength(2);
    expect(summary.variantCount).toBe(2);
    expect(summary.priceRange).toEqual(detail!.priceRange);
    expect(summary.priceRange).toEqual({ min: '300.00', max: '800.00' });
  });

  it('search finds a product by variant SKU, stock-item SKU, base SKU and title alike', async () => {
    const variantSku = unique('SRV').toUpperCase();
    const id = await makeProduct({
      title: unique('Searchable garment'),
      baseSku: unique('SRB').toUpperCase(),
      productType: 'VARIANT',
      attributeIds: [colourId],
      variants: [
        { sku: variantSku, label: 'Red', attributeValueIds: { [colourId]: redId }, sellingPrice: '800.00', cost: '400.00', isActive: true },
      ],
    });
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
    const byVariantSku = await listOrderPickerProducts({ q: variantSku.toLowerCase(), storeId, page: 1, pageSize: 50 });
    expect(byVariantSku.rows.map((row) => row.id)).toEqual([id]);
    const byStockSku = await listOrderPickerProducts({ q: stockItem.sku, storeId, page: 1, pageSize: 50 });
    expect(byStockSku.rows.map((row) => row.id)).toEqual([id]);
    const product = await prisma.product.findUniqueOrThrow({ where: { id } });
    const byTitle = await listOrderPickerProducts({ q: product.title, storeId, page: 1, pageSize: 50 });
    expect(byTitle.rows.map((row) => row.id)).toEqual([id]);
    const byBaseSku = await listOrderPickerProducts({ q: product.baseSku.toLowerCase(), storeId, page: 1, pageSize: 50 });
    expect(byBaseSku.rows.map((row) => row.id)).toEqual([id]);
  });

  it('availability filtering still applies to the summarized page', async () => {
    const stockedId = await makeProduct();
    const emptyId = await makeProduct();
    const stockedItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: stockedId } });
    await stockIn(prisma, { storeId, stockItemId: stockedItem.id, quantity: 5, actorName: actor.name });
    expect(await prisma.stockItem.count({ where: { productId: emptyId } })).toBe(1);

    const inStock = await listOrderPickerProducts({ storeId, availability: 'IN_STOCK', page: 1, pageSize: 50 });
    expect(inStock.rows.map((row) => row.id)).toEqual([stockedId]);
    const outOfStock = await listOrderPickerProducts({ storeId, availability: 'OUT_OF_STOCK', page: 1, pageSize: 50 });
    expect(outOfStock.rows.map((row) => row.id)).toEqual([emptyId]);
  });

  it('charges the canonical effective price: discount price wins, otherwise selling price (§6)', async () => {
    const id = await makeProduct({
      productType: 'VARIANT',
      attributeIds: [colourId],
      variants: [
        { sku: unique('PKP').toUpperCase(), label: 'Red', attributeValueIds: { [colourId]: redId }, sellingPrice: '800.00', discountPrice: '700.00', cost: '400.00', isActive: true },
        { sku: unique('PKQ').toUpperCase(), label: 'Blue', attributeValueIds: { [colourId]: blueId }, sellingPrice: '1200.00', cost: '400.00', isActive: true },
      ],
    });
    const detail = await orderPickerProduct(id);
    const byLabel = new Map(detail!.variants.map((variant) => [variant.label, variant]));
    // unitPrice — the figure the order line is seeded with — is the canonical
    // effective price (resolveEffectivePricing), never the raw selling price
    // when a discount price exists.
    expect(Number(byLabel.get('Red')!.unitPrice)).toBe(700);
    expect(Number(byLabel.get('Red')!.sellingPrice)).toBe(800);
    expect(Number(byLabel.get('Red')!.discountPrice)).toBe(700);
    expect(Number(byLabel.get('Blue')!.unitPrice)).toBe(1200);
    expect(byLabel.get('Blue')!.discountPrice).toBeNull();

    // A discounted REGULAR product charges its discount price, and the
    // collapsed summary agrees with the detail.
    const regularId = await makeProduct({ sellingPrice: '1500.00', discountPrice: '1200.00' });
    const regularDetail = await orderPickerProduct(regularId);
    expect(Number(regularDetail!.variants[0]!.unitPrice)).toBe(1200);
    expect(Number(regularDetail!.variants[0]!.sellingPrice)).toBe(1500);
    const list = await listOrderPickerProducts({ storeId, page: 1, pageSize: 50 });
    const summary = list.rows.find((row) => row.id === regularId)!;
    expect(Number(summary.singleVariantPrice!.unitPrice)).toBe(1200);
    expect(Number(summary.priceRange!.min)).toBe(1200);
    expect(Number(summary.priceRange!.max)).toBe(1200);
  });

  it('applies the availability filter in the database before pagination and counting (§7)', async () => {
    // Titles sort empties ('AAA') before stockeds ('ZZZ'): if the filter ran
    // only on the returned page, IN_STOCK page 1 (size 10) would be empty and
    // the total would still count all 30 products.
    const stockedIds: string[] = [];
    for (let index = 0; index < 25; index += 1) {
      await makeProduct({ title: `AAA empty ${unique('E')}` });
    }
    for (let index = 0; index < 5; index += 1) {
      stockedIds.push(await makeProduct({ title: `ZZZ stocked ${unique('S')}` }));
    }
    for (const stockedId of stockedIds) {
      const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: stockedId } });
      await stockIn(prisma, { storeId, stockItemId: item.id, quantity: 3, actorName: actor.name });
    }

    const inStock = await listOrderPickerProducts({ storeId, availability: 'IN_STOCK', page: 1, pageSize: 10 });
    expect(inStock.total).toBe(5);
    expect(inStock.rows.map((row) => row.id).sort()).toEqual([...stockedIds].sort());

    const outOfStock = await listOrderPickerProducts({ storeId, availability: 'OUT_OF_STOCK', page: 1, pageSize: 10 });
    expect(outOfStock.total).toBe(25);
    expect(outOfStock.rows).toHaveLength(10);
    expect(outOfStock.rows.some((row) => stockedIds.includes(row.id))).toBe(false);
  });

  it('reads a page in a bounded number of round trips', async () => {
    for (let i = 0; i < 5; i += 1) await makeProduct();
    await profileOperation('picker/orders-list', () => listOrderPickerProducts({ storeId, page: 1, pageSize: 50 }));
    const profile = getRequestProfileSnapshot(1)[0]!;
    // Products + page count + the summary relations (category/brand/variants/
    // stock items): a handful of statements, independent of how many variants
    // the page's products carry. The old full-detail read cost roughly double.
    expect(profile.queryCount).toBeLessThanOrEqual(8);
  });
});

describe('purchase picker summaries and cost-gated detail', () => {
  const SECRET_COST = '987654.32';

  async function makeCostedProduct(): Promise<string> {
    const id = await makeProduct({
      productType: 'VARIANT',
      attributeIds: [colourId],
      variants: [
        { sku: unique('CST').toUpperCase(), label: 'Red', attributeValueIds: { [colourId]: redId }, sellingPrice: '800.00', cost: '400.00', isActive: true },
        { sku: unique('CSU').toUpperCase(), label: 'Blue', attributeValueIds: { [colourId]: blueId }, sellingPrice: '900.00', cost: '450.00', isActive: true },
      ],
    });
    await prisma.stockItem.updateMany({ where: { productId: id }, data: { currentCost: SECRET_COST } });
    return id;
  }

  it('the list carries counts only — no variant rows and no costs anywhere', async () => {
    const id = await makeCostedProduct();
    const listing = await listPurchasePickerProducts({ page: 1, pageSize: 50 });
    const row = listing.rows.find((candidate) => candidate.id === id)!;
    expect(row.variantCount).toBe(2);
    expect(row).not.toHaveProperty('variants');
    // The confidential cost was never retrieved for the collapsed list.
    expect(JSON.stringify(listing.rows)).not.toContain(SECRET_COST);
  });

  it('detail without cost authorization returns null costs; with it, real costs', async () => {
    const id = await makeCostedProduct();

    const sealed = await purchasePickerProduct(id);
    expect(sealed!.variants).toHaveLength(2);
    expect(sealed!.variants.every((variant) => variant.defaultUnitCost === null)).toBe(true);

    const authorized = await purchasePickerProduct(id, { includeCost: true });
    expect(authorized!.variants.map((variant) => variant.defaultUnitCost)).toEqual([SECRET_COST, SECRET_COST]);
  });

  it('batch hydration returns full products in request order, omitting unknown ids', async () => {
    const first = await makeCostedProduct();
    const second = await makeCostedProduct();

    const batch = await purchasePickerProducts([second, 'no-such-product', first], { includeCost: true });
    expect(batch.map((product) => product.id)).toEqual([second, first]);
    expect(batch[0]!.variants).toHaveLength(2);
    expect(batch[0]!.variants[0]!.defaultUnitCost).toBe(SECRET_COST);

    const sealed = await purchasePickerProducts([first]);
    expect(sealed[0]!.variants.every((variant) => variant.defaultUnitCost === null)).toBe(true);
    expect(await purchasePickerProducts([])).toEqual([]);
  });

  it('reads a page in a bounded number of round trips', async () => {
    for (let i = 0; i < 5; i += 1) await makeProduct();
    await profileOperation('picker/purchases-list', () => listPurchasePickerProducts({ page: 1, pageSize: 50 }));
    const profile = getRequestProfileSnapshot(1)[0]!;
    expect(profile.queryCount).toBeLessThanOrEqual(6);
  });
});
