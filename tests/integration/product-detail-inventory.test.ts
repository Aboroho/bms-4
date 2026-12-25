import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { InventoryBucket, type PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique, stockIn } from '../helpers/factories';
import { createProduct, archiveProduct, deactivateProduct } from '@/features/catalogue/server';
import { getProductStockVisibility, getStockVisibilityPage } from '@/features/stock/server';
import { getProductOverviewData } from '@/features/catalogue/application/queries/product-overview';
import { loadUser, type SessionUser } from '@/lib/auth/session';
import { ALL_PERMISSION_KEYS, permissionScope, type PermissionKey } from '@/lib/permissions';

/**
 * The Inventory tab's read model, and the promise it makes.
 *
 * §4 requires that the Stock page and the Product Detail Inventory tab show
 * **identical figures for the same stock item and the same permission scope**.
 * These tests assert exactly that by reading both surfaces and comparing them
 * figure by figure, and cover the edge cases the requirement names: store
 * permission isolation, inactive and archived stock staying visible, and the
 * deep-linked stock item.
 */

let prisma: PrismaClient;
let admin: SessionUser & { __roleId: string };
let storeA: string;
let storeB: string;
let categoryId: string;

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

async function makeVariantProduct(title: string, variantCount = 2): Promise<{ id: string; stockItemIds: string[] }> {
  const colour = await createAttribute(
    prisma,
    'Colour',
    Array.from({ length: variantCount }, (_, index) => `Shade ${index + 1}`),
  );
  const { id } = await createProduct(
    admin,
    input(title, unique('INV').toUpperCase(), {
      productType: 'VARIANT',
      attributeIds: [colour.id],
      variants: colour.values.map((value, index) => ({
        sku: unique('INV').toUpperCase(),
        label: value.value,
        attributeValueIds: { [colour.id]: value.id },
        sellingPrice: `${1000 + index * 100}.00`,
        cost: '400.00',
        isActive: true,
      })),
    }) as never,
  );
  const items = await prisma.stockItem.findMany({ where: { productId: id }, select: { id: true }, orderBy: { sku: 'asc' } });
  return { id, stockItemIds: items.map((item) => item.id) };
}

function isGlobalKey(key: string): boolean {
  return ALL_PERMISSION_KEYS.includes(key as PermissionKey) && permissionScope(key as PermissionKey) === 'GLOBAL';
}

/**
 * A user whose per-store roles derive the two Stock scopes separately:
 * `orderStores` hold order creation (and therefore stock visibility too, since
 * that dependency is enforced at every boundary), while `stockViewStores` hold
 * stock visibility alone. This is how `order (visible)` gets two different
 * numbers.
 */
async function scopedUser(orderStores: string[], stockViewStores: string[]): Promise<SessionUser> {
  /*
   * `orders.create` declares allOf(products.lookup, customers.lookup,
   * inventory.stock.view), and the two Global prerequisites are checked against
   * the user's Global Role at authorization time — so the Global Role here must
   * hold them or the order-creation scope resolves empty.
   */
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
    data: { name: unique('GlobalRole'), scope: 'GLOBAL', rolePermissions: { create: await permissionRows(['products.view', 'products.lookup', 'customers.lookup']) } },
  });
  const orderRole = await prisma.role.create({
    data: { name: unique('OrderRole'), scope: 'STORE', rolePermissions: { create: await permissionRows(['orders.create', 'orders.view', 'inventory.stock.view']) } },
  });
  const stockRole = await prisma.role.create({
    data: { name: unique('StockRole'), scope: 'STORE', rolePermissions: { create: await permissionRows(['inventory.stock.view']) } },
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
  const loaded = await loadUser(user.id);
  if (!loaded) throw new Error('test user missing');
  return { ...loaded, activeStoreId: loaded.storeRoles[0]?.storeId ?? null };
}

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  storeA = (await createStore(prisma, unique('InvStoreA'))).id;
  storeB = (await createStore(prisma, unique('InvStoreB'))).id;
  admin = (await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeA, storeB] })) as never;
  categoryId = (await createCategory(prisma, 'Inventory category')).id;
});

