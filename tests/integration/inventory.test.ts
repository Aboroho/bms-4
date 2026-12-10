import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { applyStockMovements, getAvailability } from '@/features/inventory/service';
import { createAdjustment } from '@/features/inventory/adjustments';
import { getInventoryOverview } from '@/features/inventory/stock-list';
import { withTransaction, lockStockBalances } from '@/lib/db-utils';

let prisma: PrismaClient;
let actor: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;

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
    productType: 'REGULAR',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: '500.00',
    discountPrice: null,
    purchaseCost: '300.00',
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
  });
  const item = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
  stockItemId = item.id;
});

const context = { actorId: 'test-actor', actorName: 'Test Actor' };

describe('inventory ledger', () => {
  it('records signed movements and keeps a replayable running balance', async () => {
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 10, type: 'PURCHASE_RECEIPT' }], context);
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: -3, type: 'SALE' }], context);
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 2, type: 'SALE_RETURN' }], context);
    });
    const balance = await prisma.inventoryStockBalance.findFirstOrThrow({ where: { stockItemId, storeId } });
    expect(balance.onHand).toBe(9);
    const movements = await prisma.inventoryMovement.findMany({ where: { stockItemId, storeId }, orderBy: { createdAt: 'asc' } });
    expect(movements.map((movement) => movement.quantity)).toEqual([10, -3, 2]);
    expect(movements.at(-1)?.balanceAfter).toBe(9);
    // Replay the ledger to prove the balance is derivable
    expect(movements.reduce((total, movement) => total + movement.quantity, 0)).toBe(balance.onHand);
  });

  it('rejects a sale that would make available stock negative', async () => {
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 2, type: 'PURCHASE_RECEIPT' }], context);
    });
    await expect(
      withTransaction(async (tx) => {
        await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: -3, type: 'SALE' }], context);
      }),
    ).rejects.toThrow(/Not enough available stock/i);
    const balance = await prisma.inventoryStockBalance.findFirstOrThrow({ where: { stockItemId, storeId } });
    expect(balance.onHand).toBe(2);
  });

  it('reservation reduces availability without changing on-hand', async () => {
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 5, type: 'PURCHASE_RECEIPT' }], context);
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 2, type: 'RESERVATION' }], context);
    });
    const availability = await getAvailability(storeId, [stockItemId]);
    expect(availability.get(stockItemId)).toMatchObject({ onHand: 5, reserved: 2, available: 3 });

    await expect(
      withTransaction(async (tx) => {
        await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: -4, type: 'SALE' }], context);
      }),
    ).rejects.toThrow(/Not enough available stock/i);

    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: -2, type: 'RESERVATION_RELEASE' }], context);
    });
    expect((await getAvailability(storeId, [stockItemId])).get(stockItemId)).toMatchObject({ reserved: 0, available: 5 });
  });

  it('keeps damaged and pending-inspection stock in separate buckets', async () => {
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 6, type: 'PURCHASE_RECEIPT' }], context);
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'PENDING_INSPECTION', quantity: 2, type: 'SALE_RETURN' }], context);
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'DAMAGED', quantity: 1, type: 'INSPECTION_DAMAGE' }], context);
    });
    const availability = (await getAvailability(storeId, [stockItemId])).get(stockItemId)!;
    expect(availability).toMatchObject({ onHand: 6, pendingInspection: 2, damaged: 1 });
  });

  it('rolls back the balance when the transaction fails', async () => {
    await expect(
      withTransaction(async (tx) => {
        await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 4, type: 'ADJUSTMENT_IN' }], context);
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await prisma.inventoryStockBalance.count({ where: { stockItemId, storeId } })).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { stockItemId, storeId } })).toBe(0);
  });

  it('serialises concurrent sales and never oversells', async () => {
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 5, type: 'PURCHASE_RECEIPT' }], context);
    });
    const results: string[] = [];
    await Promise.allSettled(
      Array.from({ length: 8 }).map(async () => {
        try {
          await withTransaction((tx) =>
            applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: -1, type: 'SALE' }], context),
          );
          results.push('sold');
        } catch (error) {
          // Row-lock timeouts and stock errors both mean "not sold"; either way
          // the invariant is that no more than 5 sales can commit.
          results.push(String((error as Error).message).slice(0, 40));
        }
      }),
    );
    expect(results.filter((result) => result === 'sold')).toHaveLength(5);
    const balance = await prisma.inventoryStockBalance.findFirstOrThrow({ where: { stockItemId, storeId } });
    expect(balance.onHand).toBe(0);
    expect(await prisma.inventoryMovement.count({ where: { stockItemId, storeId, movementType: 'SALE' } })).toBe(5);
  });

  it('locks balances in a stable order for multiple items', async () => {
    const category = await createCategory(prisma);
    const other = await createProduct(actor, {
      title: unique('Ledger item 2'),
      baseSku: unique('LG2').toUpperCase(),
      productType: 'REGULAR',
      categoryId: category.id,
      brandId: null,
      description: null,
      sellingPrice: '100.00',
      discountPrice: null,
      purchaseCost: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [],
      seoTitle: null,
      seoDescription: null,
      attributeIds: [],
      variants: [],
    });
    const otherItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: other.id } });
    await withTransaction(async (tx) => {
      const locked = await lockStockBalances(tx, [
        { stockItemId: otherItem.id, storeId },
        { stockItemId, storeId },
        { stockItemId, storeId },
      ]);
      expect(locked.size).toBe(2);
    });
  });

  it('allows negative stock only with an explicit override', async () => {
    await expect(
      withTransaction(async (tx) => {
        await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: -2, type: 'ADJUSTMENT_OUT' }], context);
      }),
    ).rejects.toThrow();
    await withTransaction(async (tx) => {
      await applyStockMovements(
        tx,
        [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: -2, type: 'ADJUSTMENT_OUT', allowNegative: true }],
        context,
      );
    });
    const balance = await prisma.inventoryStockBalance.findFirstOrThrow({ where: { stockItemId, storeId } });
    expect(balance.onHand).toBe(-2);
  });
});

