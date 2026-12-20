import { createHash, createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { createOrder } from '@/features/orders/service';
import {
  bookConsignment,
  cancelConsignment,
  getCourierSettings,
  processCourierWebhook,
  recordManualConsignment,
  retryCourierWebhookEvent,
  saveCourierAccount,
  simulateDemoCourierTick,
  syncCourierStatus,
} from '@/features/courier/service';
import { demoProvider, demoWebhookPayload, demoWebhookSignature, demoTrackingAt } from '@/integrations/courier/demo';
import { toCourierStatus } from '@/integrations/courier/status-map';
import { decryptCourierSecret, isEncryptedCourierSecret } from '@/lib/courier-credentials';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
const originalEnv = process.env.NODE_ENV;
const originalDemoTrack = demoProvider.track;
// Next.js types mark NODE_ENV read-only; tests still need to simulate a build here.
const env = process.env as Record<string, string | undefined>;
function setNodeEnv(value: string | undefined) {
  env.NODE_ENV = value;
}

async function makeOrder(amountPaid: string | null = null): Promise<{ id: string; code: string }> {
  return createOrder(admin, {
      storeId,
      channel: 'FACEBOOK',
      orderDate: '',
      customerId: null,
      customerName: unique('Courier Buyer'),
      customerPhone: '01712345678',
      customerAltPhone: null,
      saveCustomer: false,
      internalNote: null,
      deliveryAddress: '14 Courier Lane',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid,
      idempotencyKey: unique('courier-order'),
  });
}

const bookInput = (orderId: string) => ({
  orderId,
  recipientName: 'Test Receiver',
  recipientPhone: '01712345678',
  recipientAddress: '14 Courier Lane, Bogura',
  codAmount: '1060.00',
  note: null,
  consignmentId: unique('DEMO-C'),
});

function signedDemoRequest(body: unknown) {
  const rawBody = JSON.stringify(body);
  return { rawBody, headers: new Headers({ 'x-demo-signature': demoWebhookSignature(rawBody) }), payload: body };
}

const steadfastWebhookSecret = 'steadfast-webhook-test-secret';

function signedSteadfastRequest(body: unknown) {
  const rawBody = JSON.stringify(body);
  const signature = createHmac('sha256', steadfastWebhookSecret).update(rawBody, 'utf8').digest('hex');
  return {
    rawBody,
    headers: new Headers({ authorization: `Bearer ${steadfastWebhookSecret}`, 'x-signature': signature }),
    payload: body,
  };
}

async function configureSteadfastWebhook() {
  await saveCourierAccount(admin, {
    provider: 'steadfast',
    isActive: true,
    isDefault: false,
    apiKey: 'steadfast-api-test-key',
    secretKey: 'steadfast-secret-test-key',
    baseUrl: null,
    webhookUrl: null,
    webhookSecret: steadfastWebhookSecret,
  });
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  // The demo simulator is development-only by design; tests stand in for a dev build.
  setNodeEnv('development');
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  storeId = (await createStore(prisma)).id;
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('Courier item'),
    baseSku: unique('CRR').toUpperCase(),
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
    variants: [{ sku: unique('CV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 5, actorName: admin.name });
});

afterEach(() => {
  setNodeEnv(originalEnv);
  demoProvider.track = originalDemoTrack;
});

describe('courier credentials', () => {
  it('masks stored secrets and keeps them when a masked value is submitted back', async () => {
    await saveCourierAccount(admin, {
      provider: 'steadfast',
      isActive: true,
      isDefault: true,
      apiKey: 'real-api-key-1234',
      secretKey: 'real-secret-5678',
      baseUrl: null,
      webhookUrl: null,
      webhookSecret: 'hook-secret',
    });
    const settings = await getCourierSettings(admin);
    const steadfast = settings.providers.find((entry) => entry.provider.id === 'steadfast')!;
    expect(steadfast.account?.apiKey).toBe('••••••••');
    expect(steadfast.account?.secretKey).toBe('••••••••');
    expect(JSON.stringify(settings)).not.toContain('real-api-key-1234');
    expect(JSON.stringify(settings)).not.toContain('real-secret-5678');
    expect(settings.effective).toMatchObject({ provider: 'steadfast', source: 'default' });

    await saveCourierAccount(admin, {
      provider: 'steadfast',
      isActive: true,
      isDefault: true,
      apiKey: '••••••••',
      secretKey: '••••••••',
      baseUrl: null,
      webhookUrl: null,
      webhookSecret: '••••cret',
    });
    await saveCourierAccount(admin, {
      provider: 'steadfast',
      isActive: true,
      isDefault: true,
      apiKey: null,
      secretKey: null,
      baseUrl: null,
      webhookUrl: null,
      webhookSecret: null,
    });
    const stored = await prisma.courierAccount.findUniqueOrThrow({ where: { provider: 'steadfast' } });
    expect(isEncryptedCourierSecret(stored.apiKey)).toBe(true);
    expect(isEncryptedCourierSecret(stored.secretKey)).toBe(true);
    expect(isEncryptedCourierSecret(stored.webhookSecret)).toBe(true);
    expect(decryptCourierSecret(stored.apiKey)).toBe('real-api-key-1234');
    expect(decryptCourierSecret(stored.secretKey)).toBe('real-secret-5678');
    expect(decryptCourierSecret(stored.webhookSecret)).toBe('hook-secret');
  });

  it('refuses an active Steadfast account without both keys, and keeps a single default', async () => {
    await expect(
      saveCourierAccount(admin, {
        provider: 'steadfast',
        isActive: true,
        isDefault: true,
        apiKey: 'only-api',
        secretKey: null,
        baseUrl: null,
        webhookUrl: null,
        webhookSecret: null,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    await saveCourierAccount(admin, {
      provider: 'demo',
      isActive: true,
      isDefault: true,
      apiKey: 'demo-key',
      secretKey: null,
      baseUrl: null,
      webhookUrl: null,
      webhookSecret: null,
    });
    await saveCourierAccount(admin, {
      provider: 'steadfast',
      isActive: true,
      isDefault: true,
      apiKey: 'api-key',
      secretKey: 'secret-key',
      baseUrl: null,
      webhookUrl: null,
      webhookSecret: null,
    });
    const defaults = await prisma.courierAccount.count({ where: { isDefault: true } });
    expect(defaults).toBe(1);
    expect((await prisma.courierAccount.findUniqueOrThrow({ where: { provider: 'demo' } })).isDefault).toBe(false);
  });
});

describe('courier resolution and demo gating', () => {
  it('falls back to the demo courier when nothing real is configured, but never in production', async () => {
    const settings = await getCourierSettings(admin);
    expect(settings.demoAllowed).toBe(true);
    expect(settings.effective).toMatchObject({ provider: 'demo', source: 'demo' });

    setNodeEnv('production');
    const production = await getCourierSettings(admin);
    expect(production.demoAllowed).toBe(false);
    expect(production.effective).toBeNull();

    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    await expect(bookConsignment(admin, bookInput(order.id))).rejects.toMatchObject({ code: 'NO_COURIER' });
    expect(await prisma.courierConsignment.count()).toBe(0);
  });

  it('rejects saving demo credentials outside development', async () => {
    setNodeEnv('production');
    await expect(
      saveCourierAccount(admin, {
        provider: 'demo',
        isActive: true,
        isDefault: false,
        apiKey: 'demo-key',
        secretKey: null,
        baseUrl: null,
        webhookUrl: null,
        webhookSecret: null,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('refuses demo webhooks outside development even with a valid signature', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    await bookConsignment(admin, bookInput(order.id));
    const consignment = await prisma.courierConsignment.findFirstOrThrow({ where: { orderId: order.id } });
    const body = demoWebhookPayload(consignment.trackingCode!, 'delivered', 'Delivered', new Date().toISOString());
    setNodeEnv('production');
    const result = await processCourierWebhook({ provider: 'demo', ...signedDemoRequest(body) });
    expect(result.accepted).toBe(false);
    expect(await prisma.courierEvent.count()).toBe(0);
  });
});

describe('booking', () => {
  it('books a demo parcel, reserves nothing extra and moves only the courier dimension', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });

    const suppliedConsignmentId = 'DEMO-USER-CONSIGNMENT-001';
    const result = await bookConsignment(admin, {
      ...bookInput(order.id),
      consignmentId: suppliedConsignmentId,
    });
    expect(result.provider).toBe('demo');
    expect(result.trackingCode).toMatch(/^DEMO-\d{8}$/);

    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe('BOOKED');
    // Booking a parcel is the act of preparing it for the courier, so the order
    // moves on from CONFIRMED rather than sitting there with a label on it.
    expect(saved.status).toBe('READY_TO_DISPATCH');
    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(consignment).toMatchObject({
      provider: 'demo',
      codAmount: expect.anything(),
      recipientName: 'Test Receiver',
      consignmentId: suppliedConsignmentId,
    });
    expect(consignment.trackingCode).toBe(result.trackingCode);
    // One booking log plus the courier-dimension history written by the status helper.
    expect(await prisma.orderDeliveryLog.count({ where: { orderId: order.id, detail: { contains: result.trackingCode! } } })).toBeGreaterThan(0);
  });

  it('requires a consignment ID when the demo courier is used', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });

    await expect(bookConsignment(admin, { ...bookInput(order.id), consignmentId: null }))
      .rejects.toThrow('Enter the courier consignment ID for the demo booking.');
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(0);
  });

  it('enforces courier permissions inside booking and cancellation services', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    const viewer = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeId] });

    await expect(bookConsignment(viewer, bookInput(order.id))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await bookConsignment(admin, bookInput(order.id));
    await expect(cancelConsignment(viewer, { orderId: order.id, reason: 'Customer changed mind' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('rejects a second booking and an unconfirmed order', async () => {
    const order = await makeOrder();
    await expect(bookConsignment(admin, bookInput(order.id))).rejects.toMatchObject({ code: 'ORDER_NOT_CONFIRMED' });

    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    await bookConsignment(admin, bookInput(order.id));
    await expect(bookConsignment(admin, bookInput(order.id))).rejects.toMatchObject({ code: 'ALREADY_BOOKED' });
    expect(await prisma.courierConsignment.count()).toBe(1);
  });

  it('refuses a tracking code before the order has gone to a courier', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });

    /*
     * Nothing has left the shop, so the courier has issued nothing. Recording a
     * code here would make an untraceable order look traceable.
     */
    await expect(
      recordManualConsignment(admin, { orderId: order.id, trackingCode: 'MANUAL-EARLY', consignmentId: null, note: null, reason: 'Carrier booking check' }),
    ).rejects.toMatchObject({ code: 'NOT_BOOKED_TO_COURIER' });
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(0);
  });

  it('fills in a tracking code for a parcel already with a courier', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    await bookConsignment(admin, bookInput(order.id));
    // A courier that never returns the code at booking time.
    await prisma.courierConsignment.update({ where: { orderId: order.id }, data: { trackingCode: null } });

    await recordManualConsignment(admin, { orderId: order.id, trackingCode: 'MANUAL-123', consignmentId: null, note: 'Issued over the phone', reason: 'Carrier provided the code' });
    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(consignment.trackingCode).toBe('MANUAL-123');
    // The same parcel, not a second one.
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(1);

    // And it cannot be overwritten once it is there.
    await expect(
      recordManualConsignment(admin, { orderId: order.id, trackingCode: 'MANUAL-456', consignmentId: null, note: null, reason: 'Attempted code correction' }),
    ).rejects.toMatchObject({ code: 'TRACKING_ALREADY_RECORDED' });

    const second = await makeOrder();
    await prisma.order.update({ where: { id: second.id }, data: { status: 'CONFIRMED' } });
    await bookConsignment(admin, bookInput(second.id));
    await prisma.courierConsignment.update({ where: { orderId: second.id }, data: { trackingCode: null } });
    await expect(
      recordManualConsignment(admin, { orderId: second.id, trackingCode: 'MANUAL-123', consignmentId: null, note: null, reason: 'Carrier provided the code' }),
    ).rejects.toMatchObject({ code: 'TRACKING_IN_USE' });
  });
});

describe('booking concurrency', () => {
  it('lets only one of two simultaneous bookings win, and never duplicates the consignment', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });

    const results = await Promise.allSettled([bookConsignment(admin, bookInput(order.id)), bookConsignment(admin, bookInput(order.id))]);
    const won = results.filter((result) => result.status === 'fulfilled');
    const lost = results.filter((result) => result.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('BOOKED');
  });

  it('applies exactly one of two identical webhook deliveries received at the same time', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    const { trackingCode } = await bookConsignment(admin, bookInput(order.id));
    const body = demoWebhookPayload(trackingCode!, 'delivered', 'Delivered', new Date().toISOString());

    const results = await Promise.allSettled([
      processCourierWebhook({ provider: 'demo', ...signedDemoRequest(body) }),
      processCourierWebhook({ provider: 'demo', ...signedDemoRequest(body) }),
    ]);
    const settled = results.filter((result) => result.status === 'fulfilled').map((result) => result.value);
    // One insert wins; the other either reports a duplicate or loses the unique
    // constraint. What matters is that the event is stored once and the order
    // moved exactly once.
    expect(settled.some((value) => value.duplicate === false)).toBe(true);
    expect(await prisma.courierEvent.count({ where: { provider: 'demo', orderId: order.id } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('DELIVERED');
  });
});

describe('webhooks', () => {
  it('is idempotent: a retried delivery applies once and is reported as a duplicate', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    const { trackingCode } = await bookConsignment(admin, bookInput(order.id));

    const body = {
      ...demoWebhookPayload(trackingCode!, 'delivered', 'Delivered to the customer', new Date().toISOString()),
      apiKey: 'demo-key',
    };
    const signed = signedDemoRequest(body);
    const first = await processCourierWebhook({ provider: 'demo', ...signed });
    expect(first).toMatchObject({ accepted: true, duplicate: false });

    const second = await processCourierWebhook({ provider: 'demo', ...signedDemoRequest(body) });
    expect(second).toMatchObject({ accepted: true, duplicate: true });

    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('DELIVERED');
    expect(await prisma.courierEvent.count({ where: { provider: 'demo' } })).toBe(1);
    const event = await prisma.courierEvent.findFirstOrThrow({ where: { provider: 'demo' } });
    expect(JSON.stringify(event.payload)).not.toContain('demo-key');
    expect(event.payload).toMatchObject({ apiKey: '[REDACTED]' });
    expect(event.rawBodyHash).toBe(createHash('sha256').update(signed.rawBody, 'utf8').digest('hex'));
  });

  it('collects the payable balance, not the amount the form asked for', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED', amountPaid: '400.00' } });

    // A stale form still says the full 1060; the customer has already paid 400.
    await bookConsignment(admin, bookInput(order.id));
    const consignment = await prisma.courierConsignment.findFirstOrThrow({ where: { orderId: order.id } });
    expect(consignment.codAmount.toString()).toBe('660');
  });

  it('rejects a bad signature and stores an unmatched tracking code as unprocessed', async () => {
    const bad = demoWebhookPayload('DEMO-00000000', 'delivered', null, new Date().toISOString());
    const rawBody = JSON.stringify(bad);
    const rejected = await processCourierWebhook({
      provider: 'demo',
      rawBody,
      headers: new Headers({ 'x-demo-signature': 'deadbeef' }),
      payload: bad,
    });
    expect(rejected).toMatchObject({ accepted: false, reason: 'Webhook authentication failed.' });

    const unknown = await processCourierWebhook({ provider: 'demo', ...signedDemoRequest(bad) });
    expect(unknown).toMatchObject({ accepted: true, duplicate: false });
    const event = await prisma.courierEvent.findFirstOrThrow({ where: { provider: 'demo' } });
    expect(event.processed).toBe(false);
    expect(event.signatureValid).toBe(true);
  });

  it('retries an authenticated unmatched event after staff link the courier consignment', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    const lateTrackingCode = 'DEMO-LATE-MATCH-123';
    const body = demoWebhookPayload(lateTrackingCode, 'delivered', 'Delivered after manual linking', '2026-05-01T10:00:00.000Z');
    const received = await processCourierWebhook({ provider: 'demo', ...signedDemoRequest(body) });
    expect(received).toMatchObject({ accepted: true, duplicate: false });

    await bookConsignment(admin, bookInput(order.id));
    await prisma.courierConsignment.update({ where: { orderId: order.id }, data: { trackingCode: lateTrackingCode } });
    const event = await prisma.courierEvent.findFirstOrThrow({ where: { provider: 'demo' } });
    const retried = await retryCourierWebhookEvent(admin, event.id);
    expect(retried).toEqual({ orderId: order.id });
    expect(await prisma.courierEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({ processed: true, orderId: order.id });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('DELIVERED');
    await expect(retryCourierWebhookEvent(admin, event.id)).rejects.toMatchObject({ code: 'WEBHOOK_ALREADY_PROCESSED' });
  });

  it('applies status-bearing Steadfast tracking_update notifications and keeps same-status messages in history', async () => {
    await configureSteadfastWebhook();
    const order = await makeOrder('200.00');
    await prisma.order.update({ where: { id: order.id }, data: { status: 'READY_TO_DISPATCH', courierStatus: 'BOOKED' } });
    const consignmentId = unique('SF-CID');
    const trackingCode = unique('SF-TRACK');
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'steadfast',
        consignmentId,
        trackingCode,
        recipientName: 'Test Receiver',
        recipientPhone: '01712345678',
        recipientAddress: '14 Courier Lane, Bogura',
        codAmount: '1060.00',
        status: 'in_review',
      },
    });

    const firstAt = '2026-12-13T10:00:00.000Z';
    const firstPayload = {
      event_id: unique('SF-EVENT'),
      notification_type: 'tracking_update',
      consignment_id: consignmentId,
      tracking_code: trackingCode,
      invoice: order.code,
      delivery_status: 'delivery_processing',
      tracking_message: 'Parcel departed the sorting center',
      cod_amount: '860.00',
      delivery_charge: '70.00',
      updated_at: firstAt,
    };
    const first = await processCourierWebhook({ provider: 'steadfast', ...signedSteadfastRequest(firstPayload) });
    expect(first).toMatchObject({ accepted: true, duplicate: false, orderId: order.id });
    const firstOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(firstOrder).toMatchObject({ courierStatus: 'IN_TRANSIT' });
    expect(firstOrder.amountPaid?.toFixed(2)).toBe('200.00');
    expect(firstOrder.courierCollectedAmount?.toFixed(2)).toBe('860.00');
    expect(firstOrder.collectedAmount?.toFixed(2)).toBe('200.00');
    expect(firstOrder.courierDeductionDelivery?.toFixed(2)).toBe('70.00');
    const afterFirst = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(afterFirst).toMatchObject({ status: 'delivery_processing', trackingMessage: 'Parcel departed the sorting center' });
    expect(afterFirst.webhookUpdatedAt?.toISOString()).toBe(firstAt);
    expect(await prisma.orderDeliveryLog.findFirst({ where: { orderId: order.id, event: 'COURIER_IN_TRANSIT' } }))
      .toMatchObject({ detail: 'Parcel departed the sorting center' });

    const secondAt = '2026-12-13T10:10:00.000Z';
    const secondPayload = {
      ...firstPayload,
      event_id: unique('SF-EVENT'),
      tracking_message: 'Parcel arrived at the local hub',
      updated_at: secondAt,
    };
    const second = await processCourierWebhook({ provider: 'steadfast', ...signedSteadfastRequest(secondPayload) });
    expect(second).toMatchObject({ accepted: true, duplicate: false, orderId: order.id });
    const afterSecond = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(afterSecond.trackingMessage).toBe('Parcel arrived at the local hub');
    expect(afterSecond.webhookUpdatedAt?.toISOString()).toBe(secondAt);
    const secondOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(secondOrder.courierCollectedAmount?.toFixed(2)).toBe('860.00');
    expect(secondOrder.collectedAmount?.toFixed(2)).toBe('200.00');
    expect(await prisma.orderDeliveryLog.findMany({ where: { orderId: order.id, event: 'COURIER_TRACKING_UPDATE' } }))
      .toMatchObject([{ detail: 'Parcel arrived at the local hub' }]);
  });

  it('zeros only courierCollectedAmount for a normalized cancellation webhook', async () => {
    await configureSteadfastWebhook();
    const order = await makeOrder('200.00');
    await prisma.order.update({
      where: { id: order.id },
      data: {
        status: 'READY_TO_DISPATCH',
        courierStatus: 'BOOKED',
        collectedAmount: '777.00',
        courierCollectedAmount: '800.00',
      },
    });
    const consignmentId = unique('SF-CID');
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'steadfast',
        consignmentId,
        trackingCode: unique('SF-TRACK'),
        recipientName: 'Test Receiver',
        recipientPhone: '01712345678',
        recipientAddress: '14 Courier Lane, Bogura',
        codAmount: '1060.00',
        status: 'in_review',
      },
    });

    const result = await processCourierWebhook({
      provider: 'steadfast',
      ...signedSteadfastRequest({
        event_id: unique('SF-EVENT'),
        notification_type: 'delivery_status',
        consignment_id: consignmentId,
        delivery_status: 'canceled',
        cod_amount: '900.00',
        delivery_charge: '17.00',
        updated_at: '2026-12-13T10:20:00.000Z',
      }),
    });
    expect(result).toMatchObject({ accepted: true, duplicate: false, orderId: order.id });
    const savedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(savedOrder.courierStatus).toBe('CANCELLED');
    expect(savedOrder.courierCollectedAmount?.toFixed(2)).toBe('0.00');
    expect(savedOrder.collectedAmount?.toFixed(2)).toBe('777.00');
    expect(savedOrder.courierDeductionDelivery?.toFixed(2)).toBe('17.00');
    expect(savedOrder.deliveryCharge.toFixed(2)).toBe('60.00');

    await processCourierWebhook({
      provider: 'steadfast',
      ...signedSteadfastRequest({
        event_id: unique('SF-EVENT'),
        notification_type: 'delivery_status',
        consignment_id: consignmentId,
        delivery_status: 'delivery_processing',
        cod_amount: '999.00',
        updated_at: '2026-12-13T10:25:00.000Z',
      }),
    });
    const afterFollowup = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(afterFollowup.courierStatus).toBe('CANCELLED');
    expect(afterFollowup.courierCollectedAmount?.toFixed(2)).toBe('0.00');
    expect(afterFollowup.collectedAmount?.toFixed(2)).toBe('777.00');
  });

  it('stores a statusless tracking_update message on the consignment and order timeline', async () => {
    await configureSteadfastWebhook();
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'READY_TO_DISPATCH', courierStatus: 'BOOKED' } });
    const consignmentId = unique('SF-CID');
    const trackingCode = unique('SF-TRACK');
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'steadfast',
        consignmentId,
        trackingCode,
        recipientName: 'Test Receiver',
        recipientPhone: '01712345678',
        recipientAddress: '14 Courier Lane, Bogura',
        codAmount: '1060.00',
        status: 'booked',
      },
    });

    const updatedAt = '2026-12-13T10:05:00.000Z';
    const result = await processCourierWebhook({
      provider: 'steadfast',
      ...signedSteadfastRequest({
        event_id: unique('SF-EVENT'),
        notification_type: 'tracking_update',
        consignment_id: consignmentId,
        tracking_code: trackingCode,
        tracking_message: 'Shipment is queued for pickup',
        updated_at: updatedAt,
      }),
    });
    expect(result).toMatchObject({ accepted: true, duplicate: false, orderId: order.id });
    const savedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(savedOrder.courierStatus).toBe('BOOKED');
    expect(savedOrder.courierCollectedAmount).toBeNull();
    expect(savedOrder.courierDeductionDelivery).toBeNull();
    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(consignment.trackingMessage).toBe('Shipment is queued for pickup');
    expect(consignment.webhookUpdatedAt?.toISOString()).toBe(updatedAt);
    expect(await prisma.orderDeliveryLog.findFirst({
      where: { orderId: order.id, event: 'COURIER_TRACKING_UPDATE' },
    })).toMatchObject({ detail: 'Shipment is queued for pickup' });
  });

  it('uses the saved tracking-update timestamp when rejecting an older status-bearing update', async () => {
    await configureSteadfastWebhook();
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'READY_TO_DISPATCH', courierStatus: 'IN_TRANSIT' } });
    const consignmentId = unique('SF-CID');
    const newerTrackingAt = '2026-12-13T11:00:00.000Z';
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'steadfast',
        consignmentId,
        trackingCode: unique('SF-TRACK'),
        recipientName: 'Test Receiver',
        recipientPhone: '01712345678',
        recipientAddress: '14 Courier Lane, Bogura',
        codAmount: '1060.00',
        status: 'delivery_processing',
        metadata: { rawStatus: 'delivery_processing', latestTrackingAt: newerTrackingAt },
      },
    });

    const olderPayload = {
      event_id: unique('SF-EVENT'),
      notification_type: 'tracking_update',
      consignment_id: consignmentId,
      delivery_status: 'delivery_processing',
      tracking_message: 'Older hub update',
      cod_amount: '999.00',
      delivery_charge: '1.00',
      updated_at: '2026-12-13T10:00:00.000Z',
    };
    const result = await processCourierWebhook({ provider: 'steadfast', ...signedSteadfastRequest(olderPayload) });
    expect(result).toMatchObject({ accepted: true, duplicate: false, orderId: order.id });
    expect(result.reason).toContain('Out-of-order courier event stored but not applied');
    const savedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(savedOrder.courierStatus).toBe('IN_TRANSIT');
    expect(savedOrder.courierSyncStatus).toBe('REQUIRED');
    expect(savedOrder.courierCollectedAmount).toBeNull();
    expect(savedOrder.courierDeductionDelivery).toBeNull();
    expect(savedOrder.collectedAmount?.toFixed(2)).toBe('0.00');
    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(consignment.webhookUpdatedAt).toBeNull();
    expect(consignment.trackingMessage).toBeNull();
    expect(consignment.metadata).toMatchObject({ latestTrackingAt: newerTrackingAt });
    expect(await prisma.activityLog.count({ where: { entityId: order.id, action: 'COURIER_WEBHOOK_OUT_OF_ORDER' } })).toBe(1);
  });

  it('preserves and audits stale courier events after a newer status has been applied', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    const { trackingCode } = await bookConsignment(admin, bookInput(order.id));

    const transitAt = '2026-12-01T09:00:00.000Z';
    const deliveredAt = '2026-12-01T10:00:00.000Z';
    const first = await processCourierWebhook({
      provider: 'demo',
      ...signedDemoRequest(demoWebhookPayload(trackingCode!, 'in_transit', 'In transit', transitAt)),
    });
    expect(first.accepted).toBe(true);
    await processCourierWebhook({
      provider: 'demo',
      ...signedDemoRequest(demoWebhookPayload(trackingCode!, 'delivered', 'Delivered', deliveredAt)),
    });

    const stalePayload = demoWebhookPayload(trackingCode!, 'in_transit', 'Late transit report', '2026-12-01T08:00:00.000Z');
    const stale = await processCourierWebhook({ provider: 'demo', ...signedDemoRequest(stalePayload) });
    expect(stale).toMatchObject({ accepted: true, duplicate: false });
    const duplicate = await processCourierWebhook({ provider: 'demo', ...signedDemoRequest(stalePayload) });
    expect(duplicate).toMatchObject({ accepted: true, duplicate: true });

    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe('DELIVERED');
    expect(saved.status).toBe('READY_TO_DISPATCH');
    expect(saved.courierSyncStatus).toBe('REQUIRED');
    const staleEvent = await prisma.courierEvent.findUniqueOrThrow({
      where: {
        provider_providerEventId: {
          provider: 'demo',
          providerEventId: `${trackingCode}:in_transit:2026-12-01T08:00:00.000Z`,
        },
      },
    });
    expect(staleEvent).toMatchObject({ processed: true, normalizedStatus: 'IN_TRANSIT', orderId: order.id });
    expect(staleEvent.processingResult).toContain('Out-of-order courier event stored but not applied');
    expect(await prisma.activityLog.count({ where: { entityId: order.id, action: 'COURIER_WEBHOOK_OUT_OF_ORDER' } })).toBe(1);
    expect(await prisma.orderStatusHistory.count({ where: { orderId: order.id, scope: 'COURIER' } })).toBe(3);
  });

  it('flags a conflicting status instead of forcing an impossible courier move', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    const { trackingCode } = await bookConsignment(admin, bookInput(order.id));

    // IN_TRANSIT cannot follow DELIVERED under the matrix; the report is audited,
    // but it must not overwrite the current courier status.
    await prisma.order.update({ where: { id: order.id }, data: { courierStatus: 'DELIVERED' } });
    const body = demoWebhookPayload(trackingCode!, 'in_transit', 'Out of the hub', new Date().toISOString());
    const result = await processCourierWebhook({ provider: 'demo', ...signedDemoRequest(body) });
    expect(result.accepted).toBe(true);

    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe('DELIVERED');
    expect(saved.courierSyncStatus).toBe('REQUIRED');
    expect(saved.courierSyncNote).toContain('does not allow');
  });
});

