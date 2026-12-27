import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InventoryBucket, type PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import { getProductStockVisibility, getStockVisibilityPage, getStockStoreBreakdown } from '@/features/stock/server';
import { onHandFigure, stockFigureOf, type StockAxis } from '@/features/stock/shared';
import { pickerStockScopes } from '@/features/orders/application/queries/picker';
import {
  addManualOrderLabel,
  createOrder,
  removeManualOrderLabel,
  removeStoreTransferRequestedLabel,
  upsertSystemOrderLabel,
} from '@/features/orders/server';
import { createRole, updateUser } from '@/features/admin/application/commands';
import { loadUser, type SessionUser } from '@/lib/auth/session';
import { ALL_PERMISSION_KEYS, permissionScope, type PermissionKey } from '@/lib/permissions';

let prisma: PrismaClient;
let admin: SessionUser & { __roleId: string };
let storeA: string;
let storeB: string;
let storeC: string;
let stockItemId: string;

/** A product with `variantCount` sellable variants, each with its own stock item. */
async function makeProduct(title: string, variantCount = 1): Promise<string> {
  const category = await createCategory(prisma);
  // Distinct variants need distinct attribute combinations, so a multi-variant
  // product is created against a real attribute dimension.
  const attribute = variantCount > 1
    ? await createAttribute(prisma, 'Colour', Array.from({ length: variantCount }, (_, index) => `Shade ${index + 1}`))
    : null;
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('STK').toUpperCase(),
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
    attributeIds: attribute ? [attribute.id] : [],
    variants: Array.from({ length: variantCount }, (_, index) => ({
      sku: unique('VAR').toUpperCase(),
      label: variantCount > 1 ? `V${index + 1}` : null,
      attributeValueIds: attribute ? { [attribute.id]: attribute.values[index % attribute.values.length]!.id } : {},
      sellingPrice: '1000.00',
      cost: '600.00',
      isActive: true,
    })),
  });
  return id;
}

async function itemIdsOf(productId: string): Promise<string[]> {
  const rows = await prisma.stockItem.findMany({ where: { productId }, select: { id: true }, orderBy: { sku: 'asc' } });
  return rows.map((row) => row.id);
}

async function setBalance(storeId: string, itemId: string, bucket: string, quantity: number): Promise<void> {
  await prisma.inventoryBalance.upsert({
    where: { stockItemId_bucket_storeId: { stockItemId: itemId, bucket: bucket as InventoryBucket, storeId } },
    update: { quantity },
    create: { stockItemId: itemId, storeId, bucket: bucket as InventoryBucket, quantity },
  });
}

function isGlobalKey(key: string): boolean {
  return ALL_PERMISSION_KEYS.includes(key as PermissionKey) && permissionScope(key as PermissionKey) === 'GLOBAL';
}

/**
 * Builds a user whose per-store Store Roles derive the two scopes: the stores
 * in `orderStores` hold order creation, the ones in `stockViewStores` hold
 * stock visibility. The order-creation set is always a subset of the stock-view
 * set, because a role with `orders.create` must also hold `inventory.stock.view`
 * in the same store — that invariant is enforced at every boundary.
 */
