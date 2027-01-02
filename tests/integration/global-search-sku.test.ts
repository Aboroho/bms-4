import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import type { SessionUser, StoreContext } from '@/lib/auth/session';
import { searchForUser, searchGlobalExact } from '@/features/search/application/queries/search';
import { getInventoryOverview } from '@/features/inventory/application/queries/stock-list';
import { getRequestProfileSnapshot, profileOperation } from '@/lib/db-query-profiler';

/**
 * Global exact-match search, focused on the SKU branch.
 *
 * The SKU branch used to resolve its result by calling the full
 * `getInventoryOverview()` for one product, which computed the inventory-WIDE
 * summary (bucket totals, low/out-of-stock variant counts, valuation across
 * every active stock item in every visible store) plus a catalogue count, and
 * then threw all of it away. It now calls a dedicated
 * `getProductStockForExactSku()`.
 *
 * These tests pin the behaviour that had to survive that change:
 *   • exact SKU matching on a variant stock item;
 *   • base-SKU matching on the product itself;
 *   • inactive and archived products stay out of inventory results;
 *   • store scope is respected — a store the caller may not see contributes
 *     nothing and is absent from the breakdown, not zeroed;
 *   • the row returned is identical to the inventory list's row for the same
 *     product, because both are folded by the same code;
 *   • and the read does not grow with the size of the catalogue.
 */

let prisma: PrismaClient;
let storeA: { id: string; name: string };
let storeB: { id: string; name: string };
let categoryId: string;

async function createProduct(options: {
  baseSku: string;
  title: string;
  status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  archived?: boolean;
}) {
  const product = await prisma.product.create({
    data: {
      slug: unique('slug'),
      title: options.title,
      baseSku: options.baseSku,
      productType: 'REGULAR',
      status: options.status ?? 'ACTIVE',
      categoryId,
      sellingPrice: '100.00',
      ...(options.archived ? { archivedAt: new Date() } : {}),
    },
  });
  return product;
}

async function createStockItem(productId: string, sku: string, title: string, cost: string | null = null) {
  return prisma.stockItem.create({
    data: {
      productId,
      sku,
      title,
      listPrice: '100.00',
      sellingPrice: '100.00',
      ...(cost ? { currentCost: cost } : {}),
    },
  });
}

function scopeFor(stores: Array<{ id: string; name: string }>) {
  return { storeId: null, storeIds: stores.map((store) => store.id), stores, storeTotalLabel: 'All stores' };
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  const a = await createStore(prisma, unique('StoreA'));
  const b = await createStore(prisma, unique('StoreB'));
  storeA = { id: a.id, name: a.name };
  storeB = { id: b.id, name: b.name };
  categoryId = (await createCategory(prisma)).id;
  await createUserContext(prisma, {
    isSuperAdmin: true,
    storeIds: [storeA.id, storeB.id],
  });
});

