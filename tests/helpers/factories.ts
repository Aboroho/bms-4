import { Prisma } from '@prisma/client';
import type { PrismaClient } from '@prisma/client';
import type { SessionUser } from '@/lib/auth/session';
import { ALL_PERMISSION_KEYS, permissionScope, isElevated, isSystemPermission, type PermissionKey } from '@/lib/permissions';
import { requiredKeysFor } from '@/lib/permissions/catalogue';
import { effectiveRolePermissions, expandGrants } from '@/lib/permissions/dependencies';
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
    // Approval engine children first (events/items -> requests).
    'ApprovalEvent', 'ApprovalItem', 'ApprovalRequest',
    // Media library children first (references/aliases -> assets -> folders).
    'MediaAlias', 'MediaReference', 'MediaAsset', 'MediaFolder',
    'EcommerceCustomerSession', 'EcommerceCart', 'EcommerceProductReview',
    // EcommercePayment references EcommerceOrder with ON DELETE RESTRICT.
    'EcommercePayment', 'EcommerceOrder',
    'EcommerceTrackingLog', 'EcommerceTrackingEvent', 'EcommerceIdempotencyRecord',
    'EcommercePaymentConfig', 'EcommerceBkashTokenBudget',
    'EcommercePasswordResetToken', 'EcommerceWishlistItem', 'EcommerceWishlist',
    'EcommerceRateLimitCounter', 'EcommercePage', 'EcommerceBanner',
    'EcommerceSiteConfig', 'EcommerceTrackingConfig', 'EcommerceAnalyticsConfig', 'EcommerceVisitorSession', 'EcommerceApiCredential', 'EcommerceCoupon',
    'EcommerceSiteProduct', 'EcommerceSiteStore', 'EcommerceCustomerAccount', 'EcommerceSite',
    // PaymentBatchOrder snapshots reference orders and stores; charge/collection
    // records are append-only financial evidence and must be cleared with them.
    'PaymentBatchOrder', 'PaymentBatch', 'AccountingBatch', 'Expense', 'OrderCharge', 'OrderCollection', 'OrderCollectable',
    'OrderPaymentAssociation', 'CourierWebhookRequest', 'CourierEvent', 'CourierStatusOverride',
    'OrderSpreadsheetSyncLog', 'OrderSpreadsheetSyncState', 'OrderSpreadsheetSyncOutbox', 'OrderSpreadsheetDestination', 'OrderSpreadsheetProfile',
    'CourierConsignment', 'Notification', 'OrderStatusHistory', 'OrderDeliveryLog',
    'ExchangeLink', 'Refund', 'ReturnEntry', 'InventoryMovement', 'OrderLine', 'Order', 'OrderCacheOutbox',
    'PurchaseReceiptLine', 'PurchaseReceipt', 'PurchaseLine', 'Purchase', 'Supplier',
    'TransferLine', 'Transfer', 'InventoryAdjustmentLine', 'InventoryAdjustment', 'InventoryBalance',
    'RackStock', 'RackPending', 'InventoryRack',
    'ProductAttributeValue', 'ProductVariantAttribute', 'ProductAttribute', 'ProductImage',
    'StockItem', 'ProductVariant', 'Product', 'AttributeValue', 'Attribute', 'Category', 'Brand',
    // Meta messaging rows reference Store, Customer and Order (nullable FKs).
    'CommunicationAttachment', 'CommunicationMessage', 'CommunicationConversation', 'CommunicationIdentity', 'CommunicationAccount',
    // Integration rows: OAuth states/connections reference Store before parents.
    'IntegrationOAuthState', 'IntegrationConnection', 'IntegrationProviderCredential',
    'CustomerAddress', 'Customer', 'CourierPayment', 'CourierAccount',
    // Per-store role assignments and print settings reference both User/Store,
    // so they go before their parents.
    'UserStoreRole', 'StorePrintDocumentSetting',
    'StoreDeliveryChargeDistrict', 'StoreDeliveryChargeGroup', 'StorePaymentConfig', 'Store',
    'BarcodeSequence', 'IdempotencyKey', 'DocumentSequence', 'ReportExport', 'ActivityLog', 'AppSetting',
    'Employee', 'Session', 'Account', 'Verification', 'User', 'RoleDependencyChoice', 'RolePermission', 'Permission', 'Role',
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

/** Catalogue-driven scope lookup so factory-built sessions match engine rules. */
function isGlobalKey(key: string): boolean {
  return ALL_PERMISSION_KEYS.includes(key as PermissionKey) && permissionScope(key as PermissionKey) === 'GLOBAL';
}

function riskOf(key: string): 'STANDARD' | 'ELEVATED' | 'SYSTEM' {
  if (!ALL_PERMISSION_KEYS.includes(key as PermissionKey)) return 'STANDARD';
  if (isSystemPermission(key as PermissionKey)) return 'SYSTEM';
  return isElevated(key as PermissionKey) ? 'ELEVATED' : 'STANDARD';
}

/**
 * Builds a real user with role rows plus the matching in-memory SessionUser.
 *
 * `permissions` is a compatibility convenience: keys are split by catalogue
 * scope — GLOBAL keys go to a Global Role, STORE keys to one Store Role
 * assigned to every store in `storeIds`. Use `globalPermissions` /
 * `storePermissions` when a test needs to be explicit (e.g. to build a session
 * that violates a dependency on purpose).
 */
