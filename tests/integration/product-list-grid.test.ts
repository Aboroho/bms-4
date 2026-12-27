import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InventoryBucket, type PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique, stockIn } from '../helpers/factories';
import { createProduct, archiveProduct, deactivateProduct } from '@/features/catalogue/server';
import { listProductGrid, getProductCartOptions, getProductQuickView } from '@/features/catalogue/application/queries/product-grid';
import type { SessionUser } from '@/lib/auth/session';

/**
 * The Product List read model and the Add to Cart read.
 *
 * Covers the three status tabs and their counts, search/category/brand
 * filtering and pagination within a tab, and the rule that only real, active,
 * sellable stock items can reach the cart — never an inactive product, never an
 * archived product and never an inactive variant.
 */

let prisma: PrismaClient;
let admin: SessionUser & { __roleId: string };
let storeId: string;
let categoryId: string;
let brandId: string;

function input(title: string, baseSku: string, overrides: Record<string, unknown> = {}) {
  return {
    title,
    baseSku,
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

async function makeProduct(title: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const { id } = await createProduct(admin, input(title, unique('GRID').toUpperCase(), overrides) as never);
  return id;
}

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  const store = await createStore(prisma, unique('GridStore'));
  storeId = store.id;
  admin = (await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeId] })) as never;
  categoryId = (await createCategory(prisma, 'Bags')).id;
  brandId = (await prisma.brand.create({ data: { name: 'Acme', slug: unique('acme') } })).id;
});

describe('three status tabs', () => {
  it('filters by exactly one status at a time and defaults to Active', async () => {
    const activeId = await makeProduct('Active bag');
    const inactiveId = await makeProduct('Inactive bag');
    const archivedId = await makeProduct('Archived bag');
    await deactivateProduct(admin, inactiveId);
    await archiveProduct(admin, archivedId, 'No longer sold');

    const active = await listProductGrid({ status: 'ACTIVE', page: 1, pageSize: 50 });
    expect(active.rows.map((row) => row.id)).toEqual([activeId]);

    const inactive = await listProductGrid({ status: 'INACTIVE', page: 1, pageSize: 50 });
    expect(inactive.rows.map((row) => row.id)).toEqual([inactiveId]);

    const archived = await listProductGrid({ status: 'ARCHIVED', page: 1, pageSize: 50 });
    expect(archived.rows.map((row) => row.id)).toEqual([archivedId]);
  });

  it('counts each status for the tab badges', async () => {
    await makeProduct('A1');
    await makeProduct('A2');
    const inactiveId = await makeProduct('I1');
    const archivedId = await makeProduct('R1');
    await deactivateProduct(admin, inactiveId);
    await archiveProduct(admin, archivedId, 'Archived for the tab count test');

    const page = await listProductGrid({ status: 'ACTIVE', page: 1, pageSize: 50 });
    expect(page.counts).toEqual({ ACTIVE: 2, INACTIVE: 1, ARCHIVED: 1 });
  });

  it('counts reflect the applied search and filters, not the whole catalogue', async () => {
    await makeProduct('Leather wallet');
    await makeProduct('Canvas wallet');
    const other = await makeProduct('Leather belt');
    await deactivateProduct(admin, other);

    const searched = await listProductGrid({ status: 'ACTIVE', q: 'wallet', page: 1, pageSize: 50 });
    expect(searched.total).toBe(2);
    // The inactive "Leather belt" does not match "wallet", so the Inactive tab reads 0.
    expect(searched.counts).toEqual({ ACTIVE: 2, INACTIVE: 0, ARCHIVED: 0 });
  });

  it('shows an archived product only in the Archived tab, never in Active', async () => {
    const id = await makeProduct('Will be archived');
    await archiveProduct(admin, id, 'Archived by the tab isolation test');
    const active = await listProductGrid({ status: 'ACTIVE', page: 1, pageSize: 50 });
    const archived = await listProductGrid({ status: 'ARCHIVED', page: 1, pageSize: 50 });
    expect(active.rows).toHaveLength(0);
    expect(archived.rows.map((row) => row.id)).toEqual([id]);
  });
});

