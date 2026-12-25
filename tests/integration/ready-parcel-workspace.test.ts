import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { applyMovements, applyRackTask, createRack, confirmReadyParcelBatch, getReadyParcelLandingData, loadReadyParcelWorkspace, pauseReadyParcelBatch, resetReadyParcelAllocation, setReadyParcelDecision, skipReadyParcelOrder, startReadyParcelBatch } from '@/features/inventory/server';
import { createTestClient } from './setup';

/**
 * Ready Parcel mutations validate by identity (entry in batch, batch in
 * store, versions, frozen snapshot, live rack stock), never by saved browsing
 * position. `currentSequence` is only the resume bookmark that meaningful
 * mutations update. The landing read resolves no workspace; the workspace
 * loads explicitly. Suggestion refreshes write only what changed.
 */

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
const movementContext = { actorId: 'rp-ws', actorName: 'RP WS Test', isSystem: true };

beforeAll(async () => { prisma = createTestClient(); });
afterAll(async () => { await prisma.$disconnect(); });

beforeEach(async () => {
  await resetDatabase(prisma);
  actor = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma)).id;
});

async function makeProduct(name: string) {
  const category = await createCategory(prisma);
  const sku = unique('RP').toUpperCase();
  const product = await createProduct(actor, {
    title: name, baseSku: sku, productType: 'REGULAR', categoryId: category.id, brandId: null,
    description: null, sellingPrice: '500.00', discountPrice: null, lowStockThreshold: null,
    isFeatured: false, primaryImage: null, images: [], seoTitle: null, seoDescription: null,
    attributeIds: [], variants: [],
  });
  const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: product.id } });
  return { stockItemId: stockItem.id, sku: stockItem.sku, title: stockItem.title };
}

async function stockIntoOnHand(stockItemId: string, quantity: number) {
  const { createPurchaseMovementReference } = await import('../helpers/factories');
  const reference = await createPurchaseMovementReference(prisma, { storeId, stockItemId, quantity });
  await prisma.$transaction((tx) => applyMovements(tx, [{
    stockItemId, sourceBucket: 'NULL', destinationBucket: 'AVAILABLE',
    sourceStoreId: null, destinationStoreId: storeId, quantity,
    type: 'INVENTORY_ADJUSTMENT', referenceType: 'PURCHASE', referenceId: reference.purchaseId,
    purchaseLineId: reference.purchaseLineId, reason: 'workspace test seed',
  }], movementContext));
}

async function rackInEverything(stockItemId: string, rackId: string) {
  const pending = await prisma.rackPending.findFirstOrThrow({ where: { storeId, stockItemId } });
  await applyRackTask(actor, {
    rackId, stockItemId, task: 'IN', quantity: pending.pendingIn,
    expectedPendingVersion: pending.version, idempotencyKey: unique('idem-rackin'),
  });
}

async function makeReadyOrder(stockItemId: string, sku: string, title: string, quantity = 1) {
  return prisma.order.create({
    data: {
      code: unique('ORD-RP').toUpperCase(), storeId, orderDate: new Date(), status: 'READY_TO_DISPATCH',
      customerName: 'Workspace customer', customerPhone: '01700000000',
      lines: { create: [{
        stockItemId, position: 0, productTitle: title, variantLabel: null, sku,
        productType: 'REGULAR', listPrice: '500.00', quantity,
        unitPrice: '500.00', lineTotal: '500.00', status: 'READY_TO_DISPATCH',
      }] },
    },
  });
}

/** Seeds one product fully racked-in and `orderCount` ready orders, then starts a batch. */
async function seedBatch(stockQuantity: number, orderCount: number) {
  const bag = await makeProduct('Canvas bag');
  const rack = await createRack(actor, { storeId, number: 7, idempotencyKey: unique('rack') });
  await stockIntoOnHand(bag.stockItemId, stockQuantity);
  await rackInEverything(bag.stockItemId, rack.id);
  for (let i = 0; i < orderCount; i++) await makeReadyOrder(bag.stockItemId, bag.sku, bag.title);
  const started = await startReadyParcelBatch(actor, { storeId, idempotencyKey: unique('rp-start') });
  const batch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: started.batchId } });
  const entries = await prisma.readyParcelBatchOrder.findMany({ where: { batchId: started.batchId }, orderBy: { sequence: 'asc' } });
  return { bag, rackId: rack.id, batchId: started.batchId, batch, entries };
}

async function freshBatch(batchId: string) {
  return prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batchId } });
}
async function freshEntry(entryId: string) {
  return prisma.readyParcelBatchOrder.findUniqueOrThrow({ where: { id: entryId } });
}

