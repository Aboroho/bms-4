import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { applyMovements, createRack, applyRackTask, listReadyParcelBatchHistory, getReadyParcelLandingData, loadReadyParcelWorkspace, startReadyParcelBatch } from '@/features/inventory/server';
import { createTestClient } from './setup';

/**
 * Ready Parcel batch start must refuse when the eligible orders need stock that
 * still has rack work outstanding — and must refuse for the right reasons only.
 *
 * The important distinction this file pins: pending rack work on a product the
 * batch actually needs blocks it, while pending work on anything else in the
 * same store is irrelevant and must not. The check is repeated inside the
 * batch-start transaction, so a change made between page load and pressing
 * Start is still caught.
 */

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;

const movementContext = { actorId: 'rp-actor', actorName: 'RP Test', isSystem: true };

beforeAll(async () => { prisma = createTestClient(); });
afterAll(async () => { await prisma.$disconnect(); });

beforeEach(async () => {
  await resetDatabase(prisma);
  actor = await createUserContext(prisma, { isSuperAdmin: true });
  const store = await createStore(prisma);
  storeId = store.id;
});

/** Creates a product with one stock item and returns its identity. */
async function makeProduct(name: string) {
  const category = await createCategory(prisma);
  const sku = unique('RP').toUpperCase();
  const product = await createProduct(actor, {
    title: name,
    baseSku: sku,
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
  const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: product.id } });
  return { productId: product.id, stockItemId: stockItem.id, sku: stockItem.sku, title: stockItem.title };
}

/** An order that is ready to dispatch and therefore eligible for a batch. */
async function makeReadyOrder(store: string, items: Array<{ stockItemId: string; sku: string; title: string; quantity: number }>) {
  const order = await prisma.order.create({
    data: {
      code: unique('ORD-RP').toUpperCase(),
      storeId: store,
      orderDate: new Date(),
      status: 'READY_TO_DISPATCH',
      customerName: 'Ready Parcel customer',
      customerPhone: '01700000000',
      lines: {
        create: items.map((item, index) => ({
          stockItemId: item.stockItemId,
          position: index,
          productTitle: item.title,
          variantLabel: null,
          sku: item.sku,
          productType: 'REGULAR' as const,
          listPrice: '500.00',
          quantity: item.quantity,
          unitPrice: '500.00',
          lineTotal: '500.00',
          status: 'READY_TO_DISPATCH' as const,
        })),
      },
    },
  });
  return order;
}

/** Puts stock into On hand and creates the resulting pending rack-in work. */
async function stockIntoOnHand(stockItemId: string, quantity: number, targetStore = storeId) {
  const reference = await createPurchaseMovementReferenceFor(targetStore, stockItemId, quantity);
  await prisma.$transaction((tx) => applyMovements(tx, [{
    stockItemId,
    sourceBucket: 'NULL',
    destinationBucket: 'AVAILABLE',
    sourceStoreId: null,
    destinationStoreId: targetStore,
    quantity,
    type: 'INVENTORY_ADJUSTMENT',
    referenceType: 'PURCHASE',
    referenceId: reference.purchaseId,
    purchaseLineId: reference.purchaseLineId,
    reason: 'Ready Parcel integration test',
  }], movementContext));
}

async function createPurchaseMovementReferenceFor(store: string, stockItemId: string, quantity: number) {
  const { createPurchaseMovementReference } = await import('../helpers/factories');
  return createPurchaseMovementReference(prisma, { storeId: store, stockItemId, quantity });
}

/** Clears pending rack-in by putting the whole quantity into a rack. */
async function rackInEverything(stockItemId: string, rackId: string, targetStore = storeId) {
  const pending = await prisma.rackPending.findFirstOrThrow({ where: { storeId: targetStore, stockItemId } });
  await applyRackTask(actor, {
    rackId,
    stockItemId,
    task: 'IN',
    quantity: pending.pendingIn,
    expectedPendingVersion: pending.version,
    idempotencyKey: unique('idem-rackin'),
  });
}

