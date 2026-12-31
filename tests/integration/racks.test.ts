import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createCategory, createPurchaseMovementReference, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { applyMovements } from '@/features/inventory/server';
import { applyRackOutPlan, applyRackTask, createRack, deleteRack, renumberRack, transferRackStock } from '@/features/inventory/server';
import { createRackOutPlan, listRackPage, listRackVariantPage } from '@/features/inventory/server';
import { listAllRackLabelRacks, searchRackLabelRacks } from '@/features/inventory/server';
import { createTransfer } from '@/features/inventory/server';
import { canInStore } from '@/lib/auth/authorize';
import { ForbiddenError } from '@/lib/errors';
import { withTransaction } from '@/lib/db-utils';
import { createTestClient } from './setup';

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let otherStoreId: string;
let stockItemId: string;
let purchaseReference: Awaited<ReturnType<typeof createPurchaseMovementReference>>;

const movementContext = { actorId: 'rack-test-actor', actorName: 'Rack Test', isSystem: true };

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  actor = await createUserContext(prisma, { isSuperAdmin: true });
  const store = await createStore(prisma);
  const otherStore = await createStore(prisma);
  storeId = store.id;
  otherStoreId = otherStore.id;
  const category = await createCategory(prisma);
  const product = await createProduct(actor, {
    title: unique('Rack item'),
    baseSku: unique('RK').toUpperCase(),
    productType: 'VARIANT',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: '500.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [{ sku: unique('RKV').toUpperCase(), label: 'Default', attributeValueIds: {}, sellingPrice: '500.00', cost: '300.00', isActive: true }],
  });
  const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: product.id } });
  stockItemId = stockItem.id;
  purchaseReference = await createPurchaseMovementReference(prisma, { storeId, stockItemId, quantity: 100 });
});

function movement(input: {
  source: 'NULL' | 'IN_AIR' | 'LOST_IN_AIR' | 'AVAILABLE' | 'BOOKED' | 'INCOMING_TRANSIT' | 'OUTGOING_TRANSIT' | 'DAMAGED' | 'COMPLETE' | 'LOST';
  destination: 'NULL' | 'IN_AIR' | 'LOST_IN_AIR' | 'AVAILABLE' | 'BOOKED' | 'INCOMING_TRANSIT' | 'OUTGOING_TRANSIT' | 'DAMAGED' | 'COMPLETE' | 'LOST';
  quantity: number;
  sourceStoreId?: string | null;
  destinationStoreId?: string | null;
}) {
  return {
    stockItemId,
    sourceBucket: input.source,
    destinationBucket: input.destination,
    sourceStoreId: input.source === 'NULL' ? null : (input.sourceStoreId ?? storeId),
    destinationStoreId: input.destination === 'NULL' ? null : (input.destinationStoreId ?? storeId),
    quantity: input.quantity,
    type: 'INVENTORY_ADJUSTMENT' as const,
    referenceType: 'PURCHASE' as const,
    referenceId: purchaseReference.purchaseId,
    purchaseLineId: purchaseReference.purchaseLineId,
    reason: 'Rack integration test',
  };
}

async function postMovement(input: Parameters<typeof movement>[0]) {
  return withTransaction((tx) => applyMovements(tx, [movement(input)], movementContext));
}

async function pendingFor(targetStoreId: string) {
  return prisma.rackPending.findFirstOrThrow({ where: { storeId: targetStoreId, stockItemId } });
}

async function bucket(targetStoreId: string, name: 'AVAILABLE' | 'BOOKED' | 'DAMAGED') {
  const row = await prisma.inventoryBalance.findFirst({ where: { storeId: targetStoreId, stockItemId, bucket: name }, select: { quantity: true } });
  return row?.quantity ?? 0;
}