describe('inventory overview store totals', () => {
  it('scopes stock values behind costs.view and uses average cost consistently', async () => {
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [
        { stockItemId, storeId, bucket: 'SELLABLE', quantity: 5, type: 'PURCHASE_RECEIPT' },
        { stockItemId, storeId, bucket: 'PENDING_INSPECTION', quantity: 2, type: 'SALE_RETURN' },
        { stockItemId, storeId, bucket: 'DAMAGED', quantity: 1, type: 'INSPECTION_DAMAGE' },
      ], context);
    });
    await prisma.stockItem.update({ where: { id: stockItemId }, data: { averageCost: '12.50' } });

    const params = {
      storeId: null,
      stores: [{ id: storeId, name: 'Store 1' }],
      page: 1,
      pageSize: 30,
    };
    const withCosts = await getInventoryOverview({ ...params, includeValue: true });
    expect(withCosts.rows[0]?.stockValue).toBe(87.5);
    expect(withCosts.rows[0]?.variants[0]?.stockValue).toBe(87.5);
    expect(withCosts.summary.inventoryValue).toBe(87.5);

    const withoutCosts = await getInventoryOverview({ ...params, includeValue: false });
    expect(withoutCosts.rows[0]?.stockValue).toBe(0);
    expect(withoutCosts.rows[0]?.variants[0]?.stockValue).toBe(0);
    expect(withoutCosts.summary.inventoryValue).toBe(0);
  });

  it('includes zero-stock variants and every store plus a business-wide total', async () => {
    const secondStore = await createStore(prisma, 'Store 2');
    const stores = [
      { id: storeId, name: 'Store 1' },
      { id: secondStore.id, name: 'Store 2' },
    ];

    const empty = await getInventoryOverview({
      storeId: null,
      stores,
      storeTotalLabel: 'Business-wide total',
      page: 1,
      pageSize: 30,
      includeValue: false,
    });
    expect(empty.total).toBe(1);
    expect(empty.rows[0]?.variants[0]).toMatchObject({
      onHand: 0,
      reserved: 0,
      available: 0,
      status: 'OUT',
      byStore: [
        { storeId, storeName: 'Store 1', onHand: 0, reserved: 0, available: 0 },
        { storeId: secondStore.id, storeName: 'Store 2', onHand: 0, reserved: 0, available: 0 },
      ],
      byStoreTotal: { onHand: 0, reserved: 0, available: 0 },
      byStoreTotalLabel: 'Business-wide total',
    });

    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [
        { stockItemId, storeId, bucket: 'SELLABLE', quantity: 5, type: 'PURCHASE_RECEIPT' },
        { stockItemId, storeId, bucket: 'SELLABLE', quantity: 2, type: 'RESERVATION' },
      ], context);
    });

    const consolidated = await getInventoryOverview({
      storeId: null,
      stores,
      storeTotalLabel: 'Business-wide total',
      page: 1,
      pageSize: 30,
      includeValue: false,
    });
    const variant = consolidated.rows[0]!.variants[0]!;
    expect(variant).toMatchObject({ onHand: 5, reserved: 2, available: 3, status: 'LOW' });
    expect(variant.byStore).toEqual([
      { storeId, storeName: 'Store 1', onHand: 5, reserved: 2, available: 3 },
      { storeId: secondStore.id, storeName: 'Store 2', onHand: 0, reserved: 0, available: 0 },
    ]);
    expect(variant.byStoreTotal).toEqual({ onHand: 5, reserved: 2, available: 3 });

    const storeTwoView = await getInventoryOverview({
      storeId: secondStore.id,
      stores,
      storeTotalLabel: 'Business-wide total',
      page: 1,
      pageSize: 30,
      includeValue: false,
    });
    expect(storeTwoView.rows[0]?.variants[0]).toMatchObject({
      onHand: 0,
      reserved: 0,
      available: 0,
      status: 'OUT',
      byStore: [
        { storeId, storeName: 'Store 1', onHand: 5, reserved: 2, available: 3 },
        { storeId: secondStore.id, storeName: 'Store 2', onHand: 0, reserved: 0, available: 0 },
      ],
      byStoreTotal: { onHand: 5, reserved: 2, available: 3 },
      byStoreTotalLabel: 'Business-wide total',
    });
  });
});