export async function createUserContext(
  prisma: PrismaClient,
  options: {
    permissions?: string[];
    globalPermissions?: string[];
    storePermissions?: string[];
    isSuperAdmin?: boolean;
    storeIds?: string[];
    /** Administrator picks for `anyOf` dependency groups, keyed by permission. */
    dependencyChoices?: Record<string, PermissionKey>;
  } = {},
): Promise<SessionUser & { __roleId: string; __globalRoleId: string | null }> {
  const globalKeys = new Set<string>(options.globalPermissions ?? []);
  const storeKeys = new Set<string>(options.storePermissions ?? []);
  const convenience: string[] = [];
  for (const key of options.permissions ?? []) {
    (isGlobalKey(key) ? globalKeys : storeKeys).add(key);
    convenience.push(key);
  }
  const choices = options.dependencyChoices ?? {};
  // The convenience `permissions` list builds a VALID assignment: the same-scope
  // prerequisites of every key are added automatically, mirroring what the
  // server derives from the catalogue. Cross-scope prerequisites are deliberately
  // added to the OTHER role only here, because a convenience user is meant to be
  // usable; a real Store Role never grants a Global permission to itself. To
  // forge an invalid combination, pass `globalPermissions`/`storePermissions`
  // explicitly — those are used verbatim.
  for (const key of convenience) {
    for (const dep of requiredKeysFor(key as PermissionKey, choices)) {
      if (permissionScope(dep) === 'GLOBAL') globalKeys.add(dep);
      else storeKeys.add(dep);
    }
  }

  const upsertPermission = (key: string) =>
    prisma.permission.upsert({
      where: { key },
      update: {},
      create: { key, label: key, group: 'Test', scope: isGlobalKey(key) ? 'GLOBAL' : 'STORE', riskLevel: riskOf(key) },
    });

  /*
   * Only DIRECT selections are written to RolePermission — automatic `allOf`
   * prerequisites are derived from the catalogue, exactly like production. The
   * in-memory session below carries the EFFECTIVE set, exactly like loadUser.
   */
  const globalDirect = [...globalKeys].filter((key) => isGlobalKey(key));
  const storeDirect = [...storeKeys].filter((key) => !isGlobalKey(key));
  const globalRows = await Promise.all(globalDirect.map(upsertPermission));
  const storeRows = await Promise.all(storeDirect.map(upsertPermission));
  const storeChoices = expandGrants(storeDirect, 'STORE', choices).usedChoices;

  let globalRoleId: string | null = null;
  if (globalKeys.size > 0) {
    const globalRole = await prisma.role.create({
      data: {
        name: unique('GlobalRole'),
        scope: 'GLOBAL',
        rolePermissions: { create: globalRows.map((permission) => ({ permissionId: permission.id })) },
      },
    });
    globalRoleId = globalRole.id;
  }
  const storeRole = await prisma.role.create({
    data: {
      name: unique('StoreRole'),
      scope: 'STORE',
      rolePermissions: { create: storeRows.map((permission) => ({ permissionId: permission.id })) },
      dependencyChoices: { create: Object.entries(storeChoices).map(([permissionKey, chosenKey]) => ({ permissionKey, chosenKey })) },
    },
  });

  const storeIds = options.storeIds ?? [];
  const user = await prisma.user.create({
    data: {
      name: 'Test User',
      email: `${unique('user')}@example.test`,
      username: unique('user'),
      isSuperAdmin: options.isSuperAdmin ?? false,
      globalRoleId,
      storeRoleAssignments: { create: storeIds.map((storeId) => ({ storeId, roleId: storeRole.id })) },
    },
  });

  // Super admins hold every permission in every store (like loadUser synthesis).
  // Stores created later are covered by resolveStoreScopes' super-admin path.
  const effectiveStoreIds = options.isSuperAdmin
    ? [...new Set([...storeIds, ...(await prisma.store.findMany({ where: { isActive: true }, select: { id: true } })).map((entry) => entry.id)])]
    : storeIds;
  const storeEffective = new Set<PermissionKey>(effectiveRolePermissions(storeDirect, 'STORE', choices));
  const globalEffective = new Set<PermissionKey>(effectiveRolePermissions(globalDirect, 'GLOBAL', choices));
  const storePermissionSet = storeEffective;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    username: user.username,
    phone: null,
    image: null,
    isSuperAdmin: options.isSuperAdmin ?? false,
    globalRoleId,
    globalRoleName: globalRoleId ? 'Test Global Role' : null,
    globalPermissions: globalEffective,
    globalDirectPermissions: new Set(globalDirect as PermissionKey[]),
    storeRoles: effectiveStoreIds.map((storeId) => ({
      storeId,
      roleId: storeRole.id,
      roleName: storeRole.name,
      permissions: storePermissionSet,
      directPermissions: new Set(storeDirect as PermissionKey[]),
    })),
    activeStoreId: storeIds[0] ?? effectiveStoreIds[0] ?? null,
    mustChangePassword: false,
    themePreference: null,
    __roleId: storeRole.id,
    __globalRoleId: globalRoleId,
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