describe('exact SKU global search', () => {
  it('matches a variant stock item SKU and returns its store-scoped figures', async () => {
    const product = await createProduct({ baseSku: unique('BASE'), title: 'Canvas Tote' });
    const item = await createStockItem(product.id, 'TOTE-BLK-01', 'Canvas Tote Black', '40.00');
    await stockIn(prisma, { storeId: storeA.id, stockItemId: item.id, quantity: 7 });
    await stockIn(prisma, { storeId: storeB.id, stockItemId: item.id, quantity: 3 });

    const result = await searchGlobalExact({
      query: 'TOTE-BLK-01',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });

    expect(result.matchedKind).toBe('sku');
    expect(result.products).toHaveLength(1);
    const row = result.products[0]!;
    expect(row.productId).toBe(product.id);
    expect(row.title).toBe('Canvas Tote');
    expect(row.baseSku).toBe(product.baseSku);
    expect(row.available).toBe(10);
    const variant = row.variants.find((v) => v.stockItemId === item.id)!;
    expect(variant.available).toBe(10);
    // The per-store breakdown covers every visible store, including balances.
    expect(variant.byStore).toHaveLength(2);
    expect(variant.byStore.find((s) => s.storeId === storeA.id)?.available).toBe(7);
    expect(variant.byStore.find((s) => s.storeId === storeB.id)?.available).toBe(3);
  });

  it('matches the product base SKU when no stock item carries it', async () => {
    const baseSku = unique('BASESKU');
    const product = await createProduct({ baseSku, title: 'Base SKU Product' });
    await createStockItem(product.id, unique('ITEMSKU'), 'Some item');

    const result = await searchGlobalExact({
      query: baseSku,
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });

    expect(result.matchedKind).toBe('sku');
    expect(result.products).toHaveLength(1);
    expect(result.products[0]!.productId).toBe(product.id);
  });

  it('falls back to the bounded name/partial path when the exact point lookups miss', async () => {
    const product = await createProduct({ baseSku: unique('BASE'), title: 'Exact Only' });
    await createStockItem(product.id, 'EXACT-SKU-1', 'Item');

    // The exact-SKU path stays case-sensitive, but a differently-cased full
    // SKU now finds the product through the fallback instead of nothing.
    const lowered = await searchGlobalExact({
      query: 'exact-sku-1',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(lowered.matchedKind).toBe('product');
    expect(lowered.products.map((row) => row.productId)).toEqual([product.id]);

    // A partial SKU fragment reaches the same product the same way.
    const partial = await searchGlobalExact({
      query: 'EXACT-SKU',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(partial.matchedKind).toBe('product');
    expect(partial.products.map((row) => row.productId)).toEqual([product.id]);
  });

  it('excludes inactive and archived products, exactly as the inventory views do', async () => {
    const inactive = await createProduct({ baseSku: unique('INACT'), title: 'Inactive Product', status: 'INACTIVE' });
    await createStockItem(inactive.id, 'INACTIVE-SKU', 'Inactive item');

    const archived = await createProduct({ baseSku: unique('ARCH'), title: 'Archived Product', status: 'ARCHIVED', archived: true });
    await createStockItem(archived.id, 'ARCHIVED-SKU', 'Archived item');

    for (const sku of ['INACTIVE-SKU', 'ARCHIVED-SKU']) {
      const result = await searchGlobalExact({
        query: sku,
        storeScope: scopeFor([storeA, storeB]),
        canReadOrders: true,
        canReadProducts: true,
      });
      expect(result.products, `${sku} must not surface in inventory results`).toEqual([]);
    }
  });

  it('never reveals a store the caller is not authorized to see', async () => {
    const product = await createProduct({ baseSku: unique('BASE'), title: 'Scoped Product' });
    const item = await createStockItem(product.id, 'SCOPED-SKU', 'Scoped item');
    await stockIn(prisma, { storeId: storeA.id, stockItemId: item.id, quantity: 4 });
    await stockIn(prisma, { storeId: storeB.id, stockItemId: item.id, quantity: 90 });

    // The caller may only see store A. Store B's 90 units must not appear in
    // the total, and store B must be absent from the breakdown entirely.
    const result = await searchGlobalExact({
      query: 'SCOPED-SKU',
      storeScope: scopeFor([storeA]),
      canReadOrders: true,
      canReadProducts: true,
    });

    expect(result.products).toHaveLength(1);
    const variant = result.products[0]!.variants.find((v) => v.stockItemId === item.id)!;
    expect(variant.available).toBe(4);
    expect(variant.byStore).toHaveLength(1);
    expect(variant.byStore[0]!.storeId).toBe(storeA.id);
    expect(JSON.stringify(result.products)).not.toContain(storeB.id);
  });

  it('returns the same row the inventory list returns for the same product', async () => {
    const product = await createProduct({ baseSku: unique('BASE'), title: 'Parity Product' });
    const item = await createStockItem(product.id, 'PARITY-SKU', 'Parity item', '12.50');
    await stockIn(prisma, { storeId: storeA.id, stockItemId: item.id, quantity: 6 });

    const search = await searchGlobalExact({
      query: 'PARITY-SKU',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });

    const overview = await getInventoryOverview({
      storeId: null,
      stores: [storeA, storeB],
      storeTotalLabel: 'All stores',
      productIds: [product.id],
      page: 1,
      pageSize: 10,
      includeValue: false,
    });

    expect(search.products).toHaveLength(1);
    expect(overview.rows).toHaveLength(1);
    expect(search.products[0]).toEqual(overview.rows[0]);
    // Cost visibility is off for search, matching the previous behaviour.
    expect(search.products[0]!.stockValue).toBe(0);
    expect(search.products[0]!.variants[0]!.unitCost).toBeNull();
  });

  it('does no inventory-wide work: the read is unaffected by unrelated catalogue size', async () => {
    const target = await createProduct({ baseSku: unique('TARGET'), title: 'Target Product' });
    const targetItem = await createStockItem(target.id, 'TARGET-SKU', 'Target item');
    await stockIn(prisma, { storeId: storeA.id, stockItemId: targetItem.id, quantity: 2 });

    const small = await profileOperation('search/sku-small', () =>
      searchGlobalExact({ query: 'TARGET-SKU', storeScope: scopeFor([storeA, storeB]), canReadOrders: true, canReadProducts: true }),
    );
    const smallProfile = getRequestProfileSnapshot(1)[0]!;

    // Grow the catalogue substantially. An inventory-wide summary would scale
    // with this; the dedicated query must not.
    for (let i = 0; i < 40; i += 1) {
      const filler = await createProduct({ baseSku: unique(`FILL${i}`), title: `Filler ${i}` });
      const fillerItem = await createStockItem(filler.id, unique(`FILLSKU${i}`), `Filler item ${i}`);
      await stockIn(prisma, { storeId: storeA.id, stockItemId: fillerItem.id, quantity: 5 + i });
    }

    const large = await profileOperation('search/sku-large', () =>
      searchGlobalExact({ query: 'TARGET-SKU', storeScope: scopeFor([storeA, storeB]), canReadOrders: true, canReadProducts: true }),
    );
    const largeProfile = getRequestProfileSnapshot(1)[0]!;

    expect(large.products).toHaveLength(1);
    expect(large.products[0]!.available).toBe(2);
    expect(small.products[0]!.available).toBe(2);
    // Identical round-trip count before and after the catalogue grew 40x.
    expect(largeProfile.queryCount).toBe(smallProfile.queryCount);
    expect(largeProfile.queryCount).toBeLessThanOrEqual(8);
  });

  it('returns nothing without reading stock when the caller lacks product access', async () => {
    const product = await createProduct({ baseSku: unique('BASE'), title: 'Hidden Product' });
    await createStockItem(product.id, 'HIDDEN-SKU', 'Hidden item');

    const result = await searchGlobalExact({
      query: 'HIDDEN-SKU',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: false,
    });
    expect(result.products).toEqual([]);
    expect(result.matchedKind).toBeNull();
  });
});

describe('searchForUser access derivation (dialog + page share one scope)', () => {
  const PROBE_PHONE = '01712345678';

  function contextFor(
    stores: Array<{ id: string; name: string }>,
    activeStoreId: string,
    isAllStores = false,
  ): StoreContext {
    return {
      stores: stores.map((store) => ({ ...store, code: 'TST', isActive: true })),
      activeStoreId,
      isAllStores,
    };
  }

  async function createPhoneOrder(storeId: string) {
    return prisma.order.create({
      data: {
        code: unique('ORD').toUpperCase(),
        storeId,
        orderDate: new Date(),
        customerName: 'Phone Probe',
        customerPhone: PROBE_PHONE,
        status: 'PENDING',
      },
    });
  }

  it('forbids a user with neither orders.view nor inventory.view', async () => {
    await createPhoneOrder(storeB.id);
    const noAccess = (await createUserContext(prisma, {
      permissions: [],
      storeIds: [storeA.id, storeB.id],
    })) as unknown as SessionUser;

    const outcome = await searchForUser({
      user: noAccess,
      context: contextFor([storeA, storeB], storeA.id, true),
      query: PROBE_PHONE,
    });

    expect(outcome.kind).toBe('forbidden');
  });

  it('lets an orders-only user read orders but not products', async () => {
    const order = await createPhoneOrder(storeB.id);
    const product = await createProduct({ baseSku: unique('BASE'), title: 'Scoped Product' });
    await createStockItem(product.id, 'SCOPED-SKU-01', 'Scoped Product Item');
    const ordersOnly = (await createUserContext(prisma, {
      permissions: ['orders.view'],
      storeIds: [storeA.id, storeB.id],
    })) as unknown as SessionUser;
    const context = contextFor([storeA, storeB], storeA.id, true);

    const byPhone = await searchForUser({ user: ordersOnly, context, query: PROBE_PHONE });
    expect(byPhone.kind).toBe('ok');
    if (byPhone.kind === 'ok') {
      expect(byPhone.access.canReadOrders).toBe(true);
      expect(byPhone.access.canReadProducts).toBe(false);
      expect(byPhone.result.orders.map((row) => row.id)).toEqual([order.id]);
    }

    const bySku = await searchForUser({ user: ordersOnly, context, query: 'SCOPED-SKU-01' });
    expect(bySku.kind).toBe('ok');
    if (bySku.kind === 'ok') {
      expect(bySku.result.products).toEqual([]);
    }
  });

  it('lets an inventory-only user read products but not orders', async () => {
    await createPhoneOrder(storeA.id);
    const product = await createProduct({ baseSku: unique('BASE'), title: 'Stock Only Product' });
    await createStockItem(product.id, 'STOCKONLY-01', 'Stock Only Item');
    const inventoryOnly = (await createUserContext(prisma, {
      permissions: ['inventory.view'],
      storeIds: [storeA.id, storeB.id],
    })) as unknown as SessionUser;
    const context = contextFor([storeA, storeB], storeA.id, true);

    const bySku = await searchForUser({ user: inventoryOnly, context, query: 'STOCKONLY-01' });
    expect(bySku.kind).toBe('ok');
    if (bySku.kind === 'ok') {
      expect(bySku.access.canReadProducts).toBe(true);
      expect(bySku.access.canReadOrders).toBe(false);
      expect(bySku.result.products).toHaveLength(1);
    }

    const byPhone = await searchForUser({ user: inventoryOnly, context, query: PROBE_PHONE });
    expect(byPhone.kind).toBe('ok');
    if (byPhone.kind === 'ok') {
      expect(byPhone.result.orders).toEqual([]);
    }
  });

  it('enforces the context store scope for order results', async () => {
    const order = await createPhoneOrder(storeB.id);
    const ordersOnly = (await createUserContext(prisma, {
      permissions: ['orders.view'],
      storeIds: [storeA.id, storeB.id],
    })) as unknown as SessionUser;

    const storeAOnly = await searchForUser({
      user: ordersOnly,
      context: contextFor([storeA], storeA.id),
      query: PROBE_PHONE,
    });
    expect(storeAOnly.kind).toBe('ok');
    if (storeAOnly.kind === 'ok') {
      expect(storeAOnly.result.orders).toEqual([]);
    }

    const allStores = await searchForUser({
      user: ordersOnly,
      context: contextFor([storeA, storeB], storeA.id, true),
      query: PROBE_PHONE,
    });
    expect(allStores.kind).toBe('ok');
    if (allStores.kind === 'ok') {
      expect(allStores.result.orders.map((row) => row.id)).toEqual([order.id]);
    }
  });
});

describe('product name search (exact title, partial title, partial SKU)', () => {
  it('matches a product by its exact title and reports the product kind', async () => {
    const product = await createProduct({ baseSku: unique('BASE'), title: 'Ladies Handbag' });
    await createStockItem(product.id, `${unique('SK')}-01`, 'Ladies Handbag Black');

    const result = await searchGlobalExact({
      query: 'Ladies Handbag',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.matchedKind).toBe('product');
    expect(result.products).toHaveLength(1);
    expect(result.products[0]!.productId).toBe(product.id);
    expect(result.products[0]!.title).toBe('Ladies Handbag');
  });

  it('matches a distinctive partial title, case-insensitively', async () => {
    const product = await createProduct({ baseSku: unique('BASE'), title: 'Embroidered Ladies Handbag' });
    await createStockItem(product.id, `${unique('SK')}-01`, 'Embroidered Ladies Handbag');

    const result = await searchGlobalExact({
      query: 'ladies hand',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.matchedKind).toBe('product');
    expect(result.products.map((row) => row.productId)).toEqual([product.id]);
  });

  it('ranks similar titles deterministically: exact title, then prefix, then contains, then SKU-only', async () => {
    const exact = await createProduct({ baseSku: unique('BASE'), title: 'Canvas Tote' });
    const prefix = await createProduct({ baseSku: unique('BASE'), title: 'Canvas Tote Deluxe' });
    const contains = await createProduct({ baseSku: unique('BASE'), title: 'Small Canvas Tote Bag' });
    const skuOnly = await createProduct({ baseSku: unique('BASE'), title: 'Unrelated Name' });
    await createStockItem(skuOnly.id, 'CANVAS TOTE 99', 'Unrelated variant');

    const result = await searchGlobalExact({
      query: 'Canvas Tote',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.matchedKind).toBe('product');
    expect(result.products.map((row) => row.productId)).toEqual([exact.id, prefix.id, contains.id, skuOnly.id]);
  });

  it('caps the returned products at a small, fixed limit', async () => {
    for (let index = 0; index < 12; index += 1) {
      const product = await createProduct({ baseSku: unique('BASE'), title: `Zebra Tote Model ${String(index).padStart(2, '0')}` });
      await createStockItem(product.id, `${unique('SK')}-${index}`, 'variant');
      void product;
    }
    const result = await searchGlobalExact({
      query: 'Zebra Tote',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.products.length).toBeGreaterThan(0);
    expect(result.products.length).toBeLessThanOrEqual(8);
    // Deterministic order: alphabetical by title within the same score band.
    const titles = result.products.map((row) => row.title);
    expect([...titles].sort((left, right) => left.localeCompare(right))).toEqual(titles);
  });

  it('never shows the same product twice, however many columns matched it', async () => {
    // The title CONTAINS the base SKU and the variant SKU also contains it:
    // three OR branches, one row.
    const baseSku = unique('DUP').toUpperCase();
    const product = await createProduct({ baseSku, title: `Bag ${baseSku}` });
    await createStockItem(product.id, `${baseSku}-BLK`, 'duplicate-ish variant');

    const result = await searchGlobalExact({
      query: baseSku,
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.products).toHaveLength(1);
    expect(result.products[0]!.productId).toBe(product.id);
  });

  it('prefers the exact-SKU result when the query is a real SKU, even if titles also match', async () => {
    const exactProduct = await createProduct({ baseSku: unique('BASE'), title: 'Plain Product' });
    await createStockItem(exactProduct.id, 'BAG-101', 'Plain Product Black');
    // An unrelated product whose TITLE contains the same string.
    await createProduct({ baseSku: unique('BASE'), title: 'BAG-101 style replica' });

    const result = await searchGlobalExact({
      query: 'BAG-101',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.matchedKind).toBe('sku');
    expect(result.products).toHaveLength(1);
    expect(result.products[0]!.productId).toBe(exactProduct.id);
  });

  it('keeps a phone-shaped query an order lookup: no product-name search on the fallback path', async () => {
    await createProduct({ baseSku: unique('BASE'), title: '01712345678 tote' });
    await createStockItem((await prisma.product.findFirstOrThrow({ where: { title: '01712345678 tote' } })).id, `${unique('SK')}-01`, 'variant');

    const result = await searchGlobalExact({
      query: '01712345678',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.orders).toEqual([]);
    expect(result.products).toEqual([]);
    expect(result.matchedKind).toBeNull();
    expect(result.attemptedKinds).toContain('phone');
    expect(result.attemptedKinds).not.toContain('product');
  });

  it('excludes inactive and archived products from name matching', async () => {
    await createProduct({ baseSku: unique('BASE'), title: 'Ghostly Ledger' });
    await createProduct({ baseSku: unique('BASE'), title: 'Ghostly Ledger II', status: 'INACTIVE' });
    await createProduct({ baseSku: unique('BASE'), title: 'Ghostly Ledger III', archived: true });

    const result = await searchGlobalExact({
      query: 'Ghostly Ledger',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.products).toHaveLength(1);
    expect(result.products[0]!.title).toBe('Ghostly Ledger');
  });

  it('keeps name-search results inside the authorized store scope', async () => {
    const product = await createProduct({ baseSku: unique('BASE'), title: 'Scoped Search Bag' });
    const item = await createStockItem(product.id, `${unique('SK')}-01`, 'Scoped Search Bag');
    await stockIn(prisma, { storeId: storeB.id, stockItemId: item.id, quantity: 5 });

    // The caller may see both stores: both stocks contribute.
    const both = await searchGlobalExact({
      query: 'Scoped Search',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(both.products).toHaveLength(1);
    expect(both.products[0]!.available).toBe(5);
    // The per-store breakdown lists every AUTHORIZED store (zeroed where the
    // product holds nothing), never a store outside the scope.
    expect(both.products[0]!.variants[0]!.byStore.map((entry) => entry.storeId).sort()).toEqual([storeA.id, storeB.id].sort());
    expect(both.products[0]!.variants[0]!.byStore.find((entry) => entry.storeId === storeB.id)!.available).toBe(5);
    expect(both.products[0]!.variants[0]!.byStore.find((entry) => entry.storeId === storeA.id)!.available).toBe(0);

    // A caller scoped to store A only: same product, but the store-B balance
    // is invisible, not zeroed into the breakdown.
    const onlyA = await searchGlobalExact({
      query: 'Scoped Search',
      storeScope: scopeFor([storeA]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(onlyA.products).toHaveLength(1);
    expect(onlyA.products[0]!.available).toBe(0);
    // Only the authorized store appears at all — store B is absent, not zeroed.
    expect(onlyA.products[0]!.variants[0]!.byStore.map((entry) => entry.storeId)).toEqual([storeA.id]);
    expect(onlyA.products[0]!.variants[0]!.byStore[0]!.available).toBe(0);
  });

  it('returns nothing for a single-character query without searching names', async () => {
    await createProduct({ baseSku: unique('BASE'), title: "Bago Rama Single Letter" });
    const result = await searchGlobalExact({
      query: 'B',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.products).toEqual([]);
    expect(result.matchedKind).toBeNull();
    expect(result.attemptedKinds).toContain('sku');
    expect(result.attemptedKinds).not.toContain('product');
  });

  it('stays forbidden for a caller without product read access, for names and SKUs alike', async () => {
    await createProduct({ baseSku: unique('BASE'), title: 'Permitted Only In Name' });
    const result = await searchGlobalExact({
      query: 'Permitted Only',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: false,
    });
    expect(result.products).toEqual([]);
    expect(result.matchedKind).toBeNull();
    expect(result.attemptedKinds).not.toContain('product');
    expect(result.attemptedKinds).not.toContain('sku');
  });

  it('ranks BEFORE limiting: an alphabetical flood of SKU-only matches cannot push out a title match', async () => {
    // 20 products whose titles start with "AAA" and whose variant SKUs contain
    // the query — under the old order-by-title-then-take-16 path these would
    // fill the candidate window and evict the alphabetically-late title match.
    for (let index = 0; index < 20; index += 1) {
      const product = await createProduct({ baseSku: unique('BASE'), title: `AAA Flood ${String(index).padStart(2, '0')}` });
      await createStockItem(product.id, `${unique('SK')}-ZEBRA-${index}`, 'flood variant');
    }
    const titleMatch = await createProduct({ baseSku: unique('BASE'), title: 'Zebra Tote Special' });
    await createStockItem(titleMatch.id, `${unique('SK')}-01`, 'special variant');

    const result = await searchGlobalExact({
      query: 'Zebra',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.matchedKind).toBe('product');
    // The exact title match ranks first and is present despite the flood.
    expect(result.products[0]!.productId).toBe(titleMatch.id);
    // Hard cap respected.
    expect(result.products.length).toBeLessThanOrEqual(8);
  });

  it('hydrated rows follow the relevance order, not the alphabetical stock fetch order', async () => {
    // The exact title match must come first even though BOTH other titles sort
    // before it alphabetically — an alphabetical re-order after hydration
    // (the stock fetch orders by title) would flip the result.
    const exact = await createProduct({ baseSku: unique('BASE'), title: 'Rank Bag' });
    const alphaContains = await createProduct({ baseSku: unique('BASE'), title: 'Alpha Rank Bag' });
    const zuluContains = await createProduct({ baseSku: unique('BASE'), title: 'Zulu Rank Bag' });
    await createStockItem(exact.id, `${unique('SK')}-01`, 'exact variant');
    await createStockItem(alphaContains.id, `${unique('SK')}-02`, 'alpha variant');
    await createStockItem(zuluContains.id, `${unique('SK')}-03`, 'zulu variant');

    const result = await searchGlobalExact({
      query: 'Rank Bag',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.matchedKind).toBe('product');
    expect(result.products.map((row) => row.productId)).toEqual([exact.id, alphaContains.id, zuluContains.id]);
  });

  it('an exact title wins over a prefix match even when the prefix sorts alphabetically earlier', async () => {
    const exact = await createProduct({ baseSku: unique('BASE'), title: 'Beta Anchor' });
    const prefix = await createProduct({ baseSku: unique('BASE'), title: 'Beta Anchor Plus' });
    const result = await searchGlobalExact({
      query: 'Beta Anchor',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.products.map((row) => row.productId)).toEqual([exact.id, prefix.id]);
  });

  it('treats LIKE wildcards in the query literally', async () => {
    await createProduct({ baseSku: unique('BASE'), title: 'Percent 100% Pure Bag' });
    await createProduct({ baseSku: unique('BASE'), title: 'Percent 100X Pure Bag' });
    const result = await searchGlobalExact({
      query: '100% Pure',
      storeScope: scopeFor([storeA, storeB]),
      canReadOrders: true,
      canReadProducts: true,
    });
    expect(result.products.map((row) => row.title)).toEqual(['Percent 100% Pure Bag']);
  });
});
