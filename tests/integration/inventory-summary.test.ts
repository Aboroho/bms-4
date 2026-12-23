import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InventoryBucket, type PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { getInventoryOverview, getInventorySummary } from '@/features/inventory/server';

/*
 * Inventory summary + products list (the redesigned Inventory page's two tabs).
 *
 * The Summary tab is a full-scope aggregate: all nine workflow buckets, On hand
 * as Available + Booked, NULL rows excluded, In air scoped to the selected
 * stores, and totals that never move with pagination or product filters. The
 * Products tab paginates products but applies the stock-status filter before
 * paginating and the attribute filters to the variants themselves.
 */

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeA: string;
let storeB: string;
let storeC: string;
let categoryId: string;

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  actor = await createUserContext(prisma, { isSuperAdmin: true });
  storeA = (await createStore(prisma)).id;
  storeB = (await createStore(prisma)).id;
  storeC = (await createStore(prisma)).id;
  categoryId = (await createCategory(prisma)).id;
});

function scope(...ids: string[]) {
  return ids.map((id) => ({ id, name: `Store ${id}` }));
}

/** A variant product with per-variant costs and optional attribute mapping. */
async function makeProduct(
  title: string,
  variants: Array<{ attributes?: Record<string, string>; cost?: string }> = [{ }],
  attributeIds: string[] = [],
) {
  // createProduct rejects duplicate variant combinations, so plain multi-row
  // fixtures get an auto-generated slot attribute keeping each row distinct.
  const auto = attributeIds.length === 0 && variants.length > 1
    ? await createAttribute(prisma, 'Slot', variants.map((_, index) => `S${index}`))
    : null;
  const { id } = await createProduct(actor, {
    title,
    baseSku: unique('SUM').toUpperCase(),
    productType: 'VARIANT',
    categoryId,
    brandId: null,
    description: null,
    sellingPrice: '500.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [...attributeIds, ...(auto ? [auto.id] : [])],
    variants: variants.map((variant, index) => ({
      sku: unique('SUMV').toUpperCase(),
      label: null,
      attributeValueIds: variant.attributes ?? (auto ? { [auto.id]: auto.values[index]!.id } : {}),
      sellingPrice: '500.00',
      cost: variant.cost ?? '100.00',
      isActive: true,
    })),
  });
  return prisma.product.findUniqueOrThrow({ where: { id }, include: { stockItems: { orderBy: { sku: 'asc' } } } });
}

/** Write a balance row directly (including the legacy NULL-bucket shape). */
async function setBalance(itemId: string, storeId: string, bucket: string, quantity: number): Promise<void> {
  await prisma.inventoryBalance.upsert({
    where: { stockItemId_bucket_storeId: { stockItemId: itemId, bucket: bucket as InventoryBucket, storeId } },
    update: { quantity },
    create: { stockItemId: itemId, storeId, bucket: bucket as InventoryBucket, quantity },
  });
}

