import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { getProductOverviewData } from '@/features/catalogue/application/queries/product-overview';
import { getProductStockVisibility } from '@/features/stock/application/queries/stock-visibility';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Product Overview availability (§6 audit).
 *
 * The overview used to call `getProductStockVisibility()` — the Stock
 * feature's whole per-product read model (≈11 queries) — solely to read each
 * item's `figures.available.visible`. It now folds that one figure directly:
 * the AVAILABLE bucket summed over the caller's visible stores, which is
 * exactly what `buildFigureIndex` computes for `available.visible`.
 *
 * These tests pin the equivalence against the Stock feature's own figures
 * for a super-admin (all stores visible) and a store-scoped user, across
 * buckets that must not count (BOOKED) and a negative AVAILABLE balance that
 * must.
 *
 * Measured on the benchmark database: product overview 22 -> 13 queries.
 */

let prisma: PrismaClient;
let admin: SessionUser;
let scoped: SessionUser;
let storeAId: string;
let storeBId: string;
let categoryId: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  const storeA = await createStore(prisma, unique('Alpha'));
  const storeB = await createStore(prisma, unique('Beta'));
  storeAId = storeA.id;
  storeBId = storeB.id;
  admin = (await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeAId, storeBId] })) as unknown as SessionUser;
  scoped = (await createUserContext(prisma, {
    storePermissions: ['inventory.stock.view'],
    storeIds: [storeAId],
  })) as unknown as SessionUser;
  categoryId = (await createCategory(prisma)).id;
});

async function makeVariantProduct() {
  const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
  const { id } = await createProduct(admin, {
    title: unique('Overview item'),
    baseSku: unique('OVW').toUpperCase(),
    productType: 'VARIANT',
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
    attributeIds: [colour.id],
    variants: [
      { sku: unique('OVR').toUpperCase(), label: 'Red', attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1000.00', cost: '400.00', isActive: true },
      { sku: unique('OVB').toUpperCase(), label: 'Blue', attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '1100.00', cost: '400.00', isActive: true },
    ],
  } as never);
  const items = await prisma.stockItem.findMany({ where: { productId: id }, orderBy: { sku: 'asc' } });
  return { productId: id, items };
}

async function availableFromVisibility(user: SessionUser, productId: string): Promise<Map<string, number>> {
  const visibility = await getProductStockVisibility(user, productId);
  return new Map((visibility?.items ?? []).map((item) => [item.stockItemId, item.figures.available.visible]));
}

describe('product overview availability matches the Stock feature figures', () => {
  it('variant product: available counts AVAILABLE across visible stores only, negatives included', async () => {
    const { productId, items } = await makeVariantProduct();
    const [red, blue] = items;
    // Red: 7 available in A, 3 BOOKED in A (must not count), -2 available in B.
    await stockIn(prisma, { storeId: storeAId, stockItemId: red!.id, quantity: 7, actorName: 'tester' });
    await prisma.inventoryBalance.create({ data: { stockItemId: red!.id, storeId: storeAId, bucket: 'BOOKED', quantity: 3 } });
    await prisma.inventoryBalance.create({ data: { stockItemId: red!.id, storeId: storeBId, bucket: 'AVAILABLE', quantity: -2 } });
    // Blue: nothing anywhere.

    const adminOverview = await getProductOverviewData(admin, productId);
    const adminFigures = await availableFromVisibility(admin, productId);
    for (const variant of adminOverview!.variants) {
      expect(variant.available).toBe(adminFigures.get(variant.stockItemId) ?? 0);
    }
    expect(adminOverview!.variants.find((variant) => variant.stockItemId === red!.id)?.available).toBe(5);
    expect(adminOverview!.variants.find((variant) => variant.stockItemId === blue!.id)?.available).toBe(0);

    // Scoped to store A: the -2 in B is invisible; BOOKED still never counts.
    const scopedOverview = await getProductOverviewData(scoped, productId);
    const scopedFigures = await availableFromVisibility(scoped, productId);
    for (const variant of scopedOverview!.variants) {
      expect(variant.available).toBe(scopedFigures.get(variant.stockItemId) ?? 0);
    }
    expect(scopedOverview!.variants.find((variant) => variant.stockItemId === red!.id)?.available).toBe(7);
  });

  it('regular product: the loose unit resolves the same figure', async () => {
    const { id: productId } = await createProduct(admin, {
      title: unique('Overview regular'),
      baseSku: unique('OVG').toUpperCase(),
      productType: 'REGULAR',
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
      attributeIds: [],
      variants: [],
    } as never);
    const item = await prisma.stockItem.findFirstOrThrow({ where: { productId } });
    await stockIn(prisma, { storeId: storeAId, stockItemId: item.id, quantity: 4, actorName: 'tester' });
    await stockIn(prisma, { storeId: storeBId, stockItemId: item.id, quantity: 6, actorName: 'tester' });

    const overview = await getProductOverviewData(admin, productId);
    expect(overview!.variants).toHaveLength(1);
    expect(overview!.variants[0]!.available).toBe(10);
    expect(overview!.variants[0]!.available).toBe((await availableFromVisibility(admin, productId)).get(item.id));

    const scopedOverview = await getProductOverviewData(scoped, productId);
    expect(scopedOverview!.variants[0]!.available).toBe(4);
  });

  it('unknown product still returns null', async () => {
    expect(await getProductOverviewData(admin, 'no-such-product')).toBeNull();
  });
});
