import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createPurchaseMovementReference, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { applyMovements, getAvailability, getInAirTotals } from '@/features/inventory/application/movement.service';
import { listMovements, movementActors } from '@/features/inventory/application/queries/movements';
import { createAdjustment, getAdjustment, listAdjustments, postAdjustment, reverseAdjustment } from '@/features/inventory/application/adjustments';
import { getInventoryOverview } from '@/features/inventory/application/queries/stock-list';
import { withTransaction } from '@/lib/db-utils';

/*
 * Inventory ledger (policy §5 and §9).
 *
 * Every quantity in the system is one row of `InventoryBalance` per
 * (variant, bucket, store), and every change to it is one immutable
 * `InventoryMovement` that names a source bucket and a destination bucket. The
 * tests below assert that invariant from both sides: the balances the screens
 * read and the ledger rows that explain them.
 */

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
let purchaseReference: Awaited<ReturnType<typeof createPurchaseMovementReference>>;

const context = { actorId: 'test-actor', actorName: 'Test Actor' };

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
  storeId = store.id;
  const category = await createCategory(prisma);
  const { id } = await createProduct(actor, {
    title: unique('Ledger item'),
    baseSku: unique('LG').toUpperCase(),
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
    variants: [{ sku: unique('LGV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '500.00', cost: '300.00', isActive: true }],
  });
  const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
  stockItemId = item.id;
  purchaseReference = await createPurchaseMovementReference(prisma, { storeId, stockItemId, quantity: 100 });
});

/** A movement helper so each test states the bucket pair, not the SQL. */
function move(input: {
  source?: 'NULL' | 'IN_AIR' | 'LOST_IN_AIR' | 'AVAILABLE' | 'BOOKED' | 'INCOMING_TRANSIT' | 'OUTGOING_TRANSIT' | 'DAMAGED' | 'COMPLETE' | 'LOST';
  destination?: 'NULL' | 'IN_AIR' | 'LOST_IN_AIR' | 'AVAILABLE' | 'BOOKED' | 'INCOMING_TRANSIT' | 'OUTGOING_TRANSIT' | 'DAMAGED' | 'COMPLETE' | 'LOST';
  quantity: number;
  type?: Parameters<typeof applyMovements>[1][number]['type'];
  /** Business-wide buckets reject a store; store buckets require one. */
  storeScoped?: boolean;
}) {
  const storeScoped = input.storeScoped ?? true;
  return {
    stockItemId,
    sourceBucket: input.source ?? 'NULL',
    destinationBucket: input.destination ?? 'AVAILABLE',
    sourceStoreId: storeScoped && (input.source ?? 'NULL') !== 'NULL' ? storeId : null,
    destinationStoreId: storeScoped && (input.destination ?? 'AVAILABLE') !== 'NULL' ? storeId : null,
    quantity: input.quantity,
    type: input.type ?? 'PURCHASE_RECEIPT',
    referenceType: 'PURCHASE',
    referenceId: purchaseReference.purchaseId,
    purchaseLineId: purchaseReference.purchaseLineId,
    reason: 'Ledger test movement',
  } as Parameters<typeof applyMovements>[1][number];
}

async function movements() {
  return prisma.inventoryMovement.findMany({
    where: { stockItemId },
    orderBy: { createdAt: 'asc' },
    select: {
      quantity: true,
      sourceBucket: true,
      destinationBucket: true,
      sourceAfter: true,
      destinationAfter: true,
      sourceStoreId: true,
      destinationStoreId: true,
      referenceType: true,
      referenceId: true,
    },
  });
}

describe('inventory ledger', () => {
  it('moves stock through a bucket pair and records both balances on the movement', async () => {
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 10 })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'BOOKED', quantity: 3, type: 'ORDER_STATUS' })], context);
    });

    const availableBalance = await prisma.inventoryBalance.findUniqueOrThrow({
      where: { stockItemId_bucket_storeId: { stockItemId, bucket: 'AVAILABLE', storeId } },
      select: { quantity: true },
    });
    const booked = await prisma.inventoryBalance.findUniqueOrThrow({
      where: { stockItemId_bucket_storeId: { stockItemId, bucket: 'BOOKED', storeId } },
      select: { quantity: true },
    });
    expect({ available: availableBalance.quantity, booked: booked.quantity }).toEqual({ available: 7, booked: 3 });

    const [receipt, reservation] = await movements();
    // A receipt has no source store bucket named NULL; a reservation names both.
    expect(receipt).toMatchObject({ sourceBucket: 'NULL', destinationBucket: 'AVAILABLE', quantity: 10, destinationAfter: 10, destinationStoreId: storeId });
    expect(reservation).toMatchObject({ sourceBucket: 'AVAILABLE', destinationBucket: 'BOOKED', quantity: 3, sourceAfter: 7, destinationAfter: 3 });
    expect(await prisma.inventoryMovement.count({ where: { stockItemId } })).toBe(2);
  });

  it('refuses a movement that would take a source bucket negative', async () => {
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 2 })], context);
    });

    await expect(
      withTransaction(async (tx) => {
        await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'DAMAGED', quantity: 3, type: 'ORDER_STATUS' })], context);
      }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK', message: expect.stringMatching(/Not enough stock in Available/i) });

    // Nothing half-applied: the balance and the ledger still show the receipt.
    const balance = await prisma.inventoryBalance.findFirstOrThrow({ where: { stockItemId, bucket: 'AVAILABLE' } });
    expect(balance.quantity).toBe(2);
    expect(await prisma.inventoryMovement.count({ where: { stockItemId } })).toBe(1);
  });

  it('requires a document reference on every movement', async () => {
    await expect(
      withTransaction(async (tx) => {
        // Policy §2.2: the reference type must be one of the four documents.
        await applyMovements(tx, [{ ...move({ quantity: 1 }), referenceType: 'Nonsense' as never }], context);
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(
      withTransaction(async (tx) => {
        await applyMovements(tx, [move({ quantity: 1, storeScoped: false })], context);
      }),
    ).rejects.toMatchObject({ code: 'BUCKET_STORE_REQUIRED' });
  });

  it('rolls back every balance and ledger row when the surrounding transaction fails', async () => {
    await expect(
      withTransaction(async (tx) => {
        await applyMovements(tx, [move({ quantity: 4 })], context);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await prisma.inventoryBalance.count({ where: { stockItemId } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { stockItemId } })).toBe(0);
  });

  it('serialises concurrent reservations and never books more than is available', async () => {
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 5 })], context);
    });

    const results: string[] = [];
    await Promise.allSettled(
      Array.from({ length: 8 }).map(async () => {
        try {
          await withTransaction((tx) =>
            applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'BOOKED', quantity: 1, type: 'ORDER_STATUS' })], context),
          );
          results.push('booked');
        } catch (error) {
          // Lock timeouts and stock errors both mean "not booked"; the invariant
          // is that no more than five units can ever be committed.
          results.push(String((error as Error).message).slice(0, 40));
        }
      }),
    );

    expect(results.filter((result) => result === 'booked')).toHaveLength(5);
    const available = (await getAvailability(storeId, [stockItemId])).get(stockItemId)!;
    expect(available).toMatchObject({ onHand: 5, booked: 5, available: 0 });
    expect(await prisma.inventoryMovement.count({ where: { stockItemId, movementType: 'ORDER_STATUS' } })).toBe(5);
  });

  it('nets a reversal of the same bucket pair inside one batch', async () => {
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 6 })], context);
      // Grant and release in the same call: debit-first ordering must not
      // transiently report the second movement as an oversell.
      await applyMovements(
        tx,
        [
          move({ source: 'AVAILABLE', destination: 'BOOKED', quantity: 4, type: 'ORDER_STATUS' }),
          move({ source: 'BOOKED', destination: 'AVAILABLE', quantity: 4, type: 'REVERSAL' }),
        ],
        context,
      );
    });
    const available = (await getAvailability(storeId, [stockItemId])).get(stockItemId)!;
    expect(available).toMatchObject({ onHand: 6, booked: 0 });
  });
});

