import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Prisma, PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import {
  productIdsMatchingItemFilters,
  productIdsMatchingStatus,
  type StockItemFilterSpec,
  type StockStatus,
} from '@/features/inventory/application/queries/stock-list';

/**
 * Stock-status filtering with candidate selection inside SQL.
 *
 * The Inventory and Stock pages used to read EVERY candidate stock-item id
 * into Node.js (`stockItem.findMany` over the text/category/brand/attribute
 * filters) and then submit them back as an `IN` list for the worst-variant
 * status fold. `productIdsMatchingItemFilters` performs the selection and the
 * fold in one statement. These tests keep the old two-step read as the oracle
 * — candidate ids via Prisma, fold via `productIdsMatchingStatus` — and assert
 * the one-statement version returns exactly the same product sets, including
 * the cases where a careless re-implementation would drift: LIKE-wildcard
 * search terms, attribute-group candidates (the fold runs over CANDIDATE items
 * only, not every variant of the product), product restriction, store scope,
 * and the empty-scope OUT rule.
 */

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let store1: string;
let store2: string;
let categoryId: string;
let brandId: string;

let pMixed: string; // variants: one NORMAL (100), one OUT (0) -> worst OUT
let pLow: string; // 3 in store1 (LOW at threshold 5), +10 in store2
let pNormal: string; // 50 -> NORMAL
let pAttr: string; // two variants by colour; only the stocked one is a candidate under its value filter
let redValueId: string;
let blueValueId: string;

const STATUSES: StockStatus[] = ['NEGATIVE', 'OUT', 'LOW', 'NORMAL'];

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function makeVariantProduct(input: {
  title: string;
  categoryId?: string;
  brandId?: string | null;
  attributeIds?: string[];
  variants: Array<{ sku: string; sellingPrice?: string; isActive?: boolean; attributeValueIds?: Record<string, string> }>;
}): Promise<string> {
  const { id } = await createProduct(actor, {
    title: input.title,
    baseSku: unique('STF').toUpperCase(),
    productType: 'VARIANT',
    categoryId: input.categoryId ?? categoryId,
    brandId: input.brandId ?? null,
    description: null,
    sellingPrice: '500.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: input.attributeIds ?? [],
    variants: input.variants.map((variant) => ({
      sku: variant.sku,
      label: null,
      attributeValueIds: variant.attributeValueIds ?? {},
      sellingPrice: variant.sellingPrice ?? '500.00',
      cost: '300.00',
      isActive: variant.isActive ?? true,
    })),
  } as never);
  return id;
}

async function itemId(productId: string, sku?: string): Promise<string> {
  const item = await prisma.stockItem.findFirstOrThrow({ where: { productId, ...(sku ? { sku } : {}) } });
  return item.id;
}

beforeEach(async () => {
  await resetDatabase(prisma);
  actor = await createUserContext(prisma, { isSuperAdmin: true });
  store1 = (await createStore(prisma, unique('ScopeA'))).id;
  store2 = (await createStore(prisma, unique('ScopeB'))).id;
  categoryId = (await createCategory(prisma)).id;
  brandId = (await prisma.brand.create({ data: { name: 'FilterBrand', slug: unique('fb') } })).id;

  const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
  redValueId = colour.values[0]!.id;
  blueValueId = colour.values[1]!.id;

  pMixed = await makeVariantProduct({
    title: 'Mixed stock % sale',
    attributeIds: [colour.id],
    variants: [
      { sku: `${unique('MIXA')}X`, attributeValueIds: { [colour.id]: redValueId } },
      { sku: `${unique('MIXB')}X`, attributeValueIds: { [colour.id]: blueValueId } },
    ],
  });
  pLow = await makeVariantProduct({ title: 'Low stock item', variants: [{ sku: `${unique('LOWA')}X` }] });
  pNormal = await makeVariantProduct({ title: 'Normal stock item', brandId, variants: [{ sku: `${unique('NRMA')}X` }] });
  pAttr = await makeVariantProduct({
    title: 'Colourways',
    attributeIds: [colour.id],
    variants: [
      { sku: `${unique('REDA')}X`, attributeValueIds: { [colour.id]: redValueId } },
      { sku: `${unique('BLUEA')}X`, attributeValueIds: { [colour.id]: blueValueId } },
    ],
  });

  const inStore = async (productId: string, sku: string | undefined, store: string, quantity: number) => {
    await stockIn(prisma, { storeId: store, stockItemId: await itemId(productId, sku), quantity, actorName: actor.name });
  };
  const mixedItems = await prisma.stockItem.findMany({ where: { productId: pMixed }, orderBy: { sku: 'asc' } });
  await inStore(pMixed, mixedItems[0]!.sku, store1, 100);
  // second mixed variant: no stock at all -> OUT
  await inStore(pLow, undefined, store1, 3);
  await inStore(pLow, undefined, store2, 10);
  await inStore(pNormal, undefined, store1, 50);
  await inStore(pAttr, (await prisma.stockItem.findFirstOrThrow({ where: { productId: pAttr, variant: { attributes: { some: { attributeValueId: redValueId } } } } })).sku, store1, 80);
  // blue variant: no stock -> OUT if it is a candidate
});

/**
 * The pre-optimization two-step read, kept as the oracle: Prisma selects the
 * candidate item ids, then `productIdsMatchingStatus` folds them in SQL.
 */