describe('store-scoped physical racks', () => {
  it('separates view and manage permissions and enforces assigned-store scope', async () => {
    const viewer = await createUserContext(prisma, { permissions: ['inventory.racks.view'], storeIds: [storeId] });
    await expect(createRack(viewer, { storeId, number: 1, idempotencyKey: 'rack-viewer-create-01' })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Manage declares `inventory.racks.view` as a prerequisite, so a manager
    // legitimately sees rack quantities.
    const manager = await createUserContext(prisma, { permissions: ['inventory.racks.manage'], storeIds: [storeId] });
    const rack = await createRack(manager, { storeId, number: 1, idempotencyKey: 'rack-manager-create-01' });
    expect(rack.number).toBe(1);
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 3 });
    const pending = await pendingFor(storeId);
    await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 3,
      expectedStockVersion: 0, expectedPendingVersion: pending.version,
      idempotencyKey: 'rack-manager-redacted-stock-01',
    });
    const managerPage = await listRackPage(manager, { storeId, q: '', page: 1, pageSize: 10 });
    expect(managerPage.rows[0]).toMatchObject({ id: rack.id, totalItems: 3, totalVariants: 1 });
    const viewerPage = await listRackPage(viewer, { storeId, q: '', page: 1, pageSize: 10 });
    expect(viewerPage.rows[0]).toMatchObject({ id: rack.id, totalItems: 3, totalVariants: 1 });
    await expect(listRackVariantPage(manager, { storeId, q: '', page: 1, pageSize: 10 })).resolves.toMatchObject({ total: 1 });
    await expect(createRack(manager, { storeId: otherStoreId, number: 1, idempotencyKey: 'rack-manager-other-store-01' })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    /*
     * A role row stores DIRECT selections only, and `inventory.racks.manage`
     * declares `inventory.racks.view` as an allOf prerequisite. The prerequisite
     * is therefore derived automatically at session time, so the user who holds
     * only `inventory.racks.manage` can genuinely read racks — an automatically
     * included prerequisite must work when it is checked independently. It is
     * still scoped to the assigned store: the same user is refused elsewhere.
     */
    const derived = await createUserContext(prisma, { storePermissions: ['inventory.racks.manage'], storeIds: [storeId] });
    expect(derived.storeRoles[0].directPermissions?.has('inventory.racks.view')).toBe(false);
    expect(derived.storeRoles[0].permissions.has('inventory.racks.view')).toBe(true);
    expect(canInStore(derived, storeId, 'inventory.racks.view')).toBe(true);
    await expect(listRackPage(derived, { storeId, q: '', page: 1, pageSize: 10 })).resolves.toMatchObject({ rows: expect.any(Array) });
    await expect(listRackPage(derived, { storeId: otherStoreId, q: '', page: 1, pageSize: 10 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // And a user without the rack permissions at all is still refused.
    const outsider = await createUserContext(prisma, { storePermissions: ['inventory.view'], storeIds: [storeId] });
    await expect(listRackPage(outsider, { storeId, q: '', page: 1, pageSize: 10 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(createRack(outsider, { storeId, number: 2, idempotencyKey: 'rack-outsider-create-01' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('keeps rack numbers unique per store, preserves rack identity on renumber, and deletes only empty racks', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 6 });
    const movementCountBeforeRackChanges = await prisma.inventoryMovement.count();
    const balanceCountBeforeRackChanges = await prisma.inventoryBalance.count();
    const rack = await createRack(actor, { storeId, number: 1, idempotencyKey: 'rack-create-main-01' });
    const sameNumberOtherStore = await createRack(actor, { storeId: otherStoreId, number: 1, idempotencyKey: 'rack-create-other-01' });
    expect(sameNumberOtherStore.number).toBe(1);
    await expect(createRack(actor, { storeId, number: 1, idempotencyKey: 'rack-create-main-02' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(createRack(actor, { storeId, number: 1, idempotencyKey: 'rack-create-main-01' })).rejects.toMatchObject({ code: 'CONFLICT' });

    const initialPending = await pendingFor(storeId);
    await expect(applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 7,
      expectedStockVersion: 0, expectedPendingVersion: initialPending.version,
      idempotencyKey: 'rack-in-over-limit-01',
    })).rejects.toMatchObject({ code: 'CONFLICT' });
    await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 5,
      expectedStockVersion: 0, expectedPendingVersion: initialPending.version,
      idempotencyKey: 'rack-in-main-01',
    });
    const stock = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack.id, stockItemId } });
    expect(stock).toMatchObject({ quantity: 5, version: 1 });
    expect(await pendingFor(storeId)).toMatchObject({ pendingIn: 1, pendingOut: 0 });
    await expect(applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 1,
      expectedStockVersion: 0, expectedPendingVersion: initialPending.version,
      idempotencyKey: 'rack-in-stale-01',
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });

    const currentRack = await prisma.inventoryRack.findUniqueOrThrow({ where: { id: rack.id } });
    await expect(renumberRack(actor, {
      rackId: rack.id,
      number: 8,
      expectedVersion: currentRack.version,
      idempotencyKey: 'rack-renumber-nonempty-01',
    })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(deleteRack(actor, { rackId: rack.id, expectedVersion: currentRack.version, idempotencyKey: 'rack-delete-main-01' })).rejects.toMatchObject({ code: 'CONFLICT' });

    await postMovement({ source: 'AVAILABLE', destination: 'DAMAGED', quantity: 5 });
    const pendingOut = await pendingFor(storeId);
    await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'OUT', quantity: 5,
      expectedStockVersion: stock.version, expectedPendingVersion: pendingOut.version,
      idempotencyKey: 'rack-out-empty-01',
    });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack.id, stockItemId } })).toMatchObject({ quantity: 0, version: 2 });
    const afterEmpty = await prisma.inventoryRack.findUniqueOrThrow({ where: { id: rack.id } });
    const renamed = await renumberRack(actor, {
      rackId: rack.id,
      number: 8,
      expectedVersion: afterEmpty.version,
      idempotencyKey: 'rack-renumber-main-01',
    });
    expect(renamed).toMatchObject({ id: rack.id, number: 8 });
    await deleteRack(actor, { rackId: rack.id, expectedVersion: renamed.version, idempotencyKey: 'rack-delete-main-02' });
    expect(await prisma.inventoryRack.findUnique({ where: { id: rack.id } })).toBeNull();
    expect(await prisma.rackStock.count({ where: { rackId: rack.id } })).toBe(0);

    // Rack tasks and renumbering never write the inventory ledger or bucket balances.
    expect(await prisma.inventoryMovement.count()).toBe(movementCountBeforeRackChanges + 1); // Only the explicit stock-to-Damaged movement.
    expect(await prisma.inventoryBalance.count()).toBe(balanceCountBeforeRackChanges + 1); // A new Damaged bucket row.
    expect(await bucket(storeId, 'AVAILABLE')).toBe(1);
    expect(await bucket(storeId, 'DAMAGED')).toBe(5);
  });

  it('creates pending rack-in/out on On hand boundary crossings, but not Available ↔ Booked', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 8 });
    expect(await pendingFor(storeId)).toMatchObject({ pendingIn: 8, pendingOut: 0 });

    await postMovement({ source: 'AVAILABLE', destination: 'BOOKED', quantity: 3 });
    await postMovement({ source: 'BOOKED', destination: 'AVAILABLE', quantity: 1 });
    expect(await pendingFor(storeId)).toMatchObject({ pendingIn: 8, pendingOut: 0 });

    // No rack has been created. Inventory still moves normally and leaves a pull-out task.
    await postMovement({ source: 'AVAILABLE', destination: 'DAMAGED', quantity: 2 });
    expect(await pendingFor(storeId)).toMatchObject({ pendingIn: 8, pendingOut: 2 });
    expect(await bucket(storeId, 'AVAILABLE')).toBe(4);
    expect(await bucket(storeId, 'BOOKED')).toBe(2);
    expect(await bucket(storeId, 'DAMAGED')).toBe(2);
    expect(await prisma.inventoryRack.count({ where: { storeId } })).toBe(0);
  });

  it('completes pending rack work atomically without changing inventory balances or movements', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 4 });
    const rack = await createRack(actor, { storeId, number: 3, idempotencyKey: 'rack-create-task-01' });
    const initialPending = await pendingFor(storeId);
    const movementCount = await prisma.inventoryMovement.count();
    const beforeAvailable = await bucket(storeId, 'AVAILABLE');

    await applyRackTask(actor, {
      rackId: rack.id,
      stockItemId,
      task: 'IN',
      quantity: 2,
      expectedStockVersion: 0,
      expectedPendingVersion: initialPending.version,
      idempotencyKey: 'rack-task-putaway-01',
    });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack.id, stockItemId } })).toMatchObject({ quantity: 2, version: 1 });
    expect(await pendingFor(storeId)).toMatchObject({ pendingIn: 2, pendingOut: 0 });

    await postMovement({ source: 'AVAILABLE', destination: 'DAMAGED', quantity: 1 });
    const pendingOut = await pendingFor(storeId);
    const currentStock = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack.id, stockItemId } });
    await applyRackTask(actor, {
      rackId: rack.id,
      stockItemId,
      task: 'OUT',
      quantity: 1,
      expectedStockVersion: currentStock.version,
      expectedPendingVersion: pendingOut.version,
      idempotencyKey: 'rack-task-pullout-01',
    });

    await expect(applyRackTask(actor, {
      rackId: rack.id,
      stockItemId,
      task: 'OUT',
      quantity: 1,
      expectedStockVersion: currentStock.version,
      expectedPendingVersion: pendingOut.version,
      idempotencyKey: 'rack-task-pullout-01',
    })).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(await pendingFor(storeId)).toMatchObject({ pendingIn: 2, pendingOut: 0 });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack.id, stockItemId } })).toMatchObject({ quantity: 1, version: 2 });
    expect(await bucket(storeId, 'AVAILABLE')).toBe(beforeAvailable - 1);
    expect(await prisma.inventoryMovement.count()).toBe(movementCount + 1); // Only the explicit stock-to-Damaged movement.
  });

  it('uses the fixed lowest-quantity Default out plan and applies all planned rows atomically', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 10 });
    const rack5 = await createRack(actor, { storeId, number: 5, idempotencyKey: 'rack-plan-create-5-01' });
    const rack2 = await createRack(actor, { storeId, number: 2, idempotencyKey: 'rack-plan-create-2-01' });
    const rack1 = await createRack(actor, { storeId, number: 1, idempotencyKey: 'rack-plan-create-1-01' });
    let pending = await pendingFor(storeId);
    for (const [rack, quantity] of [[rack5, 3], [rack2, 3], [rack1, 4]] as const) {
      await applyRackTask(actor, {
        rackId: rack.id, stockItemId, task: 'IN', quantity,
        expectedStockVersion: 0, expectedPendingVersion: pending.version,
        idempotencyKey: `rack-plan-in-${rack.number}-01`,
      });
      pending = await pendingFor(storeId);
    }
    await postMovement({ source: 'AVAILABLE', destination: 'DAMAGED', quantity: 7 });
    pending = await pendingFor(storeId);
    const plan = await createRackOutPlan(actor, {
      storeId, stockItemId, expectedPendingVersion: pending.version, expectedPendingOut: pending.pendingOut,
    });
    expect(plan.rows.map((row) => [row.rackId, row.rackNumber, row.quantity])).toEqual([
      [rack2.id, 2, 3], [rack5.id, 5, 3], [rack1.id, 1, 1],
    ]);

    const result = await applyRackOutPlan(actor, {
      storeId,
      stockItemId,
      expectedPendingVersion: plan.expectedPendingVersion,
      expectedPendingOut: plan.expectedPendingOut,
      rows: plan.rows.map(({ rackId, quantity, expectedRackQuantity, expectedStockVersion }) => ({ rackId, quantity, expectedRackQuantity, expectedStockVersion })),
      idempotencyKey: 'rack-plan-apply-all-01',
    });
    expect(result).toMatchObject({ applied: 7, pendingOutRemaining: 0 });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack2.id, stockItemId } })).toMatchObject({ quantity: 0 });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack5.id, stockItemId } })).toMatchObject({ quantity: 0 });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack1.id, stockItemId } })).toMatchObject({ quantity: 3 });
    expect(await pendingFor(storeId)).toMatchObject({ pendingIn: 0, pendingOut: 0 });
    expect(await bucket(storeId, 'AVAILABLE')).toBe(3);
    expect(await bucket(storeId, 'DAMAGED')).toBe(7);
  });

  it('rejects a stale fixed pick plan before changing any of its remaining rows', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 8 });
    const rack1 = await createRack(actor, { storeId, number: 1, idempotencyKey: 'rack-stale-plan-create-1' });
    const rack2 = await createRack(actor, { storeId, number: 2, idempotencyKey: 'rack-stale-plan-create-2' });
    const rack3 = await createRack(actor, { storeId, number: 3, idempotencyKey: 'rack-stale-plan-create-3' });
    let pending = await pendingFor(storeId);
    await applyRackTask(actor, { rackId: rack1.id, stockItemId, task: 'IN', quantity: 3, expectedStockVersion: 0, expectedPendingVersion: pending.version, idempotencyKey: 'rack-stale-plan-in-1' });
    pending = await pendingFor(storeId);
    await applyRackTask(actor, { rackId: rack2.id, stockItemId, task: 'IN', quantity: 5, expectedStockVersion: 0, expectedPendingVersion: pending.version, idempotencyKey: 'rack-stale-plan-in-2' });
    await postMovement({ source: 'AVAILABLE', destination: 'DAMAGED', quantity: 4 });
    pending = await pendingFor(storeId);
    const plan = await createRackOutPlan(actor, { storeId, stockItemId, expectedPendingVersion: pending.version, expectedPendingOut: pending.pendingOut });
    const rack2Stock = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack2.id, stockItemId } });
    await transferRackStock(actor, {
      storeId, rackAId: rack2.id, rackBId: rack3.id,
      moves: [{
        stockItemId, fromRackId: rack2.id, toRackId: rack3.id, quantity: 1,
        expectedRackAQuantity: rack2Stock.quantity, expectedRackAVersion: rack2Stock.version,
        expectedRackBQuantity: 0, expectedRackBVersion: 0,
      }],
      idempotencyKey: 'rack-stale-plan-rebalance',
    });
    const beforeStalePlan = await prisma.rackStock.findMany({ where: { rackId: { in: [rack1.id, rack2.id, rack3.id] }, stockItemId }, orderBy: { rackId: 'asc' } });
    const pendingBeforeStalePlan = await pendingFor(storeId);

    await expect(applyRackOutPlan(actor, {
      storeId,
      stockItemId,
      expectedPendingVersion: plan.expectedPendingVersion,
      expectedPendingOut: plan.expectedPendingOut,
      rows: plan.rows.map(({ rackId, quantity, expectedRackQuantity, expectedStockVersion }) => ({ rackId, quantity, expectedRackQuantity, expectedStockVersion })),
      idempotencyKey: 'rack-stale-plan-apply',
    })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.rackStock.findMany({ where: { rackId: { in: [rack1.id, rack2.id, rack3.id] }, stockItemId }, orderBy: { rackId: 'asc' } })).toEqual(beforeStalePlan);
    expect(await pendingFor(storeId)).toEqual(pendingBeforeStalePlan);
  });

  it('transfers net stock atomically between two racks without changing buckets or pending work', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 8 });
    const rackA = await createRack(actor, { storeId, number: 10, idempotencyKey: 'rack-transfer-create-a' });
    const rackB = await createRack(actor, { storeId, number: 11, idempotencyKey: 'rack-transfer-create-b' });
    let pending = await pendingFor(storeId);
    await applyRackTask(actor, { rackId: rackA.id, stockItemId, task: 'IN', quantity: 6, expectedStockVersion: 0, expectedPendingVersion: pending.version, idempotencyKey: 'rack-transfer-in-a' });
    pending = await pendingFor(storeId);
    await applyRackTask(actor, { rackId: rackB.id, stockItemId, task: 'IN', quantity: 2, expectedStockVersion: 0, expectedPendingVersion: pending.version, idempotencyKey: 'rack-transfer-in-b' });
    const pendingBefore = await pendingFor(storeId);
    const movementCount = await prisma.inventoryMovement.count();
    const available = await bucket(storeId, 'AVAILABLE');
    const stockA = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackA.id, stockItemId } });
    const stockB = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackB.id, stockItemId } });
    const transferSnapshot = {
      expectedRackAQuantity: stockA.quantity,
      expectedRackAVersion: stockA.version,
      expectedRackBQuantity: stockB.quantity,
      expectedRackBVersion: stockB.version,
    };

    await transferRackStock(actor, {
      storeId, rackAId: rackA.id, rackBId: rackB.id,
      moves: [{ stockItemId, fromRackId: rackA.id, toRackId: rackB.id, quantity: 2, ...transferSnapshot }],
      idempotencyKey: 'rack-transfer-net-01',
    });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackA.id, stockItemId } })).toMatchObject({ quantity: 4 });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackB.id, stockItemId } })).toMatchObject({ quantity: 4 });
    expect(await pendingFor(storeId)).toEqual(pendingBefore);
    expect(await bucket(storeId, 'AVAILABLE')).toBe(available);
    expect(await prisma.inventoryMovement.count()).toBe(movementCount);
    await expect(transferRackStock(actor, {
      storeId, rackAId: rackA.id, rackBId: rackB.id,
      moves: [{ stockItemId, fromRackId: rackA.id, toRackId: rackB.id, quantity: 1, ...transferSnapshot }],
      idempotencyKey: 'rack-transfer-stale-snapshot-01',
    })).rejects.toMatchObject({ code: 'CONFLICT' });

    const currentA = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackA.id, stockItemId } });
    const currentB = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackB.id, stockItemId } });
    await expect(transferRackStock(actor, {
      storeId, rackAId: rackA.id, rackBId: rackB.id,
      moves: [{
        stockItemId, fromRackId: rackA.id, toRackId: rackB.id, quantity: 5,
        expectedRackAQuantity: currentA.quantity, expectedRackAVersion: currentA.version,
        expectedRackBQuantity: currentB.quantity, expectedRackBVersion: currentB.version,
      }],
      idempotencyKey: 'rack-transfer-overdraw-01',
    })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackA.id, stockItemId } })).toMatchObject({ quantity: 4 });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackB.id, stockItemId } })).toMatchObject({ quantity: 4 });
  });

  it('queues source rack-out and destination rack-in for cross-store transfers', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 5 });
    const result = await createTransfer(actor, {
      fromStoreId: storeId,
      toStoreId: otherStoreId,
      transferDate: null,
      note: 'Rack pending integration test',
      lines: [{ stockItemId, quantity: 2 }],
      idempotencyKey: 'rack-transfer-0001',
    });
    expect(result.id).toBeTruthy();
    expect(await pendingFor(storeId)).toMatchObject({ pendingIn: 5, pendingOut: 2 });
    expect(await pendingFor(otherStoreId)).toMatchObject({ pendingIn: 2, pendingOut: 0 });
    expect(await bucket(storeId, 'AVAILABLE')).toBe(3);
    expect(await bucket(otherStoreId, 'AVAILABLE')).toBe(2);
  });

  it('rolls pending rack quantities back when the inventory transaction fails', async () => {
    await expect(withTransaction(async (tx) => {
      await applyMovements(tx, [movement({ source: 'NULL', destination: 'AVAILABLE', quantity: 7 })], movementContext);
      throw new Error('rollback rack change');
    })).rejects.toThrow('rollback rack change');

    expect(await prisma.rackPending.count()).toBe(0);
    expect(await prisma.inventoryBalance.count()).toBe(0);
    expect(await prisma.inventoryMovement.count()).toBe(0);
  });

  it('returns paged rack and variant summaries without combining rack stock into bucket totals', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 6 });
    const rack = await createRack(actor, { storeId, number: 12, idempotencyKey: 'rack-create-read-01' });
    const pending = await pendingFor(storeId);
    await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 4,
      expectedStockVersion: 0, expectedPendingVersion: pending.version,
      idempotencyKey: 'rack-in-read-01',
    });
    const rackPage = await listRackPage(actor, { storeId, q: '12', page: 1, pageSize: 10 });
    expect(rackPage.rows[0]).toMatchObject({ id: rack.id, totalItems: 4, totalVariants: 1 });
    const variantPage = await listRackVariantPage(actor, { storeId, q: 'Rack item', page: 1, pageSize: 10 });
    expect(variantPage.rows.find((item) => item.id === stockItemId)).toMatchObject({ onHand: 6, rackCount: 1, pendingIn: 2 });
    expect(await bucket(storeId, 'AVAILABLE')).toBe(6);
  });
});

