import { randomUUID } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { execSetup, one, query } from './db';

/**
 * FIXTURE SETUP ONLY (Stage 2/3).
 *
 * These helpers create initial records (roles, users, products, opening
 * stock) directly in the disposable E2E database — explicitly allowed for
 * test setup. Once a test begins, every business operation under test must
 * go through the browser UI. Nothing in this module may be called to perform
 * the mutation a test is asserting.
 *
 * Opening stock mirrors the seed's own pattern: a completed purchase document
 * whose PURCHASE_RECEIPT movement satisfies the database-only typed-line
 * reference constraint, plus rack pending so the physical invariant
 * (on hand = rack + pendingIn − pendingOut) holds from the start.
 */

let seq = 0;
export function fxId(prefix: string): string {
  seq += 1;
  return `fx${prefix}${Date.now().toString(36)}${seq}${randomUUID().slice(0, 8)}`;
}

export function uniqueName(kind: string): string {
  return `${kind} ${Date.now().toString(36)}-${(seq += 1)}`;
}

// ---------------------------------------------------------------------------
// Identity fixtures
// ---------------------------------------------------------------------------

export interface RoleFixture {
  /** The STORE role, assigned per store through UserStoreRole. */
  id: string;
  name: string;
  /** Companion GLOBAL role when the key set contains GLOBAL permissions. */
  globalRoleId: string | null;
}

/**
 * Phase-2 identity fixture: one permission list becomes up to two scope-pure
 * roles (GLOBAL keys ride on the user's Global Role, STORE keys on the
 * per-store role). The seeded Permission catalogue decides each key's scope.
 */
export async function ensureRole(name: string, permissionKeys: string[]): Promise<RoleFixture> {
  const rows = permissionKeys.length
    ? await query<{ key: string; scope: string }>('SELECT key, scope FROM "Permission" WHERE key = ANY($1)', [permissionKeys])
    : [];
  const scopeByKey = new Map(rows.map((row) => [row.key, row.scope]));
  for (const key of permissionKeys) {
    if (!scopeByKey.has(key)) throw new Error(`Fixture role permission "${key}" is not in the seeded Permission catalogue.`);
  }
  const globalKeys = permissionKeys.filter((key) => scopeByKey.get(key) === 'GLOBAL');
  const storeKeys = permissionKeys.filter((key) => scopeByKey.get(key) === 'STORE');

  const upsertRole = async (roleName: string, scope: 'GLOBAL' | 'STORE', keys: string[]): Promise<string> => {
    const existing = await one<{ id: string }>('SELECT id FROM "Role" WHERE name = $1', [roleName]);
    const id = existing?.id ?? fxId('rol');
    if (!existing) {
      await execSetup(
        `INSERT INTO "Role" (id, name, description, "isSystem", scope, "createdAt", "updatedAt")
         VALUES ($1, $2, $3, false, $4, now(), now())`,
        [id, roleName, `E2E fixture role ${roleName}`, scope],
      );
    }
    // Sync permissions exactly to the requested set (RolePermission links to
    // the seeded Permission catalogue by id).
    await execSetup('DELETE FROM "RolePermission" WHERE "roleId" = $1', [id]);
    for (const key of keys) {
      const perm = await one<{ id: string }>('SELECT id FROM "Permission" WHERE key = $1', [key]);
      if (!perm) throw new Error(`Fixture role permission "${key}" is not in the seeded Permission catalogue.`);
      await execSetup(
        `INSERT INTO "RolePermission" (id, "roleId", "permissionId") VALUES ($1, $2, $3)
         ON CONFLICT ("roleId", "permissionId") DO NOTHING`,
        [fxId('rp'), id, perm.id],
      );
    }
    return id;
  };

  const storeRoleId = await upsertRole(name, 'STORE', storeKeys);
  const globalRoleId = globalKeys.length > 0 ? await upsertRole(`${name} (global)`, 'GLOBAL', globalKeys) : null;
  return { id: storeRoleId, name, globalRoleId };
}

export interface UserFixture {
  id: string;
  email: string;
  username: string;
  password: string;
}

