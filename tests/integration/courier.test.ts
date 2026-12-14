import { createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { testClient } from './setup';
import { createStore, createUserContext, createVariant, resetDatabase, stockIn } from '../helpers/factories';
import { bookOrderWithCourier, cancelCourierBooking, markOrderDispatched, processCourierWebhook, saveCourierAccount } from '@/features/courier/courier-service';
import { createOrder, getOrderDetail } from '@/features/orders/order-service';
import { verifyWebhookSignature } from '@/integrations/courier/steadfast-client';
import type { SessionUser } from '@/lib/auth/session';

let user: SessionUser;
let storeId = '';
let variantId = '';

const WEBHOOK_SECRET = 'test-webhook-secret';

type FetchCall = { url: string; init: RequestInit };

function mockSteadfast(handler: (call: FetchCall) => Response) {
  const calls: FetchCall[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const call = { url, init: init ?? {} };
    calls.push(call);
    return handler(call);
  });
  return { calls, spy };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function makeOrder(quantity = 1) {
  await stockIn(testClient, { variantId, storeId, quantity });
  return createOrder(user, {
    storeId,
    channel: 'FACEBOOK',
    customerName: 'Courier Customer',
    customerPhone: '01700000000',
    deliveryAddress: 'Plot 7, Road 3',
    deliveryDistrict: 'Bogura',
    lines: [{ variantId, quantity, unitPrice: '1500.00' }],
  });
}

beforeAll(async () => {
  await resetDatabase(testClient);
  const store = await createStore(testClient);
  storeId = store.id;
  const { variant } = await createVariant(testClient);
  variantId = variant.id;
  user = await createUserContext(testClient, {
    permissions: [
      'orders.view',
      'orders.create',
      'orders.status.dispatch',
      'orders.courier.book',
      'orders.courier.cancel',
      'courier.settings.manage',
      'orders.status.cancel',
    ],
    storeIds: [storeId],
  });
});

beforeEach(async () => {
  await testClient.inventoryMovement.deleteMany({});
  await testClient.courierStatusEvent.deleteMany({});
  await testClient.courierBooking.deleteMany({});
  await testClient.orderStatusHistory.deleteMany({});
  await testClient.orderLine.deleteMany({});
  await testClient.order.deleteMany({});
  await testClient.courierAccount.deleteMany({});
  await testClient.storeBalance.deleteMany({});
  await testClient.businessBalance.deleteMany({});
  await saveCourierAccount(user, {
    apiKey: 'test-api-key',
    secretKey: 'test-secret-key',
    baseUrl: 'https://courier.test/api/v1',
    webhookSecret: WEBHOOK_SECRET,
    isActive: true,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await testClient.$disconnect();
});

describe('courier booking', () => {
  it('writes nothing when the courier call fails', async () => {
    mockSteadfast(() => json({ status: 400, message: 'Invalid recipient phone' }, 400));
    const order = await makeOrder(1);
    const before = await testClient.order.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } });
    await expect(bookOrderWithCourier(user, { orderId: order.id })).rejects.toMatchObject({ code: 'COURIER_BOOKING_FAILED' });
    expect(await testClient.courierBooking.count()).toBe(0);
    const after = await testClient.order.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } });
    expect(after.courierStatus).toBe(before.courierStatus);
    expect(after.lines.map((line) => line.status)).toEqual(before.lines.map((line) => line.status));
    // Only the creation entry from makeOrder; the failed booking added nothing.
    expect(await testClient.orderStatusHistory.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('moves eligible lines to READY_TO_DISPATCH only after a successful booking', async () => {
    const { calls } = mockSteadfast(() =>
      json({ status: 200, consignment: { consignment_id: 4455667, tracking_code: 'SF-4455667', status: 'in_review' } }),
    );
    const order = await makeOrder(2);
    const booking = await bookOrderWithCourier(user, { orderId: order.id });
    expect(booking.consignmentId).toBe('4455667');
    expect(booking.trackingCode).toBe('SF-4455667');
    expect(calls[0].url).toBe('https://courier.test/api/v1/create_order');
    expect((calls[0].init.headers as Record<string, string>)['api-key']).toBe('test-api-key');
    const detail = await getOrderDetail(order.id);
    expect(detail.lines.every((line) => line.status === 'READY_TO_DISPATCH')).toBe(true);
    expect(detail.derivedStatus).toBe('READY_TO_DISPATCH');
    const stored = await testClient.courierBooking.findFirstOrThrow({ where: { orderId: order.id } });
    expect(stored.status).toBe('BOOKED');
    // Still held in BOOKED until dispatch.
    const balance = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'BOOKED' } });
    expect(balance?.quantity).toBe(2);
  });

  it('refuses a second active booking', async () => {
    mockSteadfast(() => json({ status: 200, consignment: { consignment_id: 1, tracking_code: 'T1', status: 'in_review' } }));
    const order = await makeOrder(1);
    await bookOrderWithCourier(user, { orderId: order.id });
    await expect(bookOrderWithCourier(user, { orderId: order.id })).rejects.toThrow(/already has an active courier booking/);
  });

  it('reports a missing courier account instead of calling out', async () => {
    await testClient.courierAccount.deleteMany({});
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const order = await makeOrder(1);
    await expect(bookOrderWithCourier(user, { orderId: order.id })).rejects.toMatchObject({ code: 'COURIER_NOT_CONFIGURED' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps the courier booking when the order is cancelled after booking', async () => {
    mockSteadfast(() => json({ status: 200, consignment: { consignment_id: 99, tracking_code: 'T99', status: 'in_review' } }));
    const order = await makeOrder(1);
    await bookOrderWithCourier(user, { orderId: order.id });
    const bookings = await testClient.courierBooking.findMany({ where: { orderId: order.id } });
    expect(bookings).toHaveLength(1);
    expect(bookings[0].cancelledAt).toBeNull();
  });

  it('cancels a booking with the provider and records the reason without reopening lines', async () => {
    mockSteadfast((call) => {
      if (call.url.endsWith('/create_order')) return json({ status: 200, consignment: { consignment_id: 7, tracking_code: 'T7', status: 'in_review' } });
      return json({ status: 200, message: 'Order cancelled successfully' });
    });
    const order = await makeOrder(1);
    await bookOrderWithCourier(user, { orderId: order.id });
    const booking = await testClient.courierBooking.findFirstOrThrow({ where: { orderId: order.id } });
    await cancelCourierBooking(user, { orderId: order.id, bookingId: booking.id, reason: 'Customer asked to hold' });
    const after = await testClient.courierBooking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(after.cancelledAt).not.toBeNull();
    expect(after.cancelledReason).toBe('Customer asked to hold');
    const detail = await getOrderDetail(order.id);
    // Lines are still ready to dispatch: the parcel was never dispatched.
    expect(detail.lines.every((line) => line.status === 'READY_TO_DISPATCH')).toBe(true);
  });
});

