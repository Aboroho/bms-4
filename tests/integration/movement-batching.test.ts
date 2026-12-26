import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createPurchaseMovementReference, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { applyMovements } from '@/features/inventory/server';
import { withTransaction } from '@/lib/db-utils';

/**
 * §9 movement batching equivalence. `applyMovements` resolves balances,
 * rack pendings, writes and the ledger in set-based statements; the
 * externally observable result must be identical to sequential one-by-one
 * application: same final quantities, same version accounting (one
 * increment per *touching* movement, unchanged rows untouched), same
 * per-movement ledger rows with running after-balances in input order, and
 * the same rack-pending running-chain validation.
 */

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let itemA: string;
let itemB: string;
let ref: Awaited<ReturnType<typeof createPurchaseMovementReference>>;

const context = { actorId: 'batch-test', actorName: 'Batch Test' };

type MoveInput = Parameters<typeof applyMovements>[1][number];
function move(overrides: Partial<MoveInput> & { stockItemId: string }): MoveInput {
  return {
    sourceBucket: 'NULL',
    destinationBucket: 'AVAILABLE',
    sourceStoreId: null,
    destinationStoreId: storeId,
    quantity: 1,
    type: 'PURCHASE_RECEIPT',
    referenceType: 'PURCHASE',
    referenceId: ref.purchaseId,
    purchaseLineId: ref.purchaseLineId,
    reason: 'batching test',
    ...overrides,
  } as MoveInput;
}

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
  const category = await createCategory(prisma);
  const makeItem = async (prefix: string) => {
    const { id } = await createProduct(actor, {
      title: unique(prefix),
      baseSku: unique(prefix.toUpperCase()).toUpperCase(),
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
      variants: [{ sku: unique(`${prefix}V`).toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '500.00', cost: '300.00', isActive: true }],
    });
    return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
  };
  itemA = await makeItem('BatchA');
  itemB = await makeItem('BatchB');
  ref = await createPurchaseMovementReference(prisma, { storeId, stockItemId: itemA, quantity: 1000 });
});

async function balance(stockItemId: string, bucket: string) {
  const row = await prisma.inventoryBalance.findUnique({
    where: { stockItemId_bucket_storeId: { stockItemId, bucket: bucket as never, storeId } },
    select: { quantity: true, version: true },
  });
  return row ?? { quantity: 0, version: 0 };
}

