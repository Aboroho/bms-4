import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { createTestClient } from './setup';
import {
  createCategory,
  createStore,
  createUserContext,
  resetDatabase,
  stockIn as seedStockIn,
  unique,
} from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder, stockShortagesFor } from '@/features/orders/server';
import { globalAction, storeAction } from '@/lib/action-guard';
import type { SessionUser } from '@/lib/auth/session';
import { canInStore } from '@/lib/auth/authorize';

/**
 * Spec 14 — permission invariants.
 *
 *   1. Order-creation invariants: the store comes from the request, and a
 *      forged body/cookie can never widen order creation to a store the user
 *      is not assigned to.
 *   2. Per-store isolation: a record's owning store decides access, not the
 *      globally selected store and not a forged one.
 *   3. API denial logging: every action-guard denial writes a PERMISSION_DENIED
 *      activity row, and denial outranks validation.
 */

const actorState = vi.hoisted(() => ({ user: null as SessionUser | null }));

vi.mock('@/lib/auth/session', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/auth/session')>();
  return {
    ...original,
    // The action guard resolves the caller exactly once per command; the tests
    // set the forged actor here instead of driving a real request session.
    getPermittedUser: async (): Promise<SessionUser> => {
      if (!actorState.user) throw new Error('test actor not set');
      return actorState.user;
    },
  };
});

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeA: string;
let storeB: string;
let stockItemId: string;

async function makeProduct(title: string, price = '1000.00', cost: string | null = '600.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('INV').toUpperCase(),
    productType: 'VARIANT',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: price,
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [{ sku: unique('VAR').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: price, cost, isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

function orderInput(storeId: string, lineStockItemId: string) {
  return {
    storeId,
    channel: 'FACEBOOK' as const,
    orderDate: '',
    customerId: null,
    customerName: unique('Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: true,
    internalNote: null,
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId: lineStockItemId, quantity: 2, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
    deliveryCharge: '60.00',
    orderDiscountType: null as null,
    orderDiscountValue: null as null,
    amountPaid: null as null,
    idempotencyKey: unique('order-create'),
  };
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  actorState.user = null;
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeA = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  stockItemId = await makeProduct(unique('Invariant item'));
  await seedStockIn(prisma, { storeId: storeA, stockItemId, quantity: 10, actorName: admin.name });
  await seedStockIn(prisma, { storeId: storeB, stockItemId, quantity: 10, actorName: admin.name });
});

describe('order-creation invariants (forged body / forged cookie)', () => {
  it('denies creation in a store the user is not assigned to, whatever the body claims', async () => {
    const user = await createUserContext(prisma, {
      permissions: ['orders.create'],
      storeIds: [storeA],
    });
    // The body targets store B: denied before anything is written.
    await expect(createOrder(user, orderInput(storeB, stockItemId))).rejects.toThrow(
      'You are not assigned to that store for order creation.',
    );
  });

  it('denies creation even when the forged cookie (active store) points at the target', async () => {
    const user = await createUserContext(prisma, {
      permissions: ['orders.create', 'orders.create.facebook'],
      storeIds: [storeA],
    });
    // Forged bms_store cookie: the session's active store claims store B.
    const forged: SessionUser = { ...user, activeStoreId: storeB };
    await expect(createOrder(forged, orderInput(storeB, stockItemId))).rejects.toThrow(
      'You are not assigned to that store for order creation.',
    );
    // The same forged session still creates orders in its real store.
    await expect(createOrder(forged, orderInput(storeA, stockItemId))).resolves.toMatchObject({
      code: expect.stringContaining('ORD-'),
    });
  });

  it('derives the order-creation prerequisite chain rather than trusting a forged grant', async () => {
    /*
     * A role row holds DIRECT selections only. `orders.create` automatically
     * brings `inventory.stock.view` and `orders.view` with it, and session
     * loading derives exactly that — so the prerequisite genuinely works at
     * runtime instead of having to be stored as a second grant. The browser
     * cannot forge a wider closure, because the server derives it itself.
     */
    const forged = await createUserContext(prisma, {
      globalPermissions: ['products.lookup', 'customers.lookup'],
      // The Facebook channel capability also rides along (its prerequisite is
      // orders.create, derived like the rest of the chain) so the creation
      // below is authorised for the channel the input uses.
      storePermissions: ['orders.create', 'orders.create.facebook'],
      storeIds: [storeA],
    });
    const storeRole = forged.storeRoles.find((role) => role.storeId === storeA);
    // `inventory.stock.view` is a declared allOf prerequisite of orders.create,
    // so it is derived automatically and is effective when checked on its own.
    expect(storeRole?.directPermissions?.has('inventory.stock.view')).toBe(false);
    expect(storeRole?.permissions.has('inventory.stock.view')).toBe(true);
    expect(canInStore(forged, storeA, 'inventory.stock.view')).toBe(true);
    expect(storeRole?.permissions.has('orders.create')).toBe(true);
    await expect(createOrder(forged, orderInput(storeA, stockItemId))).resolves.toMatchObject({ code: expect.any(String) });

    // A Store Role still never gains a Global permission: without the lookups
    // in the Global Role the same store role cannot create an order.
    const withoutLookups = await createUserContext(prisma, {
      storePermissions: ['orders.create'],
      storeIds: [storeA],
    });
    await expect(createOrder(withoutLookups, orderInput(storeA, stockItemId))).rejects.toThrow();
  });
});

describe('per-store isolation', () => {
  it('keeps order reads inside the owning store', async () => {
    const creatorA = await createUserContext(prisma, { permissions: ['orders.create', 'orders.create.facebook'], storeIds: [storeA] });
    const viewerB = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeB] });
    const { id } = await createOrder(creatorA, orderInput(storeA, stockItemId));
    await expect(stockShortagesFor(id, viewerB)).rejects.toThrow('You do not have access to that order.');
    await expect(stockShortagesFor(id, creatorA)).resolves.toBeInstanceOf(Array);
  });

  it('does not let the selected store grant access to another store’s record', async () => {
    const creatorA = await createUserContext(prisma, { permissions: ['orders.create', 'orders.create.facebook'], storeIds: [storeA] });
    const { id } = await createOrder(creatorA, orderInput(storeA, stockItemId));
    // Forged cookie flips the active store to the record's store; access is
    // decided by the store role, not by the selection.
    const viewerB = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeB] });
    const forged: SessionUser = { ...viewerB, activeStoreId: storeA };
    await expect(stockShortagesFor(id, forged)).rejects.toThrow('You do not have access to that order.');
  });
});

