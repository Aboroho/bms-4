import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createCategory, createPurchaseMovementReference, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { applyMovements } from '@/features/inventory/service';
import { applyRackTask, createRack, deleteRack, getRackWorkspace, renumberRack, setRackStock } from '@/features/inventory/racks';
import { createTransfer } from '@/features/inventory/transfers';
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
  actor = await createUserContext(prisma, { isAdministrator: true });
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

    const manager = await createUserContext(prisma, { permissions: ['inventory.racks.manage'], storeIds: [storeId] });
    const rack = await createRack(manager, { storeId, number: 1, idempotencyKey: 'rack-manager-create-01' });
    expect(rack.number).toBe(1);
    await expect(createRack(manager, { storeId: otherStoreId, number: 1, idempotencyKey: 'rack-manager-other-store-01' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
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

    await expect(setRackStock(actor, {
      rackId: rack.id,
      stockItemId,
      quantity: 7,
      expectedVersion: 0,
      idempotencyKey: 'rack-stock-over-limit-01',
    })).rejects.toMatchObject({ code: 'CONFLICT' });
    const stock = await setRackStock(actor, {
      rackId: rack.id,
      stockItemId,
      quantity: 5,
      expectedVersion: 0,
      idempotencyKey: 'rack-stock-main-01',
    });
    expect(stock).toMatchObject({ quantity: 5, version: 1, pendingInApplied: 5 });
    expect(await pendingFor(storeId)).toMatchObject({ pendingIn: 1, pendingOut: 0 });
    await expect(setRackStock(actor, {
      rackId: rack.id,
      stockItemId,
      quantity: 4,
      expectedVersion: 0,
      idempotencyKey: 'rack-stock-stale-01',
    })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    const stockRowBefore = await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack.id, stockItemId } });
    const currentRack = await prisma.inventoryRack.findUniqueOrThrow({ where: { id: rack.id } });

    const renamed = await renumberRack(actor, {
      rackId: rack.id,
      number: 8,
      expectedVersion: currentRack.version,
      idempotencyKey: 'rack-renumber-main-01',
    });
    expect(renamed).toMatchObject({ id: rack.id, number: 8 });
    expect(await prisma.rackStock.findFirstOrThrow({ where: { rackId: rack.id, stockItemId } })).toMatchObject({ id: stockRowBefore.id, quantity: 5 });
    await expect(deleteRack(actor, { rackId: rack.id, expectedVersion: renamed.version, idempotencyKey: 'rack-delete-main-01' })).rejects.toMatchObject({ code: 'CONFLICT' });

    const emptied = await setRackStock(actor, {
      rackId: rack.id,
      stockItemId,
      quantity: 0,
      expectedVersion: stock.version,
      idempotencyKey: 'rack-stock-main-02',
    });
    const afterEmpty = await prisma.inventoryRack.findUniqueOrThrow({ where: { id: rack.id } });
    expect(emptied.quantity).toBe(0);
    await deleteRack(actor, { rackId: rack.id, expectedVersion: afterEmpty.version, idempotencyKey: 'rack-delete-main-02' });
    expect(await prisma.inventoryRack.findUnique({ where: { id: rack.id } })).toBeNull();
    expect(await prisma.rackStock.count({ where: { rackId: rack.id } })).toBe(0);

    // Direct rack changes and renumbering did not write the inventory ledger or alter bucket balances.
    expect(await prisma.inventoryMovement.count()).toBe(movementCountBeforeRackChanges);
    expect(await prisma.inventoryBalance.count()).toBe(balanceCountBeforeRackChanges);
    expect(await bucket(storeId, 'AVAILABLE')).toBe(6);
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

  it('returns physical rack counts and On hand values without combining rack stock into bucket totals', async () => {
    await postMovement({ source: 'NULL', destination: 'AVAILABLE', quantity: 6 });
    const rack = await createRack(actor, { storeId, number: 12, idempotencyKey: 'rack-create-read-01' });
    await setRackStock(actor, {
      rackId: rack.id,
      stockItemId,
      quantity: 4,
      expectedVersion: 0,
      idempotencyKey: 'rack-stock-read-01',
    });
    const workspace = await getRackWorkspace(storeId);
    expect(workspace.racks[0]?.stockRows[0]).toMatchObject({ quantity: 4, stockItemId });
    expect(workspace.items.find((item) => item.id === stockItemId)?.onHand).toBe(6);
    expect(await bucket(storeId, 'AVAILABLE')).toBe(6);
  });
});