describe('inventory summary', () => {
  it('totals all nine workflow buckets and derives On hand as Available plus Booked', async () => {
    const product = await makeProduct('Bucket totals', [{ cost: '100.00' }]);
    const item = product.stockItems[0]!;
    await setBalance(item.id, storeA, 'AVAILABLE', 10);
    await setBalance(item.id, storeA, 'BOOKED', 4);
    await setBalance(item.id, storeA, 'INCOMING_TRANSIT', 2);
    await setBalance(item.id, storeA, 'OUTGOING_TRANSIT', 3);
    await setBalance(item.id, storeA, 'DAMAGED', 1);
    await setBalance(item.id, storeA, 'COMPLETE', 5);
    await setBalance(item.id, storeA, 'LOST', 2);
    await setBalance(item.id, storeA, 'IN_AIR', 7);
    await setBalance(item.id, storeA, 'LOST_IN_AIR', 1);

    const summary = await getInventorySummary(scope(storeA), true);
    expect(summary).toMatchObject({
      available: 10,
      booked: 4,
      incomingTransit: 2,
      outgoingTransit: 3,
      inTransit: 5,
      damaged: 1,
      complete: 5,
      lost: 2,
      inAir: 7,
      lostInAir: 1,
      onHand: 14,
      // 100 × (on hand 14 + damaged 1 + incoming 2 + outgoing 3).
      inventoryValue: 2000,
    });
    expect(summary.onHand).toBe(summary.available + summary.booked);
  });

  it('excludes NULL-bucket and store-less legacy rows from every total', async () => {
    const product = await makeProduct('Null rows', [{}, {}]);
    const [first, second] = product.stockItems;
    // The NULL bucket is a black hole: whatever quantity sits in it is not
    // stock and must never surface in a total.
    await setBalance(first!.id, storeA, 'NULL', 99);
    await setBalance(first!.id, storeB, 'AVAILABLE', 5);
    // A legacy business-wide row (no store) belongs to no store scope.
    await prisma.inventoryBalance.create({
      data: { stockItemId: second!.id, storeId: null, bucket: 'IN_AIR', quantity: 50 },
    });

    const summary = await getInventorySummary(scope(storeA, storeB), true);
    expect(summary.available).toBe(5);
    expect(summary.inAir).toBe(0);
    expect(summary.onHand).toBe(5);
  });

  it('scopes In air and Lost in air to the selected stores', async () => {
    const product = await makeProduct('Air scoping', [{}, {}]);
    const [first, second] = product.stockItems;
    // The stock sits at stores the caller may not see at all.
    await setBalance(first!.id, storeC, 'IN_AIR', 7);
    await setBalance(first!.id, storeA, 'IN_AIR', 2);
    await setBalance(second!.id, storeB, 'LOST_IN_AIR', 1);

    expect(await getInventorySummary(scope(storeA), false)).toMatchObject({ inAir: 2, lostInAir: 0 });
    expect(await getInventorySummary(scope(storeA, storeB), false)).toMatchObject({ inAir: 2, lostInAir: 1 });
    expect(await getInventorySummary(scope(storeC), false)).toMatchObject({ inAir: 7 });
  });

  it('counts low and out-of-stock variants over the full scope', async () => {
    const product = await makeProduct('Status counts', [{}, {}, {}, {}]);
    const [healthy, low, out, negative] = product.stockItems;
    await setBalance(healthy!.id, storeA, 'AVAILABLE', 50);
    await setBalance(low!.id, storeA, 'AVAILABLE', 2);
    await setBalance(out!.id, storeA, 'AVAILABLE', 0);
    // Legacy negative values predate the balance guard.
    await setBalance(negative!.id, storeA, 'AVAILABLE', -1);

    const summary = await getInventorySummary(scope(storeA), false);
    // Low = above zero and at or below the threshold (fallback 5).
    expect(summary.lowStockVariants).toBe(1);
    // Out of stock counts zero and negative together.
    expect(summary.outOfStockVariants).toBe(2);
  });

  it('is independent of pagination and product filters', async () => {
    await makeProduct('AAA summary one', [{}]);
    await makeProduct('BBB summary two', [{}]);
    await makeProduct('CCC summary three', [{}]);
    const direct = await getInventorySummary(scope(storeA, storeB), false);

    const pageOne = await getInventoryOverview({
      storeId: null,
      stores: scope(storeA, storeB),
      page: 1,
      pageSize: 1,
      includeValue: false,
    });
    const pageTwo = await getInventoryOverview({
      storeId: null,
      stores: scope(storeA, storeB),
      page: 2,
      pageSize: 1,
      includeValue: false,
    });
    const searched = await getInventoryOverview({
      storeId: null,
      stores: scope(storeA, storeB),
      q: 'AAA summary one',
      page: 1,
      pageSize: 1,
      includeValue: false,
    });

    // The list paginates and filters …
    expect(pageOne.rows).toHaveLength(1);
    expect(pageTwo.rows).toHaveLength(1);
    expect(searched.total).toBe(1);
    // … but every response carries the same full-scope summary.
    expect(pageOne.summary).toEqual(direct);
    expect(pageTwo.summary).toEqual(direct);
    expect(searched.summary).toEqual(direct);
  });
});