/*
 * Rack management validation and the wording staff see. The rules themselves
 * are unchanged — unique rack numbers within a store, and only an empty rack
 * may be renumbered or deleted — and are asserted here against the real
 * commands rather than the mocked UI.
 */
describe('rack management rules enforced on the server', () => {
  it('rejects a duplicate rack number in the same store but allows it in another', async () => {
    await createRack(actor, { storeId, number: 5, idempotencyKey: 'rack-dup-1' });
    await expect(createRack(actor, { storeId, number: 5, idempotencyKey: 'rack-dup-2' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    // The same number is fine in a different store.
    await expect(createRack(actor, { storeId: otherStoreId, number: 5, idempotencyKey: 'rack-dup-3' }))
      .resolves.toMatchObject({ number: 5 });
  });

  it('protects an occupied rack from both renumbering and deletion', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 4 });
    const rack = await createRack(actor, { storeId, number: 9, idempotencyKey: 'rack-occupied-1' });
    const pending = await pendingFor(storeId);
    await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 2,
      expectedPendingVersion: pending.version, idempotencyKey: 'rack-occupied-in',
    });
    const current = await prisma.inventoryRack.findUniqueOrThrow({ where: { id: rack.id } });

    const renumberError = await renumberRack(actor, {
      rackId: rack.id, number: 10, expectedVersion: current.version, idempotencyKey: 'rack-occupied-renumber',
    }).catch((error) => error);
    expect(renumberError).toMatchObject({ code: 'CONFLICT' });
    expect(String(renumberError.message)).toContain('Only empty racks can be renumbered');
    expect(String(renumberError.message)).not.toContain(rack.id);

    const deleteError = await deleteRack(actor, {
      rackId: rack.id, expectedVersion: current.version, idempotencyKey: 'rack-occupied-delete',
    }).catch((error) => error);
    expect(deleteError).toMatchObject({ code: 'CONFLICT' });
    expect(String(deleteError.message)).toContain('still contains stock');
    // The rack is untouched.
    expect(await prisma.inventoryRack.findUnique({ where: { id: rack.id } })).not.toBeNull();
    expect((await prisma.inventoryRack.findUniqueOrThrow({ where: { id: rack.id } })).number).toBe(9);
  });

  it('allows renumbering and deletion once the rack is emptied', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 3 });
    const rack = await createRack(actor, { storeId, number: 9, idempotencyKey: 'rack-empty-1' });
    let pending = await pendingFor(storeId);
    await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 3,
      expectedPendingVersion: pending.version, idempotencyKey: 'rack-empty-in',
    });
    let current = await prisma.inventoryRack.findUniqueOrThrow({ where: { id: rack.id } });
    await expect(deleteRack(actor, { rackId: rack.id, expectedVersion: current.version, idempotencyKey: 'rack-empty-delete-1' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });

    // Take everything back out of the rack.
    const stock = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack.id, stockItemId } });
    await prisma.rackPending.updateMany({ where: { storeId, stockItemId }, data: { pendingOut: 3 } });
    pending = await pendingFor(storeId);
    await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'OUT', quantity: 3,
      expectedStockVersion: stock.version, expectedPendingVersion: pending.version,
      idempotencyKey: 'rack-empty-out',
    });

    current = await prisma.inventoryRack.findUniqueOrThrow({ where: { id: rack.id } });
    const renumbered = await renumberRack(actor, {
      rackId: rack.id, number: 11, expectedVersion: current.version, idempotencyKey: 'rack-empty-renumber',
    });
    expect(renumbered.number).toBe(11);
    await expect(deleteRack(actor, { rackId: rack.id, expectedVersion: renumbered.version, idempotencyKey: 'rack-empty-delete-2' }))
      .resolves.toBeTruthy();
    expect(await prisma.inventoryRack.findUnique({ where: { id: rack.id } })).toBeNull();
  });
});