describe('batched applyMovements', () => {
  it('produces identical balances, versions and ledger order to sequential application', async () => {
    const booked: MoveInput[] = [
      // A: receive 10, book 3, release 1, receive 5 more into AVAILABLE.
      move({ stockItemId: itemA, quantity: 10 }),
      move({ stockItemId: itemA, sourceBucket: 'AVAILABLE', destinationBucket: 'BOOKED', sourceStoreId: storeId, quantity: 3, type: 'ORDER_STATUS' }),
      move({ stockItemId: itemA, sourceBucket: 'BOOKED', destinationBucket: 'AVAILABLE', sourceStoreId: storeId, destinationStoreId: storeId, quantity: 1, type: 'ORDER_STATUS' }),
      move({ stockItemId: itemA, quantity: 5 }),
      // B: receive 7, book 7 (AVAILABLE drains to zero).
      move({ stockItemId: itemB, quantity: 7 }),
      move({ stockItemId: itemB, sourceBucket: 'AVAILABLE', destinationBucket: 'BOOKED', sourceStoreId: storeId, quantity: 7, type: 'ORDER_STATUS' }),
    ];

    const applied = await withTransaction((tx) => applyMovements(tx, booked, context));

    // AppliedMovement[] follows input order with one entry per movement.
    expect(applied).toHaveLength(booked.length);
    expect(applied.map((entry) => entry.movementId)).toHaveLength(booked.length);
    expect(new Set(applied.map((entry) => entry.movementId)).size).toBe(booked.length);

    // Final quantities.
    expect((await balance(itemA, 'AVAILABLE')).quantity).toBe(13); // 10 - 3 + 1 + 5
    expect((await balance(itemA, 'BOOKED')).quantity).toBe(2); // 3 - 1
    expect((await balance(itemB, 'AVAILABLE')).quantity).toBe(0);
    expect((await balance(itemB, 'BOOKED')).quantity).toBe(7);

    // Version accounting: one increment per touching movement of that bucket.
    // A/AVAILABLE touched by movements 1,2,3,4 → version 4 (created at 0→1 on first write? see below).
    const aAvail = await balance(itemA, 'AVAILABLE');
    const aBooked = await balance(itemA, 'BOOKED');
    const bAvail = await balance(itemB, 'AVAILABLE');
    expect(aAvail.version).toBe(4);
    expect(aBooked.version).toBe(2);
    expect(bAvail.version).toBe(2);

    // Ledger: one row per movement, running after-balances in input order.
    const ledger = await prisma.inventoryMovement.findMany({
      where: { referenceId: ref.purchaseId, stockItemId: { in: [itemA, itemB] } },
      orderBy: { createdAt: 'asc' },
      select: { stockItemId: true, sourceBucket: true, destinationBucket: true, quantity: true, sourceAfter: true, destinationAfter: true },
    });
    expect(ledger).toHaveLength(6);
    expect(ledger[0]).toMatchObject({ stockItemId: itemA, destinationBucket: 'AVAILABLE', quantity: 10, destinationAfter: 10 });
    expect(ledger[1]).toMatchObject({ stockItemId: itemA, sourceBucket: 'AVAILABLE', destinationBucket: 'BOOKED', quantity: 3, sourceAfter: 7, destinationAfter: 3 });
    expect(ledger[3]).toMatchObject({ stockItemId: itemA, destinationBucket: 'AVAILABLE', quantity: 5, destinationAfter: 13 });
    expect(ledger[5]).toMatchObject({ stockItemId: itemB, sourceBucket: 'AVAILABLE', destinationBucket: 'BOOKED', quantity: 7, sourceAfter: 0, destinationAfter: 7 });
    // Every returned movement id exists in the ledger.
    const ledgerIds = await prisma.inventoryMovement.findMany({
      where: { id: { in: applied.map((entry) => entry.movementId) } },
      select: { id: true },
    });
    expect(ledgerIds).toHaveLength(6);
  });

  it('rejects the whole batch (and writes nothing) when an intermediate balance would go negative', async () => {
    const batch: MoveInput[] = [
      move({ stockItemId: itemA, quantity: 4 }),
      // Book 9 from a balance of 4: running chain must fail here even though
      // a later receipt would cover it.
      move({ stockItemId: itemA, sourceBucket: 'AVAILABLE', destinationBucket: 'BOOKED', sourceStoreId: storeId, quantity: 9, type: 'ORDER_STATUS' }),
      move({ stockItemId: itemA, quantity: 10 }),
    ];
    await expect(withTransaction((tx) => applyMovements(tx, batch, context))).rejects.toThrow();
    expect(await prisma.inventoryBalance.count({ where: { stockItemId: itemA } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { stockItemId: itemA } })).toBe(0);
  });

  it('leaves untouched balances at their previous version (skip-unchanged preserved)', async () => {
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ stockItemId: itemA, quantity: 6, destinationBucket: 'AVAILABLE' })], context);
    });
    const before = await balance(itemA, 'AVAILABLE');
    // A zero-net pair (book 2 then release 2) still touches the bucket twice.
    await withTransaction(async (tx) => {
      await applyMovements(tx, [
        move({ stockItemId: itemA, sourceBucket: 'AVAILABLE', destinationBucket: 'BOOKED', sourceStoreId: storeId, quantity: 2, type: 'ORDER_STATUS' }),
        move({ stockItemId: itemA, sourceBucket: 'BOOKED', destinationBucket: 'AVAILABLE', sourceStoreId: storeId, destinationStoreId: storeId, quantity: 2, type: 'ORDER_STATUS' }),
      ], context);
    });
    const after = await balance(itemA, 'AVAILABLE');
    expect(after.quantity).toBe(before.quantity);
    expect(after.version).toBe(before.version + 2);
  });
  it('aggregates RackPending deltas set-based with identical quantities and one version bump per row', async () => {
    const otherStoreId = (await createStore(prisma)).id;
    await withTransaction(async (tx) => {
      await applyMovements(tx, [
        // Receipts queue put-away work (pendingIn) per item.
        move({ stockItemId: itemA, quantity: 10 }),
        move({ stockItemId: itemA, quantity: 5 }),
        move({ stockItemId: itemB, quantity: 7 }),
        // Same-store AVAILABLE<->BOOKED moves stay on hand: no rack work.
        move({ stockItemId: itemA, sourceBucket: 'AVAILABLE', destinationBucket: 'BOOKED', sourceStoreId: storeId, quantity: 3, type: 'ORDER_STATUS' }),
        // Leaving on-hand at this store queues a pull-out (pendingOut); a
        // receipt at the other store queues its put-away (pendingIn) there.
        move({ stockItemId: itemA, sourceBucket: 'AVAILABLE', destinationBucket: 'OUTGOING_TRANSIT', sourceStoreId: storeId, quantity: 4, type: 'ORDER_STATUS' }),
        move({ stockItemId: itemA, quantity: 4, destinationStoreId: otherStoreId }),
      ], context);
    });

    const pendingA = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId: itemA } } });
    expect(pendingA.pendingIn).toBe(15); // 10 + 5 receipts; booking 3 is same-store, no rack work
    expect(pendingA.pendingOut).toBe(4); // transfer pull-out
    expect(pendingA.version).toBe(1); // one aggregated write per row, not one per movement

    const pendingB = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId: itemB } } });
    expect(pendingB.pendingIn).toBe(7);
    expect(pendingB.pendingOut).toBe(0);
    expect(pendingB.version).toBe(1);

    const pendingOther = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId: otherStoreId, stockItemId: itemA } } });
    expect(pendingOther.pendingIn).toBe(4);
    expect(pendingOther.pendingOut).toBe(0);
    expect(pendingOther.version).toBe(1);

    // A second batch touching the same rows bumps each version exactly once more.
    await withTransaction(async (tx) => {
      await applyMovements(tx, [
        move({ stockItemId: itemA, quantity: 2 }),
        move({ stockItemId: itemB, quantity: 1 }),
      ], context);
    });
    expect((await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId: itemA } } })).version).toBe(2);
    expect((await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId: itemB } } })).pendingIn).toBe(8);
  });

});