/** Creates a credential user bound to the given role and store assignments. */
export async function ensureUser(params: {
  name: string;
  role: RoleFixture;
  stores: string[];
  password?: string;
  active?: boolean;
  isSuperAdmin?: boolean;
}): Promise<UserFixture> {
  const suffix = randomUUID().slice(0, 8);
  const email = `e2e-${suffix}@bms.local`;
  const username = `e2e${suffix}`;
  const password = params.password ?? 'E2ePass!2026';
  const id = fxId('usr');
  await execSetup(
    `INSERT INTO "User" (id, name, email, username, "emailVerified", "isActive", "mustChangePassword", "globalRoleId", "isSuperAdmin", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, true, $5, false, $6, $7, now(), now())`,
    [id, params.name, email, username, params.active ?? true, params.role.globalRoleId, params.isSuperAdmin ?? false],
  );
  const hashed = await hashPassword(password);
  // better-auth's credential provider resolves accountId to the USER id
  // (matching prisma/seed.ts), not the email address.
  await execSetup(
    `INSERT INTO "Account" (id, "userId", "accountId", "providerId", password, "createdAt", "updatedAt")
     VALUES ($1, $3::text, $3::varchar, 'credential', $2, now(), now())`,
    [fxId('acc'), hashed, id],
  );
  for (const storeId of params.stores) {
    await execSetup(
      `INSERT INTO "UserStoreRole" (id, "userId", "storeId", "roleId", "createdAt") VALUES ($1, $2, $3, $4, now())
       ON CONFLICT ("userId", "storeId") DO NOTHING`,
      [fxId('usr'), id, storeId, params.role.id],
    );
  }
  return { id, email, username, password };
}

// ---------------------------------------------------------------------------
// Catalogue fixtures
// ---------------------------------------------------------------------------

export interface ProductFixture {
  productId: string;
  variantId: string;
  stockItemId: string;
  sku: string;
  title: string;
  sellingPrice: number;
}

/**
 * Regular product (REGULAR type → exactly one StockItem, no variant row
 * required by the domain, but a variant is used as the cost holder when the
 * product is VARIANT type). For simplicity and picker compatibility, this
 * creates a REGULAR product with a single stock item; cost lives on the
 * product path the app reads for regulars (variant is null).
 */
export async function ensureRegularProduct(params?: { price?: number; categorySlug?: string }): Promise<ProductFixture> {
  const suffix = randomUUID().slice(0, 8);
  const title = uniqueName('E2E Product');
  const slug = `e2e-product-${suffix}`;
  const sku = `E2E-${suffix.toUpperCase()}`;
  const price = params?.price ?? 1500;
  const category = await one<{ id: string }>('SELECT id FROM "Category" WHERE slug = $1', [params?.categorySlug ?? 'footwear']);
  if (!category) throw new Error('Fixture category missing — has the seed run?');
  const productId = fxId('prd');
  await execSetup(
    `INSERT INTO "Product" (id, title, slug, "baseSku", "productType", "categoryId", status, "sellingPrice", "isFeatured", version, "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, 'REGULAR', $5, 'ACTIVE', $6, false, 0, now(), now())`,
    [productId, title, slug, sku, category.id, price],
  );
  const stockItemId = fxId('stk');
  await execSetup(
    `INSERT INTO "StockItem" (id, sku, "productId", title, "listPrice", "sellingPrice", "isActive", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $5, true, now(), now())`,
    [stockItemId, sku, productId, title, price],
  );
  return { productId, variantId: '', stockItemId, sku, title, sellingPrice: price };
}