describe('availability and bucket scope', () => {
  it('reports every bucket and derives on-hand as Available plus Booked', async () => {
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 8 })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'BOOKED', quantity: 3, type: 'ORDER_STATUS' })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'DAMAGED', quantity: 1, type: 'ORDER_STATUS' })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'OUTGOING_TRANSIT', quantity: 2, type: 'ORDER_STATUS' })], context);
    });

    const availability = (await getAvailability(storeId, [stockItemId])).get(stockItemId)!;
    expect(availability).toMatchObject({
      onHand: 5,
      booked: 3,
      damaged: 1,
      outgoingTransit: 2,
      available: 2,
    });
  });

  it('scopes In air and Lost in air to the store that ordered the stock', async () => {
    /*
     * Policy §1: every bucket except Null belongs to one store. In air is not
     * business-wide any more, so a variant ordered by one store cannot be
     * received into another, and two stores' orders no longer pool together.
     */
    const otherStore = await createStore(prisma, 'Other store');
    const otherPurchaseReference = await createPurchaseMovementReference(prisma, {
      storeId: otherStore.id,
      stockItemId,
      quantity: 2,
    });
    await withTransaction(async (tx) => {
      await applyMovements(
        tx,
        [
          { ...move({ source: 'NULL', destination: 'IN_AIR', quantity: 4, type: 'PURCHASE_ORDER' }), destinationStoreId: storeId },
          {
            ...move({ source: 'NULL', destination: 'IN_AIR', quantity: 2, type: 'PURCHASE_ORDER' }),
            destinationStoreId: otherStore.id,
            referenceId: otherPurchaseReference.purchaseId,
            purchaseLineId: otherPurchaseReference.purchaseLineId,
          },
        ],
        context,
      );
    });
    // Store A receives its own order; the In-air balance is separate per store.
    await withTransaction(async (tx) => {
      await applyMovements(
        tx,
        [{ ...move({ source: 'IN_AIR', destination: 'AVAILABLE', quantity: 4, type: 'PURCHASE_RECEIPT' }), sourceStoreId: storeId, destinationStoreId: storeId }],
        context,
      );
    });
    const inAirA = await prisma.inventoryBalance.findFirst({ where: { stockItemId, bucket: 'IN_AIR', storeId } });
    const inAirB = await prisma.inventoryBalance.findFirst({ where: { stockItemId, bucket: 'IN_AIR', storeId: otherStore.id } });
    expect(inAirA?.quantity ?? 0).toBe(0);
    expect(inAirB?.quantity).toBe(2);
    // No business-wide In-air row exists.
    expect(await prisma.inventoryBalance.count({ where: { bucket: 'IN_AIR', storeId: null } })).toBe(0);
    const onHand = await prisma.inventoryBalance.findFirstOrThrow({ where: { stockItemId, bucket: 'AVAILABLE', storeId } });
    expect(onHand.quantity).toBe(4);
  });

  it('restricts movement history, actor filters, and in-air totals to an explicit store allowlist', async () => {
    const otherStore = await createStore(prisma, 'Hidden movement store');
    const allowedReference = await createPurchaseMovementReference(prisma, { storeId, stockItemId, quantity: 2 });
    const hiddenReference = await createPurchaseMovementReference(prisma, { storeId: otherStore.id, stockItemId, quantity: 3 });
    await withTransaction(async (tx) => {
      await applyMovements(tx, [{
        stockItemId,
        sourceBucket: 'NULL',
        destinationBucket: 'IN_AIR',
        destinationStoreId: storeId,
        quantity: 2,
        type: 'PURCHASE_ORDER',
        referenceType: 'PURCHASE',
        referenceId: allowedReference.purchaseId,
        referenceNumber: allowedReference.purchaseCode,
        purchaseLineId: allowedReference.purchaseLineId,
        reason: 'Allowed store movement',
      }], { actorId: 'allowed-actor', actorName: 'Visible staff' });
      await applyMovements(tx, [{
        stockItemId,
        sourceBucket: 'NULL',
        destinationBucket: 'IN_AIR',
        destinationStoreId: otherStore.id,
        quantity: 3,
        type: 'PURCHASE_ORDER',
        referenceType: 'PURCHASE',
        referenceId: hiddenReference.purchaseId,
        referenceNumber: hiddenReference.purchaseCode,
        purchaseLineId: hiddenReference.purchaseLineId,
        reason: 'Hidden store movement',
      }], { actorId: 'hidden-actor', actorName: 'Hidden staff' });
    });

    const history = await listMovements({ stockItemId, storeIds: [storeId], page: 1, pageSize: 50 });
    expect(history.total).toBe(1);
    expect(history.rows[0]?.reason).toBe('Allowed store movement');
    expect(await movementActors(stockItemId, null, [storeId])).toEqual([{ id: 'allowed-actor', name: 'Visible staff' }]);
    expect((await getInAirTotals([stockItemId], null, [storeId])).get(stockItemId)).toEqual({ inAir: 2, lostInAir: 0 });
    expect((await listMovements({ stockItemId, storeIds: [], page: 1, pageSize: 50 })).total).toBe(0);
    expect(await movementActors(stockItemId, null, [])).toEqual([]);
    expect((await getInAirTotals([stockItemId], null, [])).get(stockItemId)).toEqual({ inAir: 0, lostInAir: 0 });
  });

  it('treats Null as a black hole with no balance, while every real bucket stays non-negative', async () => {
    /*
     * Policy §1: Null is not a bucket that holds stock. It is where stock comes
     * from when it is declared in and where it goes when it is written off, so
     * it has no balance row and is excluded from totals — and can therefore
     * never run short.
     */
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 5 })], context);
    });
    expect(await prisma.inventoryBalance.count({ where: { stockItemId, bucket: 'NULL' } })).toBe(0);
    const onHand = await prisma.inventoryBalance.findFirstOrThrow({ where: { stockItemId, storeId, bucket: 'AVAILABLE' } });
    expect(onHand.quantity).toBe(5);

    // Entering from Null is always allowed; leaving to Null also works.
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 3 })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'NULL', quantity: 4, type: 'INVENTORY_ADJUSTMENT' })], context);
    });
    expect((await prisma.inventoryBalance.findFirstOrThrow({ where: { stockItemId, storeId, bucket: 'AVAILABLE' } })).quantity).toBe(4);
    expect(await prisma.inventoryBalance.count({ where: { stockItemId, bucket: 'NULL' } })).toBe(0);
    // The movement still records its Null side, with no store and no after-quantity.
    const last = await prisma.inventoryMovement.findFirstOrThrow({ where: { stockItemId, destinationBucket: 'NULL' }, orderBy: { createdAt: 'desc' } });
    expect(last).toMatchObject({ sourceBucket: 'AVAILABLE', destinationBucket: 'NULL', destinationStoreId: null, destinationAfter: null });

    // Real buckets are still guarded.
    await expect(
      withTransaction(async (tx) => {
        await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'DAMAGED', quantity: 99, type: 'ORDER_STATUS' })], context);
      }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
  });

  it('locks balance rows created outside the ledger service', async () => {
    /*
     * The seed (and any fixture) writes balances with its own generated ids.
     * Locking by synthesised id used to miss those rows and fail with
     * BALANCE_LOCK while the balance sat there, so locking now goes through the
     * natural key.
     */
    await prisma.inventoryBalance.create({
      data: { stockItemId, bucket: 'AVAILABLE', storeId, quantity: 7 },
    });
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'BOOKED', quantity: 2, type: 'ORDER_STATUS' })], context);
    });
    const available = await prisma.inventoryBalance.findFirstOrThrow({ where: { stockItemId, bucket: 'AVAILABLE' } });
    const booked = await prisma.inventoryBalance.findFirstOrThrow({ where: { stockItemId, bucket: 'BOOKED' } });
    expect({ available: available.quantity, booked: booked.quantity }).toEqual({ available: 5, booked: 2 });
  });

  it('requires a store on every counted bucket, including In air and Lost in air', async () => {
    await expect(
      withTransaction(async (tx) => {
        await applyMovements(tx, [{ ...move({ quantity: 1 }), destinationStoreId: null }], context);
      }),
    ).rejects.toMatchObject({ code: 'BUCKET_STORE_REQUIRED' });

    /*
     * Policy §1: In air and Lost in air belong to the store that ordered the
     * stock, so a store-less In air leg is no longer expressible.
     */
    await expect(
      withTransaction(async (tx) => {
        await applyMovements(tx, [{ ...move({ source: 'IN_AIR', destination: 'AVAILABLE', quantity: 1 }), sourceStoreId: null }], context);
      }),
    ).rejects.toMatchObject({ code: 'BUCKET_STORE_REQUIRED' });
  });
});

