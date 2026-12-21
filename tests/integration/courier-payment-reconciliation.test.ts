import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder, setCourierStatusFromProvider } from '@/features/orders/server';
import {
  addCourierDeliveryCharge,
  getCourierPayment,
  removePaymentOrderMatch,
  resyncCourierPayment,
  syncCourierPayments,
} from '@/features/payments/server';
import { createPaymentBatch, getPaymentBatch } from '@/features/payment-batches/server';
import { demoPaymentSnapshot, demoProvider } from '@/integrations/courier/demo';
import type { CourierPaymentSnapshot } from '@/integrations/courier/types';
import { encryptCourierSecret } from '@/lib/courier-credentials';
import { withTransaction } from '@/lib/db-utils';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
const originalDemoListPayments = demoProvider.listPayments;
const originalDemoFetchPayment = demoProvider.fetchPayment;
/** Every snapshot registered in the current test, keyed by provider payment ID. */
let registered = new Map<string, CourierPaymentSnapshot>();

function wireDemoProvider(): void {
  demoProvider.listPayments = async () => [...registered.values()].map((snapshot) => ({
    paymentId: snapshot.paymentId,
    status: snapshot.status,
    paidAt: snapshot.paidAt,
    amount: snapshot.totalReceived ?? snapshot.amount,
  }));
  demoProvider.fetchPayment = async (_credentials, paymentId) => {
    const snapshot = registered.get(paymentId);
    if (!snapshot) throw new Error(`Unexpected payment ${paymentId}`);
    return snapshot;
  };
}
const nodeEnv = process.env as Record<string, string | undefined>;
const originalNodeEnv = process.env.NODE_ENV;

async function makeProduct(): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('Recon product'),
    baseSku: unique('REC').toUpperCase(),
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
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

