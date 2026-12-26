import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { CourierBookingRequest, CourierBookingResult, CourierBulkBookingResult } from '@/integrations/courier/types';

/*
 * Stub courier adapters injected through the provider registry seam. The
 * bulk-capable stub records calls and answers with controllable results;
 * the single-only stub proves status-wide sending never falls back to the
 * individual endpoint. Neither touches a network.
 */
const stubs = vi.hoisted(() => {
  const booking = (invoice: string): CourierBookingResult => ({
    consignmentId: `STUB-C-${invoice}`,
    invoice,
    trackingCode: `TRK-${invoice}`,
    trackingUrl: null,
    status: 'booked',
    rawStatus: 'in_review',
    requestPayload: {},
    responsePayload: {},
  });
  const bulk = {
    info: { id: 'stubbulk', name: 'Stub Bulk Courier', docsUrl: null, description: 'test stub', credentialFields: [], capabilities: ['booking', 'bulkBooking'] },
    isConfigured: () => true,
    book: vi.fn(async (_credentials: unknown, request: CourierBookingRequest) => booking(request.orderCode)),
    bookBulk: vi.fn(async (_credentials: unknown, requests: CourierBookingRequest[]): Promise<CourierBulkBookingResult[]> =>
      requests.map((request) => ({ invoice: request.orderCode, success: true, booking: booking(request.orderCode), responsePayload: {} }))),
  };
  const single = {
    info: { id: 'stubsingle', name: 'Stub Single Courier', docsUrl: null, description: 'test stub', credentialFields: [], capabilities: ['booking'] },
    isConfigured: () => true,
    book: vi.fn(async (_credentials: unknown, request: CourierBookingRequest) => booking(request.orderCode)),
  };
  return { bulk, single, booking };
});

vi.mock('@/integrations/courier', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/integrations/courier')>();
  return {
    ...original,
    getProvider: (id: string) => {
      if (id === 'stubbulk') return stubs.bulk;
      if (id === 'stubsingle') return stubs.single;
      return original.getProvider(id);
    },
    providerCredentials: (row: unknown, id?: string) =>
      id === 'stubbulk' || id === 'stubsingle' ? {} : original.providerCredentials(row as never, id),
  };
});

import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { bulkBookAllConfirmed, bulkBookCourier, changeOrderStatus, createOrder } from '@/features/orders/server';
import { reconcileCourierBooking } from '@/features/courier/server';
import { CourierIntegrationError } from '@/integrations/courier/types';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let clerk: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;
function setNodeEnv(value: string | undefined) { env.NODE_ENV = value; }