describe('Stock page and Product Detail report identical figures', () => {
  it('matches every bucket in both scopes for the same stock item', async () => {
    const product = await makeVariantProduct('Matching figures', 2);
    await stockIn(prisma, { storeId: storeA, stockItemId: product.stockItemIds[0]!, quantity: 5 });
    await stockIn(prisma, { storeId: storeB, stockItemId: product.stockItemIds[0]!, quantity: 3 });
    await stockIn(prisma, { storeId: storeA, stockItemId: product.stockItemIds[1]!, quantity: 2 });
    await prisma.inventoryBalance.create({
      data: { stockItemId: product.stockItemIds[0]!, storeId: storeA, bucket: InventoryBucket.BOOKED, quantity: 1 },
    });
    await prisma.inventoryBalance.create({
      data: { stockItemId: product.stockItemIds[1]!, storeId: storeB, bucket: InventoryBucket.IN_AIR, quantity: 4 },
    });

    // The Stock page…
    const stockPage = await getStockVisibilityPage(admin, { q: '', page: 1, pageSize: 50 });
    const stockRow = stockPage.rows.find((row) => row.productId === product.id)!;

    // …and the Product Detail Inventory tab's read model.
    const detail = (await getProductStockVisibility(admin, product.id))!;

    for (const detailItem of detail.items) {
      const stockItemRow = stockRow.variants.find((variant) => variant.stockItemId === detailItem.stockItemId)!;
      expect(detailItem.figures).toEqual(stockItemRow.figures);
      expect(detailItem.sku).toBe(stockItemRow.sku);
      expect(detailItem.price).toBe(stockItemRow.price);
      expect(detailItem.attributeValueIds).toEqual(stockItemRow.attributeValueIds);
    }
    // The product-level totals agree too.
    expect(detail.figures).toEqual(stockRow.figures);
  });

  it('agrees for a store-limited user, and never exposes the store they cannot see', async () => {
    const product = await makeVariantProduct('Scope limited', 1);
    await stockIn(prisma, { storeId: storeA, stockItemId: product.stockItemIds[0]!, quantity: 6 });
    await stockIn(prisma, { storeId: storeB, stockItemId: product.stockItemIds[0]!, quantity: 9 });

    // This user may only see stock in store A.
    const limited = (await createUserContext(prisma, {
      permissions: ['products.view', 'inventory.stock.view'],
      storeIds: [storeA],
    })) as never as SessionUser;

    const detail = (await getProductStockVisibility(limited, product.id))!;
    const item = detail.items[0]!;
    // Only store A's six units are counted — store B's nine are never read.
    expect(item.figures.available.visible).toBe(6);
    expect(detail.scopeLabels.stockView).toHaveLength(1);
    expect(detail.scopeLabels.stockView[0]).not.toBe('');
    const stores = await prisma.store.findMany({ where: { id: { in: [storeA, storeB] } }, select: { id: true, name: true } });
    const nameOfB = stores.find((store) => store.id === storeB)!.name;
    expect(detail.scopeLabels.stockView).not.toContain(nameOfB);

    // The Stock page reports exactly the same number for the same user.
    const stockPage = await getStockVisibilityPage(limited, { q: '', page: 1, pageSize: 50 });
    const stockRow = stockPage.rows.find((row) => row.productId === product.id)!;
    expect(stockRow.variants[0]!.figures).toEqual(item.figures);
  });

  it('reports an order scope that is a subset of the visible scope, as `order (visible)`', async () => {
    const product = await makeVariantProduct('Dual scope', 1);
    await stockIn(prisma, { storeId: storeA, stockItemId: product.stockItemIds[0]!, quantity: 4 });
    await stockIn(prisma, { storeId: storeB, stockItemId: product.stockItemIds[0]!, quantity: 7 });

    // Can create orders in A only, but can view stock in both A and B.
    const dualScope = await scopedUser([storeA], [storeA, storeB]);

    const detail = (await getProductStockVisibility(dualScope, product.id))!;
    const available = detail.items[0]!.figures.available;
    // Order scope is A alone; visible scope is A ∪ B.
    expect(available.order).toBe(4);
    expect(available.visible).toBe(11);
    expect(detail.scopeLabels.order).toHaveLength(1);
    expect(detail.scopeLabels.stockView).toHaveLength(2);
  });

  it('shows no stock at all to a user with no stock-visibility permission, without erroring', async () => {
    const product = await makeVariantProduct('No permission', 1);
    await stockIn(prisma, { storeId: storeA, stockItemId: product.stockItemIds[0]!, quantity: 5 });
    const noStock = (await createUserContext(prisma, { permissions: ['products.view'], storeIds: [] })) as never as SessionUser;

    const detail = (await getProductStockVisibility(noStock, product.id))!;
    expect(detail.hasStockScope).toBe(false);
    expect(detail.scopeLabels.stockView).toEqual([]);
    // Nothing unauthorized leaks through as a number.
    expect(detail.items[0]!.figures.available.visible).toBe(0);
    expect(detail.items[0]!.figures.available.order).toBe(0);
    // The stock item itself is still listed, so history is not hidden.
    expect(detail.items).toHaveLength(1);
  });
});

