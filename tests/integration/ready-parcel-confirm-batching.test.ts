import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createPurchaseMovementReference, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { applyMovements, applyRackTask, confirmReadyParcelBatch, createRack, setReadyParcelDecision, startReadyParcelBatch } from '@/features/inventory/server';

/**
 * §8 batched Ready Parcel rack-out equivalence. Confirming a batch applies
 * every entry's rack pull through one transaction-scoped batched operation;
 * the observable result must match sequential single-pull application:
 * rack quantity drains by the summed pulls, rack-stock version advances by
 * the number of slices, the rack version advances by its slice count, one
 * READY_PARCEL_RACK_OUT activity lands per entry group, and a stale
 * allocation refuses the whole confirm with nothing moved.
 */

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
const movementContext = { actorId: 'rp-batch', actorName: 'RP Batch Test', isSystem: true };

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  actor = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma)).id;
});

/** One product fully racked-in, `orderCount` ready orders of qty 1, batch started. */
async function seedBatch(stockQuantity: number, orderCount: number) {
  const category = await createCategory(prisma);
  const product = await createProduct(actor, {
    title: unique('Canvas bag'),
    baseSku: unique('RPB').toUpperCase(),
    productType: 'REGULAR',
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
    variants: [],
  });
  const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: product.id } });
  const stockItemId = item.id;

  const rack = await createRack(actor, { storeId, number: 7, idempotencyKey: unique('rack') });
  const reference = await createPurchaseMovementReference(prisma, { storeId, stockItemId, quantity: stockQuantity });
  await prisma.$transaction((tx) => applyMovements(tx, [{
    stockItemId, sourceBucket: 'NULL', destinationBucket: 'AVAILABLE',
    sourceStoreId: null, destinationStoreId: storeId, quantity: stockQuantity,
    type: 'INVENTORY_ADJUSTMENT', referenceType: 'PURCHASE', referenceId: reference.purchaseId,
    purchaseLineId: reference.purchaseLineId, reason: 'batching test seed',
  }], movementContext));
  const pending = await prisma.rackPending.findFirstOrThrow({ where: { storeId, stockItemId } });
  await applyRackTask(actor, {
    rackId: rack.id, stockItemId, task: 'IN', quantity: pending.pendingIn,
    expectedPendingVersion: pending.version, idempotencyKey: unique('idem-rackin'),
  });

  const orderIds: string[] = [];
  for (let index = 0; index < orderCount; index += 1) {
    const order = await prisma.order.create({
      data: {
        code: unique('ORD-RPB').toUpperCase(), storeId, orderDate: new Date(), status: 'READY_TO_DISPATCH',
        customerName: 'Batching customer', customerPhone: '01700000000',
        lines: { create: [{
          stockItemId, position: 0, productTitle: item.title, variantLabel: null, sku: item.sku,
          productType: 'REGULAR', listPrice: '500.00', quantity: 1,
          unitPrice: '500.00', lineTotal: '500.00', status: 'READY_TO_DISPATCH',
        }] },
      },
    });
    orderIds.push(order.id);
  }

  const started = await startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('rp-start') });
  const entries = await prisma.readyParcelBatchOrder.findMany({
    where: { batchId: started.batchId },
    orderBy: { sequence: 'asc' },
  });
  return { stockItemId, rackId: rack.id, batchId: started.batchId, orderIds, entries };
}

async function freshBatch(batchId: string) {
  return prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batchId } });
}

async function decideAllPackaged(batchId: string, entries: Array<{ id: string; version: number }>) {
  for (const entry of entries) {
    const batch = await freshBatch(batchId);
    const current = await prisma.readyParcelBatchOrder.findUniqueOrThrow({ where: { id: entry.id } });
    await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entry.id,
      expectedEntryVersion: current.version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    });
  }
}

describe('batched ready-parcel confirm rack-outs', () => {
  it('drains the rack once through the grouped pulls with sequential-equivalent versions and activities', async () => {
    const { stockItemId, rackId, batchId, orderIds, entries } = await seedBatch(10, 3);
    await decideAllPackaged(batchId, entries);

    const rackStockBefore = await prisma.rackStock.findFirstOrThrow({ where: { rackId, stockItemId } });
    const rackBefore = await prisma.inventoryRack.findFirstOrThrow({ where: { id: rackId } });
    expect(rackStockBefore.quantity).toBe(10);

    const batch = await freshBatch(batchId);
    await confirmReadyParcelBatch(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, idempotencyKey: unique('rp-confirm'),
    });

    expect((await freshBatch(batchId)).status).toBe('COMPLETED');

    // 3 slices of 1 unit from the same rack: quantity -3, version +3 (the
    // sequential total), rack version +3.
    const rackStockAfter = await prisma.rackStock.findFirstOrThrow({ where: { rackId, stockItemId } });
    expect(rackStockAfter.quantity).toBe(7);
    expect(rackStockAfter.version).toBe(rackStockBefore.version + 3);
    const rackAfter = await prisma.inventoryRack.findFirstOrThrow({ where: { id: rackId } });
    expect(rackAfter.version).toBe(rackBefore.version + 3);

    // Orders are PACKAGED and carry the packagedAt stamp (§12 reads it).
    for (const orderId of orderIds) {
      const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
      expect(order.status).toBe('PACKAGED');
      expect(order.packagedAt).not.toBeNull();
    }

    // One activity per entry group, each recording its single 1-unit pull.
    const activities = await prisma.activityLog.findMany({
      where: { action: 'READY_PARCEL_RACK_OUT', entityId: stockItemId },
      select: { afterData: true },
    });
    expect(activities).toHaveLength(3);
    const appliedTotal = activities.reduce((sum, row) => {
      const data = row.afterData as { applied?: number } | null;
      return sum + (data?.applied ?? 0);
    }, 0);
    expect(appliedTotal).toBe(3);
  });

  it('refuses the whole confirm when rack stock moved after the decisions, moving nothing', async () => {
    const { stockItemId, rackId, batchId, orderIds, entries } = await seedBatch(10, 2);
    await decideAllPackaged(batchId, entries);

    // Drain 2 units behind the batch's back (as a completed rack task by
    // another actor would): the frozen allocation's expected
    // versions/quantities no longer match live rack stock.
    await prisma.rackStock.updateMany({
      where: { rackId, stockItemId },
      data: { quantity: { decrement: 2 }, version: { increment: 1 } },
    });
    const rackAfterInterference = await prisma.rackStock.findFirstOrThrow({ where: { rackId, stockItemId } });

    const batch = await freshBatch(batchId);
    await expect(confirmReadyParcelBatch(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, idempotencyKey: unique('rp-confirm'),
    })).rejects.toMatchObject({ code: 'CONFLICT' });

    // Nothing from the confirm landed: rack untouched by it, orders not packaged.
    const rackFinal = await prisma.rackStock.findFirstOrThrow({ where: { rackId, stockItemId } });
    expect(rackFinal.quantity).toBe(rackAfterInterference.quantity);
    expect(rackFinal.version).toBe(rackAfterInterference.version);
    expect((await freshBatch(batchId)).status).toBe('IN_PROGRESS');
    for (const orderId of orderIds) {
      expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('READY_TO_DISPATCH');
    }
    expect(await prisma.activityLog.count({ where: { action: 'READY_PARCEL_RACK_OUT', entityId: stockItemId } })).toBe(0);
  });
});