describe('inventory products list', () => {
  it('applies the stock-status filter before paginating', async () => {
    // Titles force the ordering: A, B, C — the low variant is NOT on page 1 of
    // the unfiltered slice when the page size is 1.
    const ok = await makeProduct('AAA ok stock', [{}]);
    const low = await makeProduct('BBB low stock', [{}]);
    const out = await makeProduct('CCC out stock', [{}]);
    await setBalance(ok.stockItems[0]!.id, storeA, 'AVAILABLE', 50);
    await setBalance(low.stockItems[0]!.id, storeA, 'AVAILABLE', 2);
    await setBalance(out.stockItems[0]!.id, storeA, 'AVAILABLE', 0);

    const lows = await getInventoryOverview({
      storeId: null,
      stores: scope(storeA),
      stockStatus: 'LOW',
      page: 1,
      pageSize: 1,
      includeValue: false,
    });
    expect(lows.total).toBe(1);
    expect(lows.rows.map((row) => row.title)).toEqual(['BBB low stock']);

    const outs = await getInventoryOverview({
      storeId: null,
      stores: scope(storeA),
      stockStatus: 'OUT',
      page: 1,
      pageSize: 1,
      includeValue: false,
    });
    expect(outs.total).toBe(1);
    expect(outs.rows.map((row) => row.title)).toEqual(['CCC out stock']);
  });

  it('filters the variants by attribute values, OR within and AND across', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy']);
    const size = await createAttribute(prisma, 'Size', ['40', '41']);
    const product = await makeProduct(
      'Matrix shoes',
      [
        { attributes: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[0]!.id } },
        { attributes: { [colour.id]: colour.values[1]!.id, [size.id]: size.values[1]!.id } },
      ],
      [colour.id, size.id],
    );
    for (const item of product.stockItems) await setBalance(item.id, storeA, 'AVAILABLE', 5);

    // OR within one attribute keeps both shades.
    const bothShades = await getInventoryOverview({
      storeId: null,
      stores: scope(storeA),
      variantAttributeFilters: [{ attributeId: colour.id, valueIds: [colour.values[0]!.id, colour.values[1]!.id] }],
      page: 1,
      pageSize: 10,
      includeValue: false,
    });
    expect(bothShades.rows[0]!.variants).toHaveLength(2);

    // AND across attributes narrows to one variant.
    const black40 = await getInventoryOverview({
      storeId: null,
      stores: scope(storeA),
      variantAttributeFilters: [
        { attributeId: colour.id, valueIds: [colour.values[0]!.id] },
        { attributeId: size.id, valueIds: [size.values[0]!.id] },
      ],
      page: 1,
      pageSize: 10,
      includeValue: false,
    });
    expect(black40.rows[0]!.variants).toHaveLength(1);
    expect(black40.rows[0]!.variants[0]!.attributes.slice().sort()).toEqual(['40', 'Black']);

    // A combination no variant has removes the product entirely.
    const black41 = await getInventoryOverview({
      storeId: null,
      stores: scope(storeA),
      variantAttributeFilters: [
        { attributeId: colour.id, valueIds: [colour.values[0]!.id] },
        { attributeId: size.id, valueIds: [size.values[1]!.id] },
      ],
      page: 1,
      pageSize: 10,
      includeValue: false,
    });
    expect(black41.total).toBe(0);
    expect(black41.rows).toHaveLength(0);
  });

  it('builds the variant matrix axes from the product attributes', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy']);
    const withAxes = await makeProduct('Axis product', [{ attributes: { [colour.id]: colour.values[0]!.id } }], [colour.id]);
    const withoutAxes = await makeProduct('Plain product', [{}]);
    await setBalance(withAxes.stockItems[0]!.id, storeA, 'AVAILABLE', 1);
    await setBalance(withoutAxes.stockItems[0]!.id, storeA, 'AVAILABLE', 1);

    const overview = await getInventoryOverview({
      storeId: null,
      stores: scope(storeA),
      page: 1,
      pageSize: 10,
      includeValue: false,
    });
    const axisRow = overview.rows.find((row) => row.productId === withAxes.id)!;
    const plainRow = overview.rows.find((row) => row.productId === withoutAxes.id)!;
    expect(axisRow.axes).toHaveLength(1);
    expect(axisRow.axes[0]!.values.map((value) => value.id).sort()).toEqual(colour.values.map((value) => value.id).sort());
    expect(plainRow.axes).toHaveLength(0);
  });

  it('scopes row figures to one store while keeping the permitted breakdown', async () => {
    const product = await makeProduct('Scoped rows', [{}]);
    const item = product.stockItems[0]!;
    await setBalance(item.id, storeA, 'AVAILABLE', 3);
    await setBalance(item.id, storeB, 'AVAILABLE', 7);

    const scoped = await getInventoryOverview({
      storeId: storeB,
      stores: scope(storeA, storeB),
      storeTotalLabel: 'Visible-store total',
      page: 1,
      pageSize: 10,
      includeValue: false,
    });
    // Headline figures count only the selected store …
    expect(scoped.rows[0]!.available).toBe(7);
    expect(scoped.rows[0]!.variants[0]!.available).toBe(7);
    // … while the breakdown still lists every permitted store with its own figure.
    const byStore = scoped.rows[0]!.variants[0]!.byStore;
    expect(byStore.map((entry) => entry.storeId).sort()).toEqual([storeA, storeB].sort());
    expect(byStore.find((entry) => entry.storeId === storeB)!.available).toBe(7);
    expect(byStore.find((entry) => entry.storeId === storeA)!.available).toBe(3);
  });
});
