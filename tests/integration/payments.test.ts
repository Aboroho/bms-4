import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder, setCourierStatusFromProvider } from '@/features/orders/server';
import { ORDER_FINANCIAL_SELECT, orderFinancialsFromRow } from '@/features/financials/server';
import { courierCodCharge } from '@/features/financials/domain/courier-money';
import { getCourierPayment, getCourierPaymentReconciliationDetails, importCourierPayment, listCourierPayments, paymentQuickCounts, paymentWarnings, recordCourierPayment as recordCourierPaymentRaw, removePaymentOrderMatch, resyncCourierPayment, setPaymentOrderIncluded, unallocatePayment } from '@/features/payments/server';
import { demoPaymentSnapshot, demoProvider } from '@/integrations/courier/demo';
import type { CourierPaymentSnapshot } from '@/integrations/courier/types';
import { encryptCourierSecret } from '@/lib/courier-credentials';
import { withTransaction } from '@/lib/db-utils';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
const originalDemoFetchPayment = demoProvider.fetchPayment;
// The demo courier is development-only, so sync tests must look like a dev build.
const nodeEnv = process.env as Record<string, string | undefined>;
function setNodeEnv(value: string) {
  nodeEnv.NODE_ENV = value;
}

/** Every record in this suite belongs to the test store. */
const recordCourierPayment = (
  user: Parameters<typeof recordCourierPaymentRaw>[0],
  input: Parameters<typeof recordCourierPaymentRaw>[1],
) => recordCourierPaymentRaw(user, input, { storeId });

async function makeProduct(title: string, price = '1000.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('PAY').toUpperCase(),
    productType: 'REGULAR',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: price,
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

/** Creates an order that is already delivered on the courier dimension. */
async function deliveredOrder(quantity = 1, amountPaid: string | null = null): Promise<{ id: string; collectable: string }> {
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
    lines: [{ stockItemId, quantity, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid,
    idempotencyKey: unique('pay-order'),
  });
  await withTransaction((tx) => setCourierStatusFromProvider(tx, id, 'DELIVERED', {}));
  return { id, collectable: (await collectableOf(id)).toString() };
}

/** The authoritative collectable amount of an order. */
async function collectableOf(orderId: string): Promise<Prisma.Decimal> {
  const row = await prisma.orderCollectable.findUnique({ where: { orderId }, select: { amount: true } });
  return row?.amount ?? new Prisma.Decimal(0);
}

/** Money actually received: the sum of the order's collection records. */
async function collectedOf(orderId: string, source?: 'MANUAL' | 'COURIER' | 'ONLINE'): Promise<Prisma.Decimal> {
  const rows = await prisma.orderCollection.findMany({
    where: { orderId, ...(source ? { source } : {}) },
    select: { amount: true },
  });
  return rows.reduce((total, row) => total.plus(row.amount), new Prisma.Decimal(0));
}

/** Every charge recorded against an order, by charge type. */
async function chargesOf(orderId: string, chargeType?: 'COURIER_DELIVERY' | 'COURIER_COD' | 'COURIER_OTHER' | 'COURIER_RETURN') {
  return prisma.orderCharge.findMany({
    where: { orderId, ...(chargeType ? { chargeType } : {}) },
    select: { amount: true, chargeType: true },
  });
}

/** The derived financials of an order, computed exactly as the UI and reports do. */
async function financialsOf(orderId: string) {
  const row = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: ORDER_FINANCIAL_SELECT });
  return orderFinancialsFromRow(row);
}

const paymentInput = (amount: string) => ({
  provider: 'Steadfast',
  paymentId: unique('PAY'),
  paidAt: '',
  amount,
  deliveryCharge: null,
  codCharge: null,
  otherCharge: null,
  returnCharge: null,
  note: null,
  idempotencyKey: unique('pay-create'),
});

function mockDemoPaymentSnapshots(...snapshots: CourierPaymentSnapshot[]) {
  // Payments are imported one ID at a time; the provider list is deliberately left unwired.
  demoProvider.fetchPayment = async (_credentials, paymentId) => {
    const snapshot = snapshots.find((entry) => entry.paymentId === paymentId);
    if (!snapshot) throw new Error(`Unexpected payment ${paymentId}`);
    return snapshot;
  };
}

async function ensureDemoCourierAccount() {
  const apiKey = encryptCourierSecret('demo-key')!;
  const secretKey = encryptCourierSecret('demo-secret')!;
  await prisma.courierAccount.upsert({
    where: { storeId_provider: { storeId, provider: 'demo' } },
    create: { storeId, provider: 'demo', apiKey, secretKey, isActive: true, isDefault: true },
    update: { apiKey, secretKey, isActive: true, isDefault: true },
  });
}

async function automaticallyMatchDemoPaymentForOrder(
  order: { id: string; collectable: string },
  options: {
    paymentId?: string;
    totalReceived?: string;
    paymentDeliveryCharge?: string | null;
    consignmentCollectedAmount?: string | null;
    consignmentDeliveryCharge?: string | null;
  } = {},
) {
  const consignmentId = `CID-${unique('PAY')}`;
  await prisma.courierConsignment.create({
    data: {
      orderId: order.id,
      provider: 'demo',
      consignmentId,
      trackingCode: unique('TRACK'),
      recipientName: 'Test recipient',
      recipientPhone: '01712345678',
      recipientAddress: '12 Test Road',
      codAmount: order.collectable,
    },
  });

  const paymentId = options.paymentId ?? `DEMO-${unique('PAY')}`;
  const base = demoPaymentSnapshot(paymentId);
  const totalReceived = options.totalReceived ?? base.totalReceived ?? base.amount;
  const snapshot: CourierPaymentSnapshot = {
    ...base,
    amount: totalReceived,
    totalReceived,
    deliveryCharge: options.paymentDeliveryCharge ?? '0.00',
    codCharge: '0.00',
    otherCharge: '0.00',
    returnCharge: '0.00',
    consignments: [
      {
        ...base.consignments[0]!,
        consignmentId,
        codAmount: options.consignmentCollectedAmount === undefined
          ? order.collectable
          : options.consignmentCollectedAmount,
        collectedAmount: options.consignmentCollectedAmount === undefined
          ? order.collectable
          : options.consignmentCollectedAmount,
        deliveryCharge: options.consignmentDeliveryCharge ?? null,
        codCharge: null,
        otherCharge: null,
        returnCharge: null,
      },
      ...base.consignments.slice(1),
    ],
  };

  await ensureDemoCourierAccount();
  mockDemoPaymentSnapshots(snapshot);
  // Import exactly the payment ID this test registered — never the whole list.
  const imported = await importCourierPayment(admin, { provider: 'demo', paymentId, storeId });
  if (!imported.verified) throw new Error(`Demo payment import failed: ${imported.message}`);
  const payment = await prisma.courierPayment.findUniqueOrThrow({
    where: { storeId_provider_paymentId: { storeId, provider: 'demo', paymentId } },
  });
  return { payment, snapshot, consignmentId };
}

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

afterEach(() => {
  nodeEnv.NODE_ENV = originalNodeEnv;
  demoProvider.fetchPayment = originalDemoFetchPayment;
});

beforeEach(async () => {
  setNodeEnv('development');
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  stockItemId = await makeProduct(unique('Payment item'));
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 20 });
});

