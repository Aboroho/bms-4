import { createHash, createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder } from '@/features/orders/server';
import {
  authorizeOrderTracking,
  canRevealCourierWebhookRaw,
  getCourierSettings,
  listCourierWebhookHistory,
  loadOrderCourierTracking,
  receiveCourierWebhookRequest,
  retryCourierWebhookEvent,
  saveCourierAccount,
} from '@/features/courier/server';
import { syncCourierConsignmentFinancials } from '@/features/financials/server';
import { demoWebhookPayload, demoWebhookSignature } from '@/integrations/courier/demo';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
const originalEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;
const STEADFAST_HOOK_SECRET = 'steadfast-hook-secret-0123456789';

function setNodeEnv(value: string | undefined) {
  env.NODE_ENV = value;
}

async function makeOrder(deliveryCharge = '60.00'): Promise<{ id: string; code: string }> {
  return createOrder(admin, {
    storeId,
    channel: 'FACEBOOK',
    orderDate: '',
    customerId: null,
    customerName: unique('Webhook Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: false,
    internalNote: null,
    deliveryAddress: '14 Courier Lane',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge,
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('webhook-order'),
  });
}

async function configureSteadfast(): Promise<void> {
  await saveCourierAccount(admin, {
    storeId,
    provider: 'steadfast',
    isActive: true,
    isDefault: true,
    apiKey: 'live-api-key',
    secretKey: 'live-secret-key',
    baseUrl: null,
    webhookUrl: null,
    webhookSecret: STEADFAST_HOOK_SECRET,
  });
}

async function steadfastParcel(order: { id: string; code: string }, consignmentId = unique('SF-C')) {
  await prisma.order.update({
    where: { id: order.id },
    data: { status: 'READY_TO_DISPATCH', courierStatus: 'BOOKED' },
  });
  await prisma.courierConsignment.create({
    data: {
      orderId: order.id,
      provider: 'steadfast',
      consignmentId,
      trackingCode: `${consignmentId}-TRACK`,
      recipientName: 'Webhook Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '14 Courier Lane, Bogura',
      codAmount: '1060.00',
      status: 'in_review',
    },
  });
  return { consignmentId, trackingCode: `${consignmentId}-TRACK` };
}

function steadfastHeaders(body: string, overrides: Record<string, string> = {}): Record<string, string> {
  return {
    'content-type': 'application/json',
    'user-agent': 'Steadfast-Webhook/1.0',
    authorization: `Bearer ${STEADFAST_HOOK_SECRET}`,
    'x-signature': createHmac('sha256', STEADFAST_HOOK_SECRET).update(body, 'utf8').digest('hex'),
    ...overrides,
  };
}

async function deliver(provider: string, body: string, headers: Record<string, string>) {
  const request = new Request(`http://app.local/api/courier/webhook/${provider}`, { method: 'POST', headers, body });
  return receiveCourierWebhookRequest(request, provider);
}

function deliveryStatusBody(input: {
  consignmentId: string;
  invoice: string;
  status?: string;
  eventId?: string;
  deliveryCharge?: number | string | null;
  codAmount?: number;
  message?: string;
  updatedAt?: string;
}) {
  return JSON.stringify({
    notification_type: 'delivery_status',
    consignment_id: input.consignmentId,
    invoice: input.invoice,
    tracking_code: `${input.consignmentId}-TRACK`,
    delivery_status: input.status ?? 'delivered',
    cod_amount: input.codAmount ?? 1060,
    ...(input.deliveryCharge === undefined ? { delivery_charge: 70 } : input.deliveryCharge === null ? {} : { delivery_charge: input.deliveryCharge }),
    tracking_message: input.message ?? 'Delivered to the customer',
    updated_at: input.updatedAt ?? '2026-12-19T11:20:00.000Z',
    event_id: input.eventId ?? unique('evt'),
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
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('Webhook item'),
    baseSku: unique('WHK').toUpperCase(),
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
    variants: [{ sku: unique('WHV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 5, actorName: admin.name });
  await configureSteadfast();
});

afterEach(() => {
  setNodeEnv(originalEnv);
});

describe('webhook request audit', () => {
  it('stores the exact raw body, hash and provider events for a processed delivery', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code });

    const response = await deliver('steadfast', body, steadfastHeaders(body));
    expect(response.statusCode).toBe(200);

    const attempt = await prisma.courierWebhookRequest.findFirstOrThrow({ where: { provider: 'steadfast' } });
    expect(attempt).toMatchObject({
      httpMethod: 'POST',
      endpoint: '/api/courier/webhook/steadfast',
      contentType: 'application/json',
      userAgent: 'Steadfast-Webhook/1.0',
      authentication: 'VERIFIED',
      authorizationProvided: true,
      signatureProvided: true,
      outcome: 'PROCESSED',
      httpStatus: 200,
      jsonParsed: true,
      orderId: order.id,
    });
    expect(attempt.rawBody).toBe(body);
    expect(attempt.rawBodyHash).toBe(createHash('sha256').update(body, 'utf8').digest('hex'));
    expect(attempt.bodyBytes).toBe(Buffer.byteLength(body));
    expect(attempt.providerEventId).toBeTruthy();
    expect(attempt.eventType).toBe('delivery_status');
    expect(attempt.consignmentId).toBe(parcel.consignmentId);
    expect(attempt.invoice).toBe(order.code);
    expect(attempt.courierEventId).toBeTruthy();
    expect(attempt.durationMs).not.toBeNull();
    expect(JSON.stringify(attempt.headers)).not.toContain(STEADFAST_HOOK_SECRET);

    const stored = await prisma.courierEvent.findUniqueOrThrow({ where: { id: attempt.courierEventId! } });
    expect(stored).toMatchObject({ rawStatus: 'delivered', normalizedStatus: 'DELIVERED', processed: true, orderId: order.id });
    expect(stored.consignmentId).toBe(parcel.consignmentId);
    expect(stored.providerOccurredAt?.toISOString()).toBe('2026-12-19T11:20:00.000Z');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('DELIVERED');
  });

  it('audits a bad signature without storing an event or changing the order', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code });

    const response = await deliver('steadfast', body, steadfastHeaders(body, { 'x-signature': 'a'.repeat(64) }));
    expect(response.statusCode).toBe(401);

    const attempt = await prisma.courierWebhookRequest.findFirstOrThrow();
    // The body was readable JSON; only the signature failed.
    expect(attempt).toMatchObject({ outcome: 'REJECTED', httpStatus: 401, authentication: 'INVALID_SIGNATURE', jsonParsed: true });
    expect(attempt.parseError).toBeNull();
    expect(attempt.errorCode).toBe('SIGNATURE_INVALID');
    expect(attempt.rawBody).toBe(body);
    expect(await prisma.courierEvent.count()).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('BOOKED');
  });

  it('distinguishes missing credentials from a wrong signature', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code });

    const response = await deliver('steadfast', body, { 'content-type': 'application/json' });
    expect(response.statusCode).toBe(401);
    const attempt = await prisma.courierWebhookRequest.findFirstOrThrow();
    expect(attempt).toMatchObject({ authentication: 'MISSING_CREDENTIALS', outcome: 'REJECTED' });
    expect(attempt.authorizationProvided).toBe(false);
    expect(attempt.signatureProvided).toBe(false);
  });

  it('retains malformed JSON with its parse error', async () => {
    const body = '{"notification_type": "delivery_status", ';
    const response = await deliver('steadfast', body, steadfastHeaders(body));
    expect(response.statusCode).toBe(400);
    const attempt = await prisma.courierWebhookRequest.findFirstOrThrow();
    expect(attempt).toMatchObject({ outcome: 'REJECTED', httpStatus: 400, errorCode: 'INVALID_JSON', jsonParsed: false });
    expect(attempt.rawBody).toBe(body);
    expect(attempt.parseError).toBeTruthy();
  });

  it('refuses an oversized body and records that it was not kept', async () => {
    const body = JSON.stringify({ notification_type: 'delivery_status', padding: 'x'.repeat(300 * 1024) });
    const response = await deliver('steadfast', body, steadfastHeaders(body));
    expect(response.statusCode).toBe(413);
    const attempt = await prisma.courierWebhookRequest.findFirstOrThrow();
    expect(attempt).toMatchObject({ outcome: 'REJECTED', httpStatus: 413, errorCode: 'BODY_TOO_LARGE', bodyTruncated: true });
    expect(attempt.rawBody).toBeNull();
    expect(attempt.rawBodyHash).toBeNull();
    // The exactly-sized body is discarded, but the observed size is retained.
    expect(attempt.bodyBytes).toBeGreaterThan(256 * 1024);
  });

  it('records an unknown provider and an unsupported payload shape', async () => {
    const unknownBody = '{}';
    const unknown = await deliver('not-a-courier', unknownBody, { 'content-type': 'application/json' });
    expect(unknown.statusCode).toBe(404);
    expect(await prisma.courierWebhookRequest.findFirstOrThrow({ where: { provider: 'not-a-courier' } }))
      .toMatchObject({ outcome: 'REJECTED', errorCode: 'PROVIDER_UNKNOWN' });

    // The demo adapter needs a tracking code; anything else is an unsupported shape.
    const unsupportedBody = JSON.stringify({ status: 'delivered' });
    const unsupported = await deliver('demo', unsupportedBody, { 'x-demo-signature': demoWebhookSignature(unsupportedBody) });
    expect(unsupported.statusCode).toBe(400);
    expect(await prisma.courierWebhookRequest.findFirstOrThrow({ where: { provider: 'demo' } }))
      .toMatchObject({ outcome: 'REJECTED', errorCode: 'UNSUPPORTED_PAYLOAD', authentication: 'VERIFIED' });
  });

  it('stores a duplicate delivery as its own attempt and applies the event once', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code, eventId: 'evt-dup-1' });

    expect((await deliver('steadfast', body, steadfastHeaders(body))).statusCode).toBe(200);
    expect((await deliver('steadfast', body, steadfastHeaders(body))).statusCode).toBe(200);

    const attempts = await prisma.courierWebhookRequest.findMany({ orderBy: { receivedAt: 'asc' } });
    expect(attempts.map((attempt) => attempt.outcome)).toEqual(['PROCESSED', 'DUPLICATE']);
    expect(attempts[1]!.courierEventId).toBe(attempts[0]!.courierEventId);
    expect(await prisma.courierEvent.count()).toBe(1);
    expect(await prisma.orderStatusHistory.count({ where: { orderId: order.id, scope: 'COURIER' } })).toBe(1);
  });

  it('flags an idempotency key reused with a different body instead of deduplicating it', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const first = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code, eventId: 'evt-key-1' });
    const second = deliveryStatusBody({
      consignmentId: parcel.consignmentId,
      invoice: order.code,
      eventId: 'evt-key-2',
      status: 'in_transit',
    });

    expect((await deliver('steadfast', first, steadfastHeaders(first, { 'idempotency-key': 'transport-1' }))).statusCode).toBe(200);
    const conflict = await deliver('steadfast', second, steadfastHeaders(second, { 'idempotency-key': 'transport-1' }));
    expect(conflict.statusCode).toBe(409);
    expect(conflict.body.reason).toContain('idempotency key');

    const attempts = await prisma.courierWebhookRequest.findMany({ orderBy: { receivedAt: 'asc' } });
    expect(attempts.map((attempt) => attempt.outcome)).toEqual(['PROCESSED', 'CONFLICT']);
    expect(attempts[1]!.rawBody).toBe(second);
    const conflictEvent = await prisma.courierEvent.findUniqueOrThrow({ where: { id: attempts[1]!.courierEventId! } });
    expect(conflictEvent.processed).toBe(false);
    expect(conflictEvent.processingResult).toMatch(/^Conflict:/);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('DELIVERED');
  });

  it('accepts a replayed body with the same idempotency key as a duplicate', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code, eventId: 'evt-key-same' });

    expect((await deliver('steadfast', body, steadfastHeaders(body, { 'idempotency-key': 'transport-2' }))).statusCode).toBe(200);
    const replay = await deliver('steadfast', body, steadfastHeaders(body, { 'idempotency-key': 'transport-2' }));
    expect(replay.statusCode).toBe(200);
    expect(replay.body.duplicate).toBe(true);
    expect(await prisma.courierEvent.count()).toBe(1);
  });

  it('keeps concurrent identical deliveries to one event and one business change', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code, eventId: 'evt-race-1' });

    const [left, right] = await Promise.all([
      deliver('steadfast', body, steadfastHeaders(body)),
      deliver('steadfast', body, steadfastHeaders(body)),
    ]);
    expect([left.statusCode, right.statusCode]).toEqual([200, 200]);
    expect(await prisma.courierEvent.count()).toBe(1);
    expect(await prisma.courierWebhookRequest.count()).toBe(2);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('DELIVERED');
  });
});

