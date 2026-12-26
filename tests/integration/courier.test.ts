import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder } from '@/features/orders/server';
import { bookConsignment, bookConsignmentsBulk, cancelConsignment, getCourierSettings, processCourierWebhook, reconcileCourierBooking, recordManualConsignment, retryCourierWebhookEvent, saveCourierAccount, simulateDemoCourierTick, syncCourierStatus } from '@/features/courier/server';
import { demoWebhookPayload, demoWebhookSignature, demoTrackingAt } from '@/integrations/courier/demo';
import { toCourierStatus } from '@/integrations/courier/status-map';
import { decryptCourierSecret, isEncryptedCourierSecret } from '@/lib/courier-credentials';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
const originalEnv = process.env.NODE_ENV;
// Next.js types mark NODE_ENV read-only; tests still need to simulate a build here.
const env = process.env as Record<string, string | undefined>;
function setNodeEnv(value: string | undefined) {
  env.NODE_ENV = value;
}

async function makeOrder(): Promise<{ id: string; code: string }> {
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
      amountPaid: null,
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
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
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
});

describe('courier credentials', () => {
  it('masks stored secrets and keeps them when a masked value is submitted back', async () => {
    await saveCourierAccount(admin, {
      storeId,
      provider: 'steadfast',
      isActive: true,
      isDefault: true,
      apiKey: 'real-api-key-1234',
      secretKey: 'real-secret-5678',
      baseUrl: null,
      webhookUrl: null,
      webhookSecret: 'hook-secret',
    });
    const settings = await getCourierSettings(admin, storeId);
    const steadfast = settings.providers.find((entry) => entry.provider.id === 'steadfast')!;
    expect(steadfast.account?.apiKey).toBe('••••••••');
    expect(steadfast.account?.secretKey).toBe('••••••••');
    expect(JSON.stringify(settings)).not.toContain('real-api-key-1234');
    expect(JSON.stringify(settings)).not.toContain('real-secret-5678');
    expect(settings.effective).toMatchObject({ provider: 'steadfast', source: 'default' });

    await saveCourierAccount(admin, {
      storeId,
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
      storeId,
      provider: 'steadfast',
      isActive: true,
      isDefault: true,
      apiKey: null,
      secretKey: null,
      baseUrl: null,
      webhookUrl: null,
      webhookSecret: null,
    });
    const stored = await prisma.courierAccount.findUniqueOrThrow({ where: { storeId_provider: { storeId, provider: 'steadfast' } } });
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
        storeId,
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
      storeId,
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
      storeId,
      provider: 'steadfast',
      isActive: true,
      isDefault: true,
      apiKey: 'api-key',
      secretKey: 'secret-key',
      baseUrl: null,
      webhookUrl: null,
      webhookSecret: null,
    });
    const defaults = await prisma.courierAccount.count({ where: { storeId, isDefault: true } });
    expect(defaults).toBe(1);
    expect((await prisma.courierAccount.findUniqueOrThrow({ where: { storeId_provider: { storeId, provider: 'demo' } } })).isDefault).toBe(false);
  });
});