describe('partial rack assignments', () => {
  it('leaves the remainder pending and returns the new remaining quantity and version', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 10 });
    const rack = await createRack(actor, { storeId, number: 3, idempotencyKey: 'rack-partial-1' });
    let pending = await pendingFor(storeId);
    expect(pending.pendingIn).toBe(10);

    const first = await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 4,
      expectedPendingVersion: pending.version, idempotencyKey: 'rack-partial-in-1',
    });
    // A partial assignment reports what is left rather than completing the task.
    expect(first).toMatchObject({ quantity: 4, pendingRemaining: 6 });
    expect(first.pendingVersion).toBeGreaterThan(pending.version);

    pending = await pendingFor(storeId);
    expect(pending.pendingIn).toBe(6);
    const second = await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 6,
      expectedPendingVersion: pending.version, idempotencyKey: 'rack-partial-in-2',
    });
    // The final assignment completes the task.
    expect(second.pendingRemaining).toBe(0);
    expect((await pendingFor(storeId)).pendingIn).toBe(0);
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack.id, stockItemId } })).toMatchObject({ quantity: 10 });
    // Inventory buckets are untouched by either assignment.
    expect(await bucket(storeId, 'AVAILABLE')).toBe(10);
  });

  it('refuses an assignment larger than the pending quantity without changing anything', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 3 });
    const rack = await createRack(actor, { storeId, number: 3, idempotencyKey: 'rack-over-1' });
    const pending = await pendingFor(storeId);
    const error = await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 9,
      expectedPendingVersion: pending.version, idempotencyKey: 'rack-over-in',
    }).catch((caught) => caught);
    expect(error).toMatchObject({ code: 'CONFLICT' });
    expect(String(error.message)).toContain('Only 3 units are currently pending rack-in');
    expect((await pendingFor(storeId)).pendingIn).toBe(3);
    expect(await prisma.rackStock.count({ where: { rackId: rack.id } })).toBe(0);
  });

  it('still rejects a stale pending version', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 5 });
    const rack = await createRack(actor, { storeId, number: 3, idempotencyKey: 'rack-stale-1' });
    const pending = await pendingFor(storeId);
    await applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 1,
      expectedPendingVersion: pending.version, idempotencyKey: 'rack-stale-in-1',
    });
    // Replaying the old version is refused rather than silently applied.
    await expect(applyRackTask(actor, {
      rackId: rack.id, stockItemId, task: 'IN', quantity: 1,
      expectedPendingVersion: pending.version, idempotencyKey: 'rack-stale-in-2',
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });
});

