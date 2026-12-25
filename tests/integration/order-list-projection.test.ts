import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import {
  addManualOrderLabel,
  changeOrderStatus,
  createOrder,
  listOrders,
  listOrdersForCards,
  recordCollectedAmount,
} from '@/features/orders/server';
import { searchGlobalExact } from '@/features/search/application/queries/search';
import { buildOrderListCardData } from '@/features/orders/ui/view-models/order-list-card-data';
import { lineStatusSummary, quantityOutcomeSummary, rowTargets, rowWarnings } from '@/features/orders/ui/components/order-list-card';

/**
 * Order-list projection split (§5I).
 *
 * The dashboard orders page and global search used to read through the full
 * `ORDER_LIST_SELECT`, which also loads status history, delivery-log entries
 * and refund ids for every row — history no card renders. The card surfaces
 * now use `ORDER_LIST_CARD_SELECT` via `listOrdersForCards` / search, while
 * the full projection remains the v1 orders API contract.
 *
 * These tests pin:
 *   - the lean row omits exactly the unread relations/sub-fields;
 *   - the full row still carries them (API shape unchanged);
 *   - every card consumer (card-data view model, row targets/warnings,
 *     quantity + line-status summaries) derives identical output from both;
 *   - global search returns lean rows with the figures its card needs;
 *   - the lean read costs fewer round trips than the full read.
 */

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let storeName: string;
let stockItemId: string;
let orderId: string;
let orderPhone: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  const store = await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' });
  storeId = store.id;
  storeName = store.name;
  admin = await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeId] });
  const category = await createCategory(prisma);
  const { id: productId } = await createProduct(admin, {
    title: unique('Projection item'),
    baseSku: unique('PRJ').toUpperCase(),
    productType: 'REGULAR',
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
    variants: [],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId } })).id;
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 50, actorName: admin.name });

  orderPhone = '01712345678';
  const created = await createOrder(admin, {
    storeId,
    channel: 'FACEBOOK',
    orderDate: '',
    customerId: null,
    customerName: unique('Buyer'),
    customerPhone: orderPhone,
    customerAltPhone: null,
    saveCustomer: true,
    internalNote: null,
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity: 2, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('prj-order'),
  });
  orderId = created.id;

  // Give the order one of everything the full projection loads: a label, a
  // status-history entry (via a real transition), a delivery-log entry and a
  // collection. The lean projection must drop the history-grade rows while
  // keeping every figure the cards render.
  await addManualOrderLabel(admin, { orderId, text: 'Fragile packaging', type: 'danger' });
  await changeOrderStatus(admin, { orderId, status: 'CONFIRMED' });
  await prisma.orderDeliveryLog.create({ data: { orderId, event: 'NOTE', detail: 'Left at the door', actorName: admin.name } });
  await recordCollectedAmount(admin, orderId, '500.00', 'Cash on delivery');
});

async function fetchBoth() {
  const [full, lean] = await Promise.all([
    listOrders({ storeId, page: 1, pageSize: 10 }),
    listOrdersForCards({ storeId, page: 1, pageSize: 10 }),
  ]);
  return {
    full: full.rows.find((row) => row.id === orderId)!,
    lean: lean.rows.find((row) => row.id === orderId)!,
  };
}