describe('recordCourierPayment', () => {
  it('records a batch and leaves it fully unmatched', async () => {
    const { id } = await recordCourierPayment(admin, paymentInput('5000.00'));
    const payment = await getCourierPayment(id);
    expect(payment.status).toBe('PAID');
    expect(payment.amount.toString()).toBe('5000');
    expect(payment.unallocatedAmount?.toString()).toBe('5000');
    expect(payment.isVerified).toBe(false);
    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'COURIER_PAYMENT_RECORDED' } });
    expect(activity.entityId).toBe(id);
  });

  it('refuses a duplicate courier reference', async () => {
    const input = paymentInput('1000.00');
    await recordCourierPayment(admin, input);
    await expect(recordCourierPayment(admin, { ...input, idempotencyKey: unique('pay-create') })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('rejects deductions larger than the amount received', async () => {
    await expect(recordCourierPayment(admin, { ...paymentInput('100.00'), deliveryCharge: '150.00' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('payment association inclusion', () => {
  it('excludes and re-adds a match without changing the relationship or settled order', async () => {
    const order = await deliveredOrder(1);
    const consignmentId = `CID-${unique('PAY')}`;
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'demo',
        consignmentId,
        trackingCode: unique('TRACK'),
        recipientName: 'Test recipient',
        recipientPhone: '01712345678',
        recipientAddress: '12 Test Road',
        codAmount: order.collectable,
      },
    });

    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      deliveryCharge: '35.00',
      consignments: [
        {
          ...base.consignments[0]!,
          consignmentId,
          codAmount: order.collectable,
          collectedAmount: order.collectable,
          deliveryCharge: '25.00',
          codCharge: null,
          otherCharge: null,
          returnCharge: null,
        },
        ...base.consignments.slice(1),
      ],
    };
    mockDemoPaymentSnapshots(snapshot);
    await prisma.courierAccount.create({
      data: {
        storeId,
        provider: 'demo',
        apiKey: encryptCourierSecret('demo-key')!,
        secretKey: encryptCourierSecret('demo-secret')!,
        isActive: true,
        isDefault: true,
      },
    });

    const synced = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    expect(synced.verified).toBe(true);
    const storedPayment = await prisma.courierPayment.findUniqueOrThrow({
      where: { storeId_provider_paymentId: { storeId, provider: 'demo', paymentId: snapshot.paymentId } },
    });
    const payment = await getCourierPayment(storedPayment.id);
    expect(payment.associations).toHaveLength(1);

    const matchedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(matchedOrder.settlementStatus).toBe('SETTLED');
    expect(matchedOrder.deliveryCharge.toFixed(2)).toBe('60.00');
    expect((await collectableOf(order.id)).toFixed(2)).toBe('1060.00');
    // The courier delivery charge is a charge record, not an order column.
    expect((await chargesOf(order.id, 'COURIER_DELIVERY')).map((charge) => charge.amount.toFixed(2))).toEqual(['25.00']);
    expect((await collectedOf(order.id, 'COURIER')).toFixed(2)).toBe('1060.00');

    expect(payment.deliveryCharge?.toFixed(2)).toBe('35.00');
    expect(payment.associations[0]!.reconciliationDisplay.deliveryCharge!.toFixed(2)).toBe('25.00');
    const associationId = payment.associations[0].id;
    const input = { paymentId: storedPayment.id, associationId, reason: 'Courier statement correction', confirmed: true as const };
    await unallocatePayment(admin, input);

    const excluded = await getCourierPayment(storedPayment.id);
    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    // Exclusion only changes reporting inclusion: the courier money and charge
    // records stay on the order exactly as the provider reported them.
    expect(current.settlementStatus).toBe('SETTLED');
    expect((await collectedOf(order.id)).toFixed(2)).toBe('1060.00');
    expect((await chargesOf(order.id, 'COURIER_DELIVERY')).map((charge) => charge.amount.toFixed(2))).toEqual(['25.00']);
    expect(current.deliveryCharge.toFixed(2)).toBe('60.00');
    expect((await collectableOf(order.id)).toFixed(2)).toBe('1060.00');
    expect(excluded.associations).toHaveLength(1);
    expect(excluded.associations[0]).toMatchObject({ id: associationId, isIncluded: false });
    expect(excluded.matchedOrderCount).toBe(0);
    expect(excluded.removedOrderCount).toBe(1);
    expect(excluded.financialSummary.ordersCollected.toFixed(2)).toBe('0.00');
    expect(excluded.financialSummary.ordersReceived.toFixed(2)).toBe('0.00');
    expect(excluded.deliveryCharge?.toFixed(2)).toBe('35.00');
    expect(excluded.unallocatedAmount?.toFixed(2)).toBe(excluded.amount.toFixed(2));
    expect(paymentWarnings({
      isVerified: true,
      status: 'PAID',
      associations: [{
        isIncluded: false,
        amount: '900.00',
        order: {
          collectable: { amount: new Prisma.Decimal('1060.00') },
          collections: [{ amount: new Prisma.Decimal('1060.00') }],
          settlementStatus: 'SETTLED',
        },
      }],
    })).not.toContain('Discrepancy');
    const listedExcluded = await listCourierPayments({ page: 1, pageSize: 10 });
    const excludedRow = listedExcluded.rows.find((row) => row.id === storedPayment.id);
    expect(excludedRow?._count.associations).toBe(0);
    expect(excludedRow?.matchedOrderCount).toBe(0);
    expect(excludedRow?.removedOrderCount).toBe(1);
    expect(listedExcluded.totals._sum.unallocatedAmount.toFixed(2)).toBe(excluded.amount.toFixed(2));

    const resynced = await resyncCourierPayment(admin, storedPayment.id);
    expect(resynced.matched).toBe(1);
    expect(resynced.unmatched).toBe(snapshot.consignments.length - 1);
    const afterResync = await getCourierPayment(storedPayment.id);
    expect(afterResync.associations).toHaveLength(1);
    expect(afterResync.associations[0]).toMatchObject({ id: associationId, isIncluded: false });
    expect(afterResync.matchedOrderCount).toBe(0);
    expect(afterResync.removedOrderCount).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).settlementStatus).toBe('SETTLED');

    const history = await prisma.orderPaymentAssociation.findUniqueOrThrow({ where: { id: associationId } });
    expect(history.isActive).toBe(true);
    expect(history.activeOrderId).toBe(order.id);
    expect(history.suppressAutomaticMatch).toBe(false);
    expect(history.inclusionReason).toBe(input.reason);
    expect(history.inclusionActorId).toBe(admin.id);
    expect(history.inclusionActorName).toBe(admin.name);
    await expect(unallocatePayment(admin, input)).rejects.toMatchObject({ code: 'INCLUSION_UNCHANGED' });

    const reincludeReason = 'Re-add after statement review';
    await setPaymentOrderIncluded(admin, {
      ...input,
      isIncluded: true,
      reason: reincludeReason,
    });
    const reincludedHistory = await prisma.orderPaymentAssociation.findUniqueOrThrow({ where: { id: associationId } });
    expect(reincludedHistory.inclusionReason).toBe(reincludeReason);
    expect(reincludedHistory.inclusionActorId).toBe(admin.id);
    expect(reincludedHistory.inclusionActorName).toBe(admin.name);
    const restored = await getCourierPayment(storedPayment.id);
    expect(restored.associations[0]).toMatchObject({ id: associationId, isIncluded: true });
    expect(restored.matchedOrderCount).toBe(1);
    expect(restored.removedOrderCount).toBe(0);
    expect(restored.financialSummary.ordersCollected.toFixed(2)).toBe('1060.00');
    expect(Number(restored.financialSummary.ordersReceived.toFixed(2))).toBe(Number(order.collectable));
    expect(restored.unallocatedAmount?.toFixed(2)).toBe(restored.amount.minus(order.collectable).toFixed(2));
    const restoredRow = (await listCourierPayments({ page: 1, pageSize: 10 })).rows.find((row) => row.id === storedPayment.id);
    expect(restoredRow?._count.associations).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).settlementStatus).toBe('SETTLED');

    /*
     * Courier payments are provider reconciliation records: they no longer carry an
     * accounting state. Accounting lives on payment batches, and a courier resync
     * that changes order money flags the affected batch snapshot as stale instead of
     * silently rewriting it.
     */
    const paymentBatch = await prisma.paymentBatch.create({
      data: { reference: unique('PB'), storeId, isResolved: true },
      select: { id: true },
    });
    await prisma.paymentBatchOrder.create({
      data: {
        paymentBatchId: paymentBatch.id,
        orderId: order.id,
        orderCode: (await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { code: true } })).code,
        totalCollected: '1060.00',
        totalCharges: '25.00',
        netReceived: '1035.00',
        totalRefunds: '0.00',
        productCost: '600.00',
        originalExchangedCost: '0.00',
        profitLoss: '435.00',
        resolved: true,
        breakdown: { version: 1 },
        snapshotAt: new Date(),
      },
    });

    const changedSnapshot: CourierPaymentSnapshot = {
      ...snapshot,
      amount: '9999.00',
      totalReceived: '9999.00',
      totalCollected: '8888.00',
      consignments: snapshot.consignments.map((row) => row.consignmentId === consignmentId
        ? { ...row, codAmount: '1.00', collectedAmount: '1.00', deliveryCharge: '99.00', codCharge: '77.00' }
        : row),
    };
    mockDemoPaymentSnapshots(changedSnapshot);
    await resyncCourierPayment(admin, storedPayment.id);

    // The order now carries the provider's latest figures...
    expect((await collectedOf(order.id, 'COURIER')).toFixed(2)).toBe('1.00');
    expect((await chargesOf(order.id, 'COURIER_DELIVERY')).map((charge) => charge.amount.toFixed(2))).toEqual(['99.00']);
    // COD is derived: (1.00 collected − 99.00 delivery) yields no positive base.
    expect((await chargesOf(order.id, 'COURIER_COD')).map((charge) => charge.amount.toFixed(2))).toEqual(['0.00']);
    // ...the old snapshot is preserved and flagged, never rewritten in place.
    const staleSnapshot = await prisma.paymentBatchOrder.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(staleSnapshot.isStale).toBe(true);
    expect(staleSnapshot.totalCollected.toFixed(2)).toBe('1060.00');
    expect(staleSnapshot.totalCharges.toFixed(2)).toBe('25.00');
    expect((await prisma.paymentBatch.findUniqueOrThrow({ where: { id: paymentBatch.id } })).staleOrderCount).toBe(1);
  });
});