describe('steadfast notification handling', () => {
  it('records the courier delivery charge without touching the customer delivery charge', async () => {
    const order = await makeOrder('60.00');
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code, deliveryCharge: 70 });

    await deliver('steadfast', body, steadfastHeaders(body));
    const charges = await prisma.orderCharge.findMany({ where: { orderId: order.id, chargeType: 'COURIER_DELIVERY' } });
    expect(charges).toHaveLength(1);
    expect(charges[0]!.amount.toFixed(2)).toBe('70.00');
    expect(charges[0]!.source).toBe('COURIER');
    expect(charges[0]!.sourceKey).toContain(':webhook:');

    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.deliveryCharge.toFixed(2)).toBe('60.00');

    // A second report with the same fee updates the same row rather than adding one.
    const second = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code, deliveryCharge: 75, eventId: unique('evt-fee') });
    await deliver('steadfast', second, steadfastHeaders(second));
    const after = await prisma.orderCharge.findMany({ where: { orderId: order.id, chargeType: 'COURIER_DELIVERY' } });
    expect(after).toHaveLength(1);
    expect(after[0]!.amount.toFixed(2)).toBe('75.00');
  });

  it('lets the payment reconciliation replace the webhook delivery charge instead of stacking it', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code, deliveryCharge: 70 });
    await deliver('steadfast', body, steadfastHeaders(body));

    await prisma.$transaction(async (tx) => {
      await syncCourierConsignmentFinancials(tx, order.id, {
        providerId: 'steadfast',
        paymentId: 'PAY-1',
        consignmentId: parcel.consignmentId,
        collectedAmount: '1060.00',
        deliveryCharge: '70.00',
        otherCharge: null,
        returnCharge: null,
        providerStatus: 'delivered',
        cancelled: false,
        paidAt: new Date('2026-12-19T12:00:00.000Z'),
      });
    });

    const charges = await prisma.orderCharge.findMany({ where: { orderId: order.id, chargeType: 'COURIER_DELIVERY' } });
    expect(charges).toHaveLength(1);
    expect(charges[0]!.sourceKey).toContain('PAY-1');
  });

  it('appends a tracking update to the order history without changing status or money', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = JSON.stringify({
      notification_type: 'tracking_update',
      consignment_id: parcel.consignmentId,
      invoice: order.code,
      tracking_code: parcel.trackingCode,
      tracking_message: 'Rider is on the way',
      updated_at: '2026-12-19T09:05:00.000Z',
      event_id: 'evt-track-1',
    });

    const response = await deliver('steadfast', body, steadfastHeaders(body));
    expect(response.statusCode).toBe(200);

    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe('BOOKED');
    expect(saved.status).toBe('READY_TO_DISPATCH');
    const log = await prisma.orderDeliveryLog.findFirstOrThrow({ where: { orderId: order.id, event: 'COURIER_TRACKING_UPDATE' } });
    expect(log.detail).toBe('Rider is on the way');
    expect(log.courierEventId).toBeTruthy();
    expect(await prisma.orderCharge.count({ where: { orderId: order.id } })).toBe(0);
  });

  it('keeps a consignment update for review without overwriting internal data', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = JSON.stringify({
      notification_type: 'consignment_update',
      consignment_id: parcel.consignmentId,
      invoice: order.code,
      changed: ['recipient_phone', 'delivery_address'],
      values: { recipient_phone: '01999999999', delivery_address: 'Changed by the courier' },
      updated_at: '2026-12-19T10:00:00.000Z',
      event_id: 'evt-consignment-1',
    });

    expect((await deliver('steadfast', body, steadfastHeaders(body))).statusCode).toBe(200);

    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.customerPhone).toBe('01712345678');
    expect(saved.deliveryAddress).toBe('14 Courier Lane');
    expect(saved.courierSyncStatus).toBe('REQUIRED');
    const consignment = await prisma.courierConsignment.findFirstOrThrow({ where: { orderId: order.id } });
    expect((consignment.metadata as Record<string, unknown>).changedCourierFields).toEqual(['recipient_phone', 'delivery_address']);
    const log = await prisma.orderDeliveryLog.findFirstOrThrow({ where: { orderId: order.id, event: 'COURIER_CONSIGNMENT_UPDATE' } });
    expect(log.detail).toContain('recipient_phone');
  });

  it('retains approval-pending and unknown statuses without confirming delivery', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({
      consignmentId: parcel.consignmentId,
      invoice: order.code,
      status: 'delivered_approval_pending',
      eventId: 'evt-approval-1',
    });

    expect((await deliver('steadfast', body, steadfastHeaders(body))).statusCode).toBe(200);

    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe('BOOKED');
    expect(saved.courierSyncStatus).toBe('REQUIRED');
    const event = await prisma.courierEvent.findFirstOrThrow({ where: { providerEventId: 'evt-approval-1' } });
    expect(event).toMatchObject({ rawStatus: 'delivered_approval_pending', normalizedStatus: 'UNKNOWN' });
    expect(event.processingResult).toContain('Unknown courier status');
  });

  it('keeps an event whose identifiers disagree with the saved parcel for review', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: 'ORD-WRONG-1', eventId: 'evt-mismatch-1' });

    const response = await deliver('steadfast', body, steadfastHeaders(body));
    expect(response.statusCode).toBe(200);

    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe('BOOKED');
    expect(saved.courierSyncStatus).toBe('REQUIRED');
    const event = await prisma.courierEvent.findFirstOrThrow({ where: { providerEventId: 'evt-mismatch-1' } });
    expect(event.processed).toBe(false);
    expect(event.processingResult).toMatch(/^Mismatch:/);
    const attempt = await prisma.courierWebhookRequest.findFirstOrThrow();
    expect(attempt.outcome).toBe('CONFLICT');
  });

  it('still matches a parcel by its original invoice after a pre-dispatch order-code rename', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const originalInvoice = order.code;
    // Simulate the rename's durable state: the order carries a new code, the
    // consignment pins the invoice the parcel was actually booked under.
    await prisma.courierConsignment.update({
      where: { orderId: order.id },
      data: { metadata: { bookingInvoice: originalInvoice } },
    });
    await prisma.order.update({ where: { id: order.id }, data: { code: 'ORD-RENAMED-1' } });

    // The provider keeps reporting the ORIGINAL invoice on this parcel.
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: originalInvoice, eventId: 'evt-renamed-1' });
    const response = await deliver('steadfast', body, steadfastHeaders(body));
    expect(response.statusCode).toBe(200);

    const event = await prisma.courierEvent.findFirstOrThrow({ where: { providerEventId: 'evt-renamed-1' } });
    expect(event.processed).toBe(true);
    expect(event.processingResult ?? '').not.toMatch(/^Mismatch:/);
  });

  it('requires the provider consignment ID to match a parcel', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    // Right invoice and tracking code, but the consignment ID belongs to nothing.
    const body = deliveryStatusBody({ consignmentId: 'SF-UNKNOWN-1', invoice: order.code, eventId: 'evt-unmatched-1' });

    expect((await deliver('steadfast', body, steadfastHeaders(body))).statusCode).toBe(200);
    const event = await prisma.courierEvent.findFirstOrThrow({ where: { providerEventId: 'evt-unmatched-1' } });
    expect(event.processed).toBe(false);
    expect(event.processingResult).toMatch(/^Unmatched:/);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierStatus).toBe('BOOKED');
    expect(parcel.consignmentId).toBeTruthy();
  });

  it('replays an unmatched event after linking the parcel and audits the replay', async () => {
    const order = await makeOrder();
    const body = deliveryStatusBody({ consignmentId: 'SF-LATE-1', invoice: order.code, eventId: 'evt-late-1' });
    expect((await deliver('steadfast', body, steadfastHeaders(body))).statusCode).toBe(200);

    const event = await prisma.courierEvent.findFirstOrThrow({ where: { providerEventId: 'evt-late-1' } });
    await steadfastParcel(order, 'SF-LATE-1');
    await prisma.courierConsignment.update({ where: { orderId: order.id }, data: { trackingCode: 'SF-LATE-1-TRACK' } });

    await expect(retryCourierWebhookEvent(await createUserContext(prisma, { permissions: ['orders.view'] }), event.id))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });

    const replayed = await retryCourierWebhookEvent(admin, event.id);
    expect(replayed).toEqual({ orderId: order.id });

    const attempts = await prisma.courierWebhookRequest.findMany({ orderBy: { receivedAt: 'asc' } });
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toMatchObject({ httpMethod: 'RETRY', outcome: 'PROCESSED', httpStatus: 200, authentication: 'VERIFIED' });
    expect(attempts[1]!.courierEventId).toBe(event.id);
    expect((await prisma.courierEvent.findUniqueOrThrow({ where: { id: event.id } })).processed).toBe(true);
    await expect(retryCourierWebhookEvent(admin, event.id)).rejects.toMatchObject({ code: 'WEBHOOK_ALREADY_PROCESSED' });
  });
});