/** Variant product with one variant (the common sellable shape). */
export async function ensureVariantProduct(params?: { price?: number }): Promise<ProductFixture & { variantLabel: string }> {
  const suffix = randomUUID().slice(0, 8);
  const title = uniqueName('E2E Variant Product');
  const slug = `e2e-vp-${suffix}`;
  const sku = `E2EV-${suffix.toUpperCase()}`;
  const price = params?.price ?? 2200;
  const category = await one<{ id: string }>('SELECT id FROM "Category" WHERE slug = $1', ['footwear']);
  if (!category) throw new Error('Fixture category missing — has the seed run?');
  const productId = fxId('prd');
  await execSetup(
    `INSERT INTO "Product" (id, title, slug, "baseSku", "productType", "categoryId", status, "sellingPrice", "isFeatured", version, "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, 'VARIANT', $5, 'ACTIVE', $6, false, 0, now(), now())`,
    [productId, title, slug, sku, category.id, price],
  );
  const variantId = fxId('var');
  const variantLabel = `Size ${10 + (seq % 9)}`;
  await execSetup(
    `INSERT INTO "ProductVariant" (id, "productId", sku, label, "sellingPrice", "isActive", position, version, "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, true, 0, 0, now(), now())`,
    [variantId, `${sku}-V`, variantLabel, price],
  );
  const stockItemId = fxId('stk');
  await execSetup(
    `INSERT INTO "StockItem" (id, sku, "productId", "variantId", title, "variantLabel", "listPrice", "sellingPrice", "isActive", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7, true, now(), now())`,
    [stockItemId, `${sku}-V`, productId, variantId, title, variantLabel, price],
  );
  return { productId, variantId, stockItemId, sku, title, sellingPrice: price, variantLabel };
}

// ---------------------------------------------------------------------------
// Opening stock (setup-only purchase document, mirrors prisma/seed.ts)
// ---------------------------------------------------------------------------

/**
 * Grants `quantity` AVAILABLE units at `storeId` through a completed fixture
 * purchase document, so the ledger is valid (typed purchaseLine reference)
 * and the rack invariant holds (quantity lands in pendingIn).
 * Returns the purchase id for reference.
 */
export async function grantOpeningStock(params: {
  stockItemId: string;
  storeId: string;
  quantity: number;
  unitCost?: number;
  title?: string;
  sku?: string;
}): Promise<{ purchaseId: string }> {
  const purchaseId = fxId('pch');
  const lineId = fxId('pcl');
  const receiptId = fxId('rcp');
  const receiptLineId = fxId('rcl');
  const code = `FX-${purchaseId.slice(-12).toUpperCase()}`;
  const receiptCode = `FXR-${receiptId.slice(-12).toUpperCase()}`;
  const cost = params.unitCost ?? 700;
  const qty = params.quantity;

  await execSetup(
    `INSERT INTO "Purchase" (id, code, status, "storeId", "purchaseDate", "vendorName", note, "createdByName", "completedAt", "completedByName", "createdAt", "updatedAt")
     VALUES ($1, $2, 'COMPLETE', $3, now(), 'E2E fixture', 'E2E opening stock', 'E2E setup', now(), 'E2E setup', now(), now())`,
    [purchaseId, code, params.storeId],
  );
  await execSetup(
    `INSERT INTO "PurchaseLine" (id, "purchaseId", "stockItemId", "orderedQuantity", "receivedQuantity", "lostQuantity", "extraReceivedQuantity", "unitCost", "snapshotTitle", "snapshotSku", position)
     VALUES ($1, $2, $3, $4, $4, 0, 0, $5, $6, $7, 0)`,
    [lineId, purchaseId, params.stockItemId, qty, cost, params.title ?? 'E2E fixture', params.sku ?? 'E2E-FIXTURE'],
  );
  await execSetup(
    `INSERT INTO "PurchaseReceipt" (id, code, "purchaseId", "storeId", "receivedAt", note, "receivedByName", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, now(), 'E2E opening stock', 'E2E setup', now(), now())`,
    [receiptId, receiptCode, purchaseId, params.storeId],
  );
  await execSetup(
    `INSERT INTO "PurchaseReceiptLine" (id, "receiptId", "purchaseLineId", "stockItemId", quantity, "unitCost", "lineTotal", "snapshotTitle", "snapshotSku", "updatedAt")
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())`,
    [receiptLineId, receiptId, lineId, params.stockItemId, qty, cost, qty * cost, params.title ?? 'E2E fixture', params.sku ?? 'E2E-FIXTURE'],
  );
  // Ledger movement (typed line ref → satisfies InventoryMovement_exact_typed_line_ref).
  await execSetup(
    `INSERT INTO "InventoryMovement" (id, "stockItemId", "sourceBucket", "destinationBucket", "sourceStoreId", "destinationStoreId", quantity, "movementType", "referenceType", "referenceId", "referenceNumber", "purchaseLineId", "receiptLineId", "operationId", "idempotencyKey", "createdAt", "actorName", "isSystem", reason)
     VALUES ($1, $2, 'NULL', 'AVAILABLE', NULL, $3, $4, 'PURCHASE_RECEIPT', 'PURCHASE', $5, $6, $7, $8, $9, $10, now(), 'E2E setup', true, 'Fixture opening stock')`,
    [fxId('mov'), params.stockItemId, params.storeId, qty, purchaseId, code, lineId, receiptLineId, fxId('op'), `fx-open-${purchaseId}`],
  );
  // Balance.
  await execSetup(
    `INSERT INTO "InventoryBalance" (id, "stockItemId", "storeId", bucket, quantity, version, "updatedAt")
     VALUES ($1, $2, $3, 'AVAILABLE', $4, 1, now())
     ON CONFLICT ("stockItemId", bucket, "storeId")
     DO UPDATE SET quantity = "InventoryBalance".quantity + $4, version = "InventoryBalance".version + 1, "updatedAt" = now()`,
    [fxId('bal'), params.stockItemId, params.storeId, qty],
  );
  // Rack pending so on hand = rack + pendingIn − pendingOut holds (rack = 0).
  await execSetup(
    `INSERT INTO "RackPending" (id, "storeId", "stockItemId", "pendingIn", "pendingOut", version, "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, 0, 1, now(), now())
     ON CONFLICT ("storeId", "stockItemId")
     DO UPDATE SET "pendingIn" = "RackPending"."pendingIn" + $4, version = "RackPending".version + 1, "updatedAt" = now()`,
    [fxId('rpk'), params.storeId, params.stockItemId, qty],
  );
  return { purchaseId };
}

