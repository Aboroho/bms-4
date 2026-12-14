import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import type { SessionUser } from '@/lib/auth/session';

/** Factories for integration tests. Every row uses unique suffixes. */
let counter = 0;
export function unique(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}`;
}

/**
 * Wipes transactional data while keeping the seeded permissions, roles,
 * administrator, default store and system actor intact (tests rely on the seed
 * being present, exactly like a freshly deployed install).
 */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe('UPDATE `User` SET primaryStoreId = NULL WHERE isSystem = 0');
  await prisma.$executeRawUnsafe('UPDATE `Category` SET parentId = NULL');
  const tables = [
    'CourierStatusEvent',
    'CourierBooking',
    'Notification',
    'OrderExchange',
    'OrderLine',
    'OrderStatusHistory',
    'Order',
    'PurchaseReceiptLine',
    'PurchaseReceipt',
    'PurchaseLine',
    'Purchase',
    'Vendor',
    'TransferLine',
    'Transfer',
    'AdjustmentLine',
    'Adjustment',
    'InventoryMovement',
    'StoreBalance',
    'BusinessBalance',
    'ProductImage',
    'ProductVariantAttribute',
    'ProductAttributeValue',
    'ProductAttribute',
    'ProductVariant',
    'Product',
    'AttributeValue',
    'Attribute',
    'Category',
    'Brand',
    'CustomerAddress',
    'Customer',
    'CourierAccount',
    'IdempotencyKey',
    'ActivityLog',
    'Employee',
    'UserStore',
    'Account',
    'Session',
    'Verification',
    'Store',
    'BarcodeSequence',
    'DocumentSequence',
  ];
  // DELETE (not TRUNCATE) so the reset is one transaction; the seed-owned rows
  // (User, Role, Permission, AppSetting) are deliberately preserved.
  await prisma.$transaction(tables.map((table) => prisma.$executeRawUnsafe(`DELETE FROM \`${table}\``)));
}

export async function createStore(prisma: PrismaClient, name = unique('Store')) {
  return prisma.store.create({ data: { name, code: unique('ST').toUpperCase().slice(0, 25) } });
}

export async function createUserContext(
  prisma: PrismaClient,
  options: { permissions?: string[]; isAdministrator?: boolean; storeIds?: string[] } = {},
): Promise<SessionUser & { __roleId: string }> {
  const permissions = await Promise.all(
    (options.permissions ?? []).map((key) =>
      prisma.permission.upsert({ where: { key }, update: {}, create: { key, label: key, group: 'Test' } }),
    ),
  );
  const role = await prisma.role.create({
    data: {
      name: unique('Role'),
      isAdministrator: options.isAdministrator ?? false,
      rolePermissions: { create: permissions.map((permission) => ({ permissionId: permission.id })) },
    },
  });
  const user = await prisma.user.create({
    data: { name: 'Test User', email: `${unique('user')}@example.test`, username: unique('user'), roleId: role.id },
  });
  for (const storeId of options.storeIds ?? []) {
    await prisma.userStore.create({ data: { userId: user.id, storeId } });
  }
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    username: user.username,
    phone: null,
    image: null,
    roleId: role.id,
    roleName: role.name,
    isAdministrator: options.isAdministrator ?? false,
    permissions: new Set((options.permissions ?? []) as never),
    storeIds: options.storeIds ?? [],
    primaryStoreId: options.storeIds?.[0] ?? null,
    mustChangePassword: false,
    themePreference: null,
    __roleId: role.id,
  };
}

export async function createCategory(prisma: PrismaClient, name = unique('Category')) {
  return prisma.category.create({ data: { name, slug: unique('cat') } });
}

export async function createVariant(
  prisma: PrismaClient,
  options: {
    purchaseCost?: string;
    sellingPrice?: string;
    title?: string;
    label?: string;
  } = {},
) {
  const category = options.title ? null : await createCategory(prisma);
  const product = await prisma.product.create({
    data: {
      title: options.title ?? unique('Product'),
      slug: unique('product'),
      baseSku: unique('BASE'),
      productType: 'REGULAR',
      categoryId: category?.id ?? (await createCategory(prisma)).id,
      sellingPrice: options.sellingPrice ?? '1000.00',
    },
  });
  const variant = await prisma.productVariant.create({
    data: {
      productId: product.id,
      sku: unique('SKU'),
      label: options.label ?? 'Default',
      purchaseCost: options.purchaseCost ? new Prisma.Decimal(options.purchaseCost) : null,
      sellingPrice: options.sellingPrice ?? '1000.00',
    },
  });
  return { product, variant };
}

export async function createVendor(prisma: PrismaClient, name = unique('Vendor')) {
  return prisma.vendor.create({ data: { code: unique('VEN').toUpperCase().slice(0, 20), name } });
}

/** Puts stock on hand by posting a NULL -> ON_HAND adjustment-style movement. */
export async function stockIn(
  prisma: PrismaClient,
  input: { variantId: string; storeId: string; quantity: number },
) {
  const { postMovements } = await import('@/features/inventory/movement-service');
  return prisma.$transaction((tx) =>
    postMovements(
      tx,
      [
        {
          variantId: input.variantId,
          from: { bucket: 'NULL', storeId: null },
          to: { bucket: 'ON_HAND', storeId: input.storeId },
          quantity: input.quantity,
          referenceType: 'ADJUSTMENT',
          referenceId: 'test-setup',
          reason: 'Test stock',
        },
      ],
      { id: null, name: 'Test setup', isSystem: true },
    ),
  );
}

export function decimal(value: string | number): Prisma.Decimal {
  return new Prisma.Decimal(value);
}