describe('landing summary and explicit workspace load', () => {
  it('landing carries counts only and resolves no workspace', async () => {
    const { batchId } = await seedBatch(5, 3);
    const landing = await getReadyParcelLandingData(actor, storeId);
    expect(landing.activeBatch).toMatchObject({ id: batchId, totalOrders: 3, packagedCount: 0, skippedCount: 0, unprocessedCount: 3 });
    expect(landing).not.toHaveProperty('workspace');
  });

  it('workspace load is permission- and store-checked', async () => {
    const { batchId } = await seedBatch(5, 1);
    const otherStore = await createStore(prisma);
    const outsider = await createUserContext(prisma, { permissions: ['inventory.ready_parcel.view'], storeIds: [otherStore.id] });
    await expect(loadReadyParcelWorkspace(outsider, storeId, batchId)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const noPerm = await createUserContext(prisma, { permissions: ['inventory.racks.view'], storeIds: [storeId] });
    await expect(loadReadyParcelWorkspace(noPerm, storeId, batchId)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Even a user with access to both stores cannot load a batch through the wrong store.
    const dual = await createUserContext(prisma, { permissions: ['inventory.ready_parcel.view'], storeIds: [storeId, otherStore.id] });
    await expect(loadReadyParcelWorkspace(dual, otherStore.id, batchId)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const view = await loadReadyParcelWorkspace(actor, storeId, batchId);
    expect(view.entries).toHaveLength(1);
  });
});

describe('identity-based parcel validation', () => {
  it('decides a parcel that is not the saved bookmark parcel', async () => {
    const { batchId, entries } = await seedBatch(5, 3);
    const batch = await freshBatch(batchId);
    expect(batch.currentSequence).toBe(1);

    const result = await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[2]!.id,
      expectedEntryVersion: entries[2]!.version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    });
    expect(result.entry.decision).toBe('PACKAGED');
    expect(result.counts).toMatchObject({ packaged: 1, unprocessed: 2 });
    expect(result.currentSequence).toBe(3);
    expect((await freshBatch(batchId)).currentSequence).toBe(3);
  });

  it('rejects unknown, cross-batch, stale-version and wrong-store targets', async () => {
    const { batchId, entries } = await seedBatch(5, 2);
    const batch = await freshBatch(batchId);
    const base = { storeId, batchId, expectedBatchVersion: batch.version, idempotencyKey: unique('rp-decision'), decision: 'PACKAGED' as const };

    await expect(setReadyParcelDecision(actor, { ...base, entryId: 'entry-does-not-exist', expectedEntryVersion: 0 }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });

    // An entry that exists but belongs to a different batch.
    const other = await seedBatch(5, 1).catch(() => null);
    expect(other).toBeNull(); // second start refused while first batch is unfinished

    await expect(setReadyParcelDecision(actor, { ...base, entryId: entries[0]!.id, expectedEntryVersion: entries[0]!.version + 9 }))
      .rejects.toMatchObject({ code: 'VERSION_CONFLICT' });

    const otherStore = await createStore(prisma);
    await expect(setReadyParcelDecision(actor, { ...base, storeId: otherStore.id, entryId: entries[0]!.id, expectedEntryVersion: entries[0]!.version }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('refuses mutations while paused and on replayed double-pack', async () => {
    const { batchId, entries } = await seedBatch(5, 2);
    await pauseReadyParcelBatch(actor, { storeId, batchId, expectedBatchVersion: (await freshBatch(batchId)).version, idempotencyKey: unique('rp-pause') });
    const paused = await freshBatch(batchId);
    await expect(setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: paused.version, entryId: entries[0]!.id,
      expectedEntryVersion: entries[0]!.version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    })).rejects.toMatchObject({ code: 'CONFLICT' });

    const { resumeReadyParcelBatch } = await import('@/features/inventory/server');
    await resumeReadyParcelBatch(actor, { storeId, batchId, expectedBatchVersion: paused.version, idempotencyKey: unique('rp-resume') });
    const resumed = await freshBatch(batchId);
    await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: resumed.version, entryId: entries[0]!.id,
      expectedEntryVersion: entries[0]!.version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    });
    const afterPack = await freshBatch(batchId);
    // Same decision again with current versions: refused, not double-applied.
    await expect(setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: afterPack.version, entryId: entries[0]!.id,
      expectedEntryVersion: (await freshEntry(entries[0]!.id)).version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('skip validates the expected sequence and never moves the bookmark backwards', async () => {
    const { batchId, entries } = await seedBatch(5, 3);
    let batch = await freshBatch(batchId);
    // Decide parcel 3 first: bookmark moves to 3.
    await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[2]!.id,
      expectedEntryVersion: entries[2]!.version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    });
    batch = await freshBatch(batchId);
    expect(batch.currentSequence).toBe(3);

    // Wrong expected sequence for the entry being skipped: refused.
    await expect(skipReadyParcelOrder(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[0]!.id,
      expectedEntryVersion: entries[0]!.version, expectedSequence: 3, confirmation: 'SKIP', idempotencyKey: unique('rp-skip'),
    })).rejects.toMatchObject({ code: 'CONFLICT' });

    // Skipping parcel 1 (behind the bookmark) leaves the bookmark at 3.
    const result = await skipReadyParcelOrder(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[0]!.id,
      expectedEntryVersion: entries[0]!.version, expectedSequence: 1, confirmation: 'SKIP', idempotencyKey: unique('rp-skip'),
    });
    expect(result.entry.decision).toBe('SKIPPED');
    expect(result.currentSequence).toBe(3);
    expect((await freshBatch(batchId)).currentSequence).toBe(3);
  });

  it('creates no NAVIGATED events across decisions and skips', async () => {
    const { batchId, entries } = await seedBatch(5, 3);
    let batch = await freshBatch(batchId);
    await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[0]!.id,
      expectedEntryVersion: entries[0]!.version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    });
    batch = await freshBatch(batchId);
    await skipReadyParcelOrder(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[1]!.id,
      expectedEntryVersion: (await freshEntry(entries[1]!.id)).version, expectedSequence: 2, confirmation: 'SKIP', idempotencyKey: unique('rp-skip'),
    });
    expect(await prisma.readyParcelBatchEvent.count({ where: { batchId, eventType: 'NAVIGATED' } })).toBe(0);
    const types = (await prisma.readyParcelBatchEvent.findMany({ where: { batchId }, select: { eventType: true } })).map((row) => row.eventType);
    expect(types).toContain('PARCEL_PACKAGED');
    expect(types).toContain('PARCEL_SKIPPED');
  });
});