async function scopedUser(orderStores: string[], stockViewStores: string[], permissions: string[] = []): Promise<SessionUser> {
  const storeKeys = [...new Set(permissions.filter((key) => !isGlobalKey(key)))];
  const globalKeys = [...new Set(['products.lookup', 'customers.lookup', ...permissions.filter(isGlobalKey)])];
  // A role that creates orders also views stock there (dependency invariant).
  const orderKeys = [...new Set([...storeKeys, 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.view', 'inventory.stock.view'])];
  const stockKeys = [...new Set([...storeKeys.filter((key) => key !== 'orders.create'), 'inventory.stock.view'])];

  const permissionRows = async (keys: string[]) => {
    const rows = await Promise.all(
      keys.map((key) =>
        prisma.permission.upsert({
          where: { key },
          update: {},
          create: { key, label: key, group: 'Test', scope: isGlobalKey(key) ? 'GLOBAL' : 'STORE', riskLevel: 'STANDARD' },
        }),
      ),
    );
    return rows.map((row) => ({ permissionId: row.id }));
  };

  const globalRole = await prisma.role.create({
    data: { name: unique('GlobalRole'), scope: 'GLOBAL', rolePermissions: { create: await permissionRows(globalKeys) } },
  });
  const orderRole = await prisma.role.create({
    data: { name: unique('OrderRole'), scope: 'STORE', rolePermissions: { create: await permissionRows(orderKeys) } },
  });
  const stockRole = await prisma.role.create({
    data: { name: unique('StockRole'), scope: 'STORE', rolePermissions: { create: await permissionRows(stockKeys) } },
  });

  const rows = [
    ...orderStores.map((storeId) => ({ storeId, roleId: orderRole.id })),
    ...stockViewStores.filter((storeId) => !orderStores.includes(storeId)).map((storeId) => ({ storeId, roleId: stockRole.id })),
  ];
  const user = await prisma.user.create({
    data: {
      name: 'Scoped User',
      email: `${unique('scoped')}@example.test`,
      username: unique('scoped'),
      globalRoleId: globalRole.id,
      storeRoleAssignments: { create: rows },
    },
    select: { id: true },
  });
  return sessionFor(user.id);
}

/** Builds the session shape the loader hands to a command for this user. */
async function sessionFor(userId: string): Promise<SessionUser> {
  const user = await loadUser(userId);
  if (!user) throw new Error('test user missing');
  return { ...user, activeStoreId: user.storeRoles[0]?.storeId ?? null };
}

const baseOrder = (storeId: string, itemId: string, quantity: number) => ({
  storeId,
  channel: 'FACEBOOK' as const,
  orderDate: '',
  customerId: null,
  customerName: unique('Buyer'),
  customerPhone: '01712345678',
  customerAltPhone: null,
  saveCustomer: false,
  internalNote: null,
  deliveryAddress: '12 Test Road',
  deliveryDistrict: 'Bogura',
  deliveryUpazila: 'Sadar',
  deliveryNote: null,
  lines: [{ stockItemId: itemId, quantity, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
  deliveryCharge: '60.00',
  orderDiscountType: null as null,
  orderDiscountValue: null as null,
  amountPaid: null as null,
  idempotencyKey: unique('order-create'),
});

async function labelsOf(orderId: string) {
  return prisma.orderLabel.findMany({ where: { orderId }, select: { text: true, source: true, type: true }, orderBy: { text: 'asc' } });
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true }) as SessionUser & { __roleId: string };
  storeA = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeC = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  const productId = await makeProduct(unique('Stock item'));
  [stockItemId] = await itemIdsOf(productId);
  await setBalance(storeA, stockItemId, 'AVAILABLE', 10);
  await setBalance(storeB, stockItemId, 'AVAILABLE', 5);
  await setBalance(storeC, stockItemId, 'AVAILABLE', 3);
});

describe('permission-derived store scopes', () => {
  it('derives order scope from orders.create stores and stock scope from inventory.stock.view stores', async () => {
    const user = await scopedUser([storeA], [storeB]);
    const scopes = await resolveStoreScopes(user);
    expect(scopes.orderStoreIds).toEqual([storeA]);
    // storeA appears in both scopes (its role creates orders AND views stock)
    // and is still counted exactly once in the union.
    expect(scopes.stockViewStoreIds.sort()).toEqual([storeA, storeB].sort());
    expect(scopes.visibleStoreIds.sort()).toEqual([storeA, storeB].sort());
    expect(scopes.orderStoreIds.every((id) => scopes.stockViewStoreIds.includes(id))).toBe(true);
  });

  it('keeps order-create stores a subset of stock-view stores when rows are replaced', async () => {
    const creatorRole = await createRole(admin, {
      name: unique('Creator'),
      description: null,
      scope: 'STORE',
      permissions: ['orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'inventory.stock.view'],
    });
    const lookups = await createRole(admin, {
      name: unique('Lookups'),
      description: null,
      scope: 'GLOBAL',
      permissions: ['products.lookup', 'customers.lookup'],
    });
    const user = await scopedUser([], []);
    await updateUser(admin, {
      userId: user.id,
      name: user.name,
      phone: null,
      globalRoleId: lookups.id,
      storeRoles: [{ storeId: storeA, roleId: creatorRole.id }],
      isActive: true,
      isSuperAdmin: false,
    });
    let scopes = await resolveStoreScopes(await sessionFor(user.id));
    expect(scopes.orderStoreIds).toEqual([storeA]);
    expect(scopes.stockViewStoreIds).toEqual([storeA]);

    await updateUser(admin, {
      userId: user.id,
      name: user.name,
      phone: null,
      globalRoleId: lookups.id,
      storeRoles: [
        { storeId: storeA, roleId: creatorRole.id },
        { storeId: storeB, roleId: creatorRole.id },
        { storeId: storeC, roleId: creatorRole.id },
      ],
      isActive: true,
      isSuperAdmin: false,
    });
    scopes = await resolveStoreScopes(await sessionFor(user.id));
    expect(scopes.orderStoreIds.sort()).toEqual([storeA, storeB, storeC].sort());
    expect(scopes.orderStoreIds.every((id) => scopes.stockViewStoreIds.includes(id))).toBe(true);
  });

  it('gives a Super Administrator every active store in both scopes without any rows', async () => {
    expect(await prisma.userStoreRole.count({ where: { userId: admin.id } })).toBe(0);
    const scopes = await resolveStoreScopes(admin);
    expect(scopes.orderStoreIds.sort()).toEqual([storeA, storeB, storeC].sort());
    expect(scopes.visibleStoreIds.sort()).toEqual([storeA, storeB, storeC].sort());
  });

  it('refuses order creation from a store outside the order-creation set', async () => {
    const user = await scopedUser([storeA], [storeA], ['orders.create', 'orders.view']);
    await expect(createOrder(user, baseOrder(storeB, stockItemId, 1))).rejects.toMatchObject({
      name: 'ForbiddenError',
    });
    // …and still allows the assigned store.
    const { id } = await createOrder(user, baseOrder(storeA, stockItemId, 1));
    expect(id).toBeTruthy();
  });

  it('refuses picker figures for a store outside the order-creation set', async () => {
    const user = await scopedUser([storeA], [storeA, storeB], ['orders.create', 'products.view']);
    await expect(pickerStockScopes(user, [stockItemId], storeC)).rejects.toMatchObject({ name: 'ForbiddenError' });
    await expect(pickerStockScopes(user, [stockItemId], storeB)).rejects.toMatchObject({ name: 'ForbiddenError' });
  });
});

describe('Stock page read model', () => {
  it('reads order scope from order stores and the aggregate scope from every stock-view store', async () => {
    const user = await scopedUser([storeA], [storeB]);
    const page = await getStockVisibilityPage(user, { page: 1 });
    const row = page.rows.find((entry) => entry.productId)!;
    expect(row.figures.available).toEqual({ order: 10, visible: 15 });
    expect(page.scopes.orderStoreIds).toEqual([storeA]);
    expect(page.scopes.stockViewStoreIds.sort()).toEqual([storeA, storeB].sort());
  });

  it('counts a store that is in both scopes exactly once', async () => {
    const user = await scopedUser([storeA, storeB], [storeB, storeC]);
    const page = await getStockVisibilityPage(user, { page: 1 });
    const row = page.rows.find((entry) => entry.productId)!;
    // A(10) + B(5) = 15 order scope; A + B + C(3) = 18 visible, with B counted once.
    expect(row.figures.available).toEqual({ order: 15, visible: 18 });
  });

  it('shows a zero order scope when the user has no order-creation stores', async () => {
    const user = await scopedUser([], [storeA]);
    const page = await getStockVisibilityPage(user, { page: 1 });
    const row = page.rows.find((entry) => entry.productId)!;
    expect(row.figures.available).toEqual({ order: 0, visible: 10 });
  });

  it('narrows both scopes to the selected store and never widens beyond the visible scope', async () => {
    const user = await scopedUser([storeA], [storeB]);
    // Selecting a store folds each scope to just that store.
    const atStoreA = await getStockVisibilityPage(user, { page: 1, storeId: storeA });
    expect(atStoreA.rows[0]!.figures.available).toEqual({ order: 10, visible: 10 });
    const atStoreB = await getStockVisibilityPage(user, { page: 1, storeId: storeB });
    expect(atStoreB.rows[0]!.figures.available).toEqual({ order: 0, visible: 5 });
    // A store outside the visible scope contributes to neither figure.
    const atStoreC = await getStockVisibilityPage(user, { page: 1, storeId: storeC });
    expect(atStoreC.rows[0]!.figures.available).toEqual({ order: 0, visible: 0 });
    // The unfiltered page keeps the full permission-derived scope.
    const all = await getStockVisibilityPage(user, { page: 1 });
    expect(all.rows[0]!.figures.available).toEqual({ order: 10, visible: 15 });
  });

  it('filters by stock status before paginating', async () => {
    const okItem = (await itemIdsOf(await makeProduct('AAA ok stock')))[0]!;
    const lowItem = (await itemIdsOf(await makeProduct('BBB low stock')))[0]!;
    const outItem = (await itemIdsOf(await makeProduct('CCC out stock')))[0]!;
    await setBalance(storeA, okItem, 'AVAILABLE', 50);
    await setBalance(storeA, lowItem, 'AVAILABLE', 2);
    await setBalance(storeA, outItem, 'AVAILABLE', 0);

    const user = await scopedUser([storeA], []);
    // Titles force the ordering A, B, C — with pageSize 1 the low product is
    // NOT on the unfiltered first page, so a post-pagination filter would miss.
    const lows = await getStockVisibilityPage(user, { page: 1, pageSize: 1, stockStatus: 'LOW' });
    expect(lows.total).toBe(1);
    expect(lows.rows.map((row) => row.title)).toEqual(['BBB low stock']);
    const outs = await getStockVisibilityPage(user, { page: 1, pageSize: 1, stockStatus: 'OUT' });
    expect(outs.total).toBe(1);
    expect(outs.rows.map((row) => row.title)).toEqual(['CCC out stock']);
  });

  it('applies variant attribute filters to the variants shown', async () => {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy']);
    const { id: productId } = await createProduct(admin, {
      title: unique('Matrix shoe'),
      baseSku: unique('MTX').toUpperCase(),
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
      attributeIds: [colour.id],
      variants: [
        { sku: unique('MTX-BLK').toUpperCase(), label: null, attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: '1000.00', cost: '600.00', isActive: true },
        { sku: unique('MTX-NVY').toUpperCase(), label: null, attributeValueIds: { [colour.id]: colour.values[1]!.id }, sellingPrice: '1000.00', cost: '600.00', isActive: true },
      ],
    });
    for (const item of await itemIdsOf(productId)) await setBalance(storeA, item, 'AVAILABLE', 5);

    const user = await scopedUser([storeA], []);
    // The filter narrows the variants listed, not only the product match.
    const navyOnly = await getStockVisibilityPage(user, {
      page: 1,
      variantAttributeFilters: [{ attributeId: colour.id, valueIds: [colour.values[1]!.id] }],
    });
    const navyRow = navyOnly.rows.find((entry) => entry.productId === productId)!;
    expect(navyRow.variants).toHaveLength(1);
    expect(navyRow.variants[0]!.attributeValueIds).toEqual([colour.values[1]!.id]);
    // OR within one attribute keeps both shades.
    const both = await getStockVisibilityPage(user, {
      page: 1,
      variantAttributeFilters: [{ attributeId: colour.id, valueIds: colour.values.map((value) => value.id) }],
    });
    expect(both.rows.find((entry) => entry.productId === productId)!.variants).toHaveLength(2);
  });

  it('adds variant figures up to the base product row', async () => {
    const productId = await makeProduct(unique('Two variants'), 2);
    const [first, second] = await itemIdsOf(productId);
    await setBalance(storeA, first!, 'AVAILABLE', 4);
    await setBalance(storeA, first!, 'BOOKED', 1);
    await setBalance(storeA, second!, 'AVAILABLE', 6);

    const user = await scopedUser([storeA], []);
    const page = await getStockVisibilityPage(user, { page: 1 });
    const row = page.rows.find((entry) => entry.productId === productId)!;
    expect(row.variants).toHaveLength(2);
    expect(row.figures.available.order).toBe(row.variants.reduce((sum, variant) => sum + variant.figures.available.order, 0));
    expect(row.figures.booked.order).toBe(row.variants.reduce((sum, variant) => sum + variant.figures.booked.order, 0));
    expect(row.figures.available.order).toBe(10);
  });

  it('scopes In air to each scope\'s stores like incoming transit', async () => {
    // In air belongs to the store that ordered the stock (policy §1): a store
    // outside the user's scopes contributes to neither figure.
    await setBalance(storeC, stockItemId, 'IN_AIR', 7);
    await setBalance(storeA, stockItemId, 'IN_AIR', 2);
    await setBalance(storeB, stockItemId, 'IN_AIR', 5);
    await setBalance(storeA, stockItemId, 'INCOMING_TRANSIT', 2);

    const user = await scopedUser([storeA], [storeB]);
    const page = await getStockVisibilityPage(user, { page: 1 });
    const row = page.rows.find((entry) => entry.productId)!;
    // Order scope counts only store A; visible scope counts A + B once each.
    expect(row.figures.inAir).toEqual({ order: 2, visible: 7 });
    expect(row.figures.incomingTransit).toEqual({ order: 2, visible: 2 });
    // Available never absorbs either transit bucket.
    expect(row.figures.available).toEqual({ order: 10, visible: 15 });
  });

  it('never exposes unit cost anywhere in the payload', async () => {
    const user = await scopedUser([storeA], [storeB]);
    const page = await getStockVisibilityPage(user, { page: 1 });
    expect(JSON.stringify(page.rows)).not.toMatch(/"cost/i);
    const breakdown = await getStockStoreBreakdown(user, { stockItemIds: [stockItemId] });
    expect(JSON.stringify(breakdown)).not.toMatch(/"cost/i);
  });

  it('limits the store breakdown to the authorized stores and labels each store once', async () => {
    await setBalance(storeA, stockItemId, 'IN_AIR', 4);
    await setBalance(storeA, stockItemId, 'LOST_IN_AIR', 1);
    await setBalance(storeA, stockItemId, 'INCOMING_TRANSIT', 2);
    const user = await scopedUser([storeA], [storeB]);
    const breakdown = await getStockStoreBreakdown(user, { stockItemIds: [stockItemId] });

    expect(breakdown).not.toBeNull();
    expect(breakdown!.rows.map((row) => row.storeId).sort()).toEqual([storeA, storeB].sort());
    expect(breakdown!.rows.find((row) => row.storeId === storeA)!.scope).toBe('BOTH');
    expect(breakdown!.rows.find((row) => row.storeId === storeB)!.scope).toBe('STOCK_VIEW');
    // In air and Lost in air are per-store rows, never a hidden business-wide aggregate.
    expect(breakdown!.rows.find((row) => row.storeId === storeA)!.inAir).toBe(4);
    expect(breakdown!.rows.find((row) => row.storeId === storeA)!.lostInAir).toBe(1);
    expect(breakdown!.rows.find((row) => row.storeId === storeB)!.inAir).toBe(0);
    expect(breakdown!.rows.every((row) => row.storeId !== storeC)).toBe(true);
  });

  it('returns no breakdown for a store outside the authorized set', async () => {
    const user = await scopedUser([storeB], []);
    const breakdown = await getStockStoreBreakdown(user, { stockItemIds: [stockItemId] });
    expect(breakdown!.rows.map((row) => row.storeId)).toEqual([storeB]);
  });

  it('reports all nine real buckets in both scopes, with On hand derived per scope rather than read', async () => {
    await setBalance(storeA, stockItemId, 'BOOKED', 2);
    await setBalance(storeB, stockItemId, 'BOOKED', 3);
    await setBalance(storeA, stockItemId, 'INCOMING_TRANSIT', 1);
    await setBalance(storeB, stockItemId, 'INCOMING_TRANSIT', 2);
    await setBalance(storeA, stockItemId, 'OUTGOING_TRANSIT', 3);
    await setBalance(storeB, stockItemId, 'OUTGOING_TRANSIT', 4);
    await setBalance(storeA, stockItemId, 'DAMAGED', 1);
    await setBalance(storeB, stockItemId, 'DAMAGED', 2);
    await setBalance(storeA, stockItemId, 'COMPLETE', 2);
    await setBalance(storeB, stockItemId, 'COMPLETE', 1);
    await setBalance(storeA, stockItemId, 'LOST', 1);
    await setBalance(storeB, stockItemId, 'LOST', 2);
    await setBalance(storeA, stockItemId, 'IN_AIR', 2);
    await setBalance(storeB, stockItemId, 'IN_AIR', 5);
    await setBalance(storeA, stockItemId, 'LOST_IN_AIR', 1);
    await setBalance(storeB, stockItemId, 'LOST_IN_AIR', 3);

    const user = await scopedUser([storeA], [storeB]);
    const page = await getStockVisibilityPage(user, { page: 1 });
    const row = page.rows.find((entry) => entry.productId)!;

    // Exactly the nine real buckets — On hand is not one of them; it is
    // derived by the display layer from Available + Booked per scope.
    expect(Object.keys(row.figures).sort()).toEqual(
      ['available', 'booked', 'complete', 'damaged', 'inAir', 'incomingTransit', 'lost', 'lostInAir', 'outgoingTransit'].sort(),
    );
    expect(row.figures.available).toEqual({ order: 10, visible: 15 });
    expect(row.figures.booked).toEqual({ order: 2, visible: 5 });
    expect(row.figures.incomingTransit).toEqual({ order: 1, visible: 3 });
    expect(row.figures.outgoingTransit).toEqual({ order: 3, visible: 7 });
    expect(row.figures.damaged).toEqual({ order: 1, visible: 3 });
    expect(row.figures.complete).toEqual({ order: 2, visible: 3 });
    expect(row.figures.lost).toEqual({ order: 1, visible: 3 });
    expect(row.figures.inAir).toEqual({ order: 2, visible: 7 });
    expect(row.figures.lostInAir).toEqual({ order: 1, visible: 4 });
    // Derived per scope: (10+2) order, (15+5) visible — no double counting,
    // no ledger read.
    expect(onHandFigure(row.figures)).toEqual({ order: 12, visible: 20 });
    expect(stockFigureOf(row.figures, 'onHand')).toEqual({ order: 12, visible: 20 });
    expect(stockFigureOf(row.figures, 'available')).toEqual({ order: 10, visible: 15 });
  });

  it('never counts or displays the NULL bucket in any figure', async () => {
    await setBalance(storeA, stockItemId, 'NULL', 7);
    await setBalance(storeB, stockItemId, 'NULL', 11);
    const user = await scopedUser([storeA], [storeB]);
    const page = await getStockVisibilityPage(user, { page: 1 });
    const row = page.rows.find((entry) => entry.productId)!;
    // The NULL bucket contributes to no figure and no scope.
    expect(row.figures.available).toEqual({ order: 10, visible: 15 });
    for (const figure of Object.values(row.figures)) {
      expect(figure.order).toBeLessThanOrEqual(15);
      expect(figure.visible).toBeLessThanOrEqual(15);
    }
    expect(JSON.stringify(row.figures)).not.toContain('null');
    // Nor does it surface in the per-store breakdown.
    const breakdown = await getStockStoreBreakdown(user, { stockItemIds: [stockItemId] });
    const storeARow = breakdown!.rows.find((entry) => entry.storeId === storeA)!;
    expect(storeARow.available).toBe(10);
    expect(JSON.stringify(storeARow)).not.toContain('null');
  });

  it('reports ten per-store figures in the breakdown — nine buckets plus derived On hand — with the Both scope label intact', async () => {
    await setBalance(storeA, stockItemId, 'BOOKED', 2);
    await setBalance(storeA, stockItemId, 'INCOMING_TRANSIT', 1);
    await setBalance(storeA, stockItemId, 'OUTGOING_TRANSIT', 3);
    await setBalance(storeA, stockItemId, 'DAMAGED', 1);
    await setBalance(storeA, stockItemId, 'COMPLETE', 2);
    await setBalance(storeA, stockItemId, 'LOST', 1);
    await setBalance(storeA, stockItemId, 'IN_AIR', 4);
    await setBalance(storeA, stockItemId, 'LOST_IN_AIR', 1);
    await setBalance(storeB, stockItemId, 'BOOKED', 3);

    const user = await scopedUser([storeA], [storeB]);
    const breakdown = await getStockStoreBreakdown(user, { stockItemIds: [stockItemId] });
    const storeARow = breakdown!.rows.find((entry) => entry.storeId === storeA)!;
    const storeBRow = breakdown!.rows.find((entry) => entry.storeId === storeB)!;

    // A is an order-creation AND stock-visibility store: one row, labelled Both.
    expect(storeARow.scope).toBe('BOTH');
    expect(storeBRow.scope).toBe('STOCK_VIEW');
    expect(breakdown!.rows).toHaveLength(2);

    // The ten displayed figures at store A, each reported against the store
    // that owns it, including In air and Lost in air.
    expect(storeARow.onHand).toBe(12);
    expect(storeARow.available).toBe(10);
    expect(storeARow.booked).toBe(2);
    expect(storeARow.incomingTransit).toBe(1);
    expect(storeARow.outgoingTransit).toBe(3);
    expect(storeARow.damaged).toBe(1);
    expect(storeARow.complete).toBe(2);
    expect(storeARow.lost).toBe(1);
    expect(storeARow.inAir).toBe(4);
    expect(storeARow.lostInAir).toBe(1);
    // On hand derived per store from its own Available + Booked.
    expect(storeBRow.onHand).toBe(8);
    expect(storeBRow.available).toBe(5);
    expect(storeBRow.booked).toBe(3);
  });

  it('keeps scope isolation total: no assignment means no figures, and a store filter can never widen the visible scope', async () => {
    const nobody = await scopedUser([], []);
    const page = await getStockVisibilityPage(nobody, { page: 1 });
    expect(page.scopes.orderStoreIds).toEqual([]);
    expect(page.scopes.visibleStoreIds).toEqual([]);
    for (const row of page.rows) {
      for (const figure of Object.values(row.figures)) expect(figure).toEqual({ order: 0, visible: 0 });
      expect(onHandFigure(row.figures)).toEqual({ order: 0, visible: 0 });
    }
    const emptyBreakdown = await getStockStoreBreakdown(nobody, { stockItemIds: [stockItemId] });
    expect(emptyBreakdown!.rows).toEqual([]);

    // A client-supplied store id outside the permitted scopes contributes to
    // nothing, on either surface.
    const user = await scopedUser([storeA], []);
    const narrowed = await getStockVisibilityPage(user, { page: 1, storeId: storeB });
    expect(narrowed.rows[0]!.figures.available).toEqual({ order: 0, visible: 0 });
    const forced = await getStockVisibilityPage(user, { page: 1, storeId: storeC });
    expect(forced.rows[0]!.figures.available).toEqual({ order: 0, visible: 0 });
    // The unfiltered read still only ever sees the permitted stores.
    const own = await getStockVisibilityPage(user, { page: 1 });
    expect(own.rows[0]!.figures.available).toEqual({ order: 10, visible: 10 });
  });
});

describe('order picker stock scopes', () => {
  it('reports the selected store first and the deduplicated union in parentheses', async () => {
    const user = await scopedUser([storeA, storeC], [storeB]);
    const first = await pickerStockScopes(user, [stockItemId], storeA);
    expect(first[stockItemId]).toEqual({ store: 10, visible: 18 });
    // Recalculated for the store actually selected — not the order-scope sum.
    const second = await pickerStockScopes(user, [stockItemId], storeC);
    expect(second[stockItemId]).toEqual({ store: 3, visible: 18 });
  });

  it('counts only Available: booked, incoming transit and in-air never add up', async () => {
    await setBalance(storeA, stockItemId, 'BOOKED', 9);
    await setBalance(storeA, stockItemId, 'INCOMING_TRANSIT', 9);
    await setBalance(storeA, stockItemId, 'IN_AIR', 9);
    const user = await scopedUser([storeA], [storeB]);
    const scopes = await pickerStockScopes(user, [stockItemId], storeA);
    expect(scopes[stockItemId]).toEqual({ store: 10, visible: 15 });
  });

  it('answers zero for an id with no balance rather than leaving it unanswered', async () => {
    const productId = await makeProduct(unique('Unstocked'));
    const [unstocked] = await itemIdsOf(productId);
    const user = await scopedUser([storeA], []);
    const scopes = await pickerStockScopes(user, [unstocked!], storeA);
    expect(scopes[unstocked!]).toEqual({ store: 0, visible: 0 });
  });
});

describe('createOrder availability rules', () => {
  it('opens On hold with a transfer label when only the selected store is short', async () => {
    await setBalance(storeA, stockItemId, 'AVAILABLE', 1);
    const user = await scopedUser([storeA], [storeB], ['orders.create', 'orders.view', 'orders.labels.manage']);
    const { id } = await createOrder(user, baseOrder(storeA, stockItemId, 5));

    const order = await prisma.order.findUniqueOrThrow({
      where: { id },
      select: { status: true, lines: { select: { status: true } }, deliveries: { select: { event: true, detail: true } } },
    });
    expect(order.status).toBe('ON_HOLD');
    expect(order.lines.every((line) => line.status === 'ON_HOLD')).toBe(true);
    const labels = await labelsOf(id);
    expect(labels.filter((label) => label.text === 'Store transfer requested')).toHaveLength(1);
    expect(labels.find((label) => label.text === 'Store transfer requested')!.source).toBe('SYSTEM');
    const log = order.deliveries.find((entry) => entry.event === 'PRE_ORDER_SHORTAGE');
    expect(log?.detail).toMatch(/another permitted store can cover/i);
    // On hold reserves nothing, at either store.
    expect(await prisma.inventoryBalance.findUnique({
      where: { stockItemId_bucket_storeId: { stockItemId, bucket: 'AVAILABLE', storeId: storeA } },
      select: { quantity: true },
    })).toMatchObject({ quantity: 1 });
    expect(await prisma.inventoryBalance.findFirst({
      where: { stockItemId, storeId: storeB, bucket: 'BOOKED' },
    })).toBeNull();
  });

  it('opens Pre-order with no label when the combined scope cannot cover the request', async () => {
    await setBalance(storeA, stockItemId, 'AVAILABLE', 1);
    await setBalance(storeB, stockItemId, 'AVAILABLE', 2);
    const user = await scopedUser([storeA], [storeB], ['orders.create', 'orders.view', 'orders.labels.manage']);
    const { id } = await createOrder(user, baseOrder(storeA, stockItemId, 5));

    const order = await prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true } });
    expect(order.status).toBe('PRE_ORDER');
    expect((await labelsOf(id)).some((label) => label.text === 'Store transfer requested')).toBe(false);
    expect(await prisma.inventoryBalance.findFirst({
      where: { stockItemId, bucket: 'BOOKED' },
    })).toBeNull();
  });

  it('reserves the selected store only for a Pending order', async () => {
    const user = await scopedUser([storeA], [storeB], ['orders.create', 'orders.view']);
    const { id } = await createOrder(user, baseOrder(storeA, stockItemId, 2));
    expect((await prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true } })).status).toBe('PENDING');
    expect(await prisma.inventoryBalance.findUnique({
      where: { stockItemId_bucket_storeId: { stockItemId, bucket: 'AVAILABLE', storeId: storeA } },
      select: { quantity: true },
    })).toMatchObject({ quantity: 8 });
    expect(await prisma.inventoryBalance.findFirst({
      where: { stockItemId, storeId: storeB, bucket: 'BOOKED' },
    })).toBeNull();
    expect((await labelsOf(id)).some((label) => label.text === 'Store transfer requested')).toBe(false);
  });

  it('applies one status to the whole basket and never duplicates the label', async () => {
    await setBalance(storeA, stockItemId, 'AVAILABLE', 1);
    const otherProductId = await makeProduct(unique('Second line'));
    const [otherItem] = await itemIdsOf(otherProductId);
    await setBalance(storeA, otherItem!, 'AVAILABLE', 50);

    const user = await scopedUser([storeA], [storeB], ['orders.create', 'orders.view', 'orders.labels.manage']);
    const order = baseOrder(storeA, stockItemId, 5);
    order.lines.push({ stockItemId: otherItem!, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null });
    const { id } = await createOrder(user, order);

    const created = await prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true, lines: { select: { status: true } } } });
    expect(created.status).toBe('ON_HOLD');
    expect(created.lines.every((line) => line.status === 'ON_HOLD')).toBe(true);
    expect((await labelsOf(id)).filter((label) => label.text === 'Store transfer requested')).toHaveLength(1);

    // The system upsert is idempotent: asking again never adds a second row.
    await prisma.$transaction(async (tx) => {
      await upsertSystemOrderLabel(tx, { orderId: id, text: 'Store transfer requested', type: 'attention' });
      await upsertSystemOrderLabel(tx, { orderId: id, text: 'Store transfer requested', type: 'attention' });
    });
    expect((await labelsOf(id)).filter((label) => label.text === 'Store transfer requested')).toHaveLength(1);
  });

  it('keeps an explicit Pre-order free of the transfer label', async () => {
    await setBalance(storeA, stockItemId, 'AVAILABLE', 1);
    const user = await scopedUser([storeA], [storeB], ['orders.create', 'orders.view', 'orders.labels.manage']);
    const { id } = await createOrder(user, { ...baseOrder(storeA, stockItemId, 5), initialStatus: 'PRE_ORDER' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true } })).status).toBe('PRE_ORDER');
    expect((await labelsOf(id)).some((label) => label.text === 'Store transfer requested')).toBe(false);
  });
});