describe('historical stock stays visible', () => {
  it('keeps an inactive product and its deactivated stock items fully visible', async () => {
    const product = await makeVariantProduct('Deactivated product', 2);
    await stockIn(prisma, { storeId: storeA, stockItemId: product.stockItemIds[0]!, quantity: 8 });
    await deactivateProduct(admin, product.id);

    // The Stock page deliberately hides inactive products…
    const stockPage = await getStockVisibilityPage(admin, { q: '', page: 1, pageSize: 50 });
    expect(stockPage.rows.some((row) => row.productId === product.id)).toBe(false);

    // …but the product's own Inventory tab must NOT hide the stock that exists.
    const detail = (await getProductStockVisibility(admin, product.id))!;
    expect(detail.status).toBe('INACTIVE');
    expect(detail.items).toHaveLength(2);
    expect(detail.items.every((item) => item.isActive === false)).toBe(true);
    expect(detail.items[0]!.figures.available.visible).toBe(8);
  });

  it('keeps an archived product and its stock visible, marked rather than hidden', async () => {
    const product = await makeVariantProduct('Archived product', 1);
    await stockIn(prisma, { storeId: storeA, stockItemId: product.stockItemIds[0]!, quantity: 3 });
    await archiveProduct(admin, product.id, 'Archived for the historical visibility test');

    const detail = (await getProductStockVisibility(admin, product.id))!;
    expect(detail.status).toBe('ARCHIVED');
    expect(detail.productIsArchived).toBe(true);
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]!.figures.available.visible).toBe(3);
  });

  it('keeps a single inactive stock item visible alongside an active one', async () => {
    const product = await makeVariantProduct('Mixed active state', 2);
    await stockIn(prisma, { storeId: storeA, stockItemId: product.stockItemIds[0]!, quantity: 2 });
    await prisma.stockItem.update({ where: { id: product.stockItemIds[1]! }, data: { isActive: false } });
    await prisma.productVariant.updateMany({ where: { stockItem: { id: product.stockItemIds[1]! } }, data: { isActive: false } });

    const detail = (await getProductStockVisibility(admin, product.id))!;
    expect(detail.items).toHaveLength(2);
    const inactive = detail.items.find((item) => item.stockItemId === product.stockItemIds[1])!;
    expect(inactive.isActive).toBe(false);
    expect(detail.items.find((item) => item.stockItemId === product.stockItemIds[0])!.isActive).toBe(true);
  });
});