describe('search, filters and pagination inside the selected tab', () => {
  it('applies search within the selected status tab only', async () => {
    const activeMatch = await makeProduct('Blue wallet');
    const inactiveMatch = await makeProduct('Blue wallet inactive');
    await deactivateProduct(admin, inactiveMatch);

    const active = await listProductGrid({ status: 'ACTIVE', q: 'Blue wallet', page: 1, pageSize: 50 });
    expect(active.rows.map((row) => row.id)).toEqual([activeMatch]);

    const inactive = await listProductGrid({ status: 'INACTIVE', q: 'Blue wallet', page: 1, pageSize: 50 });
    expect(inactive.rows.map((row) => row.id)).toEqual([inactiveMatch]);
  });

  it('filters by category and brand within the tab', async () => {
    const otherCategory = await createCategory(prisma, 'Belts');
    const wanted = await makeProduct('Branded bag', { brandId });
    await makeProduct('Other category bag', { categoryId: otherCategory.id });

    const byBrand = await listProductGrid({ status: 'ACTIVE', brandId, page: 1, pageSize: 50 });
    expect(byBrand.rows.map((row) => row.id)).toEqual([wanted]);

    const byCategory = await listProductGrid({ status: 'ACTIVE', categoryId: otherCategory.id, page: 1, pageSize: 50 });
    expect(byCategory.rows).toHaveLength(1);
    expect(byCategory.rows[0]!.title).toBe('Other category bag');
  });

  it('paginates within the selected tab and reports the filtered total', async () => {
    for (let index = 0; index < 5; index += 1) await makeProduct(`Paged ${index}`);
    const inactiveId = await makeProduct('Paged inactive');
    await deactivateProduct(admin, inactiveId);

    const firstPage = await listProductGrid({ status: 'ACTIVE', page: 1, pageSize: 2 });
    expect(firstPage.rows).toHaveLength(2);
    expect(firstPage.total).toBe(5);
    const thirdPage = await listProductGrid({ status: 'ACTIVE', page: 3, pageSize: 2 });
    expect(thirdPage.rows).toHaveLength(1);
    // The inactive product is not part of any Active page.
    const all = [...firstPage.rows, ...(await listProductGrid({ status: 'ACTIVE', page: 2, pageSize: 2 })).rows, ...thirdPage.rows];
    expect(all.map((row) => row.id)).not.toContain(inactiveId);
  });
});

describe('product card data', () => {
  it('shows the effective selling price of a regular product', async () => {
    const id = await makeProduct('Discounted bag', { sellingPrice: '2000.00', discountPrice: '1500.00' });
    const page = await listProductGrid({ status: 'ACTIVE', page: 1, pageSize: 50 });
    const card = page.rows.find((row) => row.id === id)!;
    expect(card.price).toBe('1500.00');
    expect(card.priceRange).toBeNull();
    expect(card.hasDiscount).toBe(true);
    expect(card.sellable).toBe(true);
  });

  it('shows a variant price range when variants differ, and one price when they do not', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
    const rangedId = await createProduct(
      admin,
      input('Ranged bag', unique('RNG').toUpperCase(), {
        productType: 'VARIANT',
        attributeIds: [colour.id],
        variants: [
          { sku: unique('RNGA').toUpperCase(), label: 'Red', attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1000.00', cost: '500.00', isActive: true },
          { sku: unique('RNGB').toUpperCase(), label: 'Blue', attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '1800.00', cost: '500.00', isActive: true },
        ],
      }) as never,
    );
    const page = await listProductGrid({ status: 'ACTIVE', page: 1, pageSize: 50 });
    const card = page.rows.find((row) => row.id === rangedId.id)!;
    expect(card.priceRange).toEqual({ min: '1000.00', max: '1800.00' });
    expect(card.price).toBe('1000.00');
    expect(card.sellableCount).toBe(2);
  });

  it('marks inactive and archived products as not sellable', async () => {
    const inactiveId = await makeProduct('Not sellable inactive');
    const archivedId = await makeProduct('Not sellable archived');
    await deactivateProduct(admin, inactiveId);
    await archiveProduct(admin, archivedId, 'Archived for the sellable test');

    const inactive = await listProductGrid({ status: 'INACTIVE', page: 1, pageSize: 50 });
    expect(inactive.rows.find((row) => row.id === inactiveId)!.sellable).toBe(false);
    const archived = await listProductGrid({ status: 'ARCHIVED', page: 1, pageSize: 50 });
    expect(archived.rows.find((row) => row.id === archivedId)!.sellable).toBe(false);
    // The card is still readable — it keeps its own catalogue price.
    expect(archived.rows.find((row) => row.id === archivedId)!.price).toBe('1000.00');
  });
});