describe('Store transfer requested label', () => {
  async function transferOrder() {
    await setBalance(storeA, stockItemId, 'AVAILABLE', 1);
    const user = await scopedUser([storeA], [storeB], ['orders.create', 'orders.view', 'orders.labels.manage']);
    const { id } = await createOrder(user, baseOrder(storeA, stockItemId, 5));
    return { user, orderId: id };
  }

  it('removes only that label, idempotently, without touching status or stock', async () => {
    const { user, orderId } = await transferOrder();
    await addManualOrderLabel(user, { orderId, text: 'Call before dispatch', type: 'attention' });
    await prisma.$transaction(async (tx) => {
      await upsertSystemOrderLabel(tx, { orderId, text: 'Courier delayed', type: 'attention' });
    });

    const before = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    const beforeBalance = await prisma.inventoryBalance.findUnique({
      where: { stockItemId_bucket_storeId: { stockItemId, bucket: 'AVAILABLE', storeId: storeA } },
      select: { quantity: true },
    });

    expect(await removeStoreTransferRequestedLabel(user, { orderId })).toEqual({ removed: true });
    // Idempotent: a second attempt reports nothing to remove.
    expect(await removeStoreTransferRequestedLabel(user, { orderId })).toEqual({ removed: false });

    const after = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
    expect(after.status).toBe(before.status);
    expect(await prisma.inventoryBalance.findUnique({
      where: { stockItemId_bucket_storeId: { stockItemId, bucket: 'AVAILABLE', storeId: storeA } },
      select: { quantity: true },
    })).toEqual(beforeBalance);

    const remaining = await labelsOf(orderId);
    expect(remaining.some((label) => label.text === 'Store transfer requested')).toBe(false);
    expect(remaining.some((label) => label.text === 'Call before dispatch')).toBe(true);
    expect(remaining.some((label) => label.text === 'Courier delayed')).toBe(true);
  });

  it('keeps every other system label protected from the generic removal', async () => {
    const { user, orderId } = await transferOrder();
    await prisma.$transaction(async (tx) => {
      await upsertSystemOrderLabel(tx, { orderId, text: 'Courier delayed', type: 'attention' });
    });
    const other = (await labelsOf(orderId)).find((label) => label.text === 'Courier delayed')!;
    const target = (await prisma.orderLabel.findFirstOrThrow({
      where: { orderId, text: 'Store transfer requested' },
      select: { id: true },
    }));

    await expect(
      removeManualOrderLabel(user, { orderId, labelId: (await prisma.orderLabel.findFirstOrThrow({ where: { orderId, text: 'Courier delayed' }, select: { id: true } })).id }),
    ).rejects.toMatchObject({ name: 'ForbiddenError' });
    expect((await labelsOf(orderId)).some((label) => label.text === 'Courier delayed')).toBe(true);

    // The narrow command refuses to be aimed at a different label: it only ever
    // looks for its own identity, so nothing else disappears.
    await removeStoreTransferRequestedLabel(user, { orderId });
    expect((await labelsOf(orderId)).some((label) => label.text === 'Courier delayed')).toBe(true);
    expect(target.id).toBeTruthy();
    expect(other.source).toBe('SYSTEM');
  });

  it('refuses removal without the label permission', async () => {
    const { orderId } = await transferOrder();
    const bystander = await scopedUser([storeA], [storeA], ['orders.view']);
    await expect(removeStoreTransferRequestedLabel(bystander, { orderId })).rejects.toMatchObject({ name: 'ForbiddenError' });
    expect((await labelsOf(orderId)).some((label) => label.text === 'Store transfer requested')).toBe(true);
  });
});