describe('courier resolution and demo gating', () => {
  it('falls back to the demo courier when nothing real is configured, but never in production', async () => {
    const settings = await getCourierSettings(admin, storeId);
    expect(settings.demoAllowed).toBe(true);
    expect(settings.effective).toMatchObject({ provider: 'demo', source: 'demo' });

    setNodeEnv('production');
    const production = await getCourierSettings(admin, storeId);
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
        storeId,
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
    const { trackingCode, consignmentId } = await bookConsignment(admin, bookInput(order.id));
    const body = demoWebhookPayload(trackingCode!, 'delivered', 'Delivered', new Date().toISOString(), consignmentId);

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
    const { trackingCode, consignmentId } = await bookConsignment(admin, bookInput(order.id));

    const body = {
      ...demoWebhookPayload(trackingCode!, 'delivered', 'Delivered to the customer', new Date().toISOString(), consignmentId),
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
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    // Money already received before booking is a collection record; COD is what remains.
    await prisma.orderCollection.create({
      data: { orderId: order.id, amount: '400.00', source: 'ONLINE', paymentMethod: 'BKASH', collectedAt: new Date() },
    });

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
    const lateConsignmentId = unique('DEMO-LATE');
    const body = demoWebhookPayload(lateTrackingCode, 'delivered', 'Delivered after manual linking', '2026-05-01T10:00:00.000Z', lateConsignmentId);
    const received = await processCourierWebhook({ provider: 'demo', ...signedDemoRequest(body) });
    expect(received).toMatchObject({ accepted: true, duplicate: false });

    // Matching is by provider consignment ID; the tracking code must agree too.
    await bookConsignment(admin, { ...bookInput(order.id), consignmentId: lateConsignmentId });
    await prisma.courierConsignment.update({ where: { orderId: order.id }, data: { trackingCode: lateTrackingCode } });
    const event = await prisma.courierEvent.findFirstOrThrow({ where: { provider: 'demo' } });
    const retried = await retryCourierWebhookEvent(admin, event.id);
    expect(retried).toEqual({ orderId: order.id });
    expect(await prisma.courierEvent.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({ processed: true, orderId: order.id });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('DELIVERED');
    await expect(retryCourierWebhookEvent(admin, event.id)).rejects.toMatchObject({ code: 'WEBHOOK_ALREADY_PROCESSED' });
  });

  it('preserves and audits stale courier events after a newer status has been applied', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    const { trackingCode, consignmentId } = await bookConsignment(admin, bookInput(order.id));

    const transitAt = '2026-12-01T09:00:00.000Z';
    const deliveredAt = '2026-12-01T10:00:00.000Z';
    const first = await processCourierWebhook({
      provider: 'demo',
      ...signedDemoRequest(demoWebhookPayload(trackingCode!, 'in_transit', 'In transit', transitAt, consignmentId)),
    });
    expect(first.accepted).toBe(true);
    await processCourierWebhook({
      provider: 'demo',
      ...signedDemoRequest(demoWebhookPayload(trackingCode!, 'delivered', 'Delivered', deliveredAt, consignmentId)),
    });

    const stalePayload = demoWebhookPayload(trackingCode!, 'in_transit', 'Late transit report', '2026-12-01T08:00:00.000Z', consignmentId);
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
    const { trackingCode, consignmentId } = await bookConsignment(admin, bookInput(order.id));

    // IN_TRANSIT cannot follow DELIVERED under the matrix; the report is audited,
    // but it must not overwrite the current courier status.
    await prisma.order.update({ where: { id: order.id }, data: { courierStatus: 'DELIVERED' } });
    const body = demoWebhookPayload(trackingCode!, 'in_transit', 'Out of the hub', new Date().toISOString(), consignmentId);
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

  it('cancels a booked demo parcel and blocks a manual parcel from being polled', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    await bookConsignment(admin, bookInput(order.id));

    await cancelConsignment(admin, { orderId: order.id, reason: 'Customer changed their mind' });
    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe('CANCELLED');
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

/*
 * Steadfast booking contract (integration): the real booking workflow against
 * a fetch-stubbed Steadfast API — settings persistence, delivery-type setting,
 * attempt settlement for availability/suspension/ambiguous outcomes, invoice
 * reconciliation, and independent partial bulk settlement. No live credentials.
 */
describe('Steadfast booking contract', () => {
  type StubReply = { status?: number; body: unknown } | Error;
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];

  function stubSteadfast(handler: (url: string, body: Record<string, unknown> | null) => StubReply) {
    calls.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: { body?: unknown }) => {
      const target = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
      calls.push({ url: target, body });
      const reply = handler(target, body);
      if (reply instanceof Error) throw reply;
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } });
    }));
  }

  const createOrderCalls = () => calls.filter((call) => call.url.endsWith('/create_order'));
  const bulkCalls = () => calls.filter((call) => call.url.endsWith('/create_order/bulk-order/extended'));

  async function configureSteadfast(providerFields?: Record<string, string | null>) {
    await saveCourierAccount(admin, {
      storeId,
      provider: 'steadfast',
      isActive: true,
      isDefault: true,
      apiKey: 'api-key-steadfast',
      secretKey: 'secret-key-steadfast',
      baseUrl: 'https://steadfast.example/api/v1',
      webhookUrl: null,
      webhookSecret: 'webhook-token-steadfast',
      providerFields,
    });
  }

  async function confirmedOrder() {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'CONFIRMED' } });
    return order;
  }

  const steadfastSuccess = (invoice: string) => ({
    status: 200,
    message: 'Consignment has been created successfully.',
    consignment: {
      consignment_id: 1424107,
      invoice,
      tracking_code: '15BAEB8A',
      tracking_link: 'https://steadfast.com.bd/tl/a1b2c3d4',
      status: 'in_review',
      service_alert: { message: 'Dhaka hub congestion expected', estimated_delay: '1-2 days' },
    },
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('persists and validates the store-scoped default delivery type setting', async () => {
    await configureSteadfast({ defaultDeliveryType: '1' });
    const saved = await prisma.courierAccount.findUniqueOrThrow({ where: { storeId_provider: { storeId, provider: 'steadfast' } } });
    expect((saved.providerFields as Record<string, unknown>).defaultDeliveryType).toBe('1');
    // Secrets stay encrypted at rest; the delivery type is a plain setting.
    expect(isEncryptedCourierSecret(saved.apiKey)).toBe(true);
    expect(isEncryptedCourierSecret(saved.webhookSecret)).toBe(true);
    expect(saved.apiKey).not.toContain('api-key-steadfast');

    const settings = await getCourierSettings(admin, storeId);
    const steadfast = settings.providers.find((entry) => entry.provider.id === 'steadfast');
    expect(steadfast?.account?.fields.defaultDeliveryType).toBe('1');
    // Masked secrets never reach the settings view.
    expect(steadfast?.account?.apiKey).toBe('••••••••');

    // Values outside the declared select options are rejected server-side.
    await expect(saveCourierAccount(admin, {
      storeId,
      provider: 'steadfast',
      isActive: true,
      isDefault: true,
      apiKey: null,
      secretKey: null,
      baseUrl: null,
      webhookUrl: null,
      webhookSecret: null,
      providerFields: { defaultDeliveryType: '2' },
    })).rejects.toMatchObject({ code: 'VALIDATION' });

    // Another store's Steadfast card is unaffected by this store's setting.
    const otherStoreId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
    await saveCourierAccount(admin, {
      storeId: otherStoreId,
      provider: 'steadfast',
      isActive: true,
      isDefault: true,
      apiKey: 'api-key-other',
      secretKey: 'secret-key-other',
      baseUrl: null,
      webhookUrl: null,
      webhookSecret: null,
    });
    const other = await prisma.courierAccount.findUniqueOrThrow({ where: { storeId_provider: { storeId: otherStoreId, provider: 'steadfast' } } });
    expect((other.providerFields as Record<string, unknown> | null)?.defaultDeliveryType).toBeUndefined();
    expect((await prisma.courierAccount.findUniqueOrThrow({ where: { storeId_provider: { storeId, provider: 'steadfast' } } })).isDefault).toBe(true);
  });

  it('books through the existing workflow, persists identifiers/service alert, and refuses a second parcel', async () => {
    await configureSteadfast({ defaultDeliveryType: '1' });
    stubSteadfast((url, body) => {
      if (url.endsWith('/create_order')) return { body: steadfastSuccess(String(body?.invoice)) };
      throw new Error(`Unexpected Steadfast URL ${url}`);
    });
    const order = await confirmedOrder();

    const result = await bookConsignment(admin, {
      orderId: order.id,
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '14 Courier Lane, Bogura',
      codAmount: '1060.00',
      note: null,
      consignmentId: null,
    });
    expect(result).toMatchObject({ provider: 'steadfast', trackingCode: '15BAEB8A', consignmentId: '1424107', invoice: order.code });
    // The store's point-delivery default reached the provider payload.
    expect(createOrderCalls()[0]?.body).toMatchObject({ invoice: order.code, delivery_type: 1, exchange: false });

    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(consignment).toMatchObject({
      provider: 'steadfast',
      consignmentId: '1424107',
      trackingCode: '15BAEB8A',
      trackingUrl: 'https://steadfast.com.bd/tl/a1b2c3d4',
      status: 'in_review',
    });
    const metadata = consignment.metadata as Record<string, unknown>;
    expect(metadata.rawStatus).toBe('in_review');
    expect(metadata.normalizedStatus).toBe('booked');
    expect(metadata.serviceAlert).toMatchObject({ message: 'Dhaka hub congestion expected', estimated_delay: '1-2 days' });
    expect((consignment.requestPayload as Record<string, unknown>).delivery_type).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('READY_TO_DISPATCH');

    await expect(bookConsignment(admin, {
      orderId: order.id,
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '14 Courier Lane, Bogura',
      codAmount: '1060.00',
      note: null,
      consignmentId: null,
    })).rejects.toMatchObject({ code: 'ALREADY_BOOKED' });
    expect(createOrderCalls()).toHaveLength(1);
  });

  it('settles an availability-check failure as FAILED and retries safely with the same invoice', async () => {
    await configureSteadfast();
    let attempts = 0;
    stubSteadfast((url, body) => {
      if (!url.endsWith('/create_order')) throw new Error(`Unexpected Steadfast URL ${url}`);
      attempts += 1;
      return attempts === 1
        ? { status: 400, body: { status: 400, code: 'SERVICE_AVAILABILITY_UNAVAILABLE', message: 'We could not verify delivery availability right now. Please try again shortly.' } }
        : { body: steadfastSuccess(String(body?.invoice)) };
    });
    const order = await confirmedOrder();
    const input = {
      orderId: order.id,
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '14 Courier Lane, Bogura',
      codAmount: '1060.00',
      note: null,
      consignmentId: null,
    };

    await expect(bookConsignment(admin, input)).rejects.toThrow(/try again shortly/);
    const settled = await prisma.courierBookingAttempt.findFirstOrThrow({ where: { orderId: order.id }, orderBy: { createdAt: 'desc' } });
    // Definitively failed (never UNKNOWN), so no reconciliation is required
    // before resending the exact same booking.
    expect(settled.state).toBe('FAILED');
    expect(settled.error).toContain('try again shortly');
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(0);

    const result = await bookConsignment(admin, input);
    expect(result.trackingCode).toBe('15BAEB8A');
    expect(createOrderCalls().map((call) => call.body?.invoice)).toEqual([order.code, order.code]);
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('keeps an ambiguous timeout UNKNOWN, blocks rebooking, and reconciles by invoice', async () => {
    await configureSteadfast();
    stubSteadfast(() => new Error('ETIMEDOUT'));
    const order = await confirmedOrder();
    const input = {
      orderId: order.id,
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '14 Courier Lane, Bogura',
      codAmount: '1060.00',
      note: null,
      consignmentId: null,
    };

    await expect(bookConsignment(admin, input)).rejects.toMatchObject({ code: 'BOOKING_OUTCOME_UNKNOWN' });
    const attempt = await prisma.courierBookingAttempt.findFirstOrThrow({ where: { orderId: order.id }, orderBy: { createdAt: 'desc' } });
    expect(attempt.state).toBe('UNKNOWN');

    // Even with the provider reachable again, a fresh submission is refused
    // until the unknown outcome is reconciled — blindly resubmitting is what
    // creates duplicate parcels.
    stubSteadfast((url, body) => {
      if (url.endsWith('/create_order')) return { body: steadfastSuccess(String(body?.invoice)) };
      if (url.includes(`/status_by_invoice/${order.code}`)) return { status: 404, body: { message: 'Consignment not found' } };
      throw new Error(`Unexpected Steadfast URL ${url}`);
    });
    await expect(bookConsignment(admin, input)).rejects.toMatchObject({ code: 'BOOKING_OUTCOME_UNKNOWN' });
    expect(createOrderCalls()).toHaveLength(0);

    const reconciled = await reconcileCourierBooking(admin, order.id);
    expect(reconciled.outcome).toBe('NOT_FOUND');
    const result = await bookConsignment(admin, input);
    expect(result.trackingCode).toBe('15BAEB8A');
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('reconciles an unknown attempt to the existing parcel without submitting a new one', async () => {
    await configureSteadfast();
    stubSteadfast(() => new Error('ECONNRESET'));
    const order = await confirmedOrder();
    const input = {
      orderId: order.id,
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '14 Courier Lane, Bogura',
      codAmount: '1060.00',
      note: null,
      consignmentId: null,
    };
    await expect(bookConsignment(admin, input)).rejects.toMatchObject({ code: 'BOOKING_OUTCOME_UNKNOWN' });

    stubSteadfast((url) => {
      if (url.includes(`/status_by_invoice/${order.code}`)) {
        return { body: { data: { consignment_id: 777, invoice: order.code, tracking_code: 'SF-777', status: 'in_review' } } };
      }
      throw new Error(`Unexpected Steadfast URL ${url}`);
    });
    const reconciled = await reconcileCourierBooking(admin, order.id);
    expect(reconciled).toMatchObject({ outcome: 'BOOKED', trackingCode: 'SF-777' });
    expect(createOrderCalls()).toHaveLength(0);
    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(consignment).toMatchObject({ provider: 'steadfast', trackingCode: 'SF-777', consignmentId: '777' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('READY_TO_DISPATCH');
  });

  it('treats a service suspension as definitive and does not offer an immediate retry', async () => {
    await configureSteadfast();
    let suspended = true;
    stubSteadfast((url, body) => {
      if (!url.endsWith('/create_order')) throw new Error(`Unexpected Steadfast URL ${url}`);
      return suspended
        ? { status: 400, body: { status: 400, code: 'SERVICE_TEMPORARILY_SUSPENDED', message: 'Service to this destination is temporarily suspended.', errors: { recipient_address: ['Service to this destination is temporarily suspended.'] } } }
        : { body: steadfastSuccess(String(body?.invoice)) };
    });
    const order = await confirmedOrder();
    const input = {
      orderId: order.id,
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '14 Courier Lane, Bogura',
      codAmount: '1060.00',
      note: null,
      consignmentId: null,
    };

    await expect(bookConsignment(admin, input)).rejects.toThrow(/temporarily suspended/);
    const attempt = await prisma.courierBookingAttempt.findFirstOrThrow({ where: { orderId: order.id }, orderBy: { createdAt: 'desc' } });
    expect(attempt.state).toBe('FAILED');
    expect((attempt.responsePayload as Record<string, unknown>).providerCode).toBe('SERVICE_TEMPORARILY_SUSPENDED');
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(0);

    // No immediate retry while the suspension is fresh — and crucially the
    // provider is not even called.
    suspended = false;
    await expect(bookConsignment(admin, input)).rejects.toMatchObject({ code: 'SERVICE_TEMPORARILY_SUSPENDED' });
    expect(createOrderCalls()).toHaveLength(1);

    // Once the cooldown has passed the same order books normally (same invoice).
    await prisma.courierBookingAttempt.update({
      where: { id: attempt.id },
      data: { createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) },
    });
    const result = await bookConsignment(admin, input);
    expect(result.invoice).toBe(order.code);
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('settles a mixed bulk response independently and never resubmits successful parcels', async () => {
    await configureSteadfast();
    const orders = [await confirmedOrder(), await confirmedOrder(), await confirmedOrder()];
    stubSteadfast((url) => {
      if (!url.endsWith('/create_order/bulk-order/extended')) throw new Error(`Unexpected Steadfast URL ${url}`);
      return {
        body: {
          status: 200,
          message: 'Processed bulk order entries.',
          data: [
            { invoice: orders[0]!.code, status: 'success', consignment_id: 101, tracking_code: 'TRK-101', tracking_link: 'https://steadfast.com.bd/tl/101' },
            { invoice: orders[1]!.code, status: 'error', error: ['The recipient phone format is invalid.'], consignment_id: null, tracking_code: null },
            { invoice: orders[2]!.code, status: 'success', consignment_id: 103, tracking_code: 'TRK-103' },
          ],
        },
      };
    });

    const outcome = await bookConsignmentsBulk(admin, orders.map((order) => order.id), 'steadfast');
    expect(outcome.updated.map((entry) => entry.orderId).sort()).toEqual([orders[0]!.id, orders[2]!.id].sort());
    expect(outcome.failed).toHaveLength(1);
    expect(outcome.failed[0]).toMatchObject({ orderId: orders[1]!.id, code: orders[1]!.code });
    expect(outcome.failed[0]?.reason).toContain('The recipient phone format is invalid.');
    expect(outcome.unknown).toEqual([]);
    expect(await prisma.courierConsignment.count({ where: { orderId: orders[0]!.id } })).toBe(1);
    expect(await prisma.courierConsignment.count({ where: { orderId: orders[1]!.id } })).toBe(0);
    expect(await prisma.courierConsignment.count({ where: { orderId: orders[2]!.id } })).toBe(1);

    // Correcting and resubmitting only the failed parcel touches nothing else.
    // (A one-parcel submission takes the single-booking endpoint; successful
    // parcels are never sent again in either path.)
    stubSteadfast((url, body) => {
      if (!url.endsWith('/create_order')) throw new Error(`Unexpected Steadfast URL ${url}`);
      return { body: steadfastSuccess(String(body?.invoice)) };
    });
    const retry = await bookConsignmentsBulk(admin, [orders[1]!.id], 'steadfast');
    expect(retry.updated.map((entry) => entry.orderId)).toEqual([orders[1]!.id]);
    expect(bulkCalls()).toHaveLength(0);
    expect(createOrderCalls().map((call) => call.body?.invoice)).toEqual([orders[1]!.code]);
    expect(await prisma.courierConsignment.count()).toBe(3);
  });

  it('rejects a COD above the provider ceiling before any HTTP request', async () => {
    await configureSteadfast();
    stubSteadfast((url, body) => {
      if (!url.endsWith('/create_order')) throw new Error(`Unexpected Steadfast URL ${url}`);
      return { body: steadfastSuccess(String(body?.invoice)) };
    });
    const order = await confirmedOrder();
    await prisma.orderCollectable.updateMany({ where: { orderId: order.id }, data: { amount: '2000000.00' } });

    const failure = await bookConsignment(admin, {
      orderId: order.id,
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '14 Courier Lane, Bogura',
      codAmount: '2000000.00',
      note: null,
      consignmentId: null,
    }).catch((caught: unknown) => caught) as { fieldErrors?: Record<string, string[]> };
    expect(failure.fieldErrors?.cod_amount?.[0]).toContain('1,000,000');
    expect(createOrderCalls()).toHaveLength(0);
    const attempt = await prisma.courierBookingAttempt.findFirstOrThrow({ where: { orderId: order.id }, orderBy: { createdAt: 'desc' } });
    expect(attempt.state).toBe('FAILED');
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(0);
  });
});