describe('pending rack work blocks Ready Parcel batch creation', () => {
  it('blocks the start and names the product and SKU when a required item has pending rack-in', async () => {
    const bag = await makeProduct('Canvas bag');
    await stockIntoOnHand(bag.stockItemId, 5);           // creates pending rack-in 5
    await makeReadyOrder(storeId, [{ ...bag, quantity: 2 }]);

    // The page warns before the user presses Start.
    const page = await getReadyParcelLandingData(actor, storeId);
    expect(page.canStart).toBe(true);
    expect(page.startReadiness.blocked).toBe(true);
    expect(page.startReadiness.blockers).toHaveLength(1);
    expect(page.startReadiness.blockers[0]).toMatchObject({
      productName: 'Canvas bag', sku: bag.sku, pendingIn: 5, pendingOut: 0,
    });
    expect(page.startReadiness.pendingInHref).toContain('/inventory/racks/pending');
    expect(page.startReadiness.pendingInHref).toContain(`task=IN`);
    expect(page.startReadiness.pendingInHref).toContain(bag.sku);

    // And the command itself refuses.
    await expect(startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start') }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.readyParcelBatch.count({ where: { storeId } })).toBe(0);
  });

  it('reports a staff-friendly message containing the product name and SKU but no database ID', async () => {
    const bag = await makeProduct('Canvas bag');
    await stockIntoOnHand(bag.stockItemId, 5);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 2 }]);

    const error = await startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start') }).catch((caught) => caught);
    const message = String(error?.message ?? '');
    expect(message).toContain('Canvas bag');
    expect(message).toContain(bag.sku);
    expect(message).not.toContain(bag.stockItemId);
    expect(message).not.toContain(storeId);
  });

  it('blocks on pending rack-out for a required item as well', async () => {
    const bag = await makeProduct('Canvas bag');
    await stockIntoOnHand(bag.stockItemId, 4);
    const rack = await createRack(actor, { storeId, number: 1, idempotencyKey: unique('idem-rack') });
    await rackInEverything(bag.stockItemId, rack.id);   // rack-in cleared
    // Rack-out work appears when booked stock is prepared for dispatch.
    await prisma.rackPending.updateMany({ where: { storeId, stockItemId: bag.stockItemId }, data: { pendingOut: 3 } });
    await makeReadyOrder(storeId, [{ ...bag, quantity: 1 }]);

    const page = await getReadyParcelLandingData(actor, storeId);
    expect(page.startReadiness.blocked).toBe(true);
    expect(page.startReadiness.blockers[0]).toMatchObject({ pendingIn: 0, pendingOut: 3 });
    expect(page.startReadiness.pendingOutHref).toContain('task=OUT');
    await expect(startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start') }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('does NOT block when the only pending rack work belongs to an unrelated product', async () => {
    const bag = await makeProduct('Canvas bag');
    const mug = await makeProduct('Ceramic mug');
    const rack = await createRack(actor, { storeId, number: 1, idempotencyKey: unique('idem-rack') });

    // The order needs the bag, and the bag is fully racked — nothing pending.
    await stockIntoOnHand(bag.stockItemId, 5);
    await rackInEverything(bag.stockItemId, rack.id);
    // The mug has pending rack-in, but no eligible order contains it.
    await stockIntoOnHand(mug.stockItemId, 9);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 2 }]);

    const page = await getReadyParcelLandingData(actor, storeId);
    expect(page.startReadiness.blocked).toBe(false);
    expect(page.startReadiness.blockers).toEqual([]);

    const batch = await startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start') });
    expect(batch.totalOrders).toBe(1);
  });

  it('does NOT block on pending rack work in another store', async () => {
    const otherStore = await createStore(prisma);
    const bag = await makeProduct('Canvas bag');
    const rack = await createRack(actor, { storeId, number: 1, idempotencyKey: unique('idem-rack') });

    await stockIntoOnHand(bag.stockItemId, 5);
    await rackInEverything(bag.stockItemId, rack.id);
    // Pending work for the same product, but in a different store.
    await stockIntoOnHand(bag.stockItemId, 7, otherStore.id);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 2 }]);

    const page = await getReadyParcelLandingData(actor, storeId);
    expect(page.startReadiness.blocked).toBe(false);
    await expect(startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start') })).resolves.toMatchObject({ totalOrders: 1 });
  });

  it('lists every affected product separately when more than one is pending', async () => {
    const bag = await makeProduct('Canvas bag');
    const mug = await makeProduct('Ceramic mug');
    await stockIntoOnHand(bag.stockItemId, 3);
    await stockIntoOnHand(mug.stockItemId, 6);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 1 }, { ...mug, quantity: 2 }]);

    const page = await getReadyParcelLandingData(actor, storeId);
    expect(page.startReadiness.blockers).toHaveLength(2);
    const names = page.startReadiness.blockers.map((blocker) => blocker.productName).sort();
    expect(names).toEqual(['Canvas bag', 'Ceramic mug']);
    const bagBlocker = page.startReadiness.blockers.find((blocker) => blocker.sku === bag.sku)!;
    const mugBlocker = page.startReadiness.blockers.find((blocker) => blocker.sku === mug.sku)!;
    expect(bagBlocker.pendingIn).toBe(3);
    expect(mugBlocker.pendingIn).toBe(6);
  });

  it('starts normally once the required rack work is completed', async () => {
    const bag = await makeProduct('Canvas bag');
    await stockIntoOnHand(bag.stockItemId, 5);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 2 }]);
    await expect(startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start') })).rejects.toMatchObject({ code: 'CONFLICT' });

    const rack = await createRack(actor, { storeId, number: 1, idempotencyKey: unique('idem-rack') });
    await rackInEverything(bag.stockItemId, rack.id);

    const page = await getReadyParcelLandingData(actor, storeId);
    expect(page.startReadiness.blocked).toBe(false);
    const batch = await startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start-2') });
    expect(batch.totalOrders).toBe(1);
  });
});