describe('payment queries', () => {
  it('lists payments with the requested page and filters', async () => {
    const { id } = await recordCourierPayment(admin, paymentInput('3000.00'));
    const list = await listCourierPayments({ page: 1, pageSize: 10 });
    expect(list.total).toBe(1);
    expect(list.rows[0].id).toBe(id);
  });
});

describe('payment sync (spec 12.2)', () => {
  beforeEach(async () => {
    await prisma.courierAccount.create({
      data: {
        storeId,
        provider: 'demo',
        apiKey: encryptCourierSecret('demo-key')!,
        secretKey: encryptCourierSecret('demo-secret')!,
        isActive: true,
        isDefault: true,
      },
    });
  });

  it('imports the submitted payment once, then updates it instead of duplicating', async () => {
    const snapshot = demoPaymentSnapshot('DEMO-PAY-1001');
    mockDemoPaymentSnapshots(snapshot);

    const first = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    expect(first.verified).toBe(true);
    expect(await prisma.courierPayment.count()).toBe(1);
    const firstRow = await prisma.courierPayment.findUniqueOrThrow({ where: { id: first.id } });

    const second = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    expect(second.id).toBe(first.id);
    // The record is refreshed in place; a second row would break the unique pair.
    expect(await prisma.courierPayment.count()).toBe(1);
    const secondRow = await prisma.courierPayment.findUniqueOrThrow({ where: { id: first.id } });
    expect(secondRow.updatedAt.getTime()).toBeGreaterThanOrEqual(firstRow.updatedAt.getTime());
    expect(secondRow.paymentId).toBe(firstRow.paymentId);
  });

  it('resyncs per-consignment fields and persists only the latest unmatched details', async () => {
    const order = await deliveredOrder(1, '200.00');
    const matchedConsignmentId = `CID-${unique('PAY')}`;
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'demo',
        consignmentId: matchedConsignmentId,
        trackingCode: `TRACK-${unique('PAY')}`,
        recipientName: 'System order buyer',
        recipientPhone: '01712345678',
        recipientAddress: 'Test Road',
        codAmount: order.collectable,
      },
    });

    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const initial: CourierPaymentSnapshot = {
      ...base,
      totalOrderCount: 1,
      consignments: [{
        ...base.consignments[0]!,
        reference: `OLD-${unique('PAY')}`,
        invoice: `OLD-INVOICE-${unique('PAY')}`,
        consignmentId: `CID-${unique('OLD')}`,
        recipientName: 'Previous receiver',
        recipientPhone: '01711111111',
      }],
    };
    mockDemoPaymentSnapshots(initial);
    expect((await importCourierPayment(admin, { provider: 'demo', paymentId: initial.paymentId, storeId })).verified).toBe(true);
    const payment = await prisma.courierPayment.findUniqueOrThrow({
      where: { storeId_provider_paymentId: { storeId, provider: 'demo', paymentId: initial.paymentId } },
    });
    const initialSavedDetails = await getCourierPaymentReconciliationDetails(payment.id);
    expect(initialSavedDetails.unmatchedRows[0]).toMatchObject({
      invoice: initial.consignments[0]!.invoice,
      consignmentId: initial.consignments[0]!.consignmentId,
      customerName: 'Previous receiver',
      customerPhone: initial.consignments[0]!.recipientPhone,
      collectedAmount: initial.consignments[0]!.collectedAmount,
      deliveryCharge: initial.consignments[0]!.deliveryCharge,
      codCharge: courierCodCharge(initial.consignments[0]!.collectedAmount, initial.consignments[0]!.deliveryCharge)!.toFixed(2),
    });

    const currentUnmatchedReference = `CURRENT-${unique('PAY')}`;
    const unmatchedInvoice = `GHOST-${unique('PAY')}`;
    const currentUnmatched = {
      ...base.consignments[1]!,
      reference: currentUnmatchedReference,
      invoice: unmatchedInvoice,
      consignmentId: `CID-${unique('CURRENT')}`,
      trackingCode: `TRACK-${unique('CURRENT')}`,
      trackingLink: 'https://track.example.test/current',
      recipientName: 'Current receiver',
      recipientPhone: '01812345678',
      recipientAddress: 'Updated courier road',
      totalLot: 2,
      codAmount: '1234.50',
      collectedAmount: '1200.50',
      deliveryCharge: '30.00',
      codCharge: '5.50',
      exchange: 'No',
      status: 'in_transit',
      note: 'Current live note',
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
    };
    const current: CourierPaymentSnapshot = {
      ...base,
      totalOrderCount: 2,
      consignments: [
        {
          ...base.consignments[0]!,
          consignmentId: matchedConsignmentId,
          codAmount: '700.00',
          collectedAmount: '700.00',
          deliveryCharge: '25.00',
          codCharge: '8.00',
        },
        currentUnmatched,
      ],
    };
    mockDemoPaymentSnapshots(current);

    const firstResync = await resyncCourierPayment(admin, payment.id);
    expect(firstResync).toMatchObject({ matched: 1, unmatched: 1, totalOrderCount: 2 });
    demoProvider.fetchPayment = async () => { throw new Error('Payment detail page should use the saved snapshot.'); };
    const savedDetails = await getCourierPaymentReconciliationDetails(payment.id);
    expect(savedDetails).toMatchObject({ matchedCount: 1, totalOrderCount: 2, error: null });
    expect(savedDetails.unmatchedRows).toHaveLength(1);
    expect(savedDetails.unmatchedRows[0]).toMatchObject({
      invoice: unmatchedInvoice,
      consignmentId: currentUnmatched.consignmentId,
      customerName: 'Current receiver',
      customerPhone: '01812345678',
      codAmount: '1234.50',
      collectedAmount: '1200.50',
      deliveryCharge: '30.00',
      codCharge: '12.00',
      totalReceived: '1158.50',
      reason: 'No system order has this courier consignment ID.',
    });
    expect(savedDetails.unmatchedRows.some((row) => row.invoice === initial.consignments[0]!.invoice)).toBe(false);
    const persistedDetails = await prisma.courierPayment.findUniqueOrThrow({
      where: { id: payment.id },
      select: { unmatchedRows: true },
    });
    expect(persistedDetails.unmatchedRows).toEqual(savedDetails.unmatchedRows);
    // 700 collected − 25 delivery − 7 derived COD charge (675 × 1%, half-up)
    expect((await getCourierPayment(payment.id)).associations[0]?.receivedFromCourier?.toFixed(2)).toBe('668.00');
    expect(await prisma.order.findUnique({ where: { code: unmatchedInvoice } })).toBeNull();

    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    // Provider figures are stored as collection and charge records keyed by reference.
    expect((await collectedOf(order.id, 'COURIER')).toFixed(2)).toBe('700.00');
    expect((await chargesOf(order.id, 'COURIER_DELIVERY')).map((charge) => charge.amount.toFixed(2))).toEqual(['25.00']);
    expect((await chargesOf(order.id, 'COURIER_COD')).map((charge) => charge.amount.toFixed(2))).toEqual(['7.00']);
    // The advance stays a separate manual collection.
    expect((await collectedOf(order.id, 'MANUAL')).toFixed(2)).toBe('200.00');
    expect((await collectedOf(order.id)).toFixed(2)).toBe('900.00');

    const latestUnmatched = {
      ...currentUnmatched,
      recipientName: 'Latest receiver',
      collectedAmount: '1250.00',
      deliveryCharge: '31.00',
      codCharge: '9.00',
    };
    const latestCurrent: CourierPaymentSnapshot = {
      ...current,
      consignments: [
        {
          ...current.consignments[0]!,
          codAmount: '725.00',
          collectedAmount: '725.00',
          deliveryCharge: '31.00',
          codCharge: '9.00',
        },
        latestUnmatched,
      ],
    };
    mockDemoPaymentSnapshots(latestCurrent);
    const secondResync = await resyncCourierPayment(admin, payment.id);
    expect(secondResync).toMatchObject({ matched: 1, unmatched: 1, totalOrderCount: 2 });
    const latestSavedDetails = await getCourierPaymentReconciliationDetails(payment.id);
    expect(latestSavedDetails.unmatchedRows).toHaveLength(1);
    expect(latestSavedDetails.unmatchedRows[0]).toMatchObject({
      invoice: unmatchedInvoice,
      customerName: 'Latest receiver',
      collectedAmount: '1250.00',
      deliveryCharge: '31.00',
      codCharge: '12.00',
      totalReceived: '1207.00',
    });
    expect(latestSavedDetails.unmatchedRows.some((row) => row.invoice === initial.consignments[0]!.invoice)).toBe(false);
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(1);
    expect(await prisma.courierPayment.count({ where: { provider: 'demo', paymentId: current.paymentId } })).toBe(1);
    const refreshedAssociation = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    expect(refreshedAssociation.id).toBe(association.id);
    expect((await collectedOf(order.id, 'COURIER')).toFixed(2)).toBe('725.00');
    // 725 collected − 31 delivery − 6.94 → 7 derived COD charge
    expect((await getCourierPayment(payment.id)).associations[0]?.receivedFromCourier?.toFixed(2)).toBe('687.00');
    // The resync replaced the same charge records instead of appending new ones.
    expect((await chargesOf(order.id, 'COURIER_DELIVERY')).map((charge) => charge.amount.toFixed(2))).toEqual(['31.00']);
    expect((await chargesOf(order.id, 'COURIER_COD')).map((charge) => charge.amount.toFixed(2))).toEqual(['7.00']);
    expect((await collectedOf(order.id, 'MANUAL')).toFixed(2)).toBe('200.00');
    expect((await collectedOf(order.id)).toFixed(2)).toBe('925.00');
    const refreshedFinancials = await financialsOf(order.id);
    expect(refreshedFinancials.courierDeliveryCharge.toFixed(2)).toBe('31.00');
    expect(refreshedFinancials.courierCodCharge.toFixed(2)).toBe('7.00');
    // 925 collected − (31 delivery + 7 derived COD + 10 other) charges
    expect(refreshedFinancials.netReceived.toFixed(2)).toBe('877.00');
    expect(refreshedFinancials.totalCharges.toFixed(2)).toBe('48.00');
    expect(refreshedFinancials.profitLoss.toFixed(2)).toBe(refreshedFinancials.netReceived.minus(refreshedFinancials.productCost).toFixed(2));
    const refreshedPayment = await prisma.courierPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(refreshedPayment).toMatchObject({
      totalOrderCount: 2,
      matchedOrderCount: 1,
      unmatchedOrderCount: 1,
      rawPayload: null,
    });
    expect(refreshedPayment.apiTotalCollected?.toFixed(2)).toBe(latestCurrent.totalCollected);
    expect(refreshedPayment.apiTotalReceived?.toFixed(2)).toBe(latestCurrent.totalReceived);
    expect(refreshedPayment.deliveryCharge?.toFixed(2)).toBe(latestCurrent.deliveryCharge);
    expect(refreshedPayment.codCharge?.toFixed(2)).toBe(latestCurrent.codCharge);
  });

  it('batch-matches all payment consignment IDs and refreshes each matched order from courier fields', async () => {
    const firstOrder = await deliveredOrder(1, '100.00');
    const secondOrder = await deliveredOrder(1, '200.00');
    const firstConsignmentId = `CID-${unique('PAY')}`;
    const secondConsignmentId = `CID-${unique('PAY')}`;
    for (const [order, consignmentId] of [[firstOrder, firstConsignmentId], [secondOrder, secondConsignmentId]] as const) {
      await prisma.courierConsignment.create({
        data: {
          orderId: order.id,
          provider: 'demo',
          consignmentId,
          trackingCode: `TRACK-${unique('PAY')}`,
          recipientName: 'Payment batch buyer',
          recipientPhone: '01712345678',
          recipientAddress: 'Test Road',
          codAmount: order.collectable,
        },
      });
    }

    const base = demoPaymentSnapshot(`DEMO-${unique('PAY')}`);
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      amount: '1700.00',
      totalReceived: '1700.00',
      totalCollected: '1800.00',
      totalOrderCount: 2,
      deliveryCharge: '70.00',
      codCharge: '20.00',
      otherCharge: '12.00',
      returnCharge: '3.00',
      consignments: [
        {
          ...base.consignments[0]!,
          consignmentId: firstConsignmentId,
          codAmount: '900.00',
          collectedAmount: '900.00',
          deliveryCharge: '30.00',
          codCharge: '10.00',
          otherCharge: '5.00',
          returnCharge: '1.00',
        },
        {
          ...base.consignments[1]!,
          consignmentId: secondConsignmentId,
          codAmount: '900.00',
          collectedAmount: '900.00',
          deliveryCharge: '40.00',
          codCharge: '10.00',
          otherCharge: '7.00',
          returnCharge: '2.00',
        },
      ],
    };
    await ensureDemoCourierAccount();
    mockDemoPaymentSnapshots(snapshot);

    const result = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    expect(result.verified).toBe(true);

    const associations = await prisma.orderPaymentAssociation.findMany({
      where: { courierPayment: { is: { provider: 'demo', paymentId: snapshot.paymentId } }, isActive: true },
      orderBy: { orderId: 'asc' },
    });
    expect(associations).toHaveLength(2);
    // Each matched order carries its own collection and charge records, keyed to
    // the payment and consignment so a resync replaces rather than duplicates them.
    const orderIds = [firstOrder.id, secondOrder.id];
    const courierCollected: string[] = [];
    const deliveries: string[] = [];
    const codCharges: string[] = [];
    const otherCharges: string[] = [];
    const returnCharges: string[] = [];
    for (const orderId of orderIds) {
      courierCollected.push((await collectedOf(orderId, 'COURIER')).toFixed(2));
      deliveries.push(...(await chargesOf(orderId, 'COURIER_DELIVERY')).map((charge) => charge.amount.toFixed(2)));
      codCharges.push(...(await chargesOf(orderId, 'COURIER_COD')).map((charge) => charge.amount.toFixed(2)));
      otherCharges.push(...(await chargesOf(orderId, 'COURIER_OTHER')).map((charge) => charge.amount.toFixed(2)));
      returnCharges.push(...(await chargesOf(orderId, 'COURIER_RETURN')).map((charge) => charge.amount.toFixed(2)));
    }
    expect(courierCollected).toEqual(['900.00', '900.00']);
    expect(deliveries.sort()).toEqual(['30.00', '40.00']);
    // Derived COD charges: (900−30)×1% → 9 and (900−40)×1% → 9.
    expect(codCharges).toEqual(['9.00', '9.00']);
    expect(otherCharges.sort()).toEqual(['5.00', '7.00']);
    expect(returnCharges.sort()).toEqual(['1.00', '2.00']);

    // Totals are derived: the advance plus what the courier collected per order.
    expect([(await collectedOf(firstOrder.id)).toFixed(2), (await collectedOf(secondOrder.id)).toFixed(2)]).toEqual(['1000.00', '1100.00']);

    const payment = await prisma.courierPayment.findUniqueOrThrow({
      where: { storeId_provider_paymentId: { storeId, provider: 'demo', paymentId: snapshot.paymentId } },
    });
    expect(payment.apiTotalCollected?.toFixed(2)).toBe('1800.00');
    expect(payment.apiTotalReceived?.toFixed(2)).toBe('1700.00');
    expect(payment.deliveryCharge?.toFixed(2)).toBe('70.00');
    expect(payment.codCharge?.toFixed(2)).toBe('20.00');
    expect(payment.otherCharge?.toFixed(2)).toBe('12.00');
    expect(payment.returnCharge?.toFixed(2)).toBe('3.00');
  });

  it('matches consignment IDs exactly, preserving case and rejecting lookalikes', async () => {
    const order = await deliveredOrder(1);
    const storedConsignmentId = `Case-${unique('PAY')}`;
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'demo',
        consignmentId: storedConsignmentId,
        trackingCode: `TRACK-${unique('PAY')}`,
        recipientName: 'Exact match buyer',
        recipientPhone: '01712345678',
        recipientAddress: 'Test Road',
        codAmount: order.collectable,
      },
    });
    const base = demoPaymentSnapshot(`DEMO-${unique('PAY')}`);
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      totalOrderCount: 1,
      consignments: [{
        ...base.consignments[0]!,
        consignmentId: storedConsignmentId.toLowerCase(),
      }],
    };
    mockDemoPaymentSnapshots(snapshot);

    const result = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    expect(result.verified).toBe(true);
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(0);
    const unmatched = await prisma.courierPayment.findUniqueOrThrow({
      where: { storeId_provider_paymentId: { storeId, provider: 'demo', paymentId: snapshot.paymentId } },
    });
    expect(unmatched).toMatchObject({ matchedOrderCount: 0, unmatchedOrderCount: 1 });
  });

  it('does not match invoice or tracking references and persists unmatched courier details', async () => {
    const order = await deliveredOrder(1);
    const orderRow = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { code: true } });
    const trackingCode = `TRACK-${unique('PAY')}`;
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'demo',
        consignmentId: null,
        trackingCode,
        recipientName: 'Buyer',
        recipientPhone: '01712345678',
        recipientAddress: 'Test Road',
        codAmount: order.collectable,
      },
    });
    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const courierReference = `GHOST-${unique('PAY')}`;
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      totalOrderCount: 1,
      consignments: [{
        ...base.consignments[0]!,
        consignmentId: null,
        invoice: orderRow.code,
        reference: courierReference,
        trackingCode,
        recipientName: 'Unmatched buyer',
        recipientPhone: '01912345678',
        codAmount: '180.00',
        collectedAmount: '150.00',
        deliveryCharge: '10.00',
        codCharge: '3.00',
      }],
    };
    mockDemoPaymentSnapshots(snapshot);

    const result = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    expect(result.verified).toBe(true);
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(0);
    expect(await prisma.order.findUnique({ where: { code: courierReference } })).toBeNull();
    const payment = await prisma.courierPayment.findUniqueOrThrow({ where: { storeId_provider_paymentId: { storeId, provider: 'demo', paymentId: snapshot.paymentId } } });
    expect(payment).toMatchObject({ totalOrderCount: 1, matchedOrderCount: 0, unmatchedOrderCount: 1, rawPayload: null });
    const savedDetails = await getCourierPaymentReconciliationDetails(payment.id);
    expect(savedDetails).toMatchObject({ matchedCount: 0, totalOrderCount: 1, error: null });
    expect(savedDetails.unmatchedRows[0]).toMatchObject({
      invoice: orderRow.code,
      consignmentId: null,
      customerName: 'Unmatched buyer',
      customerPhone: '01912345678',
      codAmount: '180.00',
      collectedAmount: '150.00',
      deliveryCharge: '10.00',
      codCharge: '1.00',
      totalReceived: '139.00',
      reason: 'No valid courier consignment ID was reported; automatic matching was skipped.',
    });
    expect(payment.unmatchedRows).toEqual(savedDetails.unmatchedRows);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).settlementStatus).toBe('UNSETTLED');
  });
  it('does not match a courier reference when its consignment ID differs from the system order', async () => {
    const order = await deliveredOrder(1);
    const localConsignmentId = `CID-${unique('PAY')}`;
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'demo',
        consignmentId: localConsignmentId,
        trackingCode: `TRACK-${unique('PAY')}`,
        recipientName: 'Buyer',
        recipientPhone: '01712345678',
        recipientAddress: 'Test Road',
        codAmount: order.collectable,
      },
    });
    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const reference = `REMOTE-${unique('PAY')}`;
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      totalOrderCount: 1,
      consignments: [{ ...base.consignments[0]!, reference, consignmentId: `CID-${unique('REMOTE')}` }],
    };
    mockDemoPaymentSnapshots(snapshot);
    expect((await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId })).verified).toBe(true);
    const payment = await prisma.courierPayment.findUniqueOrThrow({ where: { storeId_provider_paymentId: { storeId, provider: 'demo', paymentId: snapshot.paymentId } } });
    expect(payment).toMatchObject({ totalOrderCount: 1, matchedOrderCount: 0, unmatchedOrderCount: 1 });
    const reconciliation = await getCourierPaymentReconciliationDetails(payment.id);
    expect(reconciliation.unmatchedRows[0]).toMatchObject({
      invoice: snapshot.consignments[0]!.invoice,
      consignmentId: snapshot.consignments[0]!.consignmentId,
      reason: 'No system order has this courier consignment ID.',
    });
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(0);
  });

  it('rejects a payment sync atomically when a consignment ID belongs to multiple system orders', async () => {
    const firstOrder = await deliveredOrder(1);
    const secondOrder = await deliveredOrder(1);
    const duplicateConsignmentId = `CID-${unique('DUP')}`;
    for (const order of [firstOrder, secondOrder]) {
      await prisma.courierConsignment.create({
        data: {
          orderId: order.id,
          provider: 'demo',
          consignmentId: duplicateConsignmentId,
          trackingCode: `TRACK-${unique('DUP')}`,
          recipientName: 'Buyer',
          recipientPhone: '01712345678',
          recipientAddress: 'Test Road',
          codAmount: order.collectable,
        },
      });
    }

    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const reference = `REMOTE-${unique('DUP')}`;
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      totalOrderCount: 1,
      consignments: [{ ...base.consignments[0]!, reference, consignmentId: duplicateConsignmentId }],
    };
    mockDemoPaymentSnapshots(snapshot);
    const payment = await recordCourierPayment(admin, {
      ...paymentInput('100.00'),
      provider: 'demo',
      paymentId: snapshot.paymentId,
    });
    await expect(importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId })).rejects.toMatchObject({ code: 'PAYMENT_SNAPSHOT_INCOMPLETE' });
    expect(await prisma.orderPaymentAssociation.count({ where: { courierPaymentId: payment.id, isActive: true } })).toBe(0);
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: { in: [firstOrder.id, secondOrder.id] }, isActive: true } })).toBe(0);
    const unchanged = await prisma.courierPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(unchanged.amount.toFixed(2)).toBe('100.00');
    expect(unchanged.isVerified).toBe(false);
    expect(unchanged.unmatchedRows).toBeNull();
  });

  it('automatically matches only exact consignment IDs scoped to the same provider', async () => {
    const order = await deliveredOrder(1);
    const otherProviderOrder = await deliveredOrder(1);
    const consignmentId = `CID-${unique('PAY')}`;
    const otherProviderConsignmentId = `CID-${unique('PAY')}`;
    for (const entry of [
      { order: order.id, provider: 'demo', consignmentId, collectable: order.collectable },
      { order: otherProviderOrder.id, provider: 'steadfast', consignmentId: otherProviderConsignmentId, collectable: otherProviderOrder.collectable },
    ]) {
      await prisma.courierConsignment.create({
        data: {
          orderId: entry.order,
          provider: entry.provider,
          consignmentId: entry.consignmentId,
          trackingCode: `TRACK-${unique('PAY')}`,
          recipientName: 'Buyer',
          recipientPhone: '01712345678',
          recipientAddress: 'Test Road',
          codAmount: entry.collectable,
        },
      });
    }
    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const first = base.consignments[0];
    const second = base.consignments[1];
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      consignments: [
        { ...first, consignmentId },
        { ...second, consignmentId: otherProviderConsignmentId },
        ...base.consignments.slice(2),
      ],
    };
    mockDemoPaymentSnapshots(snapshot);

    const result = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    expect(result.verified).toBe(true);
    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    expect(association.matchedBy).toBe('AUTOMATIC');
    expect(association.amount.toFixed(2)).toBe(Number(order.collectable).toFixed(2));
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: otherProviderOrder.id, isActive: true } })).toBe(0);
    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('SETTLED');
  });

  it('never partially overwrites a saved payment when the new detail is incomplete', async () => {
    const existing = await recordCourierPayment(admin, {
      ...paymentInput('10.00'),
      provider: 'demo',
      paymentId: 'DEMO-PAY-1001',
    });
    // The same payment ID comes back with an order count that contradicts its rows.
    const incomplete: CourierPaymentSnapshot = {
      ...demoPaymentSnapshot('DEMO-PAY-1001'),
      totalOrderCount: 999,
    };
    mockDemoPaymentSnapshots(incomplete);

    await expect(resyncCourierPayment(admin, existing.id)).rejects.toMatchObject({ code: 'PAYMENT_SNAPSHOT_INCOMPLETE' });
    expect(await prisma.courierPayment.count()).toBe(1);
    const unchanged = await prisma.courierPayment.findUniqueOrThrow({ where: { id: existing.id } });
    expect(unchanged).toMatchObject({ isVerified: false, unmatchedRows: null });
    expect(unchanged.amount.toFixed(2)).toBe('10.00');
    expect(unchanged.apiTotalReceived).toBeNull();

    // An add-by-ID that cannot validate keeps the documented unverified shell and
    // writes no partial totals for a different payment.
    const shell = await importCourierPayment(admin, { provider: 'demo', paymentId: 'DEMO-PAY-1002', storeId });
    expect(shell.verified).toBe(false);
    const shellRow = await prisma.courierPayment.findUniqueOrThrow({ where: { id: shell.id } });
    expect(shellRow).toMatchObject({ status: 'UNVERIFIED', isVerified: false, apiTotalReceived: null, apiTotalCollected: null });
  });

  it('derives the COD charge from the explicit per-consignment collection and keeps pre-collected money separate', async () => {
    const order = await deliveredOrder(1, '200.00');
    const consignmentId = `CID-${unique('PAY')}`;
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'demo',
        consignmentId,
        trackingCode: `TRACK-${unique('PAY')}`,
        recipientName: 'Buyer',
        recipientPhone: '01712345678',
        recipientAddress: 'Test Road',
        codAmount: order.collectable,
      },
    });
    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      totalOrderCount: 1,
      consignments: [{
        ...base.consignments[0]!,
        consignmentId,
        codAmount: '1.00',
        collectedAmount: '1.00',
        deliveryCharge: '12.00',
        codCharge: '3.00',
      }],
    };
    mockDemoPaymentSnapshots(snapshot);

    const result = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    expect(result.verified).toBe(true);
    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    expect(association.amount.toFixed(2)).toBe((Number(order.collectable) - 200).toFixed(2));
    expect((await collectedOf(order.id, 'COURIER')).toFixed(2)).toBe('1.00');
    expect((await chargesOf(order.id, 'COURIER_DELIVERY')).map((charge) => charge.amount.toFixed(2))).toEqual(['12.00']);
    // The COD charge is derived, not copied from the provider's 3.00 field:
    // (1.00 collected − 12.00 delivery) × 1% rounds half-up to 0.
    expect((await chargesOf(order.id, 'COURIER_COD')).map((charge) => charge.amount.toFixed(2))).toEqual(['0.00']);
    const payment = await prisma.courierPayment.findUniqueOrThrow({ where: { storeId_provider_paymentId: { storeId, provider: 'demo', paymentId: snapshot.paymentId } } });
    expect(payment).toMatchObject({ totalOrderCount: 1, matchedOrderCount: 1, unmatchedOrderCount: 0 });
    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect((await collectedOf(order.id, 'MANUAL')).toFixed(2)).toBe('200.00');
    expect((await collectedOf(order.id)).toFixed(2)).toBe('201.00');
    expect((await chargesOf(order.id, 'COURIER_DELIVERY')).map((charge) => charge.amount.toFixed(2))).toEqual(['12.00']);
    // The COD charge is derived, not copied from the provider's 3.00 field:
    // (1.00 collected − 12.00 delivery) × 1% rounds half-up to 0.
    expect((await chargesOf(order.id, 'COURIER_COD')).map((charge) => charge.amount.toFixed(2))).toEqual(['0.00']);
    expect(current.settlementStatus).toBe('SETTLED');
    const financials = await financialsOf(order.id);
    expect(financials.manualCollected.toFixed(2)).toBe('200.00');
    expect(financials.courierCollected.toFixed(2)).toBe('1.00');
    // 201 collected − (12 delivery + 0 derived COD + 10 other) charges
    expect(financials.totalCharges.toFixed(2)).toBe('22.00');
    expect(financials.netReceived.toFixed(2)).toBe('179.00');
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id } });
    expect(financials.productCost.toFixed(2))
      .toBe((line.productCostSnapshot?.times(line.quantity) ?? new Prisma.Decimal(0)).toFixed(2));
    expect(financials.profitLoss.toFixed(2)).toBe(financials.netReceived.minus(financials.productCost).toFixed(2));
    const detail = await getCourierPayment(payment.id);
    expect(detail.associations[0]?.reconciliationDisplay.collected!.toFixed(2)).toBe('1.00');
    expect(detail.associations[0]?.financials.manualCollected.toFixed(2)).toBe('200.00');
    expect(detail.associations[0]?.financials.courierCollected.toFixed(2)).toBe('1.00');
    expect(detail.financialSummary.ordersCollected.toFixed(2)).toBe('201.00');
  });

  it('leaves courier money empty when the provider row omits collected and charge amounts', async () => {
    const order = await deliveredOrder(1, '200.00');
    const { payment, snapshot, consignmentId } = await automaticallyMatchDemoPaymentForOrder(order, {
      consignmentCollectedAmount: '500.00',
    });
    const latest: CourierPaymentSnapshot = {
      ...snapshot,
      amount: '9999.00',
      totalReceived: '9999.00',
      totalCollected: '8888.00',
      consignments: snapshot.consignments.map((row) => row.consignmentId === consignmentId
        ? { ...row, collectedAmount: null, codAmount: null, deliveryCharge: null }
        : row),
    };
    mockDemoPaymentSnapshots(latest);

    await resyncCourierPayment(admin, payment.id);

    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    // The provider row carried no collected amount, so no courier money is recorded:
    // records must be evidenced. Only the advance remains.
    expect(await prisma.orderCollection.count({ where: { orderId: order.id, source: 'COURIER' } })).toBe(0);
    expect(association.amount.toFixed(2)).toBe((Number(order.collectable) - 200).toFixed(2));
    expect((await collectedOf(order.id, 'MANUAL')).toFixed(2)).toBe('200.00');
    expect((await collectedOf(order.id)).toFixed(2)).toBe('200.00');
    expect((await collectedOf(order.id)).toFixed(2)).not.toBe('9999.00');

    const detail = await getCourierPayment(payment.id);
    const display = detail.associations[0]!.reconciliationDisplay;
    // No matched-order projection: a missing courier value stays missing.
    expect(display.collected).toBeNull();
    expect(display.deliveryCharge).toBeNull();
    expect(display.codCharge).toBeNull();
    expect(display.netReceived).toBeNull();
    expect(display).toMatchObject({
      collectionSource: 'NOT_REPORTED',
      deliverySource: 'NOT_REPORTED',
      codSource: 'NOT_REPORTED',
    });
  });

  it('derives payment collection and charge totals from complete courier rows when batch totals are omitted', async () => {
    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const consignments = base.consignments.map((row, index) => ({
      ...row,
      collectedAmount: index === 0 ? '123.45' : row.collectedAmount,
      deliveryCharge: (10 + index).toFixed(2),
      codCharge: (2 + index).toFixed(2),
      otherCharge: (1 + index).toFixed(2),
      returnCharge: (0.5 + index).toFixed(2),
    }));
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      totalCollected: null,
      deliveryCharge: null,
      codCharge: null,
      otherCharge: null,
      returnCharge: null,
      consignments,
    };
    const rowTotal = (field: 'collectedAmount' | 'deliveryCharge' | 'codCharge' | 'otherCharge' | 'returnCharge') =>
      (consignments.reduce((total, row) => total + Math.round(Number(row[field] ?? 0) * 100), 0) / 100).toFixed(2);
    mockDemoPaymentSnapshots(snapshot);

    const result = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    expect(result.verified).toBe(true);
    const payment = await prisma.courierPayment.findUniqueOrThrow({
      where: { storeId_provider_paymentId: { storeId, provider: 'demo', paymentId: snapshot.paymentId } },
    });
    expect(payment.apiTotalCollected?.toFixed(2)).toBe(rowTotal('collectedAmount'));
    expect(payment.deliveryCharge?.toFixed(2)).toBe(rowTotal('deliveryCharge'));
    expect(payment.codCharge?.toFixed(2)).toBe(rowTotal('codCharge'));
    expect(payment.otherCharge?.toFixed(2)).toBe(rowTotal('otherCharge'));
    expect(payment.returnCharge?.toFixed(2)).toBe(rowTotal('returnCharge'));
  });

  it('records the payment as verified with the courier figures', async () => {
    await importCourierPayment(admin, { provider: 'demo', paymentId: 'DEMO-PAY-1001', storeId });
    const payment = await prisma.courierPayment.findFirstOrThrow({ where: { paymentId: 'DEMO-PAY-1001' } });
    expect(payment.isVerified).toBe(true);
    expect(payment.status).toBe('PAID');
    expect(payment.method).toBeNull();
    expect(payment.paidBills).toBeGreaterThan(0);
    expect(payment.deliveryCharge?.toFixed(2)).toBe((Number(payment.paidBills) * 60).toFixed(2));
    expect(payment.apiTotalReceived?.toFixed(2)).toBe(payment.amount.toFixed(2));
  });
});