/** A delivered order with settled lines, so it can also enter a payment batch. */
async function deliveredOrder(amountPaid: string | null = null): Promise<{ id: string; code: string; collectable: string }> {
  const { id } = await createOrder(admin, {
    storeId,
    channel: 'FACEBOOK',
    orderDate: '',
    customerId: null,
    customerName: unique('Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: false,
    internalNote: null,
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid,
    idempotencyKey: unique('recon-order'),
  });
  await withTransaction((tx) => setCourierStatusFromProvider(tx, id, 'DELIVERED', {}));
  await prisma.orderLine.updateMany({
    where: { orderId: id },
    data: { status: 'DELIVERED', productCostSnapshot: new Prisma.Decimal('400.00') },
  });
  const order = await prisma.order.update({ where: { id }, data: { status: 'DELIVERED' }, select: { code: true } });
  const collectable = await prisma.orderCollectable.findUniqueOrThrow({ where: { orderId: id }, select: { amount: true } });
  return { id, code: order.code, collectable: collectable.amount.toFixed(2) };
}

async function assignConsignment(orderId: string): Promise<string> {
  const consignmentId = `CID-${unique('RECON')}`;
  await prisma.courierConsignment.create({
    data: {
      orderId,
      provider: 'demo',
      consignmentId,
      trackingCode: `TRACK-${unique('RECON')}`,
      recipientName: 'Recon buyer',
      recipientPhone: '01712345678',
      recipientAddress: '12 Test Road',
      codAmount: '0.00',
    },
  });
  return consignmentId;
}

async function ensureDemoCourierAccount(): Promise<void> {
  const apiKey = encryptCourierSecret('demo-key')!;
  const secretKey = encryptCourierSecret('demo-secret')!;
  await prisma.courierAccount.upsert({
    where: { provider: 'demo' },
    create: { provider: 'demo', apiKey, secretKey, isActive: true, isDefault: true },
    update: { apiKey, secretKey, isActive: true, isDefault: true },
  });
}

type RowOverrides = Partial<CourierPaymentSnapshot['consignments'][number]>;

async function syncPayment(input: {
  consignmentId: string;
  paymentId?: string;
  collected: string | null;
  deliveryCharge: string | null;
  status?: string;
  codAmount?: string | null;
  overrides?: RowOverrides;
}): Promise<{ paymentId: string; snapshot: CourierPaymentSnapshot; associationId: string }> {
  const paymentId = input.paymentId ?? `DEMO-${unique('RECON')}`;
  const base = demoPaymentSnapshot(paymentId);
  const snapshot: CourierPaymentSnapshot = {
    ...base,
    totalOrderCount: 1,
    deliveryCharge: input.deliveryCharge,
    codCharge: null,
    consignments: [{
      ...base.consignments[0]!,
      consignmentId: input.consignmentId,
      codAmount: input.codAmount === undefined ? input.collected : input.codAmount,
      collectedAmount: input.collected,
      deliveryCharge: input.deliveryCharge,
      codCharge: null,
      otherCharge: null,
      returnCharge: null,
      status: input.status ?? 'delivered',
      ...input.overrides,
    }],
  };
  registered.set(snapshot.paymentId, snapshot);
  wireDemoProvider();
  await ensureDemoCourierAccount();
  const result = await syncCourierPayments(admin, 'demo');
  if (!result.applied) throw new Error(`demo sync failed: ${JSON.stringify(result.failed)}`);
  const payment = await prisma.courierPayment.findUniqueOrThrow({
    where: { provider_paymentId: { provider: 'demo', paymentId } },
  });
  const association = await prisma.orderPaymentAssociation.findFirstOrThrow({
    where: { courierPaymentId: payment.id, isActive: true },
    select: { id: true, orderId: true },
  });
  return { paymentId: payment.id, snapshot, associationId: association.id };
}

async function courierRecords(orderId: string, consignmentId: string) {
  return prisma.orderCharge.findMany({
    where: { orderId, sourceKey: { contains: consignmentId } },
    orderBy: { chargeType: 'asc' },
    select: { id: true, amount: true, chargeType: true, source: true, metadata: true },
  });
}

describe('courier payment reconciliation money', () => {
  beforeAll(async () => {
    prisma = createTestClient();
    nodeEnv.NODE_ENV = 'development';
    admin = await createUserContext(prisma, { isAdministrator: true });
    const store = await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' });
    storeId = store.id;
    stockItemId = await makeProduct();
  });

  beforeEach(async () => {
    registered = new Map();
    await resetDatabase(prisma);
    storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
    stockItemId = await makeProduct();
    nodeEnv.NODE_ENV = 'development';
  });

  afterEach(() => {
    demoProvider.listPayments = originalDemoListPayments;
    demoProvider.fetchPayment = originalDemoFetchPayment;
  });

  afterAll(async () => {
    nodeEnv.NODE_ENV = originalNodeEnv;
    await prisma.$disconnect();
  });

  it('stores zero collected for a cancelled consignment and leaves unknown charges empty', async () => {
    const order = await deliveredOrder();
    const consignmentId = await assignConsignment(order.id);
    const { paymentId, associationId } = await syncPayment({
      consignmentId,
      collected: '900.00',
      codAmount: '900.00',
      deliveryCharge: null,
      status: 'CANCELLED',
    });

    const collection = await prisma.orderCollection.findFirstOrThrow({
      where: { orderId: order.id, source: 'COURIER' },
    });
    expect(collection.amount.toFixed(2)).toBe('0.00');
    const detail = await getCourierPayment(paymentId);
    const association = detail.associations.find((row) => row.id === associationId)!;
    expect(association.reconciliationDisplay).toMatchObject({ cancelled: true, deliveryProvisional: false });
    expect(association.reconciliationDisplay.collected!.toFixed(2)).toBe('0.00');
    expect(association.reconciliationDisplay.deliveryCharge).toBeNull();
    expect(association.reconciliationDisplay.codCharge).toBeNull();
    expect(association.reconciliationDisplay.netReceived).toBeNull();
    // The raw provider status stays available as evidence.
    expect((collection.metadata as Prisma.JsonObject).providerStatus).toBe('cancelled');
  });

  it('derives the COD charge half-up from collected and delivery and never uses provider COD fields', async () => {
    const order = await deliveredOrder();
    const consignmentId = await assignConsignment(order.id);
    const { paymentId, associationId } = await syncPayment({
      consignmentId,
      collected: '1000.00',
      deliveryCharge: '570.00',
      overrides: { codCharge: '999.00' },
    });

    const detail = await getCourierPayment(paymentId);
    const display = detail.associations.find((row) => row.id === associationId)!.reconciliationDisplay;
    // (1000 − 570) × 1% = 4.30 → 4
    expect(display.codCharge!.toFixed(2)).toBe('4.00');
    expect(display.netReceived!.toFixed(2)).toBe('426.00');
    const charges = await courierRecords(order.id, consignmentId);
    expect(charges.map((charge) => `${charge.chargeType}:${charge.source}:${charge.amount.toFixed(2)}`).sort()).toEqual([
      'COURIER_COD:SYSTEM:4.00',
      'COURIER_DELIVERY:COURIER:570.00',
    ]);
  });

  it('uses only the consignment cod_amount, never the collectable amount or an advance', async () => {
    const order = await deliveredOrder('200.00');
    const consignmentId = await assignConsignment(order.id);
    const { paymentId, associationId } = await syncPayment({
      consignmentId,
      collected: '400.00',
      deliveryCharge: '50.00',
    });

    // The order is owed 1060 and already holds a 200 advance; the courier only
    // reported 400 collected for the consignment.
    expect(order.collectable).toBe('1060.00');
    const courierCollections = await prisma.orderCollection.findMany({ where: { orderId: order.id, source: 'COURIER' } });
    expect(courierCollections).toHaveLength(1);
    expect(courierCollections[0]!.amount.toFixed(2)).toBe('400.00');
    const detail = await getCourierPayment(paymentId);
    const display = detail.associations.find((row) => row.id === associationId)!.reconciliationDisplay;
    expect(display.collected!.toFixed(2)).toBe('400.00');
    expect(display.collected!.toFixed(2)).not.toBe('1060.00');
    expect(display.collected!.toFixed(2)).not.toBe('200.00');
    // COD: (400 − 50) × 1% = 3.50 → 4; net: 400 − 50 − 4 = 346.
    expect(display.codCharge!.toFixed(2)).toBe('4.00');
    expect(display.netReceived!.toFixed(2)).toBe('346.00');
    const manual = await prisma.orderCollection.findMany({ where: { orderId: order.id, source: 'MANUAL' } });
    expect(manual.reduce((total, row) => total + Number(row.amount), 0)).toBe(200);
  });

  it('adds a provisional manual delivery charge and makes the payment batch stale', async () => {
    const order = await deliveredOrder();
    const consignmentId = await assignConsignment(order.id);
    const { paymentId, associationId } = await syncPayment({
      consignmentId,
      collected: '1000.00',
      deliveryCharge: null,
    });

    const before = await getCourierPayment(paymentId);
    const beforeDisplay = before.associations.find((row) => row.id === associationId)!.reconciliationDisplay;
    expect(beforeDisplay.deliveryCharge).toBeNull();
    expect(beforeDisplay.codCharge).toBeNull();
    expect(beforeDisplay.netReceived).toBeNull();

    const batch = await createPaymentBatch(admin, {
      storeId,
      title: null,
      orderIds: [order.id],
      idempotencyKey: unique('recon-batch'),
    });
    expect((await getPaymentBatch(admin, batch.id)).staleOrderCount).toBe(0);

    // (1000 − 550) × 1% = 4.50 → 5
    await addCourierDeliveryCharge(admin, {
      paymentId,
      associationId,
      amount: '550.00',
      note: 'Phase 1 statement omitted the charge',
      confirmed: true,
    });

    const after = await getCourierPayment(paymentId);
    const display = after.associations.find((row) => row.id === associationId)!.reconciliationDisplay;
    expect(display.deliveryCharge!.toFixed(2)).toBe('550.00');
    expect(display.deliveryProvisional).toBe(true);
    expect(display.deliverySource).toBe('MANUAL');
    expect(display.codCharge!.toFixed(2)).toBe('5.00');
    expect(display.netReceived!.toFixed(2)).toBe('445.00');

    const charges = await courierRecords(order.id, consignmentId);
    expect(charges.filter((charge) => charge.chargeType === 'COURIER_DELIVERY')).toHaveLength(1);
    const delivery = charges.find((charge) => charge.chargeType === 'COURIER_DELIVERY')!;
    expect(delivery.source).toBe('MANUAL');
    expect((delivery.metadata as Prisma.JsonObject).provisional).toBe(true);
    expect(charges.filter((charge) => charge.chargeType === 'COURIER_COD')).toHaveLength(1);

    const stale = await getPaymentBatch(admin, batch.id);
    expect(stale.staleOrderCount).toBe(1);
    const activity = await prisma.activityLog.findFirst({
      where: { action: 'COURIER_DELIVERY_CHARGE_ADDED', entityId: delivery.id },
    });
    expect(activity).not.toBeNull();
  });

  it('overrides the provisional delivery charge with the courier value without duplicating records', async () => {
    const order = await deliveredOrder();
    const consignmentId = await assignConsignment(order.id);
    const { paymentId, associationId } = await syncPayment({
      consignmentId,
      collected: '1000.00',
      deliveryCharge: null,
    });
    await addCourierDeliveryCharge(admin, {
      paymentId,
      associationId,
      amount: '550.00',
      note: 'provisional',
      confirmed: true,
    });
    const provisional = (await courierRecords(order.id, consignmentId))
      .find((charge) => charge.chargeType === 'COURIER_DELIVERY')!;

    // The courier later reports its own delivery charge for the consignment.
    const authoritativeSnapshot = registered.get((await prisma.courierPayment.findUniqueOrThrow({ where: { id: paymentId } })).paymentId)!;
    registered.set(authoritativeSnapshot.paymentId, {
      ...authoritativeSnapshot,
      consignments: authoritativeSnapshot.consignments.map((row) => row.consignmentId === consignmentId
        ? { ...row, deliveryCharge: '570.00' }
        : row),
    });
    wireDemoProvider();
    await resyncCourierPayment(admin, paymentId);
    const afterOverride = await courierRecords(order.id, consignmentId);
    expect(afterOverride.filter((charge) => charge.chargeType === 'COURIER_DELIVERY')).toHaveLength(1);
    const authoritative = afterOverride.find((charge) => charge.chargeType === 'COURIER_DELIVERY')!;
    expect(authoritative.id).toBe(provisional.id);
    expect(authoritative.source).toBe('COURIER');
    expect(authoritative.amount.toFixed(2)).toBe('570.00');
    expect((authoritative.metadata as Prisma.JsonObject).provisional).toBeUndefined();
    expect((authoritative.metadata as Prisma.JsonObject).overriddenProvisional).toMatchObject({ previously: '550.00' });

    const override = await prisma.activityLog.findFirst({
      where: { action: 'COURIER_DELIVERY_CHARGE_OVERRIDDEN', entityId: provisional.id },
    });
    expect(override).not.toBeNull();

    const detail = await getCourierPayment(paymentId);
    const display = detail.associations.find((row) => row.id === associationId)!.reconciliationDisplay;
    expect(display.deliveryProvisional).toBe(false);
    expect(display.deliverySource).toBe('COURIER_API');
    expect(display.codCharge!.toFixed(2)).toBe('4.00');
    expect(display.netReceived!.toFixed(2)).toBe('426.00');

    // A further identical sync upserts in place: no duplicate charge rows.
    await resyncCourierPayment(admin, paymentId);
    const finalRows = await courierRecords(order.id, consignmentId);
    expect(finalRows.filter((charge) => charge.chargeType === 'COURIER_DELIVERY')).toHaveLength(1);
    expect(finalRows.filter((charge) => charge.chargeType === 'COURIER_COD')).toHaveLength(1);
  });

  it('keeps a provisional manual charge when the provider keeps omitting the delivery charge', async () => {
    const order = await deliveredOrder();
    const consignmentId = await assignConsignment(order.id);
    const { paymentId, associationId } = await syncPayment({
      consignmentId,
      collected: '1000.00',
      deliveryCharge: null,
    });
    await addCourierDeliveryCharge(admin, { paymentId, associationId, amount: '550.00', note: null, confirmed: true });
    await resyncCourierPayment(admin, paymentId);

    const detail = await getCourierPayment(paymentId);
    const display = detail.associations.find((row) => row.id === associationId)!.reconciliationDisplay;
    expect(display.deliveryCharge!.toFixed(2)).toBe('550.00');
    expect(display.deliveryProvisional).toBe(true);
    expect(display.codCharge!.toFixed(2)).toBe('5.00');
  });

  it('removes a match without deleting money, other providers records or batch membership', async () => {
    const order = await deliveredOrder('200.00');
    const consignmentId = await assignConsignment(order.id);
    const { paymentId, associationId } = await syncPayment({
      consignmentId,
      collected: '500.00',
      deliveryCharge: '50.00',
    });
    // An unrelated online collection and a second order/payment that must survive.
    await prisma.orderCollection.create({
      data: {
        orderId: order.id,
        amount: new Prisma.Decimal('25.00'),
        source: 'ONLINE',
        paymentMethod: 'BKASH',
        sourceKey: null,
        collectedAt: new Date(),
      },
    });
    const otherOrder = await deliveredOrder();
    const otherConsignment = await assignConsignment(otherOrder.id);
    const other = await syncPayment({ consignmentId: otherConsignment, collected: '300.00', deliveryCharge: '20.00' });
    const batch = await createPaymentBatch(admin, {
      storeId,
      title: null,
      orderIds: [order.id, otherOrder.id],
      idempotencyKey: unique('recon-batch'),
    });

    await removePaymentOrderMatch(admin, {
      paymentId,
      associationId,
      reason: 'Wrong consignment matched by staff',
      confirmed: true,
    });

    const match = await prisma.orderPaymentAssociation.findUniqueOrThrow({ where: { id: associationId } });
    expect(match).toMatchObject({
      isActive: false,
      activeOrderId: null,
      isIncluded: false,
      suppressAutomaticMatch: true,
      replacedReason: 'Wrong consignment matched by staff',
      actorId: admin.id,
    });
    expect(match.replacedAt).not.toBeNull();

    // Only this provider payment's courier money was withdrawn.
    const remainingCourier = await prisma.orderCollection.findMany({ where: { orderId: order.id, source: 'COURIER' } });
    expect(remainingCourier).toHaveLength(0);
    expect((await courierRecords(order.id, consignmentId)).filter((charge) => charge.source !== 'MANUAL')).toHaveLength(0);
    const manual = await prisma.orderCollection.findMany({ where: { orderId: order.id, source: 'MANUAL' } });
    expect(manual.reduce((total, row) => total + Number(row.amount), 0)).toBe(200);
    const online = await prisma.orderCollection.findMany({ where: { orderId: order.id, source: 'ONLINE' } });
    expect(online).toHaveLength(1);
    // The order and its batch membership are untouched.
    expect(await prisma.order.findUnique({ where: { id: order.id } })).not.toBeNull();
    expect(await prisma.paymentBatchOrder.findUnique({ where: { orderId: order.id } })).not.toBeNull();
    const batchAfter = await getPaymentBatch(admin, batch.id);
    expect(batchAfter.orderCount).toBe(2);

    // Another payment's order records and totals did not move.
    const otherDetail = await getCourierPayment(other.paymentId);
    expect(otherDetail.matchedOrderCount).toBe(1);
    expect(otherDetail.associations.find((row) => row.id === other.associationId)!.reconciliationDisplay.collected!.toFixed(2))
      .toBe('300.00');

    const detail = await getCourierPayment(paymentId);
    expect(detail.matchedOrderCount).toBe(0);
    expect(detail.removedOrderCount).toBe(1);
    expect(detail.associations.find((row) => row.id === associationId)!.isActive).toBe(false);

    const stored = await prisma.courierPayment.findUniqueOrThrow({ where: { id: paymentId } });
    expect(stored.matchedOrderCount).toBe(0);
    expect(stored.removedOrderCount).toBe(1);

    // A later provider resync does not silently re-add the removed match.
    await resyncCourierPayment(admin, paymentId);
    const afterResync = await prisma.orderPaymentAssociation.findUniqueOrThrow({ where: { id: associationId } });
    expect(afterResync.isActive).toBe(false);
    const afterDetail = await getCourierPayment(paymentId);
    expect(afterDetail.matchedOrderCount).toBe(0);
  });

  it('withdraws the provisional manual delivery charge when the match is removed', async () => {
    const order = await deliveredOrder('100.00');
    const consignmentId = await assignConsignment(order.id);
    const { paymentId, associationId } = await syncPayment({
      consignmentId,
      collected: '1000.00',
      deliveryCharge: null,
    });
    await addCourierDeliveryCharge(admin, {
      paymentId,
      associationId,
      amount: '550.00',
      note: 'entered before the courier reported anything',
      confirmed: true,
    });
    expect(await prisma.orderCharge.count({ where: { orderId: order.id } })).toBe(2);

    await removePaymentOrderMatch(admin, {
      paymentId,
      associationId,
      reason: 'Provisional charge was attached to the wrong consignment',
      confirmed: true,
    });

    // Neither the manual delivery charge nor the derived COD charge survives an
    // inactive association; the order's own manual advance does.
    expect(await prisma.orderCharge.count({ where: { orderId: order.id } })).toBe(0);
    expect(await prisma.orderCollection.count({ where: { orderId: order.id, source: 'COURIER' } })).toBe(0);
    expect(await prisma.orderCollection.count({ where: { orderId: order.id, source: 'MANUAL' } })).toBe(1);
    const detail = await getCourierPayment(paymentId);
    const row = detail.associations.find((association) => association.id === associationId)!;
    expect(row.isActive).toBe(false);
    expect(row.reconciliationDisplay.collected).toBeNull();
    expect(row.reconciliationDisplay.deliveryCharge).toBeNull();
  });
});