async function makeConfirmedOrder(): Promise<{ id: string; code: string }> {
  const order = await createOrder(clerk, {
    storeId,
    channel: 'FACEBOOK' as const,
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
    lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
    deliveryCharge: '60.00',
    orderDiscountType: null as null,
    orderDiscountValue: null as null,
    amountPaid: null as null,
    idempotencyKey: unique('bulk-order'),
  });
  await changeOrderStatus(clerk, { orderId: order.id, status: 'CONFIRMED' });
  return (await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { id: true, code: true } }));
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
  vi.clearAllMocks();
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  const category = await createCategory(prisma);
  const { id: productId } = await createProduct(admin, {
    title: unique('Bulk item'),
    baseSku: unique('BLK').toUpperCase(),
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
    variants: [{ sku: unique('BLKV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId } })).id;
  clerk = await createUserContext(prisma, {
    permissions: ['orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.confirm', 'courier.booking.create'],
    storeIds: [storeId],
  });
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 50, actorName: admin.name });
});

afterAll(() => {
  setNodeEnv(originalNodeEnv);
});

describe('status-wide courier bulk booking', () => {
  it('books through the bulk endpoint once and matches reordered results back by invoice', async () => {
    const a = await makeConfirmedOrder();
    const b = await makeConfirmedOrder();
    // Provider answers in REVERSE order: position-based matching would attach
    // each parcel to the wrong order.
    stubs.bulk.bookBulk.mockImplementation(async (_credentials: unknown, requests: CourierBookingRequest[]) =>
      [...requests].reverse().map((request) => ({
        invoice: request.orderCode,
        success: true,
        booking: stubs.booking(request.orderCode),
        responsePayload: {},
      })));

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(result.failed).toEqual([]);
    expect(result.updated.map((entry) => entry.orderId).sort()).toEqual([a.id, b.id].sort());
    expect(stubs.bulk.bookBulk).toHaveBeenCalledTimes(1);
    expect(stubs.bulk.bookBulk.mock.calls[0]?.[1]).toHaveLength(2);
    expect(stubs.bulk.book).not.toHaveBeenCalled();
    for (const order of [a, b]) {
      const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
      expect(consignment.trackingCode).toBe(`TRK-${order.code}`);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('READY_TO_DISPATCH');
    }
  });

  it('reports per-order provider failures and only books the successes', async () => {
    const a = await makeConfirmedOrder();
    const b = await makeConfirmedOrder();
    stubs.bulk.bookBulk.mockImplementation(async (_credentials: unknown, requests: CourierBookingRequest[]) =>
      requests.map((request) =>
        request.orderCode === b.code
          ? { invoice: request.orderCode, success: false, message: 'Address rejected by courier', responsePayload: {} }
          : { invoice: request.orderCode, success: true, booking: stubs.booking(request.orderCode), responsePayload: {} }));

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(result.updated.map((entry) => entry.orderId)).toEqual([a.id]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.orderId).toBe(b.id);
    expect(result.failed[0]?.reason).toContain('Address rejected by courier');
    expect(await prisma.courierConsignment.count({ where: { orderId: a.id } })).toBe(1);
    expect(await prisma.courierConsignment.count({ where: { orderId: b.id } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('CONFIRMED');
  });

  it('never falls back to individual booking when the provider cannot bulk-book', async () => {
    const a = await makeConfirmedOrder();
    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubsingle' });
    expect(result.updated).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.reason).toMatch(/does not support bulk booking/);
    expect(stubs.single.book).not.toHaveBeenCalled();
    expect(await prisma.courierConsignment.count({ where: { orderId: a.id } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
  });

  it('keeps selected-order booking on the individual endpoint for single-capable providers', async () => {
    const a = await makeConfirmedOrder();
    const result = await bulkBookCourier(clerk, { orderIds: [a.id], provider: 'stubsingle' });
    expect(result.updated.map((entry) => entry.orderId)).toEqual([a.id]);
    expect(result.failed).toEqual([]);
    expect(stubs.single.book).toHaveBeenCalledTimes(1);
    expect(await prisma.courierConsignment.count({ where: { orderId: a.id } })).toBe(1);
  });
  it('fails every parcel definitively when the provider rejects each one, and a retry then succeeds', async () => {
    const a = await makeConfirmedOrder();
    const b = await makeConfirmedOrder();
    stubs.bulk.bookBulk.mockImplementation(async (_credentials: unknown, requests: CourierBookingRequest[]) =>
      requests.map((request) => ({ invoice: request.orderCode, success: false, message: 'Recipient phone invalid', responsePayload: {} })));

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(result.updated).toEqual([]);
    expect(result.unknown).toEqual([]);
    expect(result.failed.map((entry) => entry.orderId).sort()).toEqual([a.id, b.id].sort());
    for (const order of [a, b]) {
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
      expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(0);
      const attempts = await prisma.courierBookingAttempt.findMany({ where: { orderId: order.id } });
      expect(attempts).toHaveLength(1);
      expect(attempts[0]?.state).toBe('FAILED');
    }

    // Definitive failure is safe to retry: a fresh attempt books both.
    stubs.bulk.bookBulk.mockImplementation(async (_credentials: unknown, requests: CourierBookingRequest[]) =>
      requests.map((request) => ({ invoice: request.orderCode, success: true, booking: stubs.booking(request.orderCode), responsePayload: {} })));
    const retry = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(retry.updated.map((entry) => entry.orderId).sort()).toEqual([a.id, b.id].sort());
    expect(retry.failed).toEqual([]);
    for (const order of [a, b]) {
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('READY_TO_DISPATCH');
      expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(1);
    }
  });

  it('books a one-order status-wide batch through the bulk endpoint (never the individual one)', async () => {
    const a = await makeConfirmedOrder();
    stubs.bulk.bookBulk.mockImplementation(async (_credentials: unknown, requests: CourierBookingRequest[]) =>
      requests.map((request) => ({ invoice: request.orderCode, success: true, booking: stubs.booking(request.orderCode), responsePayload: {} })));

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(result.updated.map((entry) => entry.orderId)).toEqual([a.id]);
    expect(stubs.bulk.bookBulk).toHaveBeenCalledTimes(1);
    expect(stubs.bulk.bookBulk.mock.calls[0]?.[1]).toHaveLength(1);
    expect(stubs.bulk.book).not.toHaveBeenCalled();
  });

  it('marks a parcel UNKNOWN when the provider returns no result for its invoice, and blocks blind retries', async () => {
    const a = await makeConfirmedOrder();
    stubs.bulk.bookBulk.mockImplementation(async () => []);

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(result.updated).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(result.unknown.map((entry) => entry.orderId)).toEqual([a.id]);
    expect(result.unknown[0]?.reason).toMatch(/no result for invoice/);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
    expect(await prisma.courierBookingAttempt.findFirstOrThrow({ where: { orderId: a.id } }).then((row) => row.state)).toBe('UNKNOWN');

    // A second sweep must NOT submit again: the attempt is ambiguous.
    const retry = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(stubs.bulk.bookBulk).toHaveBeenCalledTimes(1);
    expect(retry.unknown.map((entry) => entry.orderId)).toEqual([a.id]);
    expect(await prisma.courierConsignment.count({ where: { orderId: a.id } })).toBe(0);
  });

  it('marks a parcel UNKNOWN when the provider reports success without any booking identifier', async () => {
    const a = await makeConfirmedOrder();
    stubs.bulk.bookBulk.mockImplementation(async (_credentials: unknown, requests: CourierBookingRequest[]) =>
      requests.map((request) => ({
        invoice: request.orderCode,
        success: true,
        booking: { ...stubs.booking(request.orderCode), consignmentId: null, trackingCode: null },
        responsePayload: {},
      })));

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(result.updated).toEqual([]);
    expect(result.unknown.map((entry) => entry.orderId)).toEqual([a.id]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
    expect(await prisma.courierConsignment.count({ where: { orderId: a.id } })).toBe(0);
  });

  it('marks a parcel UNKNOWN when the provider returns duplicate results for its invoice', async () => {
    const a = await makeConfirmedOrder();
    stubs.bulk.bookBulk.mockImplementation(async (_credentials: unknown, requests: CourierBookingRequest[]) =>
      requests.flatMap((request) => [
        { invoice: request.orderCode, success: true, booking: stubs.booking(request.orderCode), responsePayload: {} },
        { invoice: request.orderCode, success: true, booking: stubs.booking(request.orderCode), responsePayload: {} },
      ]));

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(result.unknown.map((entry) => entry.orderId)).toEqual([a.id]);
    expect(result.unknown[0]?.reason).toMatch(/duplicate results/);
    expect(await prisma.courierConsignment.count({ where: { orderId: a.id } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
  });

  it('treats a provider timeout as UNKNOWN for every submitted parcel (may have been processed)', async () => {
    const a = await makeConfirmedOrder();
    const b = await makeConfirmedOrder();
    stubs.bulk.bookBulk.mockImplementation(async () => {
      throw new CourierIntegrationError('stubbulk', 'Could not reach the courier.', null, null, { retryable: true });
    });

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(result.updated).toEqual([]);
    expect(result.failed).toEqual([]);
    expect(result.unknown.map((entry) => entry.orderId).sort()).toEqual([a.id, b.id].sort());
    for (const order of [a, b]) {
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
      expect(await prisma.courierBookingAttempt.findFirstOrThrow({ where: { orderId: order.id } }).then((row) => row.state)).toBe('UNKNOWN');
    }
  });

  it('treats a definitive overall provider rejection (422) as FAILED, retryable', async () => {
    const a = await makeConfirmedOrder();
    stubs.bulk.bookBulk.mockImplementation(async () => {
      throw new CourierIntegrationError('stubbulk', 'Steadfast returned HTTP 422.', 422, {});
    });

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(result.unknown).toEqual([]);
    expect(result.failed.map((entry) => entry.orderId)).toEqual([a.id]);
    expect(await prisma.courierBookingAttempt.findFirstOrThrow({ where: { orderId: a.id } }).then((row) => row.state)).toBe('FAILED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
  });

  it('books each order exactly once under concurrent status-wide runs', async () => {
    const a = await makeConfirmedOrder();
    const b = await makeConfirmedOrder();
    const submittedInvoices: string[] = [];
    stubs.bulk.bookBulk.mockImplementation(async (_credentials: unknown, requests: CourierBookingRequest[]) => {
      for (const request of requests) submittedInvoices.push(request.orderCode);
      await new Promise((resolve) => setTimeout(resolve, 60));
      return requests.map((request) => ({ invoice: request.orderCode, success: true, booking: stubs.booking(request.orderCode), responsePayload: {} }));
    });

    const [first, second] = await Promise.all([
      bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' }),
      bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' }),
    ]);
    const bookedIds = [...first.updated, ...second.updated].map((entry) => entry.orderId).sort();
    expect(bookedIds).toEqual([a.id, b.id].sort());
    expect(new Set(submittedInvoices).size).toBe(2);
    expect(submittedInvoices).toHaveLength(2);
    for (const order of [a, b]) {
      expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(1);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('READY_TO_DISPATCH');
      const history = await prisma.orderStatusHistory.count({
        where: { orderId: order.id, toStatus: 'READY_TO_DISPATCH', scope: 'ORDER' },
      });
      expect(history).toBe(1);
    }
  });

  it('replays a stored successful attempt locally without submitting again (crash window)', async () => {
    const a = await makeConfirmedOrder();
    // Simulate a crash after provider success but before the local persist:
    // a SUCCEEDED attempt holding the full provider result, no consignment yet.
    await prisma.courierBookingAttempt.create({
      data: {
        orderId: a.id,
        provider: 'stubbulk',
        invoice: a.code,
        state: 'SUCCEEDED',
        consignmentId: `STUB-C-${a.code}`,
        trackingCode: `TRK-${a.code}`,
        responsePayload: stubs.booking(a.code) as never,
      },
    });

    const reconciled = await reconcileCourierBooking(clerk, a.id);
    expect(reconciled.outcome).toBe('BOOKED');
    expect(stubs.bulk.bookBulk).not.toHaveBeenCalled();
    expect(stubs.bulk.book).not.toHaveBeenCalled();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('READY_TO_DISPATCH');
    expect(await prisma.courierConsignment.count({ where: { orderId: a.id } })).toBe(1);
  });

  it('surfaces a Confirmed order that already has a consignment as UNKNOWN instead of rebooking it', async () => {
    const a = await makeConfirmedOrder();
    await prisma.courierConsignment.create({
      data: {
        orderId: a.id,
        provider: 'stubbulk',
        consignmentId: 'PRE-EXISTING',
        trackingCode: 'TRK-PRE',
        status: 'booked',
        recipientName: 'Test Receiver',
        recipientPhone: '01712345678',
        recipientAddress: '12 Test Road, Bogura',
        codAmount: '1060.00',
      },
    });
    stubs.bulk.bookBulk.mockImplementation(async (_credentials: unknown, requests: CourierBookingRequest[]) =>
      requests.map((request) => ({ invoice: request.orderCode, success: true, booking: stubs.booking(request.orderCode), responsePayload: {} })));

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'stubbulk' });
    expect(result.updated).toEqual([]);
    expect(result.unknown.map((entry) => entry.orderId)).toEqual([a.id]);
    expect(result.unknown[0]?.reason).toMatch(/already has a courier consignment/);
    expect(stubs.bulk.bookBulk).not.toHaveBeenCalled();
    expect(await prisma.courierConsignment.count({ where: { orderId: a.id } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
  });

  it('rejects SELECTED courier booking with an empty selection instead of booking everything', async () => {
    const a = await makeConfirmedOrder();
    await expect(bulkBookAllConfirmed(clerk, { mode: 'SELECTED', orderIds: [], provider: 'stubbulk' })).rejects.toMatchObject({
      name: 'ValidationError',
    });
    await expect(bulkBookAllConfirmed(clerk, { mode: 'SELECTED', provider: 'stubbulk' })).rejects.toMatchObject({
      name: 'ValidationError',
    });
    expect(stubs.bulk.bookBulk).not.toHaveBeenCalled();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
    expect(await prisma.courierConsignment.count({ where: { orderId: a.id } })).toBe(0);
  });

});
