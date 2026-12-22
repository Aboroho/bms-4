import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InventoryBucket, type PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import { getStockVisibilityPage, getStockStoreBreakdown } from '@/features/stock/server';
import { pickerStockScopes } from '@/features/orders/application/queries/picker';
import {
  addManualOrderLabel,
  createOrder,
  removeManualOrderLabel,
  removeStoreTransferRequestedLabel,
  upsertSystemOrderLabel,
} from '@/features/orders/server';
import { updateUser } from '@/features/admin/application/commands';
import type { SessionUser } from '@/lib/auth/session';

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

/** Builds the session shape the loader would hand to a command for this user. */
async function sessionFor(userId: string): Promise<SessionUser> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      id: true, name: true, email: true, username: true, phone: true, image: true,
      mustChangePassword: true, themePreference: true,
      role: {
        select: {
          id: true,
          name: true,
          isAdministrator: true,
          rolePermissions: { select: { permission: { select: { key: true } } } },
        },
      },
      stores: { select: { storeId: true } },
      orderStores: { select: { storeId: true } },
      stockViewStores: { select: { storeId: true } },
    },
  });
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    username: user.username,
    phone: user.phone,
    image: user.image,
    roleId: user.role.id,
    roleName: user.role.name,
    isAdministrator: user.role.isAdministrator,
    permissions: new Set(user.role.rolePermissions.map((entry) => entry.permission.key)) as never,
    storeIds: user.stores.map((row) => row.storeId),
    orderStoreIds: user.orderStores.map((row) => row.storeId),
    stockViewStoreIds: user.stockViewStores.map((row) => row.storeId),
    primaryStoreId: user.stores[0]?.storeId ?? null,
    mustChangePassword: user.mustChangePassword,
    themePreference: user.themePreference,
  };
}

/** Creates a non-administrator with explicit, deliberately different assignments. */
async function scopedUser(orderStores: string[], stockViewStores: string[], permissions: string[] = []) {
  // A real session always carries the legacy assignment too — the label commands
  // and every legacy store check still use it.
  const legacy = [...new Set([...orderStores, ...stockViewStores])];
  const user = await createUserContext(prisma, { permissions, storeIds: legacy });
  await prisma.userOrderStore.deleteMany({ where: { userId: user.id } });
  await prisma.userStockViewStore.deleteMany({ where: { userId: user.id } });
  for (const storeId of orderStores) await prisma.userOrderStore.create({ data: { userId: user.id, storeId } });
  for (const storeId of stockViewStores) await prisma.userStockViewStore.create({ data: { userId: user.id, storeId } });
  return sessionFor(user.id);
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
  admin = await createUserContext(prisma, { isAdministrator: true });
  storeA = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeC = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  const productId = await makeProduct(unique('Stock item'));
  [stockItemId] = await itemIdsOf(productId);
  await setBalance(storeA, stockItemId, 'AVAILABLE', 10);
  await setBalance(storeB, stockItemId, 'AVAILABLE', 5);
  await setBalance(storeC, stockItemId, 'AVAILABLE', 3);
});