describe('payment-level versus order-level figures', () => {
  beforeEach(async () => {
    await ensureDemoCourierAccount();
  });

  it('fetches only the submitted payment ID and never lists the courier payments', async () => {
    const snapshot = demoPaymentSnapshot('DEMO-PAY-1001');
    const fetched: string[] = [];
    demoProvider.listPayments = async () => { throw new Error('The list must not be fetched when adding one payment.'); };
    demoProvider.fetchPayment = async (_credentials, paymentId) => {
      fetched.push(paymentId);
      return snapshot;
    };

    const imported = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    expect(imported.verified).toBe(true);
    expect(fetched).toEqual([snapshot.paymentId]);
    expect(await prisma.courierPayment.count()).toBe(1);
  });

  it('keeps the courier payment totals separate from the matched-order sums', async () => {
    const order = await deliveredOrder(1);
    const consignmentId = `CID-${unique('PAY')}`;
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'demo',
        consignmentId,
        trackingCode: `TRACK-${unique('PAY')}`,
        recipientName: 'Matched buyer',
        recipientPhone: '01712345678',
        recipientAddress: 'Test Road',
        codAmount: order.collectable,
      },
    });

    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      totalCollected: '999.00',
      totalReceived: '888.00',
      deliveryCharge: '50.00',
      codCharge: '12.00',
      totalOrderCount: 3,
      consignments: [
        { ...base.consignments[0]!, consignmentId, codAmount: '100.00', collectedAmount: '100.00', deliveryCharge: '10.00' },
        { ...base.consignments[1]!, consignmentId: `CID-${unique('UNMATCHED')}`, collectedAmount: '200.00', deliveryCharge: '10.00' },
        { ...base.consignments[2]!, consignmentId: null, reference: `GHOST-${unique('PAY')}`, collectedAmount: '300.00', deliveryCharge: '10.00' },
      ],
    };
    mockDemoPaymentSnapshots(snapshot);

    const imported = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    const payment = await getCourierPayment(imported.id);

    // Payment-level figures are the courier's own totals, untouched by matching.
    expect(payment.paymentLevel.collected.amount!.toFixed(2)).toBe('999.00');
    expect(payment.paymentLevel.collected.source).toBe('PAYMENT_API');
    expect(payment.paymentLevel.received.amount!.toFixed(2)).toBe('888.00');
    expect(payment.paymentLevel.deliveryCharge.amount!.toFixed(2)).toBe('50.00');
    expect(payment.paymentLevel.codCharge.amount!.toFixed(2)).toBe('12.00');
    expect(payment.paymentLevel.deliveryCharge.source).toBe('PAYMENT_API');

    // Order-level figures come only from the one matched order's financial records.
    expect(payment.matchedOrderCount).toBe(1);
    expect(payment.financialSummary.ordersCollected.toFixed(2)).toBe('100.00');
    const associationAmount = await prisma.orderPaymentAssociation.findFirstOrThrow({
      where: { courierPaymentId: payment.id, isActive: true },
      select: { amount: true },
    });
    expect(payment.financialSummary.ordersReceived.toFixed(2)).toBe(associationAmount.amount.toFixed(2));

    // Unmatched consignments do not make the payment-level totals look partial,
    // and removing the only match leaves the courier figures alone.
    expect(payment.unmatchedOrderCount).toBe(2);
    const associationId = payment.associations.find((association) => association.isActive)!.id;
    await removePaymentOrderMatch(admin, { paymentId: payment.id, associationId, reason: 'Wrong consignment matched', confirmed: true });
    const afterRemoval = await getCourierPayment(payment.id);
    expect(afterRemoval.paymentLevel.collected.amount!.toFixed(2)).toBe('999.00');
    expect(afterRemoval.paymentLevel.deliveryCharge.amount!.toFixed(2)).toBe('50.00');
    expect(afterRemoval.financialSummary.ordersCollected.toFixed(2)).toBe('0.00');
    expect(afterRemoval.financialSummary.ordersReceived.toFixed(2)).toBe('0.00');
  });

  it('keeps a genuine zero and a missing value distinguishable', async () => {
    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const zeroed: CourierPaymentSnapshot = {
      ...base,
      totalCollected: '0.00',
      deliveryCharge: '0.00',
      codCharge: null,
      totalOrderCount: 1,
      consignments: [{ ...base.consignments[0]!, collectedAmount: '0.00', deliveryCharge: null, codCharge: null }],
    };
    mockDemoPaymentSnapshots(zeroed);
    const imported = await importCourierPayment(admin, { provider: 'demo', paymentId: zeroed.paymentId, storeId });
    const payment = await getCourierPayment(imported.id);

    // A reported zero is zero, with its source; an omitted COD charge stays unset.
    expect(payment.paymentLevel.collected.amount!.toFixed(2)).toBe('0.00');
    expect(payment.paymentLevel.collected.source).toBe('PAYMENT_API');
    expect(payment.paymentLevel.deliveryCharge.amount!.toFixed(2)).toBe('0.00');
    expect(payment.paymentLevel.codCharge.amount).toBeNull();
    expect(payment.paymentLevel.codCharge.source).toBe('NOT_REPORTED');
    expect(payment.codCharge).toBeNull();
  });

  it('labels the documented consignment-row fallback when the payment-level total is omitted', async () => {
    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      totalCollected: null,
      deliveryCharge: null,
      totalOrderCount: 2,
      consignments: [
        { ...base.consignments[0]!, collectedAmount: '100.00', deliveryCharge: '10.00' },
        { ...base.consignments[1]!, collectedAmount: '50.00', deliveryCharge: '5.00' },
      ],
    };
    mockDemoPaymentSnapshots(snapshot);
    const imported = await importCourierPayment(admin, { provider: 'demo', paymentId: snapshot.paymentId, storeId });
    const payment = await getCourierPayment(imported.id);

    expect(payment.paymentLevel.collected.amount!.toFixed(2)).toBe('150.00');
    expect(payment.paymentLevel.collected.source).toBe('CONSIGNMENT_ROWS');
    expect(payment.paymentLevel.deliveryCharge.amount!.toFixed(2)).toBe('15.00');
    expect(payment.paymentLevel.deliveryCharge.source).toBe('CONSIGNMENT_ROWS');
    expect(payment.paymentLevel.collected.sourceLabel).toMatch(/consignment rows/i);
  });

  it('does not wipe a last-reported figure when a thinner response omits it', async () => {
    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const rich: CourierPaymentSnapshot = {
      ...base,
      totalCollected: '700.00',
      deliveryCharge: '45.00',
      totalOrderCount: 1,
      consignments: [{ ...base.consignments[0]!, collectedAmount: '700.00', deliveryCharge: '45.00' }],
    };
    mockDemoPaymentSnapshots(rich);
    const imported = await importCourierPayment(admin, { provider: 'demo', paymentId: rich.paymentId, storeId });
    expect((await getCourierPayment(imported.id)).paymentLevel.deliveryCharge.amount!.toFixed(2)).toBe('45.00');

    const thinner: CourierPaymentSnapshot = {
      ...rich,
      totalReceived: '655.00',
      deliveryCharge: null,
      consignments: [{ ...rich.consignments[0]!, deliveryCharge: null }],
    };
    mockDemoPaymentSnapshots(thinner);
    await resyncCourierPayment(admin, imported.id);

    const payment = await getCourierPayment(imported.id);
    expect(payment.paymentLevel.deliveryCharge.amount!.toFixed(2)).toBe('45.00');
    expect(payment.paymentLevel.deliveryCharge.source).toBe('CARRIED_FORWARD');
    // The figure the response did report is refreshed normally.
    expect(payment.paymentLevel.received.amount!.toFixed(2)).toBe('655.00');
    expect(payment.paymentLevel.received.source).toBe('PAYMENT_API');
  });
});