describe('demo simulator and tracking', () => {
  it('replays the scripted journey from the booking time, not from the moment it is polled', async () => {
    const code = 'DEMO-12345678';
    const bookedAt = new Date('2026-01-01T00:00:00.000Z');
    const later = new Date(bookedAt.getTime() + 60 * 60_000);

    const early = demoTrackingAt(code, bookedAt.toISOString(), new Date(bookedAt.getTime() + 60_000));
    expect(early.status).toBe('booked');

    const settled = demoTrackingAt(code, bookedAt.toISOString(), later);
    // Same code at the same simulated time always gives the same route.
    expect(demoTrackingAt(code, bookedAt.toISOString(), later).status).toBe(settled.status);
    expect(['delivered', 'partial_delivered', 'returned', 'in_transit']).toContain(settled.status);
  });

  it('advances a demo parcel through the signed webhook path and applies a legal move', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    const { trackingCode } = await bookConsignment(admin, bookInput(order.id));

    // Pretend the parcel was booked long enough ago for its scripted journey to
    // finish. The route is derived from the tracking code, so the expectation and
    // the simulator agree by construction.
    const bookedAt = new Date(Date.now() - 6 * 60 * 60_000).toISOString();
    await prisma.courierConsignment.update({ where: { orderId: order.id }, data: { submittedAt: new Date(bookedAt) } });
    const expected = demoTrackingAt(trackingCode!, bookedAt);
    expect(expected.status).not.toBe('booked');

    const result = await simulateDemoCourierTick(admin, order.id);
    expect(result.status).toBe(expected.status);
    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe(toCourierStatus(expected.status));
    // Courier reports stay on the courier dimension. Staff record actual
    // delivered/returned quantities separately; a mismatch raises attention.
    expect(saved.status).toBe('READY_TO_DISPATCH');
    expect(saved.attentionNeeded).toBe(['delivered', 'partial_delivered', 'returned'].includes(expected.status));
    const lineStatuses = await prisma.orderLine.findMany({ where: { orderId: order.id }, select: { status: true } });
    expect(lineStatuses.every((line) => line.status === 'READY_TO_DISPATCH')).toBe(true);
    // One event per reached stop (in transit, then the final status) — all through
    // the signed webhook path, never a direct database write.
    expect(await prisma.courierEvent.count({ where: { provider: 'demo', orderId: order.id } })).toBe(demoTrackingAt(trackingCode!, bookedAt).events.length - 1);
    expect(await prisma.courierEvent.count({ where: { provider: 'demo', orderId: order.id, processed: true } })).toBeGreaterThan(0);
  });

  it('polls the scripted status without touching the internal workflow', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    const { trackingCode } = await bookConsignment(admin, bookInput(order.id));

    const bookedAt = new Date(Date.now() - 6 * 60 * 60_000);
    await prisma.courierConsignment.update({ where: { orderId: order.id }, data: { submittedAt: bookedAt } });
    // Same route the simulator will replay, so the expectation is exact: a
    // "stuck" route legitimately stays in transit for hours.
    const expected = demoTrackingAt(trackingCode!, bookedAt.toISOString());

    const synced = await syncCourierStatus(admin, order.id);
    expect(synced.status).toBe(toCourierStatus(expected.status));
    const afterSync = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(afterSync.status).toBe('READY_TO_DISPATCH');
    expect(afterSync.courierStatus).toBe(synced.status);

    // The demo route's final outcome is hashed from the tracking code, so any
    // of the three finished states can come back — all of them block a cancel.
    if (['DELIVERED', 'RETURNED', 'PARTIAL_DELIVERED'].includes(synced.status)) {
      await expect(cancelConsignment(admin, { orderId: order.id, reason: 'Customer asked to keep it' })).rejects.toMatchObject({
        code: 'COURIER_FINISHED',
      });
    } else {
      // Still moving: the parcel can be pulled back, and that never touches the
      // internal workflow.
      await cancelConsignment(admin, { orderId: order.id, reason: 'Customer asked to keep it' });
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('READY_TO_DISPATCH');
    }
  });

  it('zeros courierCollectedAmount when a status poll normalizes to CANCELLED', async () => {
    const order = await makeOrder('200.00');
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    await bookConsignment(admin, bookInput(order.id));
    await prisma.order.update({
      where: { id: order.id },
      data: { collectedAmount: '777.00', courierCollectedAmount: '800.00' },
    });
    demoProvider.track = async (_credentials, consignment) => ({
      trackingCode: consignment.trackingCode,
      status: 'cancelled',
      rawStatus: 'canceled',
      returnStatus: null,
      note: 'Cancelled by courier',
      events: [],
      responsePayload: { status: 'canceled' },
    });

    const synced = await syncCourierStatus(admin, order.id);
    expect(synced).toMatchObject({ status: 'CANCELLED', rawStatus: 'canceled', changed: true });
    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe('CANCELLED');
    expect(saved.courierCollectedAmount?.toFixed(2)).toBe('0.00');
    expect(saved.collectedAmount?.toFixed(2)).toBe('777.00');
  });

  it('cancels a booked demo parcel and blocks a manual parcel from being polled', async () => {
    const order = await makeOrder('200.00');
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    await bookConsignment(admin, bookInput(order.id));
    await prisma.order.update({
      where: { id: order.id },
      data: { collectedAmount: '1000.00', courierCollectedAmount: '800.00' },
    });

    await cancelConsignment(admin, { orderId: order.id, reason: 'Customer changed their mind' });
    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe('CANCELLED');
    expect(saved.amountPaid?.toFixed(2)).toBe('200.00');
    expect(saved.courierCollectedAmount?.toFixed(2)).toBe('0.00');
    expect(saved.collectedAmount?.toFixed(2)).toBe('1000.00');
    // Cancelling the parcel is about the courier, not the sale: the order stays
    // where booking put it and can be re-booked with someone else.
    expect(saved.status).toBe('READY_TO_DISPATCH');
    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(consignment.cancelledAt).not.toBeNull();

    /*
     * A manually recorded parcel: booked with the courier first, then the code
     * filled in. Manual parcels are never polled — there is no API behind them.
     */
    const manual = await makeOrder();
    await prisma.order.update({ where: { id: manual.id }, data: { status: 'CONFIRMED' } });
    await bookConsignment(admin, bookInput(manual.id));
    await prisma.courierConsignment.update({ where: { orderId: manual.id }, data: { provider: 'manual', trackingCode: unique('MAN') } });
    await expect(syncCourierStatus(admin, manual.id)).rejects.toMatchObject({ code: 'MANUAL_COURIER' });
  });
});