describe('adjustment against reserved stock (spec 4.3)', () => {
  const base = () => ({
    storeId,
    stockItemId,
    bucket: 'SELLABLE' as const,
    direction: -1 as const,
    quantity: 6,
    reasonKind: 'STOCK_COUNT' as const,
    reason: 'Physical count found fewer units',
    note: null,
  });

  it('blocks a decrease that would push available below zero', async () => {
    // 10 on hand, 5 reserved: dropping by 6 would leave 4, below the 5 reserved.
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 10, type: 'ADJUSTMENT_IN' }], context);
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 5, type: 'RESERVATION' }], context);
    });
    await expect(createAdjustment(actor, base())).rejects.toMatchObject({
      code: 'RESERVED_EXCEEDS',
      message: 'Reserved stock exceeds the resulting On-hand quantity.',
    });
  });

  it('requires a reason before the override can bypass the block', async () => {
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 10, type: 'ADJUSTMENT_IN' }], context);
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 5, type: 'RESERVATION' }], context);
    });
    await expect(createAdjustment(actor, { ...base(), allowNegative: true })).rejects.toMatchObject({ code: 'VALIDATION' });

    const result = await createAdjustment(actor, { ...base(), allowNegative: true, overrideReason: 'Recount confirmed the goods are gone' });
    const saved = await prisma.inventoryAdjustment.findUniqueOrThrow({ where: { id: result.id } });
    expect(saved.isOverride).toBe(true);
    expect(saved.overrideReason).toBe('Recount confirmed the goods are gone');
    expect(saved.onHandAfter).toBe(4);
  });

  it('allows a decrease that keeps available positive', async () => {
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 10, type: 'ADJUSTMENT_IN' }], context);
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 2, type: 'RESERVATION' }], context);
    });
    const result = await createAdjustment(actor, { ...base(), quantity: 3 });
    expect(result.code).toMatch(/^ADJ-/);
  });
});