describe('inventory overview', () => {
  const params = () => ({ stores: [{ id: storeId, name: 'Store 1' }], page: 1, pageSize: 30 });

  it('values stock behind costs.view and counts damaged and in-transit units', async () => {
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 5 })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'DAMAGED', quantity: 1, type: 'ORDER_STATUS' })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'INCOMING_TRANSIT', quantity: 2, type: 'ORDER_STATUS' })], context);
    });

    const withCosts = await getInventoryOverview({ ...params(), storeId: null, includeValue: true });
    const variant = withCosts.rows[0]!.variants[0]!;
    expect(variant).toMatchObject({ onHand: 2, damaged: 1, incomingTransit: 2, unitCost: 300 });
    // On hand + damaged + incoming + outgoing are all held at cost.
    expect(variant.stockValue).toBe(1500);
    expect(withCosts.rows[0]!.stockValue).toBe(1500);
    expect(withCosts.summary.inventoryValue).toBe(1500);
    expect(withCosts.summary.damaged).toBe(1);
    expect(withCosts.summary.inTransit).toBe(2);

    const withoutCosts = await getInventoryOverview({ ...params(), storeId: null, includeValue: false });
    expect(withoutCosts.rows[0]!.variants[0]!.stockValue).toBe(0);
    expect(withoutCosts.rows[0]!.variants[0]!.unitCost).toBeNull();
    expect(withoutCosts.summary.inventoryValue).toBe(0);
  });

  it('shows every visible store, zero-fills the ones without stock, and keeps a business-wide total', async () => {
    const secondStore = await createStore(prisma, 'Store 2');
    const stores = [
      { id: storeId, name: 'Store 1' },
      { id: secondStore.id, name: 'Store 2' },
    ];

    const empty = await getInventoryOverview({ storeId: null, stores, storeTotalLabel: 'Business-wide total', page: 1, pageSize: 30, includeValue: false });
    expect(empty.total).toBe(1);
    expect(empty.rows[0]!.variants[0]).toMatchObject({
      onHand: 0,
      booked: 0,
      available: 0,
      status: 'OUT',
      byStore: [
        { storeId, storeName: 'Store 1', onHand: 0, booked: 0, available: 0 },
        { storeId: secondStore.id, storeName: 'Store 2', onHand: 0, booked: 0, available: 0 },
      ],
      byStoreTotalLabel: 'Business-wide total',
    });

    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 5 })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'BOOKED', quantity: 2, type: 'ORDER_STATUS' })], context);
    });

    const consolidated = await getInventoryOverview({ storeId: null, stores, storeTotalLabel: 'Business-wide total', page: 1, pageSize: 30, includeValue: false });
    const variant = consolidated.rows[0]!.variants[0]!;
    expect(variant).toMatchObject({ onHand: 5, booked: 2, available: 3, status: 'LOW' });
    expect(variant.byStore).toEqual([
      expect.objectContaining({ storeId, storeName: 'Store 1', onHand: 5, booked: 2, available: 3 }),
      expect.objectContaining({ storeId: secondStore.id, storeName: 'Store 2', onHand: 0, booked: 0, available: 0 }),
    ]);

    const storeTwoView = await getInventoryOverview({ storeId: secondStore.id, stores, storeTotalLabel: 'Business-wide total', page: 1, pageSize: 30, includeValue: false });
    expect(storeTwoView.rows[0]!.variants[0]).toMatchObject({ onHand: 0, booked: 0, available: 0, status: 'OUT' });
    // The breakdown still lists the other store, so staff can see where stock is.
    expect(storeTwoView.rows[0]!.variants[0]!.byStore[0]).toMatchObject({ storeId, onHand: 5, booked: 2, available: 3 });
  });

  it('breaks every bucket down per store, including In air and Lost in air', async () => {
    const secondStore = await createStore(prisma, 'Store 2');
    const stores = [
      { id: storeId, name: 'Store 1' },
      { id: secondStore.id, name: 'Store 2' },
    ];
    const secondStorePurchase = await createPurchaseMovementReference(prisma, {
      storeId: secondStore.id,
      stockItemId,
      quantity: 3,
    });
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 6 })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'BOOKED', quantity: 2, type: 'ORDER_STATUS' })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'DAMAGED', quantity: 1, type: 'ORDER_STATUS' })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'OUTGOING_TRANSIT', quantity: 1, type: 'ORDER_STATUS' })], context);
      // Store 2 has its own purchase in air, and one unit lost in air.
      await applyMovements(tx, [
        {
          stockItemId,
          sourceBucket: 'NULL',
          destinationBucket: 'IN_AIR',
          sourceStoreId: null,
          destinationStoreId: secondStore.id,
          quantity: 3,
          type: 'PURCHASE_ORDER',
          referenceType: 'PURCHASE',
          referenceId: secondStorePurchase.purchaseId,
          purchaseLineId: secondStorePurchase.purchaseLineId,
          reason: 'Ledger test movement',
        },
      ], context);
      await applyMovements(tx, [
        {
          stockItemId,
          sourceBucket: 'IN_AIR',
          destinationBucket: 'LOST_IN_AIR',
          sourceStoreId: secondStore.id,
          destinationStoreId: secondStore.id,
          quantity: 1,
          type: 'PURCHASE_COMPLETION',
          referenceType: 'PURCHASE',
          referenceId: secondStorePurchase.purchaseId,
          purchaseLineId: secondStorePurchase.purchaseLineId,
          reason: 'Ledger test movement',
        },
      ], context);
    });

    const overview = await getInventoryOverview({ storeId: null, stores, storeTotalLabel: 'Business-wide total', page: 1, pageSize: 30, includeValue: false });
    const variant = overview.rows[0]!.variants[0]!;
    expect(variant.byStore).toEqual([
      expect.objectContaining({
        storeId,
        storeName: 'Store 1',
        onHand: 4,
        booked: 2,
        available: 2,
        damaged: 1,
        incomingTransit: 0,
        outgoingTransit: 1,
        inAir: 0,
        lostInAir: 0,
        complete: 0,
        lost: 0,
      }),
      expect.objectContaining({
        storeId: secondStore.id,
        storeName: 'Store 2',
        onHand: 0,
        booked: 0,
        available: 0,
        damaged: 0,
        incomingTransit: 0,
        outgoingTransit: 0,
        inAir: 2,
        lostInAir: 1,
        complete: 0,
        lost: 0,
      }),
    ]);
    // The variant totals still add both stores together.
    expect(variant).toMatchObject({ onHand: 4, booked: 2, available: 2, damaged: 1, outgoingTransit: 1, inAir: 2, lostInAir: 1 });
    expect(overview.summary).toMatchObject({ inAir: 2, lostInAir: 1 });
    expect(await getInAirTotals([stockItemId], secondStore.id)).toEqual(
      new Map([[stockItemId, { inAir: 2, lostInAir: 1 }]]),
    );

    // Scoping the headline figures to one store filters its totals but keeps
    // the other store visible in the breakdown.
    const scoped = await getInventoryOverview({ storeId: secondStore.id, stores, storeTotalLabel: 'Business-wide total', page: 1, pageSize: 30, includeValue: false });
    expect(scoped.rows[0]!.variants[0]).toMatchObject({ onHand: 0, inAir: 2, lostInAir: 1 });
    expect(scoped.rows[0]!.variants[0]!.byStore).toHaveLength(2);
    expect(scoped.summary).toMatchObject({ inAir: 2, lostInAir: 1 });
  });

  it('treats Available as the sellable bucket and flags legacy negative values', async () => {
    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ quantity: 2 })], context);
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'BOOKED', quantity: 1, type: 'ORDER_STATUS' })], context);
    });
    const low = await getInventoryOverview({ ...params(), storeId: null, includeValue: false });
    expect(low.rows[0]!.variants[0]).toMatchObject({ onHand: 2, booked: 1, available: 1, status: 'LOW' });

    await withTransaction(async (tx) => {
      await applyMovements(tx, [move({ source: 'AVAILABLE', destination: 'BOOKED', quantity: 1, type: 'ORDER_STATUS' })], context);
    });
    const out = await getInventoryOverview({ ...params(), storeId: null, includeValue: false });
    expect(out.rows[0]!.variants[0]).toMatchObject({ onHand: 2, booked: 2, available: 0, status: 'OUT' });

    // Normal movements cannot overdraw a real bucket. Keep the legacy-negative
    // display path covered for data that predates the balance guard.
    await prisma.inventoryBalance.updateMany({ where: { stockItemId, storeId, bucket: 'AVAILABLE' }, data: { quantity: -1 } });
    const negative = await getInventoryOverview({ ...params(), storeId: null, includeValue: false });
    expect(negative.rows[0]!.variants[0]!.status).toBe('NEGATIVE');
    expect(negative.summary.outOfStockVariants).toBe(1);
  });
});

