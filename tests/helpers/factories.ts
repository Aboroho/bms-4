import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import type { SessionUser } from '@/lib/auth/session';
import { applyMovements } from '@/features/inventory/server';

/** Factories for integration tests. Every row uses unique suffixes. */
let counter = 0;
export function unique(prefix: string): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter}`;
}

export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  // Child-first deletion keeps every FK satisfied. In particular, inventory
  // movements are immutable references to order/purchase/receipt/adjustment/
  // transfer lines and must be removed before those document lines. Ready
  // Parcel membership also references orders, while packaged orders reference
  // their batch, so its child rows and back-reference are cleared first below.
  const tables = [
    'EcommerceCustomerSession', 'EcommerceCart', 'EcommerceOrder',
    'EcommerceTrackingLog', 'EcommerceTrackingEvent', 'EcommerceIdempotencyRecord',
    'EcommerceSiteConfig', 'EcommerceTrackingConfig', 'EcommerceApiCredential', 'EcommerceCoupon',
    'EcommerceSiteProduct', 'EcommerceSiteStore', 'EcommerceCustomerAccount', 'EcommerceSite',
    // PaymentBatchOrder snapshots reference orders and stores; charge/collection
    // records are append-only financial evidence and must be cleared with them.
    'PaymentBatchOrder', 'PaymentBatch', 'AccountingBatch', 'Expense', 'OrderCharge', 'OrderCollection', 'OrderCollectable',
    'OrderPaymentAssociation', 'CourierWebhookRequest', 'CourierEvent', 'CourierStatusOverride',
    'CourierConsignment', 'Notification', 'OrderStatusHistory', 'OrderDeliveryLog',
    'ExchangeLink', 'Refund', 'ReturnEntry', 'InventoryMovement', 'OrderLine', 'Order', 'OrderCacheOutbox',
    'PurchaseReceiptLine', 'PurchaseReceipt', 'PurchaseLine', 'Purchase', 'Supplier',
    'TransferLine', 'Transfer', 'InventoryAdjustmentLine', 'InventoryAdjustment', 'InventoryBalance',
    'RackStock', 'RackPending', 'InventoryRack',
    'ProductAttributeValue', 'ProductVariantAttribute', 'ProductAttribute', 'ProductImage',
    'StockItem', 'ProductVariant', 'Product', 'AttributeValue', 'Attribute', 'Category', 'Brand',
    'CustomerAddress', 'Customer', 'CourierPayment', 'CourierAccount',
    // The two new assignments reference both User and Store, so they go first.
    'UserOrderStore', 'UserStockViewStore',
    'StoreDeliveryChargeDistrict', 'StoreDeliveryChargeGroup', 'Store',
    'BarcodeSequence', 'IdempotencyKey', 'DocumentSequence', 'ReportExport', 'ActivityLog', 'AppSetting',
    'Employee', 'UserStore', 'Session', 'Account', 'Verification', 'User', 'RolePermission', 'Permission', 'Role',
  ];
  // DELETE (not TRUNCATE) so the reset remains transactional and preserves
  // PostgreSQL identity/sequence state while respecting the explicit FK order.
  await prisma.$transaction(async (tx) => {
    // These rows form a cycle through Order.readyParcelRackOutBatchId:
    // membership -> order, then order -> batch. Break the cycle deliberately
    // before deleting the batch and finally the order.
    await tx.$executeRawUnsafe('DELETE FROM "ReadyParcelBatchEvent"');
    await tx.$executeRawUnsafe('DELETE FROM "ReadyParcelBatchOrder"');
    await tx.$executeRawUnsafe('UPDATE "Order" SET "readyParcelRackOutBatchId" = NULL');
    await tx.$executeRawUnsafe('DELETE FROM "ReadyParcelBatch"');
    await tx.$executeRawUnsafe('UPDATE "Order" SET "originalOrderId" = NULL');
    await tx.$executeRawUnsafe('UPDATE "Category" SET "parentId" = NULL');
    for (const table of tables) {
      await tx.$executeRawUnsafe(`DELETE FROM "${table}"`);
    }
  });
}

/**
 * A store with an explicit delivery-charge default, because orders now take
 * their delivery charge from the store's own rules rather than from the request.
 */
export async function createStore(
  prisma: PrismaClient,
  name = unique('Store'),
  options: { defaultDeliveryCharge?: string } = {},
) {
  return prisma.store.create({
    data: {
      name,
      code: unique('ST').toUpperCase().slice(0, 25),
      defaultDeliveryCharge: options.defaultDeliveryCharge ?? '0.00',
    },
  });
}

/** A district group on a store, for delivery-quote tests. */
export async function createStoreDeliveryGroup(
  prisma: PrismaClient,
  input: { storeId: string; name: string; priority: number; deliveryCharge: string; districts: string[] },
) {
  return prisma.storeDeliveryChargeGroup.create({
    data: {
      storeId: input.storeId,
      name: input.name,
      priority: input.priority,
      deliveryCharge: input.deliveryCharge,
      districts: {
        create: input.districts.map((district) => ({ storeId: input.storeId, district, districtKey: district.toLowerCase() })),
      },
    },
  });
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
    // New accounts start with both new assignments mirroring the general scope,
    // exactly like the migration did for existing users.
    await prisma.userOrderStore.create({ data: { userId: user.id, storeId } });
    await prisma.userStockViewStore.create({ data: { userId: user.id, storeId } });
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
    orderStoreIds: options.storeIds ?? [],
    stockViewStoreIds: options.storeIds ?? [],
    primaryStoreId: options.storeIds?.[0] ?? null,
    mustChangePassword: false,
    themePreference: null,
    __roleId: role.id,
  };
}

export async function createCategory(prisma: PrismaClient, name = unique('Category')) {
  return prisma.category.create({ data: { name, slug: unique('cat') } });
}

export async function createAttribute(
  prisma: PrismaClient,
  name: string,
  values: string[],
  options: { supportsImages?: boolean } = {},
) {
  // Attribute values may only supply variant photos when the attribute says so
  // (`supportsImages`). Tests that exercise attribute images opt in explicitly.
  const attribute = await prisma.attribute.create({
    data: { name: unique(name), slug: unique('attr'), supportsImages: options.supportsImages ?? false },
  });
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

/**
 * Creates a real purchase-line FK for ledger-focused tests that write movements
 * directly rather than exercising the purchase workflow. These documents are
 * fixtures only; lifecycle tests should use the purchase service.
 */
export async function createPurchaseMovementReference(
  db: PrismaClient | Prisma.TransactionClient,
  options: { storeId: string; stockItemId: string; quantity: number; received?: boolean },
): Promise<{ purchaseId: string; purchaseCode: string; purchaseLineId: string; receiptLineId: string | null }> {
  const stockItem = await db.stockItem.findUniqueOrThrow({
    where: { id: options.stockItemId },
    select: { title: true, sku: true, variantLabel: true },
  });
  const received = options.received ?? false;
  const purchase = await db.purchase.create({
    data: {
      code: unique('TEST-PUR').toUpperCase(),
      status: received ? 'COMPLETE' : 'PENDING',
      storeId: options.storeId,
      purchaseDate: new Date(),
      lines: {
        create: {
          stockItemId: options.stockItemId,
          orderedQuantity: options.quantity,
          receivedQuantity: received ? options.quantity : 0,
          snapshotTitle: stockItem.title,
          snapshotSku: stockItem.sku,
          snapshotVariantLabel: stockItem.variantLabel,
        },
      },
    },
    select: { id: true, code: true, lines: { select: { id: true } } },
  });
  const line = purchase.lines[0];
  if (!line) throw new Error('Test purchase fixture did not create a line.');

  let receiptLineId: string | null = null;
  if (received) {
    const receipt = await db.purchaseReceipt.create({
      data: {
        code: unique('TEST-RCPT').toUpperCase(),
        purchaseId: purchase.id,
        storeId: options.storeId,
        receivedAt: new Date(),
        lines: {
          create: {
            purchaseLineId: line.id,
            stockItemId: options.stockItemId,
            quantity: options.quantity,
            unitCost: '0.00',
            lineTotal: '0.00',
            snapshotTitle: stockItem.title,
            snapshotSku: stockItem.sku,
          },
        },
      },
      select: { lines: { select: { id: true } } },
    });
    receiptLineId = receipt.lines[0]?.id ?? null;
  }

  return { purchaseId: purchase.id, purchaseCode: purchase.code, purchaseLineId: line.id, receiptLineId };
}

/**
 * Puts stock in the Available bucket, the way a purchase receipt does.
 *
 * The nine-bucket ledger (policy §9) replaced the fixed stock columns, so a test
 * that needs sellable stock writes a movement rather than a balance row: the
 * ledger stays explainable and `getAvailability` reads the same numbers.
 */
export async function stockIn(
  prisma: PrismaClient,
  options: { storeId: string; stockItemId: string; quantity: number; actorName?: string },
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const reference = await createPurchaseMovementReference(tx, {
      storeId: options.storeId,
      stockItemId: options.stockItemId,
      quantity: options.quantity,
      received: true,
    });
    await applyMovements(
      tx,
      [{
        stockItemId: options.stockItemId,
        sourceBucket: 'NULL',
        destinationBucket: 'AVAILABLE',
        destinationStoreId: options.storeId,
        quantity: options.quantity,
        type: 'PURCHASE_RECEIPT',
        referenceType: 'PURCHASE',
        referenceId: reference.purchaseId,
        referenceNumber: reference.purchaseCode,
        purchaseLineId: reference.purchaseLineId,
        ...(reference.receiptLineId ? { receiptLineId: reference.receiptLineId } : {}),
        reason: 'Opening stock for a test',
      }],
      { actorName: options.actorName ?? 'Test User', isSystem: true },
    );
  });
}

/** Reads one ledger bucket, defaulting to Available at a store. */
export async function balanceOf(
  prisma: PrismaClient,
  options: { storeId: string; stockItemId: string; bucket?: 'AVAILABLE' | 'BOOKED' | 'DAMAGED' | 'INCOMING_TRANSIT' | 'OUTGOING_TRANSIT' | 'COMPLETE' | 'LOST' | 'NULL' | 'IN_AIR' | 'LOST_IN_AIR' },
): Promise<number> {
  const row = await prisma.inventoryBalance.findUnique({
    where: {
      stockItemId_bucket_storeId: {
        stockItemId: options.stockItemId,
        bucket: options.bucket ?? 'AVAILABLE',
        storeId: options.storeId,
      },
    },
    select: { quantity: true },
  });
  return row?.quantity ?? 0;
}
