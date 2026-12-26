import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { bookConsignment } from '@/features/courier/server';
import { changeOrderStatus, createOrder, listOrders, orderStatusCountsFor } from '@/features/orders/server';

/**
 * Order search semantics (§5): exact matches for order code, canonical
 * order id, complete normalized phones (primary + alternative) and courier
 * consignment id rank before partial customer-name matches; the name rule
 * only fires for letters+whitespace queries; tracking codes never match;
 * ranking is resolved against the full filtered set before pagination.
 * Also covers the pre-order availability filter (§11) end to end.
 */

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let clerk: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let otherStoreId: string;
let stockItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;
function setNodeEnv(value: string | undefined) { env.NODE_ENV = value; }

async function makeProduct(): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('Search item'),
    baseSku: unique('SRC').toUpperCase(),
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
    variants: [{ sku: unique('SRCV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

async function stockIn(quantity: number, store = storeId): Promise<void> {
  await seedStockIn(prisma, { storeId: store, stockItemId, quantity, actorName: admin.name });
}

function orderInput(overrides: {
  customerName?: string;
  customerPhone?: string | null;
  customerAltPhone?: string | null;
  store?: string;
  quantity?: number;
} = {}) {
  return {
    storeId: overrides.store ?? storeId,
    channel: 'FACEBOOK' as const,
    orderDate: '',
    customerId: null,
    customerName: overrides.customerName ?? unique('Buyer'),
    customerPhone: overrides.customerPhone ?? '01712345678',
    customerAltPhone: overrides.customerAltPhone ?? null,
    saveCustomer: true,
    internalNote: null,
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity: overrides.quantity ?? 1, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
    deliveryCharge: '60.00',
    orderDiscountType: null as null,
    orderDiscountValue: null as null,
    amountPaid: null as null,
    idempotencyKey: unique('search-order'),
  };
}

const search = (q: string, extra: { page?: number; pageSize?: number; status?: 'PENDING' | 'CONFIRMED' | 'PRE_ORDER'; store?: string } = {}) =>
  listOrders({ q, storeId: extra.store ?? storeId, page: extra.page ?? 1, pageSize: extra.pageSize ?? 25, ...(extra.status ? { status: extra.status } : {}) });

/** Directly seeded PRE_ORDER-status order (line status configurable) for availability-filter cases. */
async function seedPreOrder(
  store: string,
  quantity: number,
  lineStatus: string,
  itemId = stockItemId,
  extraLines: Array<{ quantity: number; status: string }> = [],
) {
  const item = await prisma.stockItem.findUniqueOrThrow({ where: { id: itemId } });
  return prisma.order.create({
    data: {
      code: unique('PO').toUpperCase(),
      storeId: store,
      orderDate: new Date(),
      status: 'PRE_ORDER',
      customerName: 'Preorder buyer',
      customerPhone: '01711112222',
      lines: {
        create: [{
          stockItemId: itemId, position: 0, productTitle: item.title, variantLabel: null, sku: item.sku,
          productType: 'REGULAR', listPrice: '1000.00', quantity,
          unitPrice: '1000.00', lineTotal: '1000.00', status: lineStatus as never,
        }, ...extraLines.map((line, index) => ({
          stockItemId: itemId, position: index + 1, productTitle: item.title, variantLabel: null, sku: item.sku,
          productType: 'REGULAR' as const, listPrice: '1000.00', quantity: line.quantity,
          unitPrice: '1000.00', lineTotal: '1000.00', status: line.status as never,
        }))],
      },
    },
  });
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  setNodeEnv('development');
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  otherStoreId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  stockItemId = await makeProduct();
  clerk = await createUserContext(prisma, {
    permissions: ['orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.confirm', 'courier.booking.create'],
    storeIds: [storeId],
  });
  await stockIn(500);
});

afterAll(() => {
  setNodeEnv(originalNodeEnv);
});

describe('order search matching', () => {
  it('matches the exact order code and the canonical order id', async () => {
    const created = await createOrder(clerk, orderInput());
    const stored = await prisma.order.findUniqueOrThrow({ where: { id: created.id } });

    expect((await search(stored.code)).rows.map((row) => row.id)).toEqual([created.id]);
    expect((await search(stored.code.toLowerCase())).total).toBe(1);
    expect((await search(created.id)).rows.map((row) => row.id)).toEqual([created.id]);
  });

  it('matches complete phone numbers in local and international formats, primary and alternative', async () => {
    const created = await createOrder(clerk, orderInput({ customerPhone: '01712345678', customerAltPhone: '01898765432' }));

    for (const q of ['01712345678', '+8801712345678', '8801712345678', '01712 345678', '+880 1712-345678']) {
      const result = await search(q);
      expect(result.rows.map((row) => row.id), `query ${q}`).toEqual([created.id]);
    }
    expect((await search('01898765432')).rows.map((row) => row.id)).toEqual([created.id]);
    expect((await search('+8801898765432')).total).toBe(1);
  });

  it('does not substring-match partial phone numbers or names with digits/symbols', async () => {
    await createOrder(clerk, orderInput({ customerName: 'Rahimul Islam', customerPhone: '01712345678' }));

    // Partial phone: not a complete number, and not letters-only → no rules fire.
    expect((await search('171234')).total).toBe(0);
    expect((await search('0171234')).total).toBe(0);
    // Digits or symbols in the query disqualify the partial-name rule.
    expect((await search('Rahim2')).total).toBe(0);
    expect((await search('rahim@example.com')).total).toBe(0);
    expect((await search('Rahim!')).total).toBe(0);
    // Letters-only partial name (any case) still matches.
    expect((await search('rahim')).total).toBe(1);
    expect((await search('ISLAM')).total).toBe(1);
  });

  it('matches Bangla partial names', async () => {
    await createOrder(clerk, orderInput({ customerName: 'রহিম উদ্দিন' }));
    expect((await search('রহিম')).total).toBe(1);
    expect((await search('উদ্দিন সাহেব')).total).toBe(0);
  });

  it('matches the courier consignment id exactly and never the tracking code', async () => {
    const created = await createOrder(clerk, orderInput({ customerName: 'Zubair Hossain' }));
    await changeOrderStatus(clerk, { orderId: created.id, status: 'CONFIRMED' });
    await bookConsignment(clerk, {
      orderId: created.id,
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '12 Test Road, Bogura',
      codAmount: '1060.00',
      note: null,
      consignmentId: 'CN-SEARCH-7788',
    });
    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: created.id } });
    expect(consignment.trackingCode).toBeTruthy();

    expect((await search('CN-SEARCH-7788')).rows.map((row) => row.id)).toEqual([created.id]);
    expect((await search(consignment.trackingCode!)).total).toBe(0);
  });

  it('ranks an exact consignment match ahead of newer partial-name matches across pages', async () => {
    // Oldest order: exact consignment id 'ANIKA' (letters-only, so the name
    // rule would also fire for other orders), name unrelated.
    const exact = await createOrder(clerk, orderInput({ customerName: 'Zubair Hossain' }));
    await changeOrderStatus(clerk, { orderId: exact.id, status: 'CONFIRMED' });
    await bookConsignment(clerk, {
      orderId: exact.id,
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '12 Test Road, Bogura',
      codAmount: '1060.00',
      note: null,
      consignmentId: 'ANIKA',
    });
    // 25 newer partial-name matches that would fill page 1 by recency alone.
    for (let index = 0; index < 25; index += 1) {
      await createOrder(clerk, orderInput({ customerName: 'Anika Rahman' }));
    }

    const page1 = await search('Anika', { page: 1, pageSize: 25 });
    expect(page1.total).toBe(26);
    expect(page1.rows[0]?.id).toBe(exact.id);
    expect(page1.rows).toHaveLength(25);
    const page2 = await search('Anika', { page: 2, pageSize: 25 });
    expect(page2.rows).toHaveLength(1);
    expect(page2.rows[0]?.id).not.toBe(exact.id);
  });

  it('still constrains search by the ordinary status filter', async () => {
    const pending = await createOrder(clerk, orderInput({ customerName: 'Anika Rahman' }));
    const confirmed = await createOrder(clerk, orderInput({ customerName: 'Anika Rahman' }));
    await changeOrderStatus(clerk, { orderId: confirmed.id, status: 'CONFIRMED' });

    const onlyConfirmed = await search('Anika', { status: 'CONFIRMED' });
    expect(onlyConfirmed.total).toBe(1);
    expect(onlyConfirmed.rows[0]?.id).toBe(confirmed.id);
    const onlyPending = await search('Anika', { status: 'PENDING' });
    expect(onlyPending.rows.map((row) => row.id)).toEqual([pending.id]);
  });
});