describe('rack error messages contain no database IDs', () => {
  it('reports a stale transfer snapshot in plain words', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 6 });
    const rackA = await createRack(actor, { storeId, number: 1, idempotencyKey: 'rack-msg-a' });
    const rackB = await createRack(actor, { storeId, number: 2, idempotencyKey: 'rack-msg-b' });
    const pending = await pendingFor(storeId);
    await applyRackTask(actor, {
      rackId: rackA.id, stockItemId, task: 'IN', quantity: 6,
      expectedPendingVersion: pending.version, idempotencyKey: 'rack-msg-in',
    });
    const stockA = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackA.id, stockItemId } });

    const error = await transferRackStock(actor, {
      storeId, rackAId: rackA.id, rackBId: rackB.id,
      moves: [{
        stockItemId, fromRackId: rackA.id, toRackId: rackB.id, quantity: 2,
        expectedRackAQuantity: 99, expectedRackAVersion: stockA.version,
        expectedRackBQuantity: 0, expectedRackBVersion: 0,
      }],
      idempotencyKey: 'rack-msg-transfer',
    }).catch((caught) => caught);
    expect(error).toMatchObject({ code: 'CONFLICT' });
    const message = String(error.message);
    expect(message).toContain('Rack quantity changed');
    expect(message).not.toContain(stockItemId);
    expect(message).not.toContain(rackA.id);
    expect(message).not.toContain(rackB.id);
  });

  it('reports an over-large transfer in plain words', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 6 });
    const rackA = await createRack(actor, { storeId, number: 1, idempotencyKey: 'rack-msg2-a' });
    const rackB = await createRack(actor, { storeId, number: 2, idempotencyKey: 'rack-msg2-b' });
    const pending = await pendingFor(storeId);
    await applyRackTask(actor, {
      rackId: rackA.id, stockItemId, task: 'IN', quantity: 6,
      expectedPendingVersion: pending.version, idempotencyKey: 'rack-msg2-in',
    });
    const stockA = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackA.id, stockItemId } });

    const error = await transferRackStock(actor, {
      storeId, rackAId: rackA.id, rackBId: rackB.id,
      moves: [{
        stockItemId, fromRackId: rackA.id, toRackId: rackB.id, quantity: 4,
        expectedRackAQuantity: stockA.quantity, expectedRackAVersion: stockA.version,
        expectedRackBQuantity: 0, expectedRackBVersion: 0,
      }],
      idempotencyKey: 'rack-msg2-transfer',
    }).catch((caught) => caught);
    // The source rack genuinely has 6, so this succeeds — assert the happy path
    // here and the shortage wording separately below.
    expect(error).toMatchObject({ movedUnits: 4 });

    const stockB = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rackB.id, stockItemId } });
    const shortageError = await transferRackStock(actor, {
      storeId, rackAId: rackA.id, rackBId: rackB.id,
      moves: [{
        stockItemId, fromRackId: rackB.id, toRackId: rackA.id, quantity: 9,
        expectedRackAQuantity: 2, expectedRackAVersion: stockA.version + 1,
        expectedRackBQuantity: stockB.quantity, expectedRackBVersion: stockB.version,
      }],
      idempotencyKey: 'rack-msg2-transfer-2',
    }).catch((caught) => caught);
    const message = String(shortageError.message);
    expect(message).toContain('remain in the source rack');
    expect(message).not.toContain(stockItemId);
  });
});

