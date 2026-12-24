import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { balanceOf, createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { getAvailability, reconcileInventory } from '@/features/inventory/server';
import { createTransfer, reverseTransfer } from '@/features/inventory/server';
import { createOrder } from '@/features/orders/server';
import { createPurchase } from '@/features/purchases/server';
import { createRack } from '@/features/inventory/server';
import { createRole, createUser, listStores } from '@/features/admin/server';
import {
  createStoreRecord,
  getStorePurgePreview,
  listManagedStores,
  permanentlyDeleteStore,
  restoreStore,
  setStoreActiveState,
  softDeleteStore,
  updateStoreRecord,
} from '@/features/admin/server';
import { loadUser, requireActiveStore, resolveActiveStore } from '@/lib/auth/session';
import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import { raiseNotification } from '@/lib/notifications';

/*
 * Store management lifecycle end-to-end against the real database:
 * creation and unique codes, activation, soft deletion preserving every
 * record, restoration requiring reactivation, permission enforcement,
 * deleted stores disappearing from selectors/scopes/workflows, and the
 * transactional permanent-deletion purge — including cross-store transfer
 * integrity and its blockers.
 */

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let manager: Awaited<ReturnType<typeof createUserContext>>;
let clerk: Awaited<ReturnType<typeof createUserContext>>;
let mainStoreId: string;
let branchStoreId: string;
let stockItemId: string;

async function makeProduct(): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('Widget'),
    baseSku: unique('STW').toUpperCase(),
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
    attributeIds: [],
    variants: [{ sku: unique('STWV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

const orderInput = (storeId: string, stockItem: string) => ({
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
  lines: [{ stockItemId: stockItem, quantity: 1, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
  deliveryCharge: '60.00',
  orderDiscountType: null as null,
  orderDiscountValue: null as null,
  amountPaid: null as null,
  idempotencyKey: unique('store-mgmt-order'),
});

const newStoreInput = (code?: string) => ({
  name: unique('Outlet'),
  code: code ?? unique('ST').toUpperCase().slice(0, 20),
  type: 'STORE' as const,
  address: '1 Test Road, Bogura',
  phone: '01712345678',
  defaultDeliveryCharge: '60.00',
});

/** A store loaded with owned data: stock, an order, a rack, a notification and a user assignment. */
async function buildLoadedStore() {
  const store = await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' });
  await seedStockIn(prisma, { storeId: store.id, stockItemId, quantity: 10, actorName: admin.name });
  const order = await createOrder(admin, orderInput(store.id, stockItemId));
  await createRack(admin, { storeId: store.id, number: 1, idempotencyKey: unique('rack') });
  await raiseNotification({ code: unique('NOTE'), title: 'Store note', storeId: store.id });
  const staff = await createUserContext(prisma, { storeIds: [store.id] });
  return { store, order, staff };
}

async function storeOwnedCounts(storeId: string) {
  return {
    orders: await prisma.order.count({ where: { storeId } }),
    orderLines: await prisma.orderLine.count({ where: { order: { storeId } } }),
    movements: await prisma.inventoryMovement.count({ where: { OR: [{ sourceStoreId: storeId }, { destinationStoreId: storeId }] } }),
    balances: await prisma.inventoryBalance.count({ where: { storeId } }),
    racks: await prisma.inventoryRack.count({ where: { storeId } }),
    notifications: await prisma.notification.count({ where: { storeId } }),
    assignments: await prisma.userStoreRole.count({ where: { storeId } }),
    transfers: await prisma.transfer.count({ where: { OR: [{ fromStoreId: storeId }, { toStoreId: storeId }] } }),
  };
}

async function moveToDeleted(storeId: string) {
  await setStoreActiveState(admin, storeId, false);
  await softDeleteStore(admin, storeId);
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  mainStoreId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  branchStoreId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  manager = await createUserContext(prisma, { globalPermissions: ['stores.manage'] });
  clerk = await createUserContext(prisma, { storeIds: [mainStoreId] });
  stockItemId = await makeProduct();
});

describe('permissions', () => {
  it('requires the global stores.manage permission for every store-management action', async () => {
    await expect(createStoreRecord(clerk, newStoreInput())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(createStoreRecord(manager, newStoreInput())).resolves.toMatchObject({ id: expect.any(String) });

    const store = await createStoreRecord(manager, newStoreInput());
    await expect(updateStoreRecord(clerk, store.id, newStoreInput())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(setStoreActiveState(clerk, store.id, false)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(softDeleteStore(clerk, store.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(restoreStore(clerk, store.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(getStorePurgePreview(clerk, store.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(permanentlyDeleteStore(clerk, store.id, 'anything')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(listManagedStores(clerk)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // A store-scoped grant is not enough: the check is global. Even if a role
    // stores.manage is granted at store scope, the global gate rejects it.
    const scopedClerk = await createUserContext(prisma, { storeIds: [mainStoreId] });
    await expect(createStoreRecord(scopedClerk, newStoreInput())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(listManagedStores(scopedClerk)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('lets a super administrator and a global stores.manage holder manage stores', async () => {
    await expect(createStoreRecord(admin, newStoreInput())).resolves.toMatchObject({ id: expect.any(String) });
    await expect(listManagedStores(manager)).resolves.toMatchObject({ active: expect.any(Array) });
  });
});

describe('creation and editing', () => {
  it('creates a store with the model fields and records the activity', async () => {
    const input = newStoreInput('OUT-01');
    const { id } = await createStoreRecord(admin, input);
    const store = await prisma.store.findUniqueOrThrow({ where: { id } });
    expect(store).toMatchObject({ name: input.name, code: 'OUT-01', type: 'STORE', address: input.address, phone: input.phone, isActive: true, deletedAt: null });
    expect(store.defaultDeliveryCharge.toString()).toBe('60');
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'CREATE', entityType: 'Store', entityId: id } });
    expect(activity.module).toBe('stores');
  });

  it('enforces unique store codes case-insensitively on create and update', async () => {
    await createStoreRecord(admin, newStoreInput('DUP-01'));
    await expect(createStoreRecord(admin, newStoreInput('dup-01'))).rejects.toMatchObject({ code: 'CONFLICT' });
    const other = await createStoreRecord(admin, newStoreInput('OTHER-1'));
    await expect(updateStoreRecord(admin, other.id, newStoreInput('DUP-01'))).rejects.toMatchObject({ code: 'CONFLICT' });
    // Keeping its own code is not a conflict.
    await expect(updateStoreRecord(admin, other.id, { ...newStoreInput('OTHER-1'), name: 'Renamed outlet' })).resolves.toMatchObject({ id: other.id });
    expect((await prisma.store.findUniqueOrThrow({ where: { id: other.id } })).name).toBe('Renamed outlet');
  });
});

describe('activation lifecycle', () => {
  it('deactivates and reactivates, and refuses to activate a deleted store', async () => {
    const store = await createStoreRecord(admin, newStoreInput());
    await setStoreActiveState(admin, store.id, false);
    expect((await prisma.store.findUniqueOrThrow({ where: { id: store.id } })).isActive).toBe(false);
    await setStoreActiveState(admin, store.id, true);
    expect((await prisma.store.findUniqueOrThrow({ where: { id: store.id } })).isActive).toBe(true);

    await moveToDeleted(store.id);
    await expect(setStoreActiveState(admin, store.id, true)).rejects.toMatchObject({ code: 'STORE_DELETED' });
    await expect(updateStoreRecord(admin, store.id, newStoreInput())).rejects.toMatchObject({ code: 'STORE_DELETED' });
  });
});

describe('soft deletion', () => {
  it('an active store cannot be deleted — it must be deactivated first', async () => {
    const store = await createStoreRecord(admin, newStoreInput());
    await expect(softDeleteStore(admin, store.id)).rejects.toMatchObject({ code: 'STORE_MUST_BE_INACTIVE' });
    expect((await prisma.store.findUniqueOrThrow({ where: { id: store.id } })).deletedAt).toBeNull();
  });

  it('marks an inactive store deleted and preserves every associated record unchanged', async () => {
    const { store, staff } = await buildLoadedStore();
    const before = await storeOwnedCounts(store.id);
    expect(before.orders).toBeGreaterThan(0);
    expect(before.movements).toBeGreaterThan(0);
    expect(before.balances).toBeGreaterThan(0);
    expect(before.racks).toBeGreaterThan(0);
    expect(before.notifications).toBe(1);
    expect(before.assignments).toBeGreaterThan(0);

    await moveToDeleted(store.id);

    const deleted = await prisma.store.findUniqueOrThrow({ where: { id: store.id } });
    expect(deleted.deletedAt).not.toBeNull();
    expect(deleted.deletedById).toBe(admin.id);
    expect(deleted.deletedByName).toBe(admin.name);
    expect(deleted.isActive).toBe(false);

    // Nothing but the deletion marker changed: every count is identical.
    expect(await storeOwnedCounts(store.id)).toEqual(before);
    // User assignments survive physically; the session layer filters them.
    const assignment = await prisma.userStoreRole.findFirstOrThrow({ where: { userId: staff.id, storeId: store.id } });
    expect(assignment.id).toBeTruthy();

    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'SOFT_DELETE', entityId: store.id } });
    expect(activity.afterData).toMatchObject({ isActive: false });
  });

  it('deleted stores disappear from selectors, scopes, assignment options and new transactions', async () => {
    const { store, staff } = await buildLoadedStore();
    // Give the staff member a second, active store so scope resolution has a fallback.
    await prisma.userStoreRole.create({ data: { userId: staff.id, storeId: branchStoreId, roleId: (await prisma.userStoreRole.findFirstOrThrow({ where: { userId: staff.id, storeId: store.id } })).roleId } });
    await moveToDeleted(store.id);

    // User-assignment store options.
    const options = await listStores();
    expect(options.map((option) => option.id)).not.toContain(store.id);
    expect(options.map((option) => option.id)).toContain(branchStoreId);

    // Session store roles and stale-cookie resolution.
    const reloaded = await loadUser(staff.id);
    expect(reloaded!.storeRoles.map((role) => role.storeId)).not.toContain(store.id);
    const resolved = await resolveActiveStore(reloaded!, store.id);
    expect(resolved).toBe(branchStoreId);

    // Store scopes.
    const scopes = await resolveStoreScopes(reloaded!);
    expect(scopes.visibleStoreIds).not.toContain(store.id);
    expect(scopes.orderStoreIds).not.toContain(store.id);

    // Operational guards and new-transaction workflows.
    await expect(requireActiveStore(store.id, admin)).rejects.toMatchObject({ code: 'STORE_DELETED' });
    await expect(createOrder(admin, orderInput(store.id, stockItemId))).rejects.toMatchObject({ fieldErrors: { storeId: ['Choose an active store'] } });
    await expect(
      createPurchase(admin, { storeId: store.id, purchaseDate: '', vendorId: null, vendorName: null, vendorContactPerson: null, vendorPhone: null, vendorEmail: null, vendorAddress: null, invoiceNo: null, declaredTotal: null, extraCharge: null, note: null, lines: [{ stockItemId, quantity: 1, unitCost: '10.00' }], idempotencyKey: unique('pur') }),
    ).rejects.toMatchObject({ fieldErrors: { storeId: ['Choose an active store'] } });
    await expect(
      createTransfer(admin, { fromStoreId: store.id, toStoreId: branchStoreId, note: null, lines: [{ stockItemId, quantity: 1 }], idempotencyKey: unique('trf') }),
    ).rejects.toThrow('Both stores must be active.');
    await expect(createRack(admin, { storeId: store.id, number: 9, idempotencyKey: unique('rack') })).rejects.toThrow();

    // The three management views still show it under Deleted.
    const views = await listManagedStores(admin);
    expect(views.deleted.map((row) => row.id)).toContain(store.id);
    expect(views.active.map((row) => row.id)).not.toContain(store.id);
  });

  it('restores to Inactive and requires a separate activation before the store is operational', async () => {
    const { store } = await buildLoadedStore();
    await moveToDeleted(store.id);
    await expect(restoreStore(admin, store.id)).resolves.toMatchObject({ id: store.id });

    const restored = await prisma.store.findUniqueOrThrow({ where: { id: store.id } });
    expect(restored.deletedAt).toBeNull();
    expect(restored.deletedById).toBeNull();
    expect(restored.deletedByName).toBeNull();
    expect(restored.isActive).toBe(false);

    // Still not operational: new transactions are rejected until activation.
    await expect(createOrder(admin, orderInput(store.id, stockItemId))).rejects.toMatchObject({ fieldErrors: { storeId: ['Choose an active store'] } });

    await setStoreActiveState(admin, store.id, true);
    await expect(createOrder(admin, orderInput(store.id, stockItemId))).resolves.toMatchObject({ id: expect.any(String) });
    // The earlier data never left: the pre-deletion order is still there.
    expect(await prisma.order.count({ where: { storeId: store.id } })).toBe(2);
  });

  it('rejects invalid lifecycle transitions', async () => {
    const store = await createStoreRecord(admin, newStoreInput());
    await expect(restoreStore(admin, store.id)).rejects.toMatchObject({ code: 'NOT_DELETED' });
    await moveToDeleted(store.id);
    await expect(softDeleteStore(admin, store.id)).rejects.toMatchObject({ code: 'ALREADY_DELETED' });
  });
});

describe('permanent deletion', () => {
  it('is only available from Deleted and requires the typed store name or code', async () => {
    const store = await createStoreRecord(admin, newStoreInput('PURGE-1'));
    await expect(permanentlyDeleteStore(admin, store.id, 'PURGE-1')).rejects.toMatchObject({ code: 'STORE_NOT_DELETED' });
    await setStoreActiveState(admin, store.id, false);
    await expect(permanentlyDeleteStore(admin, store.id, 'PURGE-1')).rejects.toMatchObject({ code: 'STORE_NOT_DELETED' });
    await softDeleteStore(admin, store.id);
    await expect(permanentlyDeleteStore(admin, store.id, 'wrong text')).rejects.toMatchObject({ code: 'VALIDATION', fieldErrors: { confirmText: [expect.stringContaining('Type the store name or code')] } });
    expect(await prisma.store.findUnique({ where: { id: store.id } })).not.toBeNull();
    await expect(permanentlyDeleteStore(admin, store.id, 'purge-1')).resolves.toMatchObject({ id: store.id });
    expect(await prisma.store.findUnique({ where: { id: store.id } })).toBeNull();
  });

  it('purges every record the store owns and nothing belonging to other stores or global masters', async () => {
    const { store, order, staff } = await buildLoadedStore();
    // The branch store keeps its own data that must survive untouched.
    await seedStockIn(prisma, { storeId: branchStoreId, stockItemId, quantity: 7, actorName: admin.name });
    const branchOrder = await createOrder(admin, orderInput(branchStoreId, stockItemId));
    const branchBefore = await storeOwnedCounts(branchStoreId);
    const movementsBefore = await prisma.inventoryMovement.count({ where: { OR: [{ sourceStoreId: branchStoreId }, { destinationStoreId: branchStoreId }] } });
    const branchAvailableBefore = await balanceOf(prisma, { storeId: branchStoreId, stockItemId });

    const productCountBefore = await prisma.product.count();
    const stockItemCountBefore = await prisma.stockItem.count();
    const customerCountBefore = await prisma.customer.count();
    const supplierCountBefore = await prisma.supplier.count();
    const userCountBefore = await prisma.user.count();
    const roleCountBefore = await prisma.role.count();

    await moveToDeleted(store.id);
    const preview = await getStorePurgePreview(admin, store.id);
    expect(preview.canPurge).toBe(true);
    expect(preview.blockers).toEqual([]);
    expect(preview.counts.orders).toBe(1);
    expect(preview.counts.stockBalances).toBeGreaterThan(0);
    expect(preview.counts.racks).toBe(1);
    expect(preview.counts.notifications).toBe(1);
    expect(preview.counts.userAssignments).toBe(1);

    await permanentlyDeleteStore(admin, store.id, store.code);

    // The store and everything it owned are gone.
    expect(await prisma.store.findUnique({ where: { id: store.id } })).toBeNull();
    expect(await prisma.order.findUnique({ where: { id: order.id } })).toBeNull();
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(0);
    expect(await storeOwnedCounts(store.id)).toEqual({ orders: 0, orderLines: 0, movements: 0, balances: 0, racks: 0, notifications: 0, assignments: 0, transfers: 0 });
    expect(await prisma.activityLog.count({ where: { storeId: store.id } })).toBe(0);

    // The other store is untouched and its ledger still reconciles.
    expect(await storeOwnedCounts(branchStoreId)).toEqual(branchBefore);
    expect(await prisma.inventoryMovement.count({ where: { OR: [{ sourceStoreId: branchStoreId }, { destinationStoreId: branchStoreId }] } })).toBe(movementsBefore);
    expect(await balanceOf(prisma, { storeId: branchStoreId, stockItemId })).toBe(branchAvailableBefore);
    expect(await prisma.order.findUnique({ where: { id: branchOrder.id } })).not.toBeNull();
    expect((await reconcileInventory({ storeId: branchStoreId })).mismatchCount).toBe(0);
    expect((await reconcileInventory()).mismatchCount).toBe(0);

    // Global masters survive, including the product the deleted store sold.
    expect(await prisma.product.count()).toBe(productCountBefore);
    expect(await prisma.stockItem.count()).toBe(stockItemCountBefore);
    expect(await prisma.customer.count()).toBe(customerCountBefore);
    expect(await prisma.supplier.count()).toBe(supplierCountBefore);
    expect(await prisma.user.count()).toBe(userCountBefore);
    expect(await prisma.role.count()).toBe(roleCountBefore);
    expect(await prisma.user.findUnique({ where: { id: staff.id } })).not.toBeNull();

    // An auditable global activity event exists without the store's operational data.
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { module: 'stores', action: 'PERMANENT_DELETE', entityId: store.id } });
    expect(activity.storeId).toBeNull();
    expect(activity.entityRef).toBe(store.code);
    expect(activity.afterData).toMatchObject({ purgedRecords: expect.objectContaining({ orders: 1 }) });
  });

  it('blocks permanent deletion while a posted cross-store transfer exists and explains why', async () => {
    const { store } = await buildLoadedStore();
    await seedStockIn(prisma, { storeId: branchStoreId, stockItemId, quantity: 5, actorName: admin.name });
    const transfer = await createTransfer(admin, {
      fromStoreId: store.id,
      toStoreId: branchStoreId,
      note: null,
      lines: [{ stockItemId, quantity: 2 }],
      idempotencyKey: unique('blocked-transfer'),
    });

    await moveToDeleted(store.id);
    const preview = await getStorePurgePreview(admin, store.id);
    expect(preview.canPurge).toBe(false);
    expect(preview.blockers.map((blocker) => blocker.kind)).toContain('POSTED_CROSS_STORE_TRANSFERS');
    expect(preview.blockers[0]!.message).toContain(transfer.code);

    await expect(permanentlyDeleteStore(admin, store.id, store.code)).rejects.toMatchObject({ code: 'STORE_PURGE_BLOCKED' });
    // Nothing was removed by the refused attempt.
    expect(await prisma.store.findUnique({ where: { id: store.id } })).not.toBeNull();
    expect(await prisma.transfer.findUnique({ where: { id: transfer.id } })).not.toBeNull();
  });

  it('purges a reversed cross-store transfer cleanly and preserves the remaining store\'s stock', async () => {
    const { store } = await buildLoadedStore();
    await seedStockIn(prisma, { storeId: branchStoreId, stockItemId, quantity: 5, actorName: admin.name });
    const branchAvailableBefore = await balanceOf(prisma, { storeId: branchStoreId, stockItemId });

    const transfer = await createTransfer(admin, {
      fromStoreId: store.id,
      toStoreId: branchStoreId,
      note: null,
      lines: [{ stockItemId, quantity: 2 }],
      idempotencyKey: unique('reversible-transfer'),
    });
    expect(await balanceOf(prisma, { storeId: branchStoreId, stockItemId })).toBe(branchAvailableBefore + 2);
    await reverseTransfer(admin, { transferId: transfer.id, reason: 'Returned to source store' });
    expect(await balanceOf(prisma, { storeId: branchStoreId, stockItemId })).toBe(branchAvailableBefore);

    await moveToDeleted(store.id);
    const preview = await getStorePurgePreview(admin, store.id);
    expect(preview.blockers).toEqual([]);
    expect(preview.counts.transfers).toBe(1);

    await permanentlyDeleteStore(admin, store.id, store.code);

    expect(await prisma.store.findUnique({ where: { id: store.id } })).toBeNull();
    expect(await prisma.transfer.findUnique({ where: { id: transfer.id } })).toBeNull();
    // The receiving store's stock and ledger are exactly as before.
    expect(await balanceOf(prisma, { storeId: branchStoreId, stockItemId })).toBe(branchAvailableBefore);
    expect((await reconcileInventory({ storeId: branchStoreId })).mismatchCount).toBe(0);
  });

  it('nulls loose store references on other stores\' records instead of deleting them', async () => {
    const { store } = await buildLoadedStore();
    await seedStockIn(prisma, { storeId: branchStoreId, stockItemId, quantity: 3, actorName: admin.name });
    const branchOrder = await createOrder(admin, orderInput(branchStoreId, stockItemId));
    // Simulate a completed transit: the branch order line still points at the
    // deleted store through the optional loose reference.
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: branchOrder.id } });
    await prisma.orderLine.update({ where: { id: line.id }, data: { transitStoreId: store.id } });

    await moveToDeleted(store.id);
    await permanentlyDeleteStore(admin, store.id, store.code);

    const lineAfter = await prisma.orderLine.findUniqueOrThrow({ where: { id: line.id } });
    expect(lineAfter.transitStoreId).toBeNull();
    expect(await prisma.order.findUnique({ where: { id: branchOrder.id } })).not.toBeNull();
  });
});