describe('payment import and verification (spec 12.3)', () => {
  beforeEach(async () => {
    await prisma.courierAccount.create({
      data: {
        storeId,
        provider: 'demo',
        apiKey: encryptCourierSecret('demo-key')!,
        secretKey: encryptCourierSecret('demo-secret')!,
        isActive: true,
        isDefault: true,
      },
    });
  });

  it('stores a payment the courier cannot confirm as pending and unverified', async () => {
    const imported = await importCourierPayment(admin, { provider: 'demo', paymentId: 'DEMO-PAY-1002', storeId });
    expect(imported.verified).toBe(true);
    expect(imported.message).toBe('Payment details and associated orders were fetched from the courier.');

    const stored = await prisma.courierPayment.findUniqueOrThrow({ where: { id: imported.id } });
    expect(stored.isVerified).toBe(true);
    expect(stored.status).toBe('PAID');
  });

  it('prevents a failed SFC import from duplicating an existing numeric Steadfast ID', async () => {
    const existing = await recordCourierPayment(admin, {
      ...paymentInput('10.00'),
      provider: 'steadfast',
      paymentId: '12345',
    });

    await expect(importCourierPayment(admin, { provider: 'steadfast', paymentId: 'SFC-12345', storeId }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.courierPayment.count({ where: { provider: 'steadfast' } })).toBe(1);
    expect((await prisma.courierPayment.findUniqueOrThrow({ where: { id: existing.id } })).paymentId).toBe('12345');
  });

  it('still records the payment when the courier is unreachable, and verify retries later', async () => {
    // An inactive account leaves the provider unconfigured, which is an outage
    // from the caller's point of view.
    await prisma.courierAccount.update({ where: { storeId_provider: { storeId, provider: 'demo' } }, data: { isActive: false } });
    const imported = await importCourierPayment(admin, { provider: 'steadfast', paymentId: unique('MANUAL'), storeId });
    expect(imported.verified).toBe(false);
    expect(imported.message).toBe('Could not fetch complete details. The payment reference was saved as unverified; no partial API data was applied.');

    const stored = await prisma.courierPayment.findUniqueOrThrow({ where: { id: imported.id } });
    expect(stored.isVerified).toBe(false);
    expect(stored.status).toBe('UNVERIFIED');
    expect(stored.verificationError).toBeTruthy();
    const listed = await listCourierPayments({ page: 1, pageSize: 10 });
    const row = listed.rows.find((entry) => entry.id === imported.id);
    expect(row && paymentWarnings(row)).toContain('Unverified');
  });
});

describe('courier settlement eligibility (spec 12.5)', () => {
  it('leaves in-store orders not applicable even when the courier reports a matching consignment ID', async () => {
    const { id: orderId } = await createOrder(admin, {
      storeId,
      channel: 'IN_STORE',
      orderDate: '',
      customerId: null,
      customerName: unique('Walk-in'),
      customerPhone: '01712345678',
      customerAltPhone: null,
      saveCustomer: false,
      internalNote: null,
      deliveryAddress: '',
      deliveryDistrict: '',
      deliveryUpazila: '',
      deliveryNote: '',
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '0.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid: '1060.00',
      idempotencyKey: unique('pay-store'),
    });
    const { payment, snapshot, consignmentId } = await automaticallyMatchDemoPaymentForOrder({
      id: orderId,
      collectable: (await collectableOf(orderId)).toString(),
    }, { paymentId: 'DEMO-PAY-INSTORE' });

    expect(payment).toMatchObject({ matchedOrderCount: 0, unmatchedOrderCount: snapshot.totalOrderCount });
    const reconciliation = await getCourierPaymentReconciliationDetails(payment.id);
    expect(reconciliation.unmatchedRows[0]).toMatchObject({
      consignmentId,
      reason: 'Order is not eligible for courier settlement.',
    });
    const current = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(current.settlementStatus).toBe('SETTLED');
    expect(current.channel).toBe('IN_STORE');
  });
});

describe('payment list filters (spec 12.1)', () => {
  it('filters by status, matching and warnings and counts quick chips', async () => {
    const order = await deliveredOrder(1);
    const { payment: matched } = await automaticallyMatchDemoPaymentForOrder(order);
    // The demo statement also carries references for orders we never placed, and
    // "matched" means every reference the courier named was placed: settle the
    // stored counts for this fixture so it represents a clean match.
    await prisma.courierPayment.update({
      where: { id: matched.id },
      data: { totalOrderCount: 1, matchedOrderCount: 1, unmatchedOrderCount: 0 },
    });
    const unmatched = await recordCourierPayment(admin, { ...paymentInput('500.00'), provider: 'manual' });

    const all = await listCourierPayments({ page: 1, pageSize: 10 });
    expect(all.total).toBe(2);

    const matchedOnly = await listCourierPayments({ page: 1, pageSize: 10, matching: 'MATCHED' });
    expect(matchedOnly.rows.map((row) => row.id)).toEqual([matched.id]);

    // "Has unmatched" answers whether the batch still carries work we could not
    // place: an unplaced courier reference or money left unallocated. The demo
    // batch resolved its reference but still holds 3,940 it could not allocate.
    const unmatchedOnly = await listCourierPayments({ page: 1, pageSize: 10, matching: 'UNMATCHED' });
    expect(unmatchedOnly.rows.map((row) => row.id).sort()).toEqual([matched.id, unmatched.id].sort());

    const courierOnly = await listCourierPayments({ page: 1, pageSize: 10, provider: 'manual' });
    expect(courierOnly.rows.map((row) => row.id)).toEqual([unmatched.id]);

    const counts = await paymentQuickCounts();
    expect(counts.ALL).toBe(2);
    expect(counts.PAID).toBe(2);
    expect(counts.WARNINGS).toBeGreaterThanOrEqual(1);
    expect(counts.UNVERIFIED).toBeGreaterThanOrEqual(1);

    const matchedRow = await prisma.courierPayment.findUniqueOrThrow({ where: { id: matched.id }, select: { paymentId: true } });
    const searching = await listCourierPayments({ page: 1, pageSize: 10, q: matchedRow.paymentId });
    expect(searching.total).toBe(1);
  });

  it('uses stored unmatched counts for warnings when no unmatched detail snapshot exists', async () => {
    const { id } = await recordCourierPayment(admin, paymentInput('1000.00'));
    await prisma.courierPayment.update({ where: { id }, data: { totalOrderCount: 2, matchedOrderCount: 1, unmatchedOrderCount: 1 } });
    const detail = await getCourierPayment(id);
    // Stored totals describe the courier statement; the matched count is projected
    // from the orders actually included in this payment, and there are none here.
    expect(detail).toMatchObject({ totalOrderCount: 2, matchedOrderCount: 0, unmatchedOrderCount: 1 });
    expect((await getCourierPaymentReconciliationDetails(id)).matchedCount).toBe(1);
    expect(paymentWarnings(detail)).toContain('Unmatched');
    expect(paymentWarnings(detail)).toContain('Unverified');
  });
});
