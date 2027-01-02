import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder } from '@/features/orders/server';
import {
  countReadyToDispatchPrintable,
  listReadyToDispatchPrintableIds,
  loadCourierInvoicePrintRows,
  searchCourierInvoiceOrders,
} from '@/features/pos/server';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
/** One account with access to BOTH stores — the cross-store temptation. */
let multiStoreClerk: Awaited<ReturnType<typeof createUserContext>>;
let storeA: string;
let storeB: string;
let stockItemId: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeA = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  multiStoreClerk = await createUserContext(prisma, {
    permissions: ['orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'invoices.print'],
    storeIds: [storeA, storeB],
  });
  const category = await createCategory(prisma);
  const { id: productId } = await createProduct(admin, {
    title: unique('Label item'),
    baseSku: unique('LBL').toUpperCase(),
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
    variants: [{ sku: unique('VAR').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId } })).id;
  await seedStockIn(prisma, { storeId: storeA, stockItemId, quantity: 20, actorName: admin.name });
  await seedStockIn(prisma, { storeId: storeB, stockItemId, quantity: 20, actorName: admin.name });
});

type Mutate = 'ok' | 'no-consignment' | 'empty-consignment-id' | 'cancelled-consignment' | 'cancelled-order' | 'not-ready';

/**
 * A READY_TO_DISPATCH order with a demo consignment, or one of the ineligible
 * shapes Print all must exclude (fixture surgery, not workflow behaviour).
 */