describe('variant attribute axes follow the variants actually generated', () => {
  // The stock filters must offer exactly the dimensions and values a
  // product's generated variants (`ProductVariantAttribute`) use — not the
  // product's configured attributes (which product creation seeds with EVERY
  // active catalogue value) and not the global catalogue.
  async function setupAttributes() {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Black', 'Navy', 'Red']);
    const size = await createAttribute(prisma, 'Size', ['S', 'M', 'L']);
    const valueId = (attribute: Awaited<ReturnType<typeof createAttribute>>, value: string) =>
      attribute.values.find((entry) => entry.value === value)!.id;
    return { category, colour, size, valueId };
  }

  const variantInput = (attributeValueIds: Record<string, string>) => ({
    sku: unique('AXV').toUpperCase(),
    label: null,
    attributeValueIds,
    sellingPrice: '1000.00',
    cost: '600.00',
    isActive: true,
  });

  /** Colour{Black,Navy} x Size{S,M} matrix; Red and L stay unused but configured. */
  async function createMatrixProduct(
    fx: Awaited<ReturnType<typeof setupAttributes>>,
  ): Promise<string> {
    const { id } = await createProduct(admin, {
      title: unique('Matrix tee'),
      baseSku: unique('AXM').toUpperCase(),
      productType: 'VARIANT',
      categoryId: fx.category.id,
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
      attributeIds: [fx.colour.id, fx.size.id],
      variants: [
        variantInput({ [fx.colour.id]: fx.valueId(fx.colour, 'Black'), [fx.size.id]: fx.valueId(fx.size, 'S') }),
        variantInput({ [fx.colour.id]: fx.valueId(fx.colour, 'Black'), [fx.size.id]: fx.valueId(fx.size, 'M') }),
        variantInput({ [fx.colour.id]: fx.valueId(fx.colour, 'Navy'), [fx.size.id]: fx.valueId(fx.size, 'M') }),
      ],
    });
    return id;
  }

  function axisValues(axes: StockAxis[], attributeId: string): string[] | undefined {
    return axes.find((axis) => axis.attributeId === attributeId)?.values.map((value) => value.value);
  }

  it('shows only the axes/values the variants use — per product, never configured-but-unused, inactive or another product\'s', async () => {
    const fx = await setupAttributes();
    const matrixId = await createMatrixProduct(fx);

    // Size-only product sharing the SAME global Size attribute, using a
    // different subset ({S, L}) than the matrix product ({S, M}).
    const { id: sizeOnlyId } = await createProduct(admin, {
      title: unique('Size only scarf'),
      baseSku: unique('AXS').toUpperCase(),
      productType: 'VARIANT',
      categoryId: fx.category.id,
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
      attributeIds: [fx.size.id],
      variants: [
        variantInput({ [fx.size.id]: fx.valueId(fx.size, 'S') }),
        variantInput({ [fx.size.id]: fx.valueId(fx.size, 'L') }),
      ],
    });

    // Colour product with Size CONFIGURED afterwards (all values attached)
    // but no variant carrying a Size — the axis must not appear.
    const { id: configuredOnlyId } = await createProduct(admin, {
      title: unique('Colour with spare size'),
      baseSku: unique('AXC').toUpperCase(),
      productType: 'VARIANT',
      categoryId: fx.category.id,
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
      attributeIds: [fx.colour.id],
      variants: [
        variantInput({ [fx.colour.id]: fx.valueId(fx.colour, 'Black') }),
        variantInput({ [fx.colour.id]: fx.valueId(fx.colour, 'Navy') }),
      ],
    });
    await prisma.productAttribute.create({
      data: {
        productId: configuredOnlyId,
        attributeId: fx.size.id,
        values: { create: fx.size.values.map((value) => ({ attributeValueId: value.id })) },
      },
    });

    // REGULAR product: no axes at all, however the catalogue is configured.
    const { id: regularId } = await createProduct(admin, {
      title: unique('Plain regular'),
      baseSku: unique('AXR').toUpperCase(),
      productType: 'REGULAR',
      categoryId: fx.category.id,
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
    });

    // An inactive catalogue value no variant uses must never surface either.
    await prisma.attributeValue.update({ where: { id: fx.valueId(fx.colour, 'Red') }, data: { isActive: false } });

    for (const productId of [matrixId, sizeOnlyId, configuredOnlyId, regularId]) {
      for (const item of await itemIdsOf(productId)) await setBalance(storeA, item, 'AVAILABLE', 1);
    }

    const user = await scopedUser([storeA], []);
    const page = await getStockVisibilityPage(user, { page: 1 });
    const rowOf = (productId: string) => page.rows.find((entry) => entry.productId === productId)!;

    const matrix = rowOf(matrixId);
    expect(axisValues(matrix.axes, fx.colour.id)).toEqual(['Black', 'Navy']);
    expect(axisValues(matrix.axes, fx.size.id)).toEqual(['S', 'M']);
    expect(matrix.axes).toHaveLength(2);

    const sizeOnly = rowOf(sizeOnlyId);
    // Only the Size axis (Colour exists globally but is not used here), and
    // its own subset: M belongs to the other product's variants, not this one's.
    expect(sizeOnly.axes).toHaveLength(1);
    expect(axisValues(sizeOnly.axes, fx.size.id)).toEqual(['S', 'L']);

    const configuredOnly = rowOf(configuredOnlyId);
    expect(configuredOnly.axes).toHaveLength(1);
    expect(axisValues(configuredOnly.axes, fx.colour.id)).toEqual(['Black', 'Navy']);
    expect(axisValues(configuredOnly.axes, fx.size.id)).toBeUndefined();

    expect(rowOf(regularId).axes).toEqual([]);

    // The Product Detail read model derives the same axes from the same rows.
    const detail = await getProductStockVisibility(user, matrixId);
    expect(axisValues(detail!.axes, fx.colour.id)).toEqual(['Black', 'Navy']);
    expect(axisValues(detail!.axes, fx.size.id)).toEqual(['S', 'M']);
    const regularDetail = await getProductStockVisibility(user, regularId);
    expect(regularDetail!.axes).toEqual([]);
  });

  it('keeps OR-within/AND-across filtering, figures and pagination intact — and the axes full while filtered', async () => {
    const fx = await setupAttributes();
    const matrixId = await createMatrixProduct(fx);
    const black = fx.valueId(fx.colour, 'Black');
    const navy = fx.valueId(fx.colour, 'Navy');
    const medium = fx.valueId(fx.size, 'M');
    const large = fx.valueId(fx.size, 'L');

    const variants = await prisma.productVariant.findMany({
      where: { productId: matrixId },
      select: { stockItem: { select: { id: true } }, attributes: { select: { attributeValueId: true } } },
    });
    const balanceByColour: Record<string, number> = { [black]: 0, [navy]: 0 };
    for (const variant of variants) {
      const ids = variant.attributes.map((attribute) => attribute.attributeValueId);
      const balance = ids.includes(navy) ? 5 : ids.includes(medium) ? 4 : 3;
      await setBalance(storeA, variant.stockItem!.id, 'AVAILABLE', balance);
      const colourKey = ids.includes(navy) ? navy : black;
      balanceByColour[colourKey] = (balanceByColour[colourKey] ?? 0) + balance;
    }

    const user = await scopedUser([storeA], []);
    const rowOf = async (filters: { attributeId: string; valueIds: string[] }[], extra: { page?: number; pageSize?: number } = {}) => {
      const result = await getStockVisibilityPage(user, { page: 1, ...extra, variantAttributeFilters: filters });
      return { result, row: result.rows.find((entry) => entry.productId === matrixId) };
    };

    // Unfiltered: all three variants, figures summed across them.
    const unfiltered = await getStockVisibilityPage(user, { page: 1 });
    const all = unfiltered.rows.find((entry) => entry.productId === matrixId)!;
    expect(all.variants).toHaveLength(3);
    expect(all.figures.available.order).toBe(12);

    // One axis narrows the variants shown AND the figures to those variants.
    const { row: navyOnly } = await rowOf([{ attributeId: fx.colour.id, valueIds: [navy] }]);
    expect(navyOnly!.variants).toHaveLength(1);
    expect(navyOnly!.variants[0]!.attributeValueIds).toContain(navy);
    expect(navyOnly!.figures.available.order).toBe(balanceByColour[navy]);
    // ...while the filter chips still describe the product's full variant set.
    expect(axisValues(navyOnly!.axes, fx.colour.id)).toEqual(['Black', 'Navy']);
    expect(axisValues(navyOnly!.axes, fx.size.id)).toEqual(['S', 'M']);

    // OR within one attribute keeps every listed value's variants.
    const { row: eitherColour } = await rowOf([{ attributeId: fx.colour.id, valueIds: [black, navy] }]);
    expect(eitherColour!.variants).toHaveLength(3);

    // AND across attributes intersects.
    const { row: blackMedium } = await rowOf([
      { attributeId: fx.colour.id, valueIds: [black] },
      { attributeId: fx.size.id, valueIds: [medium] },
    ]);
    expect(blackMedium!.variants).toHaveLength(1);
    expect(blackMedium!.figures.available.order).toBe(4);

    // A value no variant uses matches no variant of this product.
    const { row: largeOnly } = await rowOf([{ attributeId: fx.size.id, valueIds: [large] }]);
    expect(largeOnly).toBeUndefined();

    // Pagination still counts matching products before slicing.
    const firstPage = await rowOf([{ attributeId: fx.colour.id, valueIds: [navy] }], { pageSize: 1 });
    expect(firstPage.result.total).toBe(1);
    expect(firstPage.result.rows).toHaveLength(1);
    const secondPage = await rowOf([{ attributeId: fx.colour.id, valueIds: [navy] }], { page: 2, pageSize: 1 });
    expect(secondPage.result.total).toBe(1);
    expect(secondPage.result.rows).toHaveLength(0);
  });
});