describe('API denial logging', () => {
  const schema = z.object({ note: z.string().min(3) });

  it('logs a PERMISSION_DENIED activity row and denies before validating', async () => {
    const viewer = await createUserContext(prisma, {
      globalPermissions: ['products.lookup'],
      storeIds: [storeA],
    });
    actorState.user = viewer;
    const action = storeAction(
      { permissions: ['orders.cancel'], schema, module: 'orders', action: 'CANCEL', entityType: 'Order' },
      async () => ({ ok: true }),
    );
    // Invalid payload: the permission denial outranks the schema error.
    const result = await action({ note: '' });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe('FORBIDDEN');

    const denial = await prisma.activityLog.findFirst({
      where: { action: 'PERMISSION_DENIED', module: 'orders' },
    });
    expect(denial).toBeTruthy();
    expect(denial!.reason).toContain('orders.cancel');
  });

  it('returns VALIDATION to a permitted caller and writes no denial row', async () => {
    const permitted = await createUserContext(prisma, { permissions: ['orders.cancel'], storeIds: [storeA] });
    actorState.user = permitted;
    const action = storeAction(
      { permissions: ['orders.cancel'], schema, module: 'orders', action: 'CANCEL', entityType: 'Order' },
      async () => ({ ok: true }),
    );
    const result = await action({ note: '' });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe('VALIDATION');
    expect(await prisma.activityLog.count({ where: { action: 'PERMISSION_DENIED' } })).toBe(0);
  });

  it('logs denials for global actions too', async () => {
    const storeOnly = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeA] });
    actorState.user = storeOnly;
    const action = globalAction(
      { permissions: ['products.create'], schema, module: 'products', action: 'CREATE', entityType: 'Product' },
      async () => ({ ok: true }),
    );
    const result = await action({ note: 'valid payload' });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe('FORBIDDEN');
    const denial = await prisma.activityLog.findFirst({
      where: { action: 'PERMISSION_DENIED', module: 'products' },
    });
    expect(denial).toBeTruthy();
  });
});