describe('pre-order availability filter', () => {
  // A dedicated item whose AVAILABLE balance this describe fully controls
  // (the shared search item is stocked at 500 for creation reservations).
  let preorderItemId: string;
  async function preorderStockIn(quantity: number, store: string): Promise<void> {
    await seedStockIn(prisma, { storeId: store, stockItemId: preorderItemId, quantity, actorName: admin.name });
  }

  beforeEach(async () => {
    const category = await createCategory(prisma);
    const { id } = await createProduct(admin, {
      title: unique('Preorder item'),
      baseSku: unique('PRE').toUpperCase(),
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
      variants: [{ sku: unique('PREV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
    });
    preorderItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
  });

  it('classifies AVAILABLE vs UNAVAILABLE with the reservation add-back', async () => {
    await preorderStockIn(3, storeId);
    const available = await seedPreOrder(storeId, 2, 'PRE_ORDER', preorderItemId);
    const short = await seedPreOrder(storeId, 5, 'PRE_ORDER', preorderItemId);
    // Own PENDING booking is added back: balance 3 + own 4 covers qty 4 even
    // though the raw balance alone would not.
    const addedBack = await seedPreOrder(storeId, 4, 'PENDING', preorderItemId);
    // Mixed order: the booked line adds back, but the PRE_ORDER line (qty 100)
    // does not fit — the order as a whole is unavailable.
    const mixedShort = await seedPreOrder(storeId, 4, 'PENDING', preorderItemId, [
      { quantity: 100, status: 'PRE_ORDER' },
    ]);
    // Mixed order where every line fits (booked via add-back, pre-order via balance).
    const mixedAvailable = await seedPreOrder(storeId, 4, 'PENDING', preorderItemId, [
      { quantity: 2, status: 'PRE_ORDER' },
    ]);

    const availableList = await listOrders({ preorderAvailability: 'AVAILABLE', status: 'PRE_ORDER', page: 1, pageSize: 25 });
    const availableIds = availableList.rows.map((row) => row.id).sort();
    expect(availableIds).toEqual([addedBack.id, available.id, mixedAvailable.id].sort());

    const unavailableList = await listOrders({ preorderAvailability: 'UNAVAILABLE', status: 'PRE_ORDER', page: 1, pageSize: 25 });
    const unavailableIds = unavailableList.rows.map((row) => row.id).sort();
    expect(unavailableIds).toEqual([mixedShort.id, short.id].sort());
  });

  it('scopes the availability resolution to the requested stores', async () => {
    await preorderStockIn(10, storeId);
    await preorderStockIn(10, otherStoreId);
    const mine = await seedPreOrder(storeId, 1, 'PRE_ORDER', preorderItemId);
    const foreign = await seedPreOrder(otherStoreId, 1, 'PRE_ORDER', preorderItemId);

    const scoped = await listOrders({ storeId, preorderAvailability: 'AVAILABLE', status: 'PRE_ORDER', page: 1, pageSize: 25 });
    expect(scoped.rows.map((row) => row.id)).toEqual([mine.id]);
    const unscoped = await listOrders({ preorderAvailability: 'AVAILABLE', status: 'PRE_ORDER', page: 1, pageSize: 25 });
    expect(unscoped.rows.map((row) => row.id).sort()).toEqual([mine.id, foreign.id].sort());
  });
  it('single-query page/total parity with the id-set fallback path (incl. pagination)', async () => {
    await preorderStockIn(10, storeId);
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      ids.push((await seedPreOrder(storeId, 2, 'PRE_ORDER', preorderItemId)).id);
    }
    const short = await seedPreOrder(storeId, 999, 'PRE_ORDER', preorderItemId);

    for (const availability of ['AVAILABLE', 'UNAVAILABLE'] as const) {
      // Simple params take the single-query CTE path; adding a product filter
      // forces the established id-set fallback. Both must agree on ids+total.
      const rawPage1 = await listOrders({ preorderAvailability: availability, status: 'PRE_ORDER', page: 1, pageSize: 2 });
      const fbPage1 = await listOrders({ preorderAvailability: availability, status: 'PRE_ORDER', product: 'Preorder', page: 1, pageSize: 2 });
      const rawPage2 = await listOrders({ preorderAvailability: availability, status: 'PRE_ORDER', page: 2, pageSize: 2 });
      const fbPage2 = await listOrders({ preorderAvailability: availability, status: 'PRE_ORDER', product: 'Preorder', page: 2, pageSize: 2 });
      expect(fbPage1.total).toBe(rawPage1.total);
      expect(fbPage1.rows.map((row) => row.id)).toEqual(rawPage1.rows.map((row) => row.id));
      expect(fbPage2.rows.map((row) => row.id)).toEqual(rawPage2.rows.map((row) => row.id));
      const rawCounts = await orderStatusCountsFor({ preorderAvailability: availability });
      const fbCounts = await orderStatusCountsFor({ preorderAvailability: availability, product: 'Preorder' });
      expect(fbCounts).toEqual(rawCounts);
    }
    const available = await listOrders({ preorderAvailability: 'AVAILABLE', status: 'PRE_ORDER', page: 1, pageSize: 25 });
    expect(available.rows.map((row) => row.id).sort()).toEqual(ids.sort());
    const unavailable = await listOrders({ preorderAvailability: 'UNAVAILABLE', status: 'PRE_ORDER', page: 1, pageSize: 25 });
    expect(unavailable.rows.map((row) => row.id)).toEqual([short.id]);
  });

});