export interface CustomerFixture {
  id: string;
  code: string;
  name: string;
  phone: string;
}

export async function ensureCustomer(params?: { phone?: string }): Promise<CustomerFixture> {
  const suffix = randomUUID().slice(0, 8);
  const id = fxId('cus');
  const code = `FX-${suffix.toUpperCase()}`;
  const name = uniqueName('E2E Customer');
  const phone = params?.phone ?? `017${suffix.slice(0, 8)}`.slice(0, 11).padEnd(11, '9');
  await execSetup(
    `INSERT INTO "Customer" (id, code, name, "primaryPhone", status, "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, 'ACTIVE', now(), now())`,
    [id, code, name, phone],
  );
  return { id, code, name, phone };
}

export async function ensureSupplier(): Promise<{ id: string; name: string }> {
  const id = fxId('sup');
  const name = uniqueName('E2E Supplier');
  await execSetup(
    `INSERT INTO "Supplier" (id, code, name, "isActive", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())`,
    [id, `FX-${id.slice(-8).toUpperCase()}`, name],
  );
  return { id, name };
}

// ---------------------------------------------------------------------------
// Store / rack helpers
// ---------------------------------------------------------------------------

export async function seedStores(): Promise<Array<{ id: string; name: string; code: string }>> {
  return query('SELECT id, name, code FROM "Store" WHERE "isActive" = true ORDER BY code');
}

export async function ensureRack(storeId: string, number: number): Promise<{ id: string }> {
  const existing = await one<{ id: string }>('SELECT id FROM "InventoryRack" WHERE "storeId" = $1 AND number = $2', [storeId, number]);
  if (existing) return { id: existing.id };
  const id = fxId('rck');
  await execSetup(
    `INSERT INTO "InventoryRack" (id, "storeId", number, version, "createdAt", "updatedAt") VALUES ($1, $2, $3, 0, now(), now())`,
    [id, storeId, number],
  );
  return { id };
}

/** A demo courier provider account per store so booking flows have somewhere to send. */
export async function ensureDemoCourierAccount(): Promise<void> {
  for (const store of await seedStores()) {
    await execSetup(
      `INSERT INTO "CourierAccount" (id, provider, "storeId", "isActive", "isDefault", "createdAt", "updatedAt")
       VALUES ($1, 'demo', $2, true, true, now(), now())
       ON CONFLICT ("storeId", provider) DO UPDATE SET "isActive" = true, "isDefault" = true`,
      [fxId('ca'), store.id],
    );
  }
}