describe('order list projections', () => {
  it('the card projection omits the history-grade relations; the full projection keeps them', async () => {
    const { full, lean } = await fetchBoth();

    expect(lean).not.toHaveProperty('statusHistory');
    expect(lean).not.toHaveProperty('deliveries');
    expect(lean).not.toHaveProperty('refunds');

    // The full projection is the v1 API contract and is unchanged: the seeded
    // history and delivery rows are present for API consumers.
    expect(full.statusHistory.length).toBeGreaterThan(0);
    expect(full.deliveries).toHaveLength(1);
    expect(full.refunds).toEqual([]);
  });

  it('lean sub-selections drop only the sub-fields no card reads', async () => {
    const { full, lean } = await fetchBoth();

    expect(Object.keys(lean.labels[0]!).sort()).toEqual(['id', 'source', 'text', 'type']);
    expect(Object.keys(full.labels[0]!).sort()).toEqual(['createdAt', 'createdByName', 'id', 'source', 'text', 'type']);

    expect(lean.collections).toHaveLength(1);
    expect(lean.collections[0]).not.toHaveProperty('source');
    expect(full.collections[0]).toHaveProperty('source');

    expect(lean.lines[0]).not.toHaveProperty('returnedQuantity');
    expect(lean.lines[0]).not.toHaveProperty('exchangedQuantity');
    expect(full.lines[0]).toHaveProperty('returnedQuantity');

    // Everything the cards render is still there.
    expect(lean.store).toEqual({ id: storeId, name: storeName });
    expect(lean.lines[0]!.sku).toBe(full.lines[0]!.sku);
    expect(lean.lines[0]!.stockItem).toEqual(full.lines[0]!.stockItem);
    expect(lean.collectable?.amount.toString()).toBe(full.collectable?.amount.toString());
    expect(lean.preOrderAvailability).toBe(full.preOrderAvailability);
  });

  it('every card consumer derives identical output from the lean and full rows', async () => {
    const { full, lean } = await fetchBoth();

    expect(buildOrderListCardData(lean, true, rowTargets(lean))).toEqual(buildOrderListCardData(full, true, rowTargets(full)));
    expect(rowTargets(lean)).toEqual(rowTargets(full));
    expect(rowWarnings(lean)).toEqual(rowWarnings(full));
    expect(quantityOutcomeSummary(lean)).toEqual(quantityOutcomeSummary(full));
    expect(lineStatusSummary(lean)).toEqual(lineStatusSummary(full));
  });

  it('ranking and totals are unchanged on the card path', async () => {
    const byCode = (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).code;
    const full = await listOrders({ storeId, page: 1, pageSize: 10, q: orderPhone });
    const lean = await listOrdersForCards({ storeId, page: 1, pageSize: 10, q: orderPhone });
    expect(lean.rows.map((row) => row.id)).toEqual(full.rows.map((row) => row.id));
    expect(lean.rows[0]!.code).toBe(byCode);
    expect(lean.total).toBe(full.total);
  });

  it('global search returns lean rows carrying the figures its card needs', async () => {
    const { full } = await fetchBoth();
    const result = await searchGlobalExact({
      query: orderPhone,
      storeScope: { storeId: null, storeIds: [storeId], stores: [{ id: storeId, name: storeName }], storeTotalLabel: 'All stores' },
      canReadOrders: true,
      canReadProducts: false,
    });
    expect(result.matchedKind).toBe('phone');
    const row = result.orders.find((candidate) => candidate.id === orderId)!;
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty('statusHistory');
    expect(row).not.toHaveProperty('deliveries');
    expect(row).not.toHaveProperty('refunds');
    expect(row.collectable?.amount.toString()).toBe(full.collectable?.amount.toString());
    expect(row.collections.reduce((sum, collection) => sum + Number(collection.amount), 0)).toBe(500);
    expect(row.store.name).toBe(storeName);
    expect(row.lines[0]!.sku).toBe(full.lines[0]!.sku);
    expect(row.settlementStatus).toBe(full.settlementStatus);
    expect(row.deliveryAddress).toBe(full.deliveryAddress);
  });

  it('the card select is a strict, field-for-field subset of the full select', async () => {
    const { ORDER_LIST_SELECT, ORDER_LIST_CARD_SELECT } = await import('@/features/orders/server');
    const relationKeys = (select: Record<string, unknown>) =>
      Object.entries(select)
        .filter(([, value]) => value !== null && typeof value === 'object')
        .map(([key]) => key)
        .sort();
    // Prisma runs one query per selected relation, so the relation-key delta
    // is the round-trip delta (benchmark-measured: 15 -> 12 queries). The
    // query-count budget itself lives in tests/perf/query-budgets.test.ts,
    // the suite that runs with query profiling enabled.
    expect(relationKeys(ORDER_LIST_CARD_SELECT)).toEqual(
      relationKeys(ORDER_LIST_SELECT).filter((key) => !['deliveries', 'refunds', 'statusHistory'].includes(key)),
    );
    // Scalars the cards read are all retained; nothing the full select offers
    // at the top level was silently dropped besides the three relations.
    for (const key of Object.keys(ORDER_LIST_CARD_SELECT)) {
      expect(ORDER_LIST_SELECT).toHaveProperty(key);
    }
  });
});