describe('rack label printing queries', () => {
  it('lists racks from EVERY authorized store, not just one, with search and pagination', async () => {
    for (const number of [1, 2, 3]) {
      await createRack(actor, { storeId, number, idempotencyKey: unique('rack-label-a') });
    }
    await createRack(actor, { storeId: otherStoreId, number: 10, idempotencyKey: unique('rack-label-b') });

    const superAdminResult = await searchRackLabelRacks(actor, { page: 1 });
    expect(superAdminResult.total).toBe(4);
    expect(superAdminResult.rows.map((row) => row.number)).toEqual([1, 2, 3, 10]);
    expect(new Set(superAdminResult.rows.map((row) => row.storeName)).size).toBe(2);

    const filtered = await searchRackLabelRacks(actor, { q: '1', page: 1 });
    expect(filtered.rows.map((row) => row.number)).toEqual([1, 10]);

    const paginated = await searchRackLabelRacks(actor, { page: 2, pageSize: 2 });
    expect(paginated.pageCount).toBe(2);
    expect(paginated.rows.map((row) => row.number)).toEqual([3, 10]);
  });

  it('narrows results to the stores the caller holds inventory.racks.view in', async () => {
    await createRack(actor, { storeId, number: 1, idempotencyKey: unique('rack-label-scope') });
    await createRack(actor, { storeId: otherStoreId, number: 2, idempotencyKey: unique('rack-label-scope-2') });

    const viewer = await createUserContext(prisma, { storePermissions: ['inventory.racks.view'], storeIds: [storeId] });
    const visible = await searchRackLabelRacks(viewer, { page: 1 });
    expect(visible.total).toBe(1);
    expect(visible.rows[0]).toMatchObject({ number: 1, storeName: visible.rows[0].storeName });

    // A store filter outside the caller's authorized set is refused outright.
    const outside = await searchRackLabelRacks(viewer, { page: 1, storeId: otherStoreId }).catch((error) => error);
    expect(outside).toBeInstanceOf(ForbiddenError);

    // Without rack-view in any store the module is unreachable.
    const member = await createUserContext(prisma, { storePermissions: ['inventory.view'], storeIds: [storeId] });
    const denied = await searchRackLabelRacks(member, { page: 1 }).catch((error) => error);
    expect(denied).toBeInstanceOf(ForbiddenError);
  });

  it('resolves the ENTIRE matching set for Select All — beyond one page', async () => {
    for (let number = 1; number <= 30; number += 1) {
      await createRack(actor, { storeId, number, idempotencyKey: unique('rack-label-all') });
    }
    const page = await searchRackLabelRacks(actor, { page: 1, pageSize: 24 });
    expect(page.rows).toHaveLength(24);
    expect(page.total).toBe(30);

    const all = await listAllRackLabelRacks(actor, {});
    expect(all.racks).toHaveLength(30);
    expect(all.racks[0]).toMatchObject({ number: 1 });
    expect(all.racks.map((rack) => rack.number)).toEqual([...Array.from({ length: 30 }, (_, index) => index + 1)]);

    // The search narrows the Select All set the same way it narrows the page.
    const filtered = await listAllRackLabelRacks(actor, { q: '2' });
    expect(filtered.racks.map((rack) => rack.number)).toEqual([2, 12, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29]);
  });
});