describe('the batch-start transaction re-checks pending work itself', () => {
  it('refuses when pending rack work appears after the page was loaded', async () => {
    const bag = await makeProduct('Canvas bag');
    const rack = await createRack(actor, { storeId, number: 1, idempotencyKey: unique('idem-rack') });
    await stockIntoOnHand(bag.stockItemId, 5);
    await rackInEverything(bag.stockItemId, rack.id);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 2 }]);

    // The page is loaded and says the batch may start.
    const page = await getReadyParcelLandingData(actor, storeId);
    expect(page.startReadiness.blocked).toBe(false);

    // Rack-in work then appears — for example new stock landed in On hand
    // between the page load and the user pressing Start.
    await stockIntoOnHand(bag.stockItemId, 4);

    // The UI's stale "ready" answer is not trusted: the transaction re-reads.
    await expect(startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start') }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.readyParcelBatch.count({ where: { storeId } })).toBe(0);
  });

  it('does not create a partial batch when the transaction refuses', async () => {
    const bag = await makeProduct('Canvas bag');
    await stockIntoOnHand(bag.stockItemId, 5);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 2 }]);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 1 }]);

    await expect(startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start') })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.readyParcelBatch.count({ where: { storeId } })).toBe(0);
    expect(await prisma.readyParcelBatchOrder.count()).toBe(0);
  });
});