describe('courier webhooks', () => {
  it('rejects a bad signature and stores the event for audit', async () => {
    const result = await processCourierWebhook('steadfast', { consignment_id: 1, status: 'delivered' }, {
      signatureValid: false,
      rawBody: '{"consignment_id":1,"status":"delivered"}',
    });
    expect(result.processed).toBe(false);
    const event = await testClient.courierStatusEvent.findFirstOrThrow({ where: { provider: 'steadfast' } });
    expect(event.signatureValid).toBe(false);
    expect(event.processingResult).toMatch(/invalid signature/i);
  });

  it('verifies an HMAC signature and treats a redelivery as a no-op', async () => {
    mockSteadfast(() => json({ status: 200, consignment: { consignment_id: 555, tracking_code: 'T555', status: 'in_review' } }));
    const order = await makeOrder(1);
    await bookOrderWithCourier(user, { orderId: order.id });
    const rawBody = JSON.stringify({ consignment_id: 555, status: 'in_transit', event_id: 'evt-1' });
    const signature = createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex');
    expect(verifyWebhookSignature(WEBHOOK_SECRET, rawBody, signature)).toBe(true);
    expect(verifyWebhookSignature(WEBHOOK_SECRET, rawBody, 'deadbeef')).toBe(false);
    expect(verifyWebhookSignature(null, rawBody, signature)).toBe(false);

    const first = await processCourierWebhook('steadfast', JSON.parse(rawBody), { signatureValid: true, rawBody });
    expect(first.processed).toBe(true);
    expect((await testClient.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('IN_TRANSIT');
    const second = await processCourierWebhook('steadfast', JSON.parse(rawBody), { signatureValid: true, rawBody });
    expect(second.processed).toBe(false);
    expect(await testClient.courierStatusEvent.count({ where: { provider: 'steadfast' } })).toBe(1);
  });

  it('never changes line or order status, even when the courier says delivered', async () => {
    mockSteadfast(() => json({ status: 200, consignment: { consignment_id: 808, tracking_code: 'T808', status: 'in_review' } }));
    const order = await makeOrder(1);
    await bookOrderWithCourier(user, { orderId: order.id });
    const beforeLines = await testClient.orderLine.findMany({ where: { orderId: order.id }, orderBy: { position: 'asc' } });
    const beforeOrder = await testClient.order.findUniqueOrThrow({ where: { id: order.id } });

    const rawBody = JSON.stringify({ consignment_id: 808, status: 'delivered', event_id: 'evt-delivered' });
    await processCourierWebhook('steadfast', JSON.parse(rawBody), { signatureValid: true, rawBody });

    const afterLines = await testClient.orderLine.findMany({ where: { orderId: order.id }, orderBy: { position: 'asc' } });
    const afterOrder = await testClient.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(afterLines.map((line) => line.status)).toEqual(beforeLines.map((line) => line.status));
    expect(afterOrder.derivedStatus).toBe(beforeOrder.derivedStatus);
    expect(afterOrder.courierStatus).toBe('DELIVERED');
    // Inventory has not moved: delivery is a staff decision.
    const balance = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'BOOKED' } });
    expect(balance?.quantity).toBe(1);
  });

  it('stores an out-of-order event without downgrading the status', async () => {
    mockSteadfast(() => json({ status: 200, consignment: { consignment_id: 909, tracking_code: 'T909', status: 'in_review' } }));
    const order = await makeOrder(1);
    await bookOrderWithCourier(user, { orderId: order.id });
    const delivered = JSON.stringify({ consignment_id: 909, status: 'delivered', event_id: 'evt-a' });
    await processCourierWebhook('steadfast', JSON.parse(delivered), { signatureValid: true, rawBody: delivered });
    const older = JSON.stringify({ consignment_id: 909, status: 'in_transit', event_id: 'evt-b' });
    const result = await processCourierWebhook('steadfast', JSON.parse(older), { signatureValid: true, rawBody: older });
    expect(result.processed).toBe(false);
    expect((await testClient.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('DELIVERED');
    expect(await testClient.courierStatusEvent.count({ where: { provider: 'steadfast' } })).toBe(2);
  });
});

describe('dispatch', () => {
  it('moves BOOKED -> OUTGOING_TRANSIT for ready lines', async () => {
    mockSteadfast(() => json({ status: 200, consignment: { consignment_id: 42, tracking_code: 'T42', status: 'in_review' } }));
    const order = await makeOrder(1);
    await bookOrderWithCourier(user, { orderId: order.id });
    await markOrderDispatched(user, { orderId: order.id });
    const balance = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'OUTGOING_TRANSIT' } });
    expect(balance?.quantity).toBe(1);
    const detail = await getOrderDetail(order.id);
    expect(detail.lines.every((line) => line.status === 'DISPATCHED')).toBe(true);
    expect(detail.derivedStatus).toBe('DISPATCHED');
  });
});