async function oracle(spec: StockItemFilterSpec, storeIds: string[], status: StockStatus): Promise<string[]> {
  const itemFilters: Prisma.StockItemWhereInput[] = [];
  if (spec.q) {
    itemFilters.push({
      OR: [
        { sku: { contains: spec.q, mode: 'insensitive' } },
        { title: { contains: spec.q, mode: 'insensitive' } },
        { product: { is: { title: { contains: spec.q, mode: 'insensitive' } } } },
        { product: { is: { baseSku: { contains: spec.q, mode: 'insensitive' } } } },
      ],
    });
  }
  if (spec.categoryId || spec.brandId) {
    itemFilters.push({
      product: {
        is: {
          ...(spec.categoryId ? { categoryId: spec.categoryId } : {}),
          ...(spec.brandId ? { brandId: spec.brandId } : {}),
        },
      },
    });
  }
  const groups = (spec.attributeValueGroups ?? []).filter((group) => group.length > 0);
  if (groups.length > 0) {
    itemFilters.push({
      variant: { is: { AND: groups.map((valueIds) => ({ attributes: { some: { attributeValueId: { in: valueIds } } } })) } },
    });
  }
  if (spec.productIds && spec.productIds.length > 0) itemFilters.push({ productId: { in: spec.productIds } });

  const candidates = await prisma.stockItem.findMany({
    where: { isActive: true, ...(itemFilters.length ? { AND: itemFilters } : {}) },
    select: { id: true },
  });
  return productIdsMatchingStatus(candidates.map((item) => item.id), storeIds, status);
}

const sorted = (ids: string[]) => [...ids].sort();

describe('productIdsMatchingItemFilters agrees with the two-step oracle', () => {
  it('classifies every product under no filters in each store scope', async () => {
    for (const storeIds of [[store1], [store1, store2], []]) {
      for (const status of STATUSES) {
        expect(sorted(await productIdsMatchingItemFilters({}, storeIds, status)), `${status} @ ${storeIds.length} stores`)
          .toEqual(sorted(await oracle({}, storeIds, status)));
      }
    }
    // Spot-check the actual classifications, not only the agreement.
    expect(await productIdsMatchingItemFilters({}, [store1], 'OUT')).toEqual(expect.arrayContaining([pMixed, pAttr]));
    expect(await productIdsMatchingItemFilters({}, [store1], 'LOW')).toEqual([pLow]);
    expect(await productIdsMatchingItemFilters({}, [store1], 'NORMAL')).toEqual(expect.arrayContaining([pNormal]));
    expect(await productIdsMatchingItemFilters({}, [store1, store2], 'LOW')).toEqual([]);
    expect(await productIdsMatchingItemFilters({}, [], 'OUT')).toEqual(expect.arrayContaining([pMixed, pLow, pNormal, pAttr]));
    expect(await productIdsMatchingItemFilters({}, [], 'LOW')).toEqual([]);
  });

  it('matches the oracle for text search (mirroring Prisma contains, wildcards included)', async () => {
    for (const q of ['low stock', 'MIXED', '%', '_', 'stock %']) {
      for (const status of STATUSES) {
        expect(sorted(await productIdsMatchingItemFilters({ q }, [store1], status)), `q=${q} ${status}`)
          .toEqual(sorted(await oracle({ q }, [store1], status)));
      }
    }
    // Prisma's `contains` does not escape '%'/'_' in the term, and the page's
    // own product selection uses that same predicate — so the status fold must
    // mirror it exactly rather than "fix" it here alone. '%' therefore matches
    // every candidate, exactly as the oracle's Prisma read does.
    expect(sorted(await productIdsMatchingItemFilters({ q: '%' }, [store1], 'OUT'))).toEqual(sorted([pMixed, pAttr]));
  });

  it('matches the oracle for category, brand and product restriction', async () => {
    const specs: StockItemFilterSpec[] = [
      { categoryId },
      { brandId },
      { productIds: [pLow, pNormal] },
      { productIds: [pMixed] },
      { q: 'stock', brandId },
    ];
    for (const spec of specs) {
      for (const status of STATUSES) {
        expect(sorted(await productIdsMatchingItemFilters(spec, [store1], status)), `${JSON.stringify(spec)} ${status}`)
          .toEqual(sorted(await oracle(spec, [store1], status)));
      }
    }
  });

  it('folds only CANDIDATE items: an attribute filter can lift a product from OUT to NORMAL', async () => {
    // Unfiltered, pAttr's unstocked blue variant makes it OUT. Filtering to
    // the stocked red variant makes the candidate set NORMAL-only.
    // pMixed also has a stocked red variant, so it shares both outcomes.
    expect(sorted(await productIdsMatchingItemFilters({ attributeValueGroups: [[redValueId]] }, [store1], 'NORMAL'))).toEqual(sorted([pAttr, pMixed]));
    expect(await productIdsMatchingItemFilters({ attributeValueGroups: [[redValueId]] }, [store1], 'OUT')).toEqual([]);
    expect(sorted(await productIdsMatchingItemFilters({ attributeValueGroups: [[blueValueId]] }, [store1], 'OUT'))).toEqual(sorted([pAttr, pMixed]));

    for (const groups of [[redValueId], [blueValueId], [redValueId, blueValueId]] as string[][]) {
      for (const status of STATUSES) {
        expect(sorted(await productIdsMatchingItemFilters({ attributeValueGroups: [groups] }, [store1], status)))
          .toEqual(sorted(await oracle({ attributeValueGroups: [groups] }, [store1], status)));
      }
    }
  });
});