describe('batch history is a separate, permission-checked read', () => {
  it('is not part of the normal Ready Parcel page payload', async () => {
    const bag = await makeProduct('Canvas bag');
    const rack = await createRack(actor, { storeId, number: 1, idempotencyKey: unique('idem-rack') });
    await stockIntoOnHand(bag.stockItemId, 5);
    await rackInEverything(bag.stockItemId, rack.id);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 2 }]);

    const page = await getReadyParcelLandingData(actor, storeId);
    expect(page).not.toHaveProperty('history');
    // The landing payload is a summary only: no workspace is resolved on open.
    expect(page).not.toHaveProperty('workspace');
  });

  it('returns completed and discarded batches through the dedicated read', async () => {
    const bag = await makeProduct('Canvas bag');
    const rack = await createRack(actor, { storeId, number: 1, idempotencyKey: unique('idem-rack') });
    await stockIntoOnHand(bag.stockItemId, 5);
    await rackInEverything(bag.stockItemId, rack.id);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 2 }]);
    const batch = await startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start') });

    // An in-progress batch is not history.
    expect((await listReadyParcelBatchHistory(actor, storeId)).batches).toHaveLength(0);

    // Discard it, and it becomes history.
    const { discardReadyParcelBatch } = await import('@/features/inventory/server');
    const current = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batch.batchId } });
    await discardReadyParcelBatch(actor, {
      storeId, batchId: batch.batchId, expectedBatchVersion: current.version,
      confirmation: 'DISCARD', idempotencyKey: unique('idem-discard'),
    });
    const history = await listReadyParcelBatchHistory(actor, storeId);
    expect(history.batches).toHaveLength(1);
    expect(history.batches[0]).toMatchObject({ id: batch.batchId, status: 'DISCARDED' });
  });

  it('refuses the history read to a user without Ready Parcel view permission', async () => {
    const outsider = await createUserContext(prisma, { permissions: ['inventory.racks.view'], storeIds: [storeId] });
    await expect(listReadyParcelBatchHistory(outsider, storeId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('refuses the history read for a store the user is not assigned to', async () => {
    const otherStore = await createStore(prisma);
    const viewer = await createUserContext(prisma, { permissions: ['inventory.ready_parcel.view'], storeIds: [storeId] });
    await expect(listReadyParcelBatchHistory(viewer, otherStore.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('allows a viewer with the Ready Parcel view permission in their own store', async () => {
    const viewer = await createUserContext(prisma, { permissions: ['inventory.ready_parcel.view'], storeIds: [storeId] });
    await expect(listReadyParcelBatchHistory(viewer, storeId)).resolves.toEqual({ batches: [] });
  });
});

describe('unfinished batch recovery', () => {
  it('summarises the unfinished batch on the landing read without resolving a workspace', async () => {
    const bag = await makeProduct('Canvas bag');
    const rack = await createRack(actor, { storeId, number: 1, idempotencyKey: unique('idem-rack') });
    await stockIntoOnHand(bag.stockItemId, 5);
    await rackInEverything(bag.stockItemId, rack.id);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 2 }]);
    const batch = await startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start') });

    const page = await getReadyParcelLandingData(actor, storeId);
    expect(page.activeBatch?.id).toBe(batch.batchId);
    expect(page).not.toHaveProperty('workspace');

    // The workspace loads only on explicit Resume/View.
    const workspace = await loadReadyParcelWorkspace(actor, storeId, batch.batchId);
    expect(workspace.batch.id).toBe(batch.batchId);
    expect(workspace.entries).toHaveLength(1);
  });

  it('keeps summarising the unfinished batch after a discarded batch exists', async () => {
    const bag = await makeProduct('Canvas bag');
    const rack = await createRack(actor, { storeId, number: 1, idempotencyKey: unique('idem-rack') });
    await stockIntoOnHand(bag.stockItemId, 9);
    await rackInEverything(bag.stockItemId, rack.id);
    await makeReadyOrder(storeId, [{ ...bag, quantity: 1 }]);
    const first = await startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start-1') });

    const { discardReadyParcelBatch } = await import('@/features/inventory/server');
    const firstRow = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: first.batchId } });
    await discardReadyParcelBatch(actor, {
      storeId, batchId: first.batchId, expectedBatchVersion: firstRow.version,
      confirmation: 'DISCARD', idempotencyKey: unique('idem-discard'),
    });

    await makeReadyOrder(storeId, [{ ...bag, quantity: 1 }]);
    const second = await startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('idem-start-2') });

    // Completed and discarded history must not interfere with the summary.
    const page = await getReadyParcelLandingData(actor, storeId);
    expect(page.activeBatch?.id).toBe(second.batchId);

    // The discarded snapshot loads explicitly by id, and the landing summary
    // keeps pointing at the unfinished batch regardless.
    const discarded = await loadReadyParcelWorkspace(actor, storeId, first.batchId);
    expect(discarded.batch.id).toBe(first.batchId);
    expect(discarded.batch.status).toBe('DISCARDED');
    const after = await getReadyParcelLandingData(actor, storeId);
    expect(after.activeBatch?.id).toBe(second.batchId);
  });
});