describe('store assignment scopes', () => {
  it('keeps the three assignments independent and never rewrites the legacy rows', async () => {
    const user = await createUserContext(prisma, { storeIds: [storeA] });
    await prisma.userStockViewStore.create({ data: { userId: user.id, storeId: storeB } });

    const before = await sessionFor(user.id);
    const scopes = await resolveStoreScopes(before);
    expect(scopes.orderStoreIds).toEqual([storeA]);
    expect(scopes.stockViewStoreIds).toEqual([storeA, storeB]);
    expect(scopes.visibleStoreIds).toEqual([storeA, storeB]);

    // Rewriting the order-creation assignment must leave both other tables alone.
    await prisma.userOrderStore.deleteMany({ where: { userId: user.id } });
    await prisma.userOrderStore.create({ data: { userId: user.id, storeId: storeC } });

    expect((await prisma.userStore.findMany({ where: { userId: user.id } })).map((row) => row.storeId)).toEqual([storeA]);
    expect((await prisma.userStockViewStore.findMany({ where: { userId: user.id } })).map((row) => row.storeId)).toEqual([storeA, storeB]);
    expect((await prisma.userOrderStore.findMany({ where: { userId: user.id } })).map((row) => row.storeId)).toEqual([storeC]);
  });

  it('rewrites only the assignment whose key the update actually carries', async () => {
    const created = await createUserContext(prisma, { storeIds: [storeA] });
    const role = await prisma.role.findUniqueOrThrow({ where: { id: created.__roleId } });

    await updateUser(admin, {
      userId: created.id,
      name: created.name,
      phone: null,
      roleId: role.id,
      storeIds: [storeA],
      orderStoreIds: [storeB],
      isActive: true,
    });
    expect((await prisma.userOrderStore.findMany({ where: { userId: created.id } })).map((row) => row.storeId)).toEqual([storeB]);
    expect((await prisma.userStockViewStore.findMany({ where: { userId: created.id } })).map((row) => row.storeId)).toEqual([storeA]);
    expect((await prisma.userStore.findMany({ where: { userId: created.id } })).map((row) => row.storeId)).toEqual([storeA]);

    await updateUser(admin, {
      userId: created.id,
      name: created.name,
      phone: null,
      roleId: role.id,
      storeIds: [storeA],
      stockViewStoreIds: [storeC],
      isActive: true,
    });
    expect((await prisma.userOrderStore.findMany({ where: { userId: created.id } })).map((row) => row.storeId)).toEqual([storeB]);
    expect((await prisma.userStockViewStore.findMany({ where: { userId: created.id } })).map((row) => row.storeId)).toEqual([storeC]);
    expect((await prisma.userStore.findMany({ where: { userId: created.id } })).map((row) => row.storeId)).toEqual([storeA]);
  });

  it('backfills both assignments from UserStore when the migration is re-applied', async () => {
    const role = await prisma.role.create({ data: { name: unique('Role'), isAdministrator: false } });
    const legacy = await prisma.user.create({
      data: { name: 'Legacy User', email: `${unique('legacy')}@example.test`, username: unique('legacy'), roleId: role.id },
    });
    await prisma.userStore.create({ data: { userId: legacy.id, storeId: storeA } });

    const sql = readFileSync(join(process.cwd(), 'prisma/migrations/20261221130000_user_order_and_stock_view_store_assignments/migration.sql'), 'utf8')
      .split('\n')
      .map((line) => (line.trimStart().startsWith('--') ? '' : line))
      .join('\n');
    for (const statement of sql.split(';')) {
      const trimmed = statement.trim();
      // Only the backfill statements are re-run: the CREATE TABLE statements
      // have already been applied to this database by the migration runner.
      if (/^INSERT\b/i.test(trimmed)) await prisma.$executeRawUnsafe(trimmed);
    }

    expect((await prisma.userOrderStore.findMany({ where: { userId: legacy.id } })).map((row) => row.storeId)).toEqual([storeA]);
    expect((await prisma.userStockViewStore.findMany({ where: { userId: legacy.id } })).map((row) => row.storeId)).toEqual([storeA]);
    // The legacy table itself is untouched by the backfill.
    expect((await prisma.userStore.findMany({ where: { userId: legacy.id } })).map((row) => row.storeId)).toEqual([storeA]);
  });

  it('gives an administrator every active store in both scopes without any rows', async () => {
    expect(await prisma.userOrderStore.count({ where: { userId: admin.id } })).toBe(0);
    const scopes = await resolveStoreScopes(admin);
    expect(scopes.orderStoreIds.sort()).toEqual([storeA, storeB, storeC].sort());
    expect(scopes.visibleStoreIds.sort()).toEqual([storeA, storeB, storeC].sort());
  });

  it('refuses order creation from a store outside the order-creation assignment', async () => {
    const user = await scopedUser([storeA], [storeA], ['orders.create', 'orders.view']);
    await expect(createOrder(user, baseOrder(storeB, stockItemId, 1))).rejects.toMatchObject({
      name: 'ForbiddenError',
    });
    // …and still allows the assigned store.
    const { id } = await createOrder(user, baseOrder(storeA, stockItemId, 1));
    expect(id).toBeTruthy();
  });

  it('refuses picker figures for a store outside the order-creation assignment', async () => {
    const user = await scopedUser([storeA], [storeA, storeB], ['orders.create', 'products.view']);
    await expect(pickerStockScopes(user, [stockItemId], storeC)).rejects.toMatchObject({ name: 'ForbiddenError' });
    await expect(pickerStockScopes(user, [stockItemId], storeB)).rejects.toMatchObject({ name: 'ForbiddenError' });
  });
});

describe('Stock page read model', () => {
  it('reads order scope from order stores only and visible scope from the union', async () => {
    const user = await scopedUser([storeA], [storeB]);
    const page = await getStockVisibilityPage(user, { page: 1 });
    const row = page.rows.find((entry) => entry.productId)!;
    expect(row.figures.available).toEqual({ order: 10, visible: 15 });
    expect(page.scopes.orderStoreIds).toEqual([storeA]);
    expect(page.scopes.stockViewStoreIds).toEqual([storeB]);
  });

  it('counts a store that is in both assignments exactly once', async () => {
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

  it('reads In Air business-wide and keeps incoming transit store-scoped', async () => {
    // In Air sits at a store the user cannot see at all: it must still count.
    await setBalance(storeC, stockItemId, 'IN_AIR', 7);
    await setBalance(storeA, stockItemId, 'INCOMING_TRANSIT', 2);

    const user = await scopedUser([storeA], [storeB]);
    const page = await getStockVisibilityPage(user, { page: 1 });
    const row = page.rows.find((entry) => entry.productId)!;
    expect(row.figures.inAir).toEqual({ order: 7, visible: 7 });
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

  it('limits the store breakdown to the authorized union and labels each store once', async () => {
    await setBalance(storeA, stockItemId, 'IN_AIR', 4);
    await setBalance(storeA, stockItemId, 'INCOMING_TRANSIT', 2);
    const user = await scopedUser([storeA], [storeB]);
    const breakdown = await getStockStoreBreakdown(user, { stockItemIds: [stockItemId] });

    expect(breakdown).not.toBeNull();
    expect(breakdown!.rows.map((row) => row.storeId).sort()).toEqual([storeA, storeB].sort());
    expect(breakdown!.rows.find((row) => row.storeId === storeA)!.scope).toBe('ORDER');
    expect(breakdown!.rows.find((row) => row.storeId === storeB)!.scope).toBe('STOCK_VIEW');
    // In Air is reported once for the whole business, outside the per-store rows.
    expect(breakdown!.inAirBusinessWide).toBe(4);
    expect(breakdown!.rows.every((row) => row.storeId !== storeC)).toBe(true);
  });

  it('returns no breakdown for a store outside the union', async () => {
    const user = await scopedUser([storeB], []);
    const breakdown = await getStockStoreBreakdown(user, { stockItemIds: [stockItemId] });
    expect(breakdown!.rows.map((row) => row.storeId)).toEqual([storeB]);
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