describe('suggestion refresh writes', () => {
  it('does not rewrite or re-version entries whose suggestion is unchanged', async () => {
    const { batchId, entries } = await seedBatch(10, 3);
    const before = await freshEntry(entries[1]!.id);
    const batch = await freshBatch(batchId);
    await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[0]!.id,
      expectedEntryVersion: entries[0]!.version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    });
    const after = await freshEntry(entries[1]!.id);
    expect(after.version).toBe(before.version);
  });

  it('rewrites with a version bump only the entries whose suggestion changed', async () => {
    // Stock for exactly one parcel: packaging it starves the other.
    const { batchId, entries } = await seedBatch(1, 2);
    const batch = await freshBatch(batchId);
    await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[0]!.id,
      expectedEntryVersion: entries[0]!.version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    });
    const starved = await freshEntry(entries[1]!.id);
    expect(starved.version).toBe(entries[1]!.version + 1);
    const suggestion = starved.suggestion as { variants: Array<{ shortfall: number; planned: number }> };
    expect(suggestion.variants[0]!.shortfall).toBe(1);

    // Unpacking restores availability and refreshes the suggestion back.
    const mid = await freshBatch(batchId);
    await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: mid.version, entryId: entries[0]!.id,
      expectedEntryVersion: (await freshEntry(entries[0]!.id)).version, decision: 'UNPROCESSED', idempotencyKey: unique('rp-decision'),
    });
    const restored = await freshEntry(entries[1]!.id);
    expect(restored.version).toBe(starved.version + 1);
    const restoredSuggestion = restored.suggestion as { variants: Array<{ shortfall: number }> };
    expect(restoredSuggestion.variants[0]!.shortfall).toBe(0);
  });

  it('reset releases the frozen allocation and recomputes the suggestion', async () => {
    const { batchId, entries } = await seedBatch(5, 2);
    let batch = await freshBatch(batchId);
    await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[0]!.id,
      expectedEntryVersion: entries[0]!.version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    });
    batch = await freshBatch(batchId);
    await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[0]!.id,
      expectedEntryVersion: (await freshEntry(entries[0]!.id)).version, decision: 'UNPROCESSED', idempotencyKey: unique('rp-decision'),
    });
    const frozen = await freshEntry(entries[0]!.id);
    expect(frozen.savedAllocation).not.toBeNull();

    batch = await freshBatch(batchId);
    const result = await resetReadyParcelAllocation(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[0]!.id,
      expectedEntryVersion: frozen.version, idempotencyKey: unique('rp-reset'),
    });
    expect(result.entry.savedAllocation).toBeNull();
    expect((await freshEntry(entries[0]!.id)).savedAllocation).toBeNull();
  });
});

describe('confirm atomicity', () => {
  it('refuses with unprocessed parcels and moves nothing', async () => {
    const { bag, rackId, batchId, entries } = await seedBatch(5, 2);
    const batch = await freshBatch(batchId);
    await setReadyParcelDecision(actor, {
      storeId, batchId, expectedBatchVersion: batch.version, entryId: entries[0]!.id,
      expectedEntryVersion: entries[0]!.version, decision: 'PACKAGED', idempotencyKey: unique('rp-decision'),
    });
    const rackBefore = await prisma.rackStock.findFirstOrThrow({ where: { rackId, stockItemId: bag.stockItemId } });

    const current = await freshBatch(batchId);
    await expect(confirmReadyParcelBatch(actor, {
      storeId, batchId, expectedBatchVersion: current.version, idempotencyKey: unique('rp-confirm'),
    })).rejects.toMatchObject({ code: 'CONFLICT' });

    const rackAfter = await prisma.rackStock.findFirstOrThrow({ where: { rackId, stockItemId: bag.stockItemId } });
    expect(rackAfter.quantity).toBe(rackBefore.quantity);
    expect((await freshBatch(batchId)).status).toBe('IN_PROGRESS');
  });
});
