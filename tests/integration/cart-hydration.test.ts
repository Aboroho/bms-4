import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { hydrateOrderCartItems } from '@/features/orders/application/queries/picker';
import { pickerStockScopes } from '@/features/orders/application/queries/picker';
import { createOrder } from '@/features/orders/server';
import { createRole } from '@/features/admin/application/commands';
import { loadUser, type SessionUser } from '@/lib/auth/session';
import { ALL_PERMISSION_KEYS, permissionScope, type PermissionKey } from '@/lib/permissions';

/*
 * Staff-cart hydration against the real database.
 *
 * The cart itself is frontend-only — nothing here persists a cart. What the
 * server owns is exercised: the batched, read-only hydration of cart stock
 * items (current prices, availability, explicit unavailable flags), the
 * store-scope rules behind it, and the fact that stock validation at order
 * creation stays server-authoritative no matter what a cart import did.
 */

let prisma: PrismaClient;
let admin: SessionUser & { __roleId: string };
let storeA: string;
let storeB: string;

async function makeProduct(title: string): Promise<string> {
  const category = await createCategory(prisma);
  const attribute = await createAttribute(prisma, 'Colour', ['Black', 'Navy']);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('CART').toUpperCase(),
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
    attributeIds: [attribute.id],
    variants: [
      {
        sku: unique('CVR').toUpperCase(),
        label: 'Black',
        attributeValueIds: { [attribute.id]: attribute.values[0]!.id },
        sellingPrice: '1000.00',
        cost: '600.00',
        isActive: true,
      },
      {
        sku: unique('CVR').toUpperCase(),
        label: 'Navy',
        attributeValueIds: { [attribute.id]: attribute.values[1]!.id },
        sellingPrice: '1200.00',
        cost: '700.00',
        isActive: true,
      },
    ],
  });
  return id;
}

async function itemIdsOf(productId: string): Promise<string[]> {
  const rows = await prisma.stockItem.findMany({ where: { productId }, select: { id: true }, orderBy: { sku: 'asc' } });
  return rows.map((row) => row.id);
}

async function setBalance(storeId: string, itemId: string, quantity: number): Promise<void> {
  await prisma.inventoryBalance.upsert({
    where: { stockItemId_bucket_storeId: { stockItemId: itemId, bucket: 'AVAILABLE', storeId } },
    update: { quantity },
    create: { stockItemId: itemId, storeId, bucket: 'AVAILABLE', quantity },
  });
}

function isGlobalKey(key: string): boolean {
  return ALL_PERMISSION_KEYS.includes(key as PermissionKey) && permissionScope(key as PermissionKey) === 'GLOBAL';
}

/** A user whose per-store roles grant order creation in `orderStores` (and stock visibility there). */
async function scopedUser(orderStores: string[]): Promise<SessionUser> {
  const orderKeys = ['orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.view', 'inventory.stock.view'];
  const globalKeys = ['products.lookup', 'customers.lookup'];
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
    data: { name: unique('CartGlobal'), scope: 'GLOBAL', rolePermissions: { create: await permissionRows(globalKeys) } },
  });
  const orderRole = await prisma.role.create({
    data: { name: unique('CartOrder'), scope: 'STORE', rolePermissions: { create: await permissionRows(orderKeys) } },
  });
  const user = await prisma.user.create({
    data: {
      name: 'Cart Staff',
      email: `${unique('cart')}@example.test`,
      username: unique('cart'),
      globalRoleId: globalRole.id,
      storeRoleAssignments: { create: orderStores.map((storeId) => ({ storeId, roleId: orderRole.id })) },
    },
    select: { id: true },
  });
  const loaded = await loadUser(user.id);
  if (!loaded) throw new Error('test user missing');
  return { ...loaded, activeStoreId: loaded.storeRoles[0]?.storeId ?? null };
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = (await createUserContext(prisma, { isSuperAdmin: true })) as SessionUser & { __roleId: string };
  storeA = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
});

