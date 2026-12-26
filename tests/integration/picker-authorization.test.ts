import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { pickerAvailability, pickerStockScopes } from '@/features/orders/application/queries/picker';
import {
  orderCatalogueFilterOptionsAction,
  orderPickerAvailabilityAction,
  searchOrderProductsAction,
} from '@/features/orders/server/picker.actions';
import { searchStockItemsAction } from '@/features/catalogue/server/picker.actions';
import type { SessionUser } from '@/lib/auth/session';

/**
 * §§8–10 picker authorization. Client-supplied store ids are never trusted:
 * the server validates them against the caller's permission-derived scopes
 * (active stores only) on every picker read, and the catalogue filter
 * options accept EITHER host permission (orders.view OR orders.create).
 */

const actorState = vi.hoisted(() => ({ user: null as SessionUser | null }));

vi.mock('@/lib/auth/session', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/auth/session')>();
  return {
    ...original,
    getPermittedUser: async (): Promise<SessionUser> => {
      if (!actorState.user) throw new Error('test actor not set');
      return actorState.user;
    },
  };
});

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let creator: Awaited<ReturnType<typeof createUserContext>>;
let viewer: Awaited<ReturnType<typeof createUserContext>>;
let skuSearcher: Awaited<ReturnType<typeof createUserContext>>;
let nobody: Awaited<ReturnType<typeof createUserContext>>;
let storeA: string;
let storeB: string;
let productId: string;
let stockItemId: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  storeA = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma)).id;
  admin = await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeA, storeB] });
  // Convenience grants build valid assignments (prerequisites derived).
  // orders.create does not require orders.view, so `creator` holds create
  // without view — the exact shape §10 must admit.
  creator = await createUserContext(prisma, { permissions: ['orders.create'], storeIds: [storeA] });
  viewer = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeA] });
  skuSearcher = await createUserContext(prisma, {
    permissions: ['products.view', 'orders.create', 'purchases.create'],
    storeIds: [storeA],
  });
  nobody = await createUserContext(prisma, { storeIds: [storeA] });
  actorState.user = admin;

  const category = await createCategory(prisma);
  ({ id: productId } = await createProduct(admin, {
    title: unique('Picker item'),
    baseSku: unique('PKR').toUpperCase(),
    productType: 'VARIANT',
    categoryId: category.id,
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
    variants: [{ sku: unique('PKRV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  }));
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId } })).id;
  await seedStockIn(prisma, { storeId: storeA, stockItemId, quantity: 40, actorName: admin.name });
  await seedStockIn(prisma, { storeId: storeB, stockItemId, quantity: 5, actorName: admin.name });
});

describe('picker availability reads (§8)', () => {
  it('answers within the assigned store and explicitly zeroes unknown ids', async () => {
    const result = await pickerAvailability(creator, [stockItemId, 'missing-id'], storeA);
    expect(result[stockItemId]).toBe(40);
    expect(result['missing-id']).toBe(0);
  });

  it('rejects a forged store the user is not assigned to', async () => {
    await expect(pickerAvailability(creator, [stockItemId], storeB)).rejects.toThrow(/not assigned/);
    await expect(pickerAvailability(nobody, [stockItemId], storeA)).rejects.toThrow(/not assigned/);
  });

  it('pickerStockScopes rejects forged stores and reports per-store vs visible figures', async () => {
    const both = await pickerStockScopes(creator, [stockItemId], storeA);
    expect(both[stockItemId]).toEqual({ store: 40, visible: 40 });
    await expect(pickerStockScopes(creator, [stockItemId], storeB)).rejects.toThrow(/not assigned/);
  });

  it('an inactive store drops out of scope even though the assignment remains', async () => {
    await prisma.store.update({ where: { id: storeA }, data: { isActive: false } });
    await expect(pickerAvailability(creator, [stockItemId], storeA)).rejects.toThrow(/not assigned/);
  });
});

describe('picker server actions (§8)', () => {
  it('order product search requires orders.create and validates the store', async () => {
    actorState.user = creator;
    const allowed = await searchOrderProductsAction({ storeId: storeA, page: 1 });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.data.rows.some((row) => row.id === productId)).toBe(true);

    const forged = await searchOrderProductsAction({ storeId: storeB, page: 1 });
    expect(forged.ok).toBe(false);

    actorState.user = viewer;
    expect((await searchOrderProductsAction({ storeId: storeA, page: 1 })).ok).toBe(false);
  });

  it('availability action rejects forged stores', async () => {
    actorState.user = creator;
    expect((await orderPickerAvailabilityAction({ stockItemIds: [stockItemId], storeId: storeA })).ok).toBe(true);
    expect((await orderPickerAvailabilityAction({ stockItemIds: [stockItemId], storeId: storeB })).ok).toBe(false);
  });

  it('catalogue SKU search validates the store (§14 adjacent defect)', async () => {
    actorState.user = skuSearcher;
    const allowed = await searchStockItemsAction({ query: '', storeId: storeA });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      const row = allowed.data.find((item) => item.id === stockItemId);
      expect(row?.available).toBe(40);
    }
    expect((await searchStockItemsAction({ query: '', storeId: storeB })).ok).toBe(false);

    // Omitting the store must not widen the read company-wide: the figure
    // is confined to the caller's visible scope (40 at storeA, not 40+5).
    const scoped = await searchStockItemsAction({ query: '' });
    expect(scoped.ok).toBe(true);
    if (scoped.ok) {
      const row = scoped.data.find((item) => item.id === stockItemId);
      expect(row?.available).toBe(40);
    }
  });
});

describe('catalogue filter options OR permission (§10)', () => {
  it('accepts orders.create-only and orders.view-only users, refuses neither', async () => {
    actorState.user = creator;
    expect((await orderCatalogueFilterOptionsAction()).ok).toBe(true);

    actorState.user = viewer;
    expect((await orderCatalogueFilterOptionsAction()).ok).toBe(true);

    actorState.user = nobody;
    expect((await orderCatalogueFilterOptionsAction()).ok).toBe(false);
  });
});