async function makeOrder(storeId: string, mutate: Mutate = 'ok'): Promise<string> {
  const { id } = await createOrder(multiStoreClerk, {
    storeId,
    channel: 'FACEBOOK',
    orderDate: '',
    customerId: null,
    customerName: unique('Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: true,
    internalNote: null,
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('label-order'),
  });
  if (mutate === 'not-ready') return id;
  await prisma.order.update({
    where: { id },
    data: {
      status: mutate === 'cancelled-order' ? 'CANCELLED' : 'READY_TO_DISPATCH',
      courierStatus: mutate === 'cancelled-consignment' || mutate === 'cancelled-order' ? 'CANCELLED' : 'BOOKED',
      cancelledAt: mutate === 'cancelled-order' ? new Date() : null,
    },
  });
  if (mutate !== 'no-consignment') {
    await prisma.courierConsignment.create({
      data: {
        orderId: id,
        provider: 'demo',
        consignmentId: mutate === 'empty-consignment-id' ? '' : unique('DEMO-C'),
        recipientName: 'Test Receiver',
        recipientPhone: '01712345678',
        recipientAddress: '12 Test Road, Bogura',
        codAmount: 1060,
        cancelledAt: mutate === 'cancelled-consignment' ? new Date() : null,
      },
    });
  }
  return id;
}

describe('courier-label store scoping', () => {
  it('searches and displays only the selected store, even for a multi-store user', async () => {
    const orderA = await makeOrder(storeA);
    const orderB = await makeOrder(storeB);

    const searchA = await searchCourierInvoiceOrders(multiStoreClerk, { query: '', storeId: storeA, page: 1 });
    expect(searchA.rows.map((row) => row.id)).toEqual([orderA]);
    const searchB = await searchCourierInvoiceOrders(multiStoreClerk, { query: '', storeId: storeB, page: 1 });
    expect(searchB.rows.map((row) => row.id)).toEqual([orderB]);
  });

  it('rejects a store the user has no access to', async () => {
    await makeOrder(storeA);
    const outsider = await createUserContext(prisma, {
      permissions: ['orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'invoices.print'],
      storeIds: [storeB],
    });
    await expect(searchCourierInvoiceOrders(outsider, { query: '', storeId: storeA, page: 1 }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(loadCourierInvoicePrintRows([await makeOrder(storeB)], outsider, 'BMS', storeA))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects a whole batch that mixes stores, even with access to both stores', async () => {
    const orderA = await makeOrder(storeA);
    const orderB = await makeOrder(storeB);

    // The batch is refused as a whole: nothing partial is ever returned.
    await expect(loadCourierInvoicePrintRows([orderA, orderB], multiStoreClerk, 'BMS', storeA))
      .rejects.toMatchObject({ code: 'COURIER_LABEL_ORDERS_CHANGED' });
    await expect(loadCourierInvoicePrintRows([orderA, orderB], multiStoreClerk, 'BMS', storeB))
      .rejects.toMatchObject({ code: 'COURIER_LABEL_ORDERS_CHANGED' });

    // Single-store batches load fine in their own scope.
    expect(await loadCourierInvoicePrintRows([orderA], multiStoreClerk, 'BMS', storeA)).toHaveLength(1);
  });

  it('rejects an order that belongs to a different store than the batch scope', async () => {
    const orderA = await makeOrder(storeA);
    await expect(loadCourierInvoicePrintRows([orderA], multiStoreClerk, 'BMS', storeB))
      .rejects.toMatchObject({ code: 'COURIER_LABEL_ORDERS_CHANGED' });
  });

  it('rejects the batch when any order lost its printable consignment — never silently omits it', async () => {
    const ok = await makeOrder(storeA);
    const broken = await makeOrder(storeA, 'empty-consignment-id');
    await expect(loadCourierInvoicePrintRows([ok, broken], multiStoreClerk, 'BMS', storeA))
      .rejects.toMatchObject({ code: 'COURIER_LABEL_ORDERS_CHANGED' });
    // The healthy order alone still prints.
    expect(await loadCourierInvoicePrintRows([ok], multiStoreClerk, 'BMS', storeA)).toHaveLength(1);
  });
});

describe('Print all server-side selection (Ready to dispatch)', () => {
  it('counts eligibility with exclusions, exactly store- and status-scoped', async () => {
    await makeOrder(storeA);
    await makeOrder(storeA);
    await makeOrder(storeA, 'empty-consignment-id');
    await makeOrder(storeA, 'cancelled-consignment');
    await makeOrder(storeA, 'no-consignment');
    await makeOrder(storeA, 'not-ready');
    await makeOrder(storeA, 'cancelled-order');
    await makeOrder(storeB);

    // Eligible: the two READY_TO_DISPATCH orders with an active saved
    // consignment ID of store A. Excluded: the three Ready orders lacking one.
    await expect(countReadyToDispatchPrintable(multiStoreClerk, storeA)).resolves.toEqual({ eligible: 2, excluded: 3 });
    // Store B's order is never in store A's numbers.
    await expect(countReadyToDispatchPrintable(multiStoreClerk, storeB)).resolves.toEqual({ eligible: 1, excluded: 0 });
  });

  it('lists the complete eligible set in one deterministic canonical order across bounded pages', async () => {
    const first = await makeOrder(storeA);
    const second = await makeOrder(storeA);
    const third = await makeOrder(storeA);
    await makeOrder(storeA, 'no-consignment');
    await makeOrder(storeB);
    // Identical createdAt AND orderDate force the stable `id asc` tiebreak.
    const sameTime = new Date('2026-12-01T00:00:00.000Z');
    await prisma.order.updateMany({
      where: { id: { in: [first, second, third] } },
      data: { createdAt: sameTime, orderDate: sameTime },
    });
    const expected = [first, second, third].sort();

    // Walk with tiny pages: order is deterministic under any batching.
    const collected: string[] = [];
    let cursor: { createdAt: Date; orderDate: Date; id: string } | null = null;
    let pages = 0;
    do {
      const page = await listReadyToDispatchPrintableIds(multiStoreClerk, storeA, { cursor: cursor ?? undefined, limit: 2 });
      collected.push(...page.ids);
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(collected).toEqual(expected);
    expect(pages).toBe(2);

    // A single page returns the same deterministic order.
    const onePage = await listReadyToDispatchPrintableIds(multiStoreClerk, storeA, { limit: 500 });
    expect(onePage.ids).toEqual(expected);
    expect(onePage.nextCursor).toBeNull();
  });

  it('refuses the sweep for a store the user cannot access', async () => {
    await makeOrder(storeB);
    const outsider = await createUserContext(prisma, {
      permissions: ['orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'invoices.print'],
      storeIds: [storeB],
    });
    await expect(countReadyToDispatchPrintable(outsider, storeA)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(listReadyToDispatchPrintableIds(outsider, storeA, {})).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