describe('hydrateOrderCartItems', () => {
  it('returns current, server-authoritative line data for active items in one batched call', async () => {
    const productId = await makeProduct(unique('Cart shoe'));
    const [blackId, navyId] = await itemIdsOf(productId);

    const items = await hydrateOrderCartItems([blackId!, navyId!]);
    expect(items).toHaveLength(2);
    const black = items.find((item) => item.stockItemId === blackId)!;
    expect(black.status).toBe('OK');
    expect(black.sku).toBeTruthy();
    expect(black.productTitle).toContain('Cart shoe');
    // Current catalogue prices — a stored cart snapshot is never consulted.
    expect(Number(black.unitPrice)).toBe(1000);
    expect(Number(black.listPrice)).toBe(1000);
    expect(black.variantId).toBeTruthy();
    const navy = items.find((item) => item.stockItemId === navyId)!;
    expect(Number(navy.unitPrice)).toBe(1200);
  });

  it('flags inactive and invalid items explicitly instead of dropping them silently', async () => {
    const productId = await makeProduct(unique('Cart flag shoe'));
    const [blackId, navyId] = await itemIdsOf(productId);
    // Deactivate one stock item; the other stays sellable.
    await prisma.stockItem.update({ where: { id: navyId! }, data: { isActive: false } });
    const ghostId = 'nonexistent-stock-item';

    const items = await hydrateOrderCartItems([blackId!, navyId!, ghostId]);
    expect(items.find((item) => item.stockItemId === blackId)!.status).toBe('OK');
    expect(items.find((item) => item.stockItemId === navyId)!.status).toBe('INACTIVE');
    expect(items.find((item) => item.stockItemId === ghostId)!.status).toBe('INVALID');
    expect(await hydrateOrderCartItems([])).toEqual([]);
  });

  it('treats an archived product as inactive for every one of its stock items', async () => {
    const productId = await makeProduct(unique('Cart archived shoe'));
    const [blackId] = await itemIdsOf(productId);
    await prisma.product.update({ where: { id: productId }, data: { archivedAt: new Date(), status: 'ARCHIVED' } });
    const items = await hydrateOrderCartItems([blackId!]);
    expect(items[0]!.status).toBe('INACTIVE');
  });
});

describe('store permissions and stock validation around cart import', () => {
  it('reports availability only through the caller’s own store scopes', async () => {
    const productId = await makeProduct(unique('Cart scope shoe'));
    const [blackId] = await itemIdsOf(productId);
    await setBalance(storeA, blackId!, 6);
    await setBalance(storeB, blackId!, 2);
    const staff = await scopedUser([storeA]);

    // Their order store gives the store figure; the visible scope follows the
    // same single assignment — storeB stock is not visible to them.
    const scopes = await pickerStockScopes(staff, [blackId!], storeA);
    expect(scopes[blackId!]).toEqual({ store: 6, visible: 6 });

    // A store they may not create orders from is refused outright.
    await expect(pickerStockScopes(staff, [blackId!], storeB)).rejects.toThrow(/not assigned to that store/i);
  });

  it('keeps order creation stock validation authoritative — an in-store oversell is rejected on the server', async () => {
    const productId = await makeProduct(unique('Cart stock shoe'));
    const [blackId] = await itemIdsOf(productId);
    await setBalance(storeA, blackId!, 1);
    const staff = await scopedUser([storeA]);

    await expect(
      createOrder(staff, {
        storeId: storeA,
        channel: 'IN_STORE',
        orderDate: '',
        customerId: null,
        customerName: unique('Counter buyer'),
        customerPhone: '01712345678',
        customerAltPhone: null,
        saveCustomer: false,
        internalNote: null,
        deliveryAddress: '',
        deliveryDistrict: '',
        deliveryUpazila: null,
        deliveryNote: null,
        lines: [{ stockItemId: blackId!, quantity: 5, unitPrice: '1000.00', discountType: null, discountValue: null }],
        deliveryCharge: null,
        orderDiscountType: null,
        orderDiscountValue: null,
        amountPaid: '5000.00',
        idempotencyKey: unique('cart-instore'),
      }),
    ).rejects.toThrow(/insufficient|not enough|available/i);

    // … and the available balance is untouched by the rejected attempt.
    const balance = await prisma.inventoryBalance.findFirst({
      where: { stockItemId: blackId!, storeId: storeA, bucket: 'AVAILABLE' },
      select: { quantity: true },
    });
    expect(balance?.quantity).toBe(1);
  });
});