describe('webhook history and order tracking queries', () => {
  it('filters and paginates the request history newest first', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    for (const [index, status] of ['in_transit', 'delivered'].entries()) {
      const body = deliveryStatusBody({
        consignmentId: parcel.consignmentId,
        invoice: order.code,
        status,
        eventId: `evt-page-${index}`,
        updatedAt: `2026-12-19T1${index}:00:00.000Z`,
      });
      await deliver('steadfast', body, steadfastHeaders(body));
    }
    const rejectedBody = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code, eventId: 'evt-page-reject' });
    await deliver('steadfast', rejectedBody, steadfastHeaders(rejectedBody, { authorization: 'Bearer wrong' }));

    const page = await listCourierWebhookHistory({
      filters: { provider: 'steadfast', result: null, authentication: null, eventType: null, query: null },
      limit: 2,
    });
    expect(page.rows).toHaveLength(2);
    expect(page.nextCursor).toBeTruthy();
    expect(page.rows[0]!.receivedAt.getTime()).toBeGreaterThanOrEqual(page.rows[1]!.receivedAt.getTime());
    // The rejected delivery arrived last, so it is the newest row.
    expect(page.rows[0]!.authentication).toBe('INVALID_SIGNATURE');
    expect(page.rows.every((row) => row.hasRawBody)).toBe(true);

    const next = await listCourierWebhookHistory({
      filters: { provider: 'steadfast', result: null, authentication: null, eventType: null, query: null },
      cursor: page.nextCursor,
    });
    expect(next.rows).toHaveLength(1);
    expect(next.rows[0]!.authentication).toBe('VERIFIED');
    expect(next.rows[0]!.receivedAt.getTime()).toBeLessThanOrEqual(page.rows[1]!.receivedAt.getTime());

    const rejected = await listCourierWebhookHistory({
      filters: { provider: null, result: 'rejected', authentication: 'INVALID_SIGNATURE', eventType: null, query: null },
    });
    expect(rejected.rows).toHaveLength(1);

    const byOrder = await listCourierWebhookHistory({
      filters: { provider: null, result: null, authentication: null, eventType: null, query: order.code },
    });
    // Only the two accepted attempts are linked to an order; a rejected
    // delivery carries no order link, so it is found through the result filter.
    expect(byOrder.rows).toHaveLength(2);
    expect(byOrder.rows.every((row) => row.order?.code === order.code)).toBe(true);
  });

  it('merges provider events with unlinked delivery logs without duplicating a webhook event', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    const body = deliveryStatusBody({ consignmentId: parcel.consignmentId, invoice: order.code, eventId: 'evt-timeline-1' });
    await deliver('steadfast', body, steadfastHeaders(body));
    await prisma.orderDeliveryLog.create({
      data: { orderId: order.id, event: 'COURIER_TRACKING_UPDATE', detail: 'Manual note from staff', actorName: 'Staff', isSystem: false },
    });

    const timeline = await loadOrderCourierTracking({ orderId: order.id });
    const providerEvents = timeline.entries.filter((entry) => entry.kind === 'provider-event');
    expect(providerEvents).toHaveLength(1);
    expect(providerEvents[0]!.eventType).toBe('delivery_status');
    expect(providerEvents[0]!.rawStatus).toBe('delivered');
    expect(providerEvents[0]!.message).toContain('Delivered to the customer');
    // The webhook's own delivery-log rows are represented by the event, not repeated.
    expect(timeline.entries.filter((entry) => entry.kind === 'delivery-log')).toHaveLength(1);
    expect(timeline.entries.find((entry) => entry.kind === 'delivery-log')!.message).toBe('Manual note from staff');
    const times = timeline.entries.map((entry) => new Date(entry.occurredAt).getTime());
    expect(times).toEqual([...times].sort((left, right) => right - left));
  });

  it('paginates the tracking timeline by cursor', async () => {
    const order = await makeOrder();
    const parcel = await steadfastParcel(order);
    for (let index = 0; index < 3; index += 1) {
      const body = deliveryStatusBody({
        consignmentId: parcel.consignmentId,
        invoice: order.code,
        status: index === 2 ? 'delivered' : 'in_transit',
        eventId: `evt-page-timeline-${index}`,
        updatedAt: `2026-12-19T0${index}:00:00.000Z`,
      });
      await deliver('steadfast', body, steadfastHeaders(body));
    }
    const first = await loadOrderCourierTracking({ orderId: order.id, limit: 2 });
    expect(first.entries).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const second = await loadOrderCourierTracking({ orderId: order.id, limit: 2, cursor: first.nextCursor });
    expect(second.entries).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.entries, ...second.entries].map((entry) => entry.reference)).size).toBe(3);
  });

  it('authorizes the tracking timeline per permission and store', async () => {
    const order = await makeOrder();
    const otherStore = await createStore(prisma);
    const viewer = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeId] });
    await expect(authorizeOrderTracking(viewer, order.id)).resolves.toBeUndefined();
    const outsider = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [otherStore.id] });
    await expect(authorizeOrderTracking(outsider, order.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const noPermission = await createUserContext(prisma, { permissions: [], storeIds: [storeId] });
    await expect(authorizeOrderTracking(noPermission, order.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('gates raw webhook material behind the dedicated permission', async () => {
    const settingsManager = await createUserContext(prisma, { permissions: ['courier.settings.manage', 'courier.webhooks.view'], storeIds: [storeId] });
    const rawViewer = await createUserContext(prisma, { permissions: ['courier.webhooks.view', 'courier.webhooks.raw.view'], storeIds: [storeId] });
    expect(canRevealCourierWebhookRaw(admin)).toBe(true);
    expect(canRevealCourierWebhookRaw(settingsManager)).toBe(false);
    expect(canRevealCourierWebhookRaw(rawViewer)).toBe(true);
  });

  it('exposes the provider webhook address from the configured public base URL', async () => {
    const previous = env.PUBLIC_BASE_URL;
    env.PUBLIC_BASE_URL = 'https://admin.example.com/';
    try {
      const settings = await getCourierSettings(admin, storeId);
      expect(settings.webhookEndpoint.baseUrl).toBe('https://admin.example.com');
      expect(settings.webhookEndpoint.source).toBe('PUBLIC_BASE_URL');
      expect(settings.webhookEndpoint.pathFor.steadfast).toBe('/api/courier/webhook/steadfast');
      expect(settings.webhookEndpoint.warnings).toEqual([]);

      env.PUBLIC_BASE_URL = 'http://127.0.0.1:3000';
      const local = await getCourierSettings(admin, storeId);
      expect(local.webhookEndpoint.warnings.join(' ')).toContain('local or private address');

      env.PUBLIC_BASE_URL = undefined;
      env.BETTER_AUTH_URL = undefined;
      const unset = await getCourierSettings(admin, storeId);
      expect(unset.webhookEndpoint.baseUrl).toBeNull();
      expect(unset.webhookEndpoint.warnings.join(' ')).toContain('No public base URL is configured');
    } finally {
      env.PUBLIC_BASE_URL = previous;
    }
  });

  it('keeps demo webhook deliveries audited through the same path', async () => {
    const order = await makeOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: 'READY_TO_DISPATCH' } });
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'demo',
        consignmentId: 'DEMO-C-AUDIT-1',
        trackingCode: 'DEMO-AUDIT-TRACK',
        recipientName: 'Demo Receiver',
        recipientPhone: '01712345678',
        recipientAddress: '14 Courier Lane',
        codAmount: '1000.00',
        status: 'booked',
      },
    });
    const payload = demoWebhookPayload('DEMO-AUDIT-TRACK', 'delivered', 'Delivered', '2026-12-19T11:00:00.000Z', 'DEMO-C-AUDIT-1');
    const body = JSON.stringify(payload);
    const response = await deliver('demo', body, { 'content-type': 'application/json', 'x-demo-signature': demoWebhookSignature(body) });
    expect(response.statusCode).toBe(200);
    const attempt = await prisma.courierWebhookRequest.findFirstOrThrow({ where: { provider: 'demo' } });
    expect(attempt).toMatchObject({ outcome: 'PROCESSED', authentication: 'VERIFIED', orderId: order.id });
    expect(attempt.signatureProvided).toBe(true);
  });
});