describe('product shape and deep link', () => {
  it('lists every stock item of a variant product, with the variantId for each', async () => {
    const product = await makeVariantProduct('Variant listing', 3);
    const detail = (await getProductStockVisibility(admin, product.id))!;
    expect(detail.items).toHaveLength(3);
    expect(detail.items.every((item) => item.variantId !== null)).toBe(true);
    expect(detail.axes).toHaveLength(1);
    expect(detail.axes[0]!.name).toMatch(/Colour/);
    expect(detail.axes[0]!.values).toHaveLength(3);
  });

  it('lists the single default stock item of a regular product with a null variantId', async () => {
    const { id } = await createProduct(admin, input('Regular listing', unique('REG').toUpperCase()) as never);
    const detail = (await getProductStockVisibility(admin, id))!;
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0]!.variantId).toBeNull();
    expect(detail.axes).toEqual([]);
  });

  it('returns null for a product that does not exist', async () => {
    expect(await getProductStockVisibility(admin, 'no-such-product-id')).toBeNull();
  });

  it('exposes the deep-linked stock item so ?variant= can highlight it', async () => {
    const product = await makeVariantProduct('Deep link', 2);
    const detail = (await getProductStockVisibility(admin, product.id))!;
    const target = product.stockItemIds[1]!;
    expect(detail.items.some((item) => item.stockItemId === target)).toBe(true);
  });
});

describe('Overview availability uses the same figures', () => {
  it('reports the same available number on the Overview as on the Inventory tab', async () => {
    const product = await makeVariantProduct('Overview availability', 2);
    await stockIn(prisma, { storeId: storeA, stockItemId: product.stockItemIds[0]!, quantity: 5 });
    await stockIn(prisma, { storeId: storeB, stockItemId: product.stockItemIds[0]!, quantity: 2 });

    const overview = (await getProductOverviewData(admin, product.id))!;
    const detail = (await getProductStockVisibility(admin, product.id))!;

    for (const variant of overview.variants) {
      const item = detail.items.find((candidate) => candidate.stockItemId === variant.stockItemId)!;
      expect(variant.available).toBe(item.figures.available.visible);
    }
  });

  it('offers only real active variants, never a generated combination', async () => {
    // Three colours × two sizes could suggest six variants; only two exist.
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue', 'Green']);
    const size = await createAttribute(prisma, 'Size', ['M', 'L']);
    const { id } = await createProduct(
      admin,
      input('Real variants only', unique('RVO').toUpperCase(), {
        productType: 'VARIANT',
        attributeIds: [colour.id, size.id],
        variants: [
          { sku: unique('RV1').toUpperCase(), label: 'Red/M', attributeValueIds: { [colour.id]: colour.values[0]!.id, [size.id]: size.values[0]!.id }, sellingPrice: '1000.00', cost: '400.00', isActive: true },
          { sku: unique('RV2').toUpperCase(), label: 'Blue/L', attributeValueIds: { [colour.id]: colour.values[1]!.id, [size.id]: size.values[1]!.id }, sellingPrice: '1200.00', cost: '400.00', isActive: true },
        ],
      }) as never,
    );

    const overview = (await getProductOverviewData(admin, id))!;
    expect(overview.variants).toHaveLength(2);
    // "Green" is used by no variant, so it is not offered as a choice at all.
    const colourAxis = overview.axes.find((axis) => axis.attributeId === colour.id)!;
    expect(colourAxis.values.map((value) => value.value).sort()).toEqual(['Blue', 'Red']);
  });

  it('resolves the effective price and discount through the existing pricing rules', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red']);
    const { id } = await createProduct(
      admin,
      input('Discounted', unique('DSC').toUpperCase(), {
        productType: 'VARIANT',
        sellingPrice: '2000.00',
        discountPrice: '1500.00',
        attributeIds: [colour.id],
        variants: [
          { sku: unique('DS1').toUpperCase(), label: 'Red', attributeValueIds: { [colour.id]: colour.values[0]!.id }, sellingPrice: null, cost: '400.00', isActive: true },
        ],
      }) as never,
    );
    const overview = (await getProductOverviewData(admin, id))!;
    const variant = overview.variants[0]!;
    // The variant inherits the product price and its discount.
    expect(variant.effectivePrice).toBe('1500.00');
    expect(variant.listPrice).toBe('2000.00');
    expect(variant.discountPercent).toBe(25);
  });
});