describe('Add to Cart options', () => {
  it('returns the single default stock item of a regular product', async () => {
    const id = await makeProduct('Regular for cart');
    const options = await getProductCartOptions(id);
    expect(options!.sellable).toBe(true);
    expect(options!.options).toHaveLength(1);
    expect(options!.options[0]!.variantLabel).toBeNull();
    expect(options!.options[0]!.attributeValues).toEqual([]);
    expect(options!.options[0]!.price).toBe('1000.00');
  });

  it('returns every real active variant, with its own attributes and effective price', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue', 'Green']);
    const size = await createAttribute(prisma, 'Size', ['M', 'L']);
    const { id } = await createProduct(
      admin,
      input('Variant for cart', unique('VRC').toUpperCase(), {
        productType: 'VARIANT',
        attributeIds: [colour.id, size.id],
        variants: [
          { sku: unique('VR1').toUpperCase(), label: 'Red / M', attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[0]!.id }, sellingPrice: '1200.00', cost: '600.00', isActive: true },
          { sku: unique('VR2').toUpperCase(), label: 'Blue / L', attributeValueIds: { [colour.id]: colour.values[1]!.id, [size.id]: size.values[1]!.id }, sellingPrice: '1400.00', cost: '600.00', isActive: true },
        ],
      }) as never,
    );

    const options = await getProductCartOptions(id);
    expect(options!.sellable).toBe(true);
    // Exactly the two variants that exist — never 3 colours × 2 sizes = 6.
    expect(options!.options).toHaveLength(2);
    const attributes = options!.options.map((option) => option.attributeValues.map((attribute) => attribute.value).sort());
    expect(attributes).toEqual([['M', 'Red'], ['Blue', 'L']]);
    expect(options!.options.map((option) => option.price).sort()).toEqual(['1200.00', '1400.00']);
  });

  it('excludes inactive variants so they can never be added to the cart', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
    const { id } = await createProduct(
      admin,
      input('Partly inactive', unique('PIA').toUpperCase(), {
        productType: 'VARIANT',
        attributeIds: [colour.id],
        variants: [
          { sku: unique('PI1').toUpperCase(), label: 'Red', attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1000.00', cost: '500.00', isActive: true },
          { sku: unique('PI2').toUpperCase(), label: 'Blue', attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '1000.00', cost: '500.00', isActive: false },
        ],
      }) as never,
    );

    const options = await getProductCartOptions(id);
    expect(options!.options).toHaveLength(1);
    expect(options!.options[0]!.attributeValues.map((attribute) => attribute.value)).toEqual(['Red']);
  });

  it('refuses inactive and archived products outright', async () => {
    const inactiveId = await makeProduct('Cart inactive');
    const archivedId = await makeProduct('Cart archived');
    await deactivateProduct(admin, inactiveId);
    await archiveProduct(admin, archivedId, 'Archived for the cart test');

    const inactive = await getProductCartOptions(inactiveId);
    expect(inactive!.sellable).toBe(false);
    expect(inactive!.options).toEqual([]);
    expect(inactive!.reason).toMatch(/Inactive products cannot be added/i);

    const archived = await getProductCartOptions(archivedId);
    expect(archived!.sellable).toBe(false);
    expect(archived!.options).toEqual([]);
    expect(archived!.reason).toMatch(/Archived products cannot be added/i);
  });

  it('never mutates inventory — reading options and adding to the cart changes no balance', async () => {
    const id = await makeProduct('Cart does not reserve');
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: id }, select: { id: true } });
    await stockIn(prisma, { storeId, stockItemId: stockItem.id, quantity: 7 });
    const before = await prisma.inventoryBalance.findFirst({
      where: { stockItemId: stockItem.id, storeId, bucket: InventoryBucket.AVAILABLE },
    });
    const movementsBefore = await prisma.inventoryMovement.count({ where: { stockItemId: stockItem.id } });

    await getProductCartOptions(id);
    await getProductCartOptions(id);

    const after = await prisma.inventoryBalance.findFirst({
      where: { stockItemId: stockItem.id, storeId, bucket: InventoryBucket.AVAILABLE },
    });
    expect(after?.quantity).toBe(before?.quantity);
    expect(await prisma.inventoryMovement.count({ where: { stockItemId: stockItem.id } })).toBe(movementsBefore);
  });

  it('reports real availability without treating out-of-stock as unsellable', async () => {
    const id = await makeProduct('Out of stock but sellable');
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: id }, select: { id: true } });
    const empty = await getProductCartOptions(id);
    expect(empty!.options[0]!.inStock).toBe(false);
    // Still sellable: the existing order policy decides what an out-of-stock line means.
    expect(empty!.sellable).toBe(true);

    await stockIn(prisma, { storeId, stockItemId: stockItem.id, quantity: 3 });
    const stocked = await getProductCartOptions(id);
    expect(stocked!.options[0]!.inStock).toBe(true);
  });
});

/*
 * Sellability-in-SQL regression coverage.
 *
 * `GRID_SELECT` used to load every stock item of a product — inactive items
 * and items of inactive variants included — and `toCard()` filtered them out
 * in Node.js. The filter now lives in the relation selection itself, so these
 * tests pin the edges where that move could change an answer: a cheaper
 * INACTIVE variant must not drag the card's price (or its price range) down,
 * an inactive variant must not inflate the sellable count, and a product whose
 * only stock item is inactive must fall back to its catalogue price and report
 * itself not sellable.
 */
