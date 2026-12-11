import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import type { SessionUser } from '@/lib/auth/session';

/** Factories for integration tests. Every row uses unique suffixes. */
let counter = 0;
export function unique(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}`;
}

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  // Exchange orders and categories point back to parent rows, so their self-FKs
  // must be cleared before the rows can go.
  await prisma.$executeRawUnsafe('UPDATE `Order` SET originalOrderId = NULL');
  await prisma.$executeRawUnsafe('UPDATE `Category` SET parentId = NULL');
  // Child-first deletion keeps FK constraints satisfied.
  const tables = [
    'OrderPaymentAssociation', 'CourierPayment', 'CourierEvent', 'CourierStatusOverride', 'CourierConsignment', 'Notification',
    'Refund', 'ExchangeLink', 'ReturnInspection', 'ReturnEntry', 'OrderDeliveryLog', 'OrderStatusHistory',
    'OrderLine',
    'Order', 'PurchaseReceiptLine', 'PurchaseReceipt', 'PurchaseLine', 'Purchase', 'Supplier',
    'TransferLine', 'Transfer', 'InventoryAdjustment', 'InventoryMovement', 'InventoryStockBalance',
    'PurchaseCostHistory', 'ProductImage', 'ProductVariantAttribute', 'ProductAttributeValue',
    'ProductAttribute', 'StockItem', 'ProductVariant', 'Product', 'AttributeValue', 'Attribute',
    'Category', 'Brand', 'CustomerAddress', 'Customer', 'CourierAccount',
    'IdempotencyKey', 'DocumentSequence', 'ActivityLog', 'AppSetting', 'Employee', 'UserStore',
    'User', 'Role', 'Permission', 'Session', 'Account', 'Verification', 'Store',
  ];
  // DELETE (not TRUNCATE) so the whole reset can share one connection and run
  // as a single transaction; TRUNCATE is DDL and implicitly commits.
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

export async function createAttribute(prisma: PrismaClient, name: string, values: string[]) {
  const attribute = await prisma.attribute.create({ data: { name: unique(name), slug: unique('attr') } });
  const createdValues = [];
  for (const [index, value] of values.entries()) {
    createdValues.push(
      await prisma.attributeValue.create({ data: { attributeId: attribute.id, value, slug: unique('val'), position: index } }),
    );
  }
  return { ...attribute, values: createdValues };
}

export function decimal(value: string | number): Prisma.Decimal {
  return new Prisma.Decimal(value);
}