describe('adjustments', () => {
  const base = (overrides: Partial<Parameters<typeof createAdjustment>[1]> = {}) => ({
    storeId,
    reasonKind: 'STOCK_COUNT' as const,
    reason: 'Physical count correction',
    lines: [{ stockItemId, sourceBucket: 'AVAILABLE' as const, destinationBucket: 'DAMAGED' as const, quantity: 2 }],
    post: true,
    ...overrides,
  });

  it('posts a draft as ledger movements and stamps the document posted', async () => {
    await stockIn(prisma, { storeId, stockItemId, quantity: 10 });

    const created = await createAdjustment(actor, base());
    expect(created).toMatchObject({ status: 'POSTED' });
    expect(created.code).toMatch(/^ADJ-/);

    const detail = await getAdjustment(created.id);
    expect(detail).toMatchObject({ status: 'POSTED', postedByName: actor.name });
    expect(detail.lines[0]).toMatchObject({ sourceBucket: 'AVAILABLE', destinationBucket: 'DAMAGED', quantity: 2 });

    const availability = (await getAvailability(storeId, [stockItemId])).get(stockItemId)!;
    expect(availability).toMatchObject({ onHand: 8, damaged: 2 });
    const adjustmentMovements = await prisma.inventoryMovement.findMany({ where: { referenceType: 'ADJUSTMENT', referenceId: created.id } });
    expect(adjustmentMovements).toHaveLength(1);
    expect(adjustmentMovements[0]).toMatchObject({ movementType: 'INVENTORY_ADJUSTMENT', sourceBucket: 'AVAILABLE', destinationBucket: 'DAMAGED' });
  });

  it('leaves a draft holding no stock until it is posted', async () => {
    await stockIn(prisma, { storeId, stockItemId, quantity: 10 });
    const draft = await createAdjustment(actor, base({ post: false }));
    expect(draft.status).toBe('DRAFT');
    expect((await getAvailability(storeId, [stockItemId])).get(stockItemId)).toMatchObject({ onHand: 10, damaged: 0 });

    await postAdjustment(actor, draft.id);
    expect((await getAvailability(storeId, [stockItemId])).get(stockItemId)).toMatchObject({ onHand: 8, damaged: 2 });
    await expect(postAdjustment(actor, draft.id)).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('refuses a posting that would overdrawn its source bucket and keeps the draft', async () => {
    await stockIn(prisma, { storeId, stockItemId, quantity: 1 });
    const draft = await createAdjustment(actor, base({ post: false }));
    await expect(postAdjustment(actor, draft.id)).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

    expect((await getAdjustment(draft.id)).status).toBe('DRAFT');
    expect(await prisma.inventoryMovement.count({ where: { referenceType: 'ADJUSTMENT' } })).toBe(0);
    expect((await getAvailability(storeId, [stockItemId])).get(stockItemId)).toMatchObject({ onHand: 1, damaged: 0 });
  });

  it('reverses a posted adjustment with compensating movements and blocks a second reversal', async () => {
    await stockIn(prisma, { storeId, stockItemId, quantity: 10 });
    const created = await createAdjustment(actor, base());
    const reversed = await reverseAdjustment(actor, { adjustmentId: created.id, reason: 'Counted the units again' });

    expect(reversed.code).toMatch(/^ADJ-/);
    expect((await getAvailability(storeId, [stockItemId])).get(stockItemId)).toMatchObject({ onHand: 10, damaged: 0 });

    const original = await getAdjustment(created.id);
    expect(original).toMatchObject({ status: 'REVERSED', reversalReason: 'Counted the units again' });
    await expect(reverseAdjustment(actor, { adjustmentId: created.id, reason: 'Twice now' })).rejects.toMatchObject({ code: 'INVALID_STATUS' });
  });

  it('enforces adjustment permissions, store scope and a descriptive reason', async () => {
    await stockIn(prisma, { storeId, stockItemId, quantity: 10 });
    const otherStore = await createStore(prisma, 'Other store');
    const clerk = await createUserContext(prisma, { permissions: ['inventory.view'] });
    const scopedActor = await createUserContext(prisma, { permissions: ['inventory.adjust'], storeIds: [storeId] });

    await expect(createAdjustment(clerk, base())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(createAdjustment(scopedActor, base({ storeId: otherStore.id }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(createAdjustment(actor, base({ reason: 'oops' }))).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createAdjustment(actor, base({ lines: [] }))).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('lists adjustments by store, status and text', async () => {
    await stockIn(prisma, { storeId, stockItemId, quantity: 10 });
    const posted = await createAdjustment(actor, base({ reason: 'Water damage in the back room' }));
    await createAdjustment(actor, base({ post: false, reason: 'Pending recount' }));

    const all = await listAdjustments({ storeId, page: 1, pageSize: 10 });
    expect(all.total).toBe(2);

    const postedOnly = await listAdjustments({ storeId, status: 'POSTED', page: 1, pageSize: 10 });
    expect(postedOnly.rows.map((row) => row.id)).toEqual([posted.id]);

    const searched = await listAdjustments({ storeId, q: 'Water damage', page: 1, pageSize: 10 });
    expect(searched.rows.map((row) => row.code)).toEqual([posted.code]);
  });
});