describe('sellable items are filtered in the database, not in Node.js', () => {
  it('ignores an inactive variant completely: price, range and sellable count', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
    const id = await createProduct(
      admin,
      input('One live variant', unique('LIVE').toUpperCase(), {
        productType: 'VARIANT',
        attributeIds: [colour.id],
        variants: [
          { sku: unique('LIVEA').toUpperCase(), label: 'Red', attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1000.00', cost: '500.00', isActive: true },
          // Cheaper AND inactive: if it leaked through, the card would show 100.00.
          { sku: unique('LIVEB').toUpperCase(), label: 'Blue', attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '100.00', cost: '500.00', isActive: false },
        ],
      }) as never,
    );
    const page = await listProductGrid({ status: 'ACTIVE', page: 1, pageSize: 50 });
    const card = page.rows.find((row) => row.id === id.id)!;
    expect(card.price).toBe('1000.00');
    expect(card.priceRange).toBeNull();
    expect(card.sellableCount).toBe(1);
    expect(card.sellable).toBe(true);
  });

  it('ignores an inactive stock item belonging to an active variant', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
    const id = await createProduct(
      admin,
      input('One live item', unique('ITEM').toUpperCase(), {
        productType: 'VARIANT',
        attributeIds: [colour.id],
        variants: [
          { sku: unique('ITEMA').toUpperCase(), label: 'Red', attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1000.00', cost: '500.00', isActive: true },
          { sku: unique('ITEMB').toUpperCase(), label: 'Blue', attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '2000.00', cost: '500.00', isActive: true },
        ],
      }) as never,
    );
    // Deactivate the dearer item at the database level; the card must not see it.
    const dearer = await prisma.stockItem.findFirstOrThrow({ where: { productId: id.id, sellingPrice: '2000.00' } });
    await prisma.stockItem.update({ where: { id: dearer.id }, data: { isActive: false } });

    const page = await listProductGrid({ status: 'ACTIVE', page: 1, pageSize: 50 });
    const card = page.rows.find((row) => row.id === id.id)!;
    expect(card.price).toBe('1000.00');
    expect(card.priceRange).toBeNull();
    expect(card.sellableCount).toBe(1);
  });

  it('falls back to the catalogue price and reports not sellable when nothing is sellable', async () => {
    const id = await makeProduct('Nothing live', { sellingPrice: '750.00', discountPrice: '700.00' });
    await prisma.stockItem.updateMany({ where: { productId: id }, data: { isActive: false } });

    const page = await listProductGrid({ status: 'ACTIVE', page: 1, pageSize: 50 });
    const card = page.rows.find((row) => row.id === id)!;
    expect(card.sellableCount).toBe(0);
    expect(card.sellable).toBe(false);
    // The card stays readable on the product's own effective price.
    expect(card.price).toBe('700.00');
  });

  it('keeps total identical to the selected tab count on every tab', async () => {
    await makeProduct('Tab A');
    await makeProduct('Tab B');
    const inactiveId = await makeProduct('Tab C');
    await deactivateProduct(admin, inactiveId);

    for (const status of ['ACTIVE', 'INACTIVE', 'ARCHIVED'] as const) {
      const page = await listProductGrid({ status, page: 1, pageSize: 50 });
      expect(page.total).toBe(page.counts[status]);
    }
  });
});

describe('product quick view read model', () => {
  it('returns variant info without any stock figures to a viewer lacking inventory.stock.view', async () => {
    const id = await makeProduct('Quick view gated');
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: id }, select: { id: true } });
    await stockIn(prisma, { storeId, stockItemId: stockItem.id, quantity: 7 });
    const viewer = await createUserContext(prisma, { permissions: ['products.view'], storeIds: [storeId] });

    const view = await getProductQuickView(viewer, id);
    expect(view!.variants).toHaveLength(1);
    expect(view!.variants[0]!.stockItemId).toBe(stockItem.id);
    // Not queried at all — never an invented zero.
    expect(view!.availableByStockItemId).toBeNull();
  });

  it('returns Stock-page scoped Available figures only under inventory.stock.view', async () => {
    const id = await makeProduct('Quick view scoped');
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: id }, select: { id: true } });
    await stockIn(prisma, { storeId, stockItemId: stockItem.id, quantity: 7 });
    const stockViewer = await createUserContext(prisma, { permissions: ['products.view', 'inventory.stock.view'], storeIds: [storeId] });

    const view = await getProductQuickView(stockViewer, id);
    // Visible scope covers the stock-view assignment; order scope does not.
    expect(view!.availableByStockItemId).toEqual({ [stockItem.id]: { order: 0, visible: 7 } });
  });

  it('returns null for an unknown product', async () => {
    expect(await getProductQuickView(admin, 'does-not-exist')).toBeNull();
  });
});
