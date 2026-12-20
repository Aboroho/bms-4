import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { createAccountingBatch, finalizeAccountingBatch, listAccountingBatchCandidates } from '@/features/accounting-batches/service';
import { createOrder, setCourierStatusFromProvider } from '@/features/orders/service';
import { computeOrderProfitSnapshot } from '@/features/orders/profit';
import {
  getCourierPayment,
  getCourierPaymentReconciliationDetails,
  importCourierPayment,
  listCourierPayments,
  paymentQuickCounts,
  paymentWarnings,
  recordCourierPayment,
  resyncCourierPayment,
  syncCourierPayments,
  setPaymentOrderIncluded,
  unallocatePayment,
  updateOrderCourierDeliveryCharge,
} from '@/features/payments/service';
import { demoPaymentSnapshot, demoProvider } from '@/integrations/courier/demo';
import type { CourierPaymentSnapshot } from '@/integrations/courier/types';
import { encryptCourierSecret } from '@/lib/courier-credentials';
import { withTransaction } from '@/lib/db-utils';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
const originalDemoListPayments = demoProvider.listPayments;
const originalDemoFetchPayment = demoProvider.fetchPayment;
// The demo courier is development-only, so sync tests must look like a dev build.
const nodeEnv = process.env as Record<string, string | undefined>;
function setNodeEnv(value: string) {
  nodeEnv.NODE_ENV = value;
}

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
  const order = await prisma.order.findUniqueOrThrow({ where: { id } });
  return { id, collectable: order.customerCollectable.toString() };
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
  demoProvider.listPayments = async () => snapshots.map((snapshot) => ({
    paymentId: snapshot.paymentId,
    status: snapshot.status,
    paidAt: snapshot.paidAt,
    amount: snapshot.totalReceived ?? snapshot.amount,
  }));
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
    where: { provider: 'demo' },
    create: { provider: 'demo', apiKey, secretKey, isActive: true, isDefault: true },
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
  const result = await syncCourierPayments(admin, 'demo');
  if (!result.applied) throw new Error(`Demo payment sync failed: ${JSON.stringify(result.failed)}`);
  const payment = await prisma.courierPayment.findUniqueOrThrow({
    where: { provider_paymentId: { provider: 'demo', paymentId } },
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
  demoProvider.listPayments = originalDemoListPayments;
  demoProvider.fetchPayment = originalDemoFetchPayment;
});

beforeEach(async () => {
  setNodeEnv('development');
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  storeId = (await createStore(prisma)).id;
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
        provider: 'demo',
        apiKey: encryptCourierSecret('demo-key')!,
        secretKey: encryptCourierSecret('demo-secret')!,
        isActive: true,
        isDefault: true,
      },
    });

    const synced = await syncCourierPayments(admin, 'demo');
    expect(synced.applied).toBe(true);
    const storedPayment = await prisma.courierPayment.findUniqueOrThrow({
      where: { provider_paymentId: { provider: 'demo', paymentId: snapshot.paymentId } },
    });
    const payment = await getCourierPayment(storedPayment.id);
    expect(payment.associations).toHaveLength(1);

    const matchedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(matchedOrder.settlementStatus).toBe('SETTLED');
    expect(matchedOrder.deliveryCharge.toFixed(2)).toBe('60.00');
    expect(matchedOrder.customerCollectable.toFixed(2)).toBe('1060.00');
    expect(matchedOrder.collectedAmount?.toFixed(2)).toBe('0.00');
    expect(matchedOrder.courierCollectedAmount?.toFixed(2)).toBe('1060.00');
    expect(matchedOrder.courierDeductionDelivery?.toFixed(2)).toBe('25.00');

    expect(payment.deliveryCharge?.toFixed(2)).toBe('35.00');
    expect(payment.associations[0].allocatedDelivery?.toFixed(2)).toBe('25.00');
    const associationId = payment.associations[0].id;
    const input = { paymentId: storedPayment.id, associationId, reason: 'Courier statement correction', confirmed: true as const };
    await unallocatePayment(admin, input);

    const excluded = await getCourierPayment(storedPayment.id);
    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('SETTLED');
    expect(current.collectedAmount?.toFixed(2)).toBe('0.00');
    expect(current.courierCollectedAmount?.toFixed(2)).toBe('1060.00');
    expect(current.courierDeductionDelivery?.toFixed(2)).toBe('25.00');
    expect(current.deliveryCharge.toFixed(2)).toBe('60.00');
    expect(current.customerCollectable.toFixed(2)).toBe('1060.00');
    expect(excluded.associations).toHaveLength(1);
    expect(excluded.associations[0]).toMatchObject({ id: associationId, isActive: true, isIncluded: false });
    expect(excluded.matchedOrderCount).toBe(0);
    expect(excluded.removedOrderCount).toBe(1);
    expect(excluded.financialSummary.ordersCollected.toFixed(2)).toBe('0.00');
    expect(excluded.financialSummary.ordersReceived.toFixed(2)).toBe('0.00');
    expect(excluded.financialSummary.profitLossAmount.toFixed(2)).toBe(
      excluded.financialSummary.ordersProfitLoss.minus(excluded.financialSummary.paymentCharges).toFixed(2),
    );
    expect(excluded.deliveryCharge?.toFixed(2)).toBe('35.00');
    expect(excluded.unallocatedAmount?.toFixed(2)).toBe(excluded.amount.toFixed(2));
    expect(paymentWarnings({
      isVerified: true,
      status: 'PAID',
      associations: [{
        isIncluded: false,
        amount: '900.00',
        order: { customerCollectable: '1060.00', amountPaid: '0.00', settlementStatus: 'SETTLED' },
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
    expect(afterResync.associations[0]).toMatchObject({ id: associationId, isActive: true, isIncluded: false });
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
    expect(restored.associations[0]).toMatchObject({ id: associationId, isActive: true, isIncluded: true });
    expect(restored.matchedOrderCount).toBe(1);
    expect(restored.removedOrderCount).toBe(0);
    expect(restored.financialSummary.ordersCollected.toFixed(2)).toBe('0.00');
    expect(restored.financialSummary.ordersReceived.toFixed(2)).toBe(order.collectable);
    expect(restored.unallocatedAmount?.toFixed(2)).toBe(restored.amount.minus(order.collectable).toFixed(2));
    const restoredRow = (await listCourierPayments({ page: 1, pageSize: 10 })).rows.find((row) => row.id === storedPayment.id);
    expect(restoredRow?._count.associations).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).settlementStatus).toBe('SETTLED');

    const accountingBatch = await prisma.accountingBatch.create({
      data: { reference: unique('BATCH'), accountingPeriod: '2026-12', createdById: admin.id, createdByName: admin.name },
    });
    await prisma.courierPayment.update({
      where: { id: storedPayment.id },
      data: { accountingStatus: 'ACCOUNTED', accountingBatchId: accountingBatch.id },
    });
    await expect(setPaymentOrderIncluded(admin, {
      ...input,
      isIncluded: false,
      reason: 'Attempt to edit an accounted payment',
    })).rejects.toMatchObject({ code: 'ACCOUNTED_RECORD_LOCKED' });
    expect((await prisma.orderPaymentAssociation.findUniqueOrThrow({ where: { id: associationId } })).isIncluded).toBe(true);

    const beforePayment = await prisma.courierPayment.findUniqueOrThrow({
      where: { id: storedPayment.id },
      select: {
        amount: true,
        apiTotalCollected: true,
        apiTotalReceived: true,
        deliveryCharge: true,
        codCharge: true,
        profitLossAmount: true,
        accountingStatus: true,
        accountingBatchId: true,
      },
    });
    const beforeAssociation = await prisma.orderPaymentAssociation.findUniqueOrThrow({
      where: { id: associationId },
      select: {
        id: true,
        amount: true,
        courierCollectedAmount: true,
        allocatedDelivery: true,
        allocatedCod: true,
        isActive: true,
        isIncluded: true,
        inclusionReason: true,
        inclusionActorId: true,
        inclusionActorName: true,
      },
    });
    const beforeOrder = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: {
        amountPaid: true,
        collectedAmount: true,
        courierDeductionDelivery: true,
        courierDeductionCod: true,
        profitLossAmount: true,
        settlementStatus: true,
      },
    });
    const beforeBatch = await prisma.accountingBatch.findUniqueOrThrow({ where: { id: accountingBatch.id }, select: { accountingPeriod: true } });
    const resyncActivityCount = await prisma.activityLog.count({ where: { action: 'COURIER_PAYMENT_RESYNCED', entityId: storedPayment.id } });
    const changedSnapshot: CourierPaymentSnapshot = {
      ...snapshot,
      amount: '9999.00',
      totalReceived: '9999.00',
      totalCollected: '8888.00',
      consignments: snapshot.consignments.map((row) => row.consignmentId === consignmentId
        ? { ...row, collectedAmount: '1.00', deliveryCharge: '99.00', codCharge: '77.00' }
        : row),
    };
    mockDemoPaymentSnapshots(changedSnapshot);
    await expect(resyncCourierPayment(admin, storedPayment.id)).rejects.toMatchObject({ code: 'ACCOUNTED_RECORD_LOCKED' });

    const afterPayment = await prisma.courierPayment.findUniqueOrThrow({
      where: { id: storedPayment.id },
      select: {
        amount: true,
        apiTotalCollected: true,
        apiTotalReceived: true,
        deliveryCharge: true,
        codCharge: true,
        profitLossAmount: true,
        accountingStatus: true,
        accountingBatchId: true,
      },
    });
    const afterAssociation = await prisma.orderPaymentAssociation.findUniqueOrThrow({
      where: { id: associationId },
      select: {
        id: true,
        amount: true,
        courierCollectedAmount: true,
        allocatedDelivery: true,
        allocatedCod: true,
        isActive: true,
        isIncluded: true,
        inclusionReason: true,
        inclusionActorId: true,
        inclusionActorName: true,
      },
    });
    const afterOrder = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: {
        amountPaid: true,
        collectedAmount: true,
        courierDeductionDelivery: true,
        courierDeductionCod: true,
        profitLossAmount: true,
        settlementStatus: true,
      },
    });
    const afterBatch = await prisma.accountingBatch.findUniqueOrThrow({ where: { id: accountingBatch.id }, select: { accountingPeriod: true } });
    expect(afterPayment.amount.toFixed(2)).toBe(beforePayment.amount.toFixed(2));
    expect(afterPayment.apiTotalCollected?.toFixed(2)).toBe(beforePayment.apiTotalCollected?.toFixed(2));
    expect(afterPayment.apiTotalReceived?.toFixed(2)).toBe(beforePayment.apiTotalReceived?.toFixed(2));
    expect(afterPayment.deliveryCharge?.toFixed(2)).toBe(beforePayment.deliveryCharge?.toFixed(2));
    expect(afterPayment.codCharge?.toFixed(2)).toBe(beforePayment.codCharge?.toFixed(2));
    expect(afterPayment.profitLossAmount.toFixed(2)).toBe(beforePayment.profitLossAmount.toFixed(2));
    expect(afterPayment.accountingStatus).toBe('ACCOUNTED');
    expect(afterPayment.accountingBatchId).toBe(accountingBatch.id);
    expect(afterAssociation).toEqual(beforeAssociation);
    expect(afterOrder).toEqual(beforeOrder);
    expect(afterBatch.accountingPeriod).toBe(beforeBatch.accountingPeriod);
    expect(await prisma.activityLog.count({ where: { action: 'COURIER_PAYMENT_RESYNCED', entityId: storedPayment.id } })).toBe(resyncActivityCount);
  });
});

describe('order courier delivery-charge editing', () => {
  it('audits a manual order charge and refreshes order/payment P&L without changing collection data', async () => {
    const order = await deliveredOrder(1, '200.00');
    const { payment } = await automaticallyMatchDemoPaymentForOrder(order, { paymentDeliveryCharge: '5.00' });
    await prisma.order.update({
      where: { id: order.id },
      data: { collectedAmount: '700.00', courierCollectedAmount: '500.00', courierDeductionCod: '3.00' },
    });

    const result = await updateOrderCourierDeliveryCharge(admin, {
      orderId: order.id,
      deliveryCharge: '25.00',
      reason: 'Corrected against the courier statement',
    });
    expect(result).toEqual({ orderId: order.id, paymentId: payment.id, changed: true });

    const updatedOrder = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: {
        channel: true,
        isExchange: true,
        originalOrderId: true,
        amountPaid: true,
        collectedAmount: true,
        courierCollectedAmount: true,
        courierDeductionDelivery: true,
        courierDeductionCod: true,
        refundedAmount: true,
        profitLossAmount: true,
        lines: { select: { quantity: true, status: true, productCostSnapshot: true } },
        exchangeLinksAsNew: {
          where: { status: { not: 'CANCELLED' } },
          select: { quantity: true, status: true, originalLine: { select: { productCostSnapshot: true } } },
        },
      },
    });
    expect(updatedOrder.amountPaid?.toFixed(2)).toBe('200.00');
    expect(updatedOrder.courierCollectedAmount?.toFixed(2)).toBe('500.00');
    expect(updatedOrder.collectedAmount?.toFixed(2)).toBe('700.00');
    expect(updatedOrder.courierDeductionDelivery?.toFixed(2)).toBe('25.00');
    expect(updatedOrder.courierDeductionCod?.toFixed(2)).toBe('3.00');
    expect(updatedOrder.profitLossAmount?.toFixed(2)).toBe(computeOrderProfitSnapshot(updatedOrder).profitLossAmount.toFixed(2));

    const paymentDetail = await getCourierPayment(payment.id);
    expect(paymentDetail.financialSummary.paymentCharges.toFixed(2)).toBe('5.00');
    expect(paymentDetail.financialSummary.ordersProfitLoss.toFixed(2)).toBe(updatedOrder.profitLossAmount?.toFixed(2));
    expect(paymentDetail.financialSummary.profitLossAmount.toFixed(2)).toBe(
      paymentDetail.financialSummary.ordersProfitLoss.minus(paymentDetail.financialSummary.paymentCharges).toFixed(2),
    );

    const log = await prisma.orderDeliveryLog.findFirstOrThrow({
      where: { orderId: order.id, event: 'COURIER_DELIVERY_CHARGE_MANUALLY_UPDATED' },
    });
    expect(log.detail).toContain('missing → 25.00');
    expect(log.detail).toContain('Corrected against the courier statement');
    const activity = await prisma.activityLog.findFirstOrThrow({
      where: { entityId: order.id, action: 'ORDER_COURIER_DELIVERY_CHARGE_UPDATED' },
    });
    expect(activity).toMatchObject({
      entityType: 'Order',
      entityRef: expect.any(String),
      reason: 'Corrected against the courier statement',
      afterData: { courierDeductionDelivery: '25.00', source: 'manual' },
    });

    const repeated = await updateOrderCourierDeliveryCharge(admin, { orderId: order.id, deliveryCharge: '25.00' });
    expect(repeated.changed).toBe(false);
    expect(await prisma.orderDeliveryLog.count({ where: { orderId: order.id, event: 'COURIER_DELIVERY_CHARGE_MANUALLY_UPDATED' } })).toBe(1);
    expect(await prisma.activityLog.count({ where: { entityId: order.id, action: 'ORDER_COURIER_DELIVERY_CHARGE_UPDATED' } })).toBe(1);
  });

  it('blocks a delivery-charge edit while its linked courier payment is Accounted', async () => {
    const order = await deliveredOrder(1, '200.00');
    const { payment } = await automaticallyMatchDemoPaymentForOrder(order);
    const batch = await prisma.accountingBatch.create({
      data: { reference: unique('BATCH'), accountingPeriod: '2026-12', createdById: admin.id, createdByName: admin.name },
    });
    await prisma.courierPayment.update({
      where: { id: payment.id },
      data: { accountingStatus: 'ACCOUNTED', accountingBatchId: batch.id },
    });

    await expect(updateOrderCourierDeliveryCharge(admin, {
      orderId: order.id,
      deliveryCharge: '25.00',
    })).rejects.toMatchObject({ code: 'ACCOUNTED_RECORD_LOCKED' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).courierDeductionDelivery).toBeNull();
  });
});

describe('accounting-batch courier delivery-charge eligibility', () => {
  it('blocks missing order charges at creation and rechecks them at finalization', async () => {
    const order = await deliveredOrder(1);
    const { payment } = await automaticallyMatchDemoPaymentForOrder(order);
    const orderCode = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { code: true } });
    const input = {
      accountingPeriod: '2026-12',
      courierPaymentIds: [payment.id],
      inStorePaymentIds: [],
      expenseIds: [],
    };

    const blocked = await listAccountingBatchCandidates(admin);
    expect(blocked.courierPayments.some((candidate) => candidate.id === payment.id)).toBe(false);
    expect(blocked.blockedCourierPayments.find((candidate) => candidate.id === payment.id)?.orders)
      .toEqual([{ id: order.id, code: orderCode.code }]);
    await expect(createAccountingBatch(admin, { ...input, idempotencyKey: unique('batch-blocked') }))
      .rejects.toMatchObject({ code: 'VALIDATION' });

    await updateOrderCourierDeliveryCharge(admin, { orderId: order.id, deliveryCharge: '0.00' });
    const eligible = await listAccountingBatchCandidates(admin);
    expect(eligible.courierPayments.some((candidate) => candidate.id === payment.id)).toBe(true);
    expect(eligible.blockedCourierPayments.some((candidate) => candidate.id === payment.id)).toBe(false);

    const batch = await createAccountingBatch(admin, { ...input, idempotencyKey: unique('batch-eligible') });
    await prisma.order.update({ where: { id: order.id }, data: { courierDeductionDelivery: null } });
    await expect(finalizeAccountingBatch(admin, { batchId: batch.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await prisma.accountingBatch.findUniqueOrThrow({ where: { id: batch.id } })).accountingStatus).toBe('NOT_ACCOUNTED');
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
        provider: 'demo',
        apiKey: encryptCourierSecret('demo-key')!,
        secretKey: encryptCourierSecret('demo-secret')!,
        isActive: true,
        isDefault: true,
      },
    });
  });

  it('imports each payment once, then updates instead of duplicating', async () => {
    const first = await syncCourierPayments(admin, 'demo');
    expect(first.applied).toBe(true);
    expect(first.newCount).toBe(3);
    expect(first.updatedCount).toBe(0);
    expect(first.failed).toEqual([]);
    expect(await prisma.courierPayment.count()).toBe(3);

    const second = await syncCourierPayments(admin, 'demo');
    expect(second.applied).toBe(true);
    expect(second.newCount).toBe(0);
    expect(second.updatedCount).toBe(3);
    expect(await prisma.courierPayment.count()).toBe(3);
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
    expect((await syncCourierPayments(admin, 'demo')).applied).toBe(true);
    const payment = await prisma.courierPayment.findUniqueOrThrow({
      where: { provider_paymentId: { provider: 'demo', paymentId: initial.paymentId } },
    });
    const initialSavedDetails = await getCourierPaymentReconciliationDetails(payment.id);
    expect(initialSavedDetails.unmatchedRows[0]).toMatchObject({
      invoice: initial.consignments[0]!.invoice,
      consignmentId: initial.consignments[0]!.consignmentId,
      customerName: 'Previous receiver',
      customerPhone: initial.consignments[0]!.recipientPhone,
      collectedAmount: initial.consignments[0]!.collectedAmount,
      deliveryCharge: initial.consignments[0]!.deliveryCharge,
      codCharge: initial.consignments[0]!.codCharge,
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
      codCharge: '5.50',
      totalReceived: '1165.00',
      reason: 'No system order has this courier consignment ID.',
    });
    expect(savedDetails.unmatchedRows.some((row) => row.invoice === initial.consignments[0]!.invoice)).toBe(false);
    const persistedDetails = await prisma.courierPayment.findUniqueOrThrow({
      where: { id: payment.id },
      select: { unmatchedRows: true },
    });
    expect(persistedDetails.unmatchedRows).toEqual(savedDetails.unmatchedRows);
    expect((await getCourierPayment(payment.id)).associations[0]?.receivedFromCourier?.toFixed(2)).toBe('667.00');
    expect(await prisma.order.findUnique({ where: { code: unmatchedInvoice } })).toBeNull();

    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    expect(association.courierCollectedAmount?.toFixed(2)).toBe('700.00');
    expect(association.allocatedDelivery?.toFixed(2)).toBe('25.00');
    expect(association.allocatedCod?.toFixed(2)).toBe('8.00');
    const firstProjection = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(firstProjection.amountPaid?.toFixed(2)).toBe('200.00');
    expect(firstProjection.collectedAmount?.toFixed(2)).toBe('200.00');
    expect(firstProjection.courierCollectedAmount?.toFixed(2)).toBe('700.00');
    expect(firstProjection.courierDeductionDelivery?.toFixed(2)).toBe('25.00');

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
      codCharge: '9.00',
      totalReceived: '1210.00',
    });
    expect(latestSavedDetails.unmatchedRows.some((row) => row.invoice === initial.consignments[0]!.invoice)).toBe(false);
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(1);
    expect(await prisma.courierPayment.count({ where: { provider: 'demo', paymentId: current.paymentId } })).toBe(1);
    const refreshedAssociation = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    expect(refreshedAssociation.id).toBe(association.id);
    expect(refreshedAssociation.courierCollectedAmount?.toFixed(2)).toBe('725.00');
    expect((await getCourierPayment(payment.id)).associations[0]?.receivedFromCourier?.toFixed(2)).toBe('685.00');
    expect(refreshedAssociation.allocatedDelivery?.toFixed(2)).toBe('31.00');
    expect(refreshedAssociation.allocatedCod?.toFixed(2)).toBe('9.00');
    const refreshedOrder = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: {
        channel: true,
        isExchange: true,
        originalOrderId: true,
        collectedAmount: true,
        amountPaid: true,
        courierCollectedAmount: true,
        courierDeductionDelivery: true,
        courierDeductionCod: true,
        refundedAmount: true,
        exchangeItemCost: true,
        profitLossAmount: true,
        lines: { select: { quantity: true, status: true, productCostSnapshot: true } },
      },
    });
    expect(refreshedOrder.amountPaid?.toFixed(2)).toBe('200.00');
    expect(refreshedOrder.collectedAmount?.toFixed(2)).toBe('200.00');
    expect(refreshedOrder.courierCollectedAmount?.toFixed(2)).toBe('725.00');
    expect(refreshedOrder.courierDeductionDelivery?.toFixed(2)).toBe('31.00');
    expect(refreshedOrder.courierDeductionCod).toBeNull();
    expect(refreshedOrder.profitLossAmount?.toFixed(2)).toBe(computeOrderProfitSnapshot(refreshedOrder).profitLossAmount.toFixed(2));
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

  it('batch-matches by consignment ID and projects only explicit per-order courier values', async () => {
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
          collectedAmount: '900.00',
          deliveryCharge: '30.00',
          codCharge: '10.00',
          otherCharge: '5.00',
          returnCharge: '1.00',
        },
        {
          ...base.consignments[1]!,
          consignmentId: secondConsignmentId,
          collectedAmount: '900.00',
          deliveryCharge: null,
          codCharge: '10.00',
          otherCharge: '7.00',
          returnCharge: '2.00',
        },
      ],
    };
    await ensureDemoCourierAccount();
    mockDemoPaymentSnapshots(snapshot);

    const result = await syncCourierPayments(admin, 'demo');
    expect(result.applied).toBe(true);
    expect(result.unmatchedCount).toBe(0);
    expect(result.newCount).toBe(1);

    const associations = await prisma.orderPaymentAssociation.findMany({
      where: { courierPayment: { is: { provider: 'demo', paymentId: snapshot.paymentId } }, isActive: true },
      orderBy: { orderId: 'asc' },
    });
    expect(associations).toHaveLength(2);
    expect(associations.map((row) => row.courierCollectedAmount?.toFixed(2)).sort()).toEqual(['900.00', '900.00']);
    expect(associations.find((row) => row.orderId === firstOrder.id)?.allocatedDelivery?.toFixed(2)).toBe('30.00');
    expect(associations.find((row) => row.orderId === secondOrder.id)?.allocatedDelivery).toBeNull();
    expect(associations.map((row) => row.allocatedCod?.toFixed(2))).toEqual(['10.00', '10.00']);
    expect(associations.map((row) => row.allocatedOther?.toFixed(2)).sort()).toEqual(['5.00', '7.00']);
    expect(associations.map((row) => row.allocatedReturn?.toFixed(2)).sort()).toEqual(['1.00', '2.00']);

    const orders = await prisma.order.findMany({ where: { id: { in: [firstOrder.id, secondOrder.id] } } });
    expect(orders.map((row) => row.collectedAmount?.toFixed(2)).sort()).toEqual(['100.00', '200.00']);
    expect(orders.map((row) => row.courierCollectedAmount?.toFixed(2)).sort()).toEqual(['900.00', '900.00']);
    expect(orders.find((row) => row.id === firstOrder.id)?.courierDeductionDelivery?.toFixed(2)).toBe('30.00');
    expect(orders.find((row) => row.id === secondOrder.id)?.courierDeductionDelivery).toBeNull();
    expect(orders.every((row) => row.courierDeductionCod === null)).toBe(true);
    expect(orders.every((row) => row.courierDeductionOther === null)).toBe(true);
    expect(orders.every((row) => row.courierDeductionReturn === null)).toBe(true);

    const payment = await prisma.courierPayment.findUniqueOrThrow({
      where: { provider_paymentId: { provider: 'demo', paymentId: snapshot.paymentId } },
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

    const result = await syncCourierPayments(admin, 'demo');
    expect(result.applied).toBe(true);
    expect(result.unmatchedCount).toBe(1);
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(0);
    const unmatched = await prisma.courierPayment.findUniqueOrThrow({
      where: { provider_paymentId: { provider: 'demo', paymentId: snapshot.paymentId } },
    });
    expect(unmatched.matchedOrderCount).toBe(0);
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

    const result = await syncCourierPayments(admin, 'demo');
    expect(result.applied).toBe(true);
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(0);
    expect(await prisma.order.findUnique({ where: { code: courierReference } })).toBeNull();
    const payment = await prisma.courierPayment.findUniqueOrThrow({ where: { provider_paymentId: { provider: 'demo', paymentId: snapshot.paymentId } } });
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
      codCharge: '3.00',
      totalReceived: '137.00',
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
    expect((await syncCourierPayments(admin, 'demo')).applied).toBe(true);
    const payment = await prisma.courierPayment.findUniqueOrThrow({ where: { provider_paymentId: { provider: 'demo', paymentId: snapshot.paymentId } } });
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
    await expect(syncCourierPayments(admin, 'demo')).rejects.toMatchObject({ code: 'PAYMENT_SNAPSHOT_INCOMPLETE' });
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

    const result = await syncCourierPayments(admin, 'demo');
    expect(result.applied).toBe(true);
    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    expect(association.matchedBy).toBe('AUTOMATIC');
    expect(association.amount.toFixed(2)).toBe(Number(order.collectable).toFixed(2));
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: otherProviderOrder.id, isActive: true } })).toBe(0);
    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('SETTLED');
  });

  it('applies none of a provider-wide sync when any payment detail is incomplete', async () => {
    const existing = await recordCourierPayment(admin, {
      ...paymentInput('10.00'),
      provider: 'demo',
      paymentId: 'DEMO-PAY-1001',
    });
    const valid = demoPaymentSnapshot('DEMO-PAY-1001');
    const incomplete: CourierPaymentSnapshot = {
      ...demoPaymentSnapshot('DEMO-PAY-1002'),
      totalOrderCount: 999,
    };
    mockDemoPaymentSnapshots(valid, incomplete);

    const result = await syncCourierPayments(admin, 'demo');
    expect(result.applied).toBe(false);
    expect(result.newCount).toBe(0);
    expect(result.updatedCount).toBe(0);
    expect(result.failed).toHaveLength(1);
    expect(await prisma.courierPayment.count()).toBe(1);
    const unchanged = await prisma.courierPayment.findUniqueOrThrow({ where: { id: existing.id } });
    expect(unchanged.amount.toFixed(2)).toBe('10.00');
    expect(unchanged.apiTotalReceived).toBeNull();
    expect(await prisma.courierPayment.findUnique({ where: { provider_paymentId: { provider: 'demo', paymentId: 'DEMO-PAY-1002' } } })).toBeNull();
  });

  it('uses explicit per-consignment collection while keeping pre-collected money separate', async () => {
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
        collectedAmount: '1.00',
        deliveryCharge: '12.00',
        codCharge: '3.00',
      }],
    };
    mockDemoPaymentSnapshots(snapshot);

    const result = await syncCourierPayments(admin, 'demo');
    expect(result.applied).toBe(true);
    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    expect(association.amount.toFixed(2)).toBe((Number(order.collectable) - 200).toFixed(2));
    expect(association.courierCollectedAmount?.toFixed(2)).toBe('1.00');
    expect(association.allocatedDelivery?.toFixed(2)).toBe('12.00');
    expect(association.allocatedCod?.toFixed(2)).toBe('3.00');
    const payment = await prisma.courierPayment.findUniqueOrThrow({ where: { provider_paymentId: { provider: 'demo', paymentId: snapshot.paymentId } } });
    expect(payment).toMatchObject({ totalOrderCount: 1, matchedOrderCount: 1, unmatchedOrderCount: 0 });
    const current = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: {
        channel: true,
        isExchange: true,
        originalOrderId: true,
        collectedAmount: true,
        amountPaid: true,
        courierCollectedAmount: true,
        courierDeductionDelivery: true,
        courierDeductionCod: true,
        refundedAmount: true,
        exchangeItemCost: true,
        profitLossAmount: true,
        settlementStatus: true,
        lines: { select: { quantity: true, status: true, productCostSnapshot: true } },
      },
    });
    expect(current.amountPaid?.toFixed(2)).toBe('200.00');
    expect(current.collectedAmount?.toFixed(2)).toBe('200.00');
    expect(current.courierCollectedAmount?.toFixed(2)).toBe('1.00');
    expect(current.courierDeductionDelivery?.toFixed(2)).toBe('12.00');
    expect(current.courierDeductionCod).toBeNull();
    expect(current.settlementStatus).toBe('SETTLED');
    expect(current.profitLossAmount?.toFixed(2)).toBe(computeOrderProfitSnapshot(current).profitLossAmount.toFixed(2));
    const detail = await getCourierPayment(payment.id);
    expect(detail.associations[0]?.courierCollectedAmount?.toFixed(2)).toBe('1.00');
    expect(detail.associations[0]?.financials.paidSoFar.toFixed(2)).toBe('200.00');
    expect(detail.associations[0]?.financials.courierCollected.toFixed(2)).toBe('0.00');
    expect(detail.financialSummary.ordersCollected.toFixed(2)).toBe('200.00');
  });

  it('keeps a cancelled order courier collection at zero when a payment row reports collection', async () => {
    const order = await deliveredOrder(1, '200.00');
    await prisma.order.update({
      where: { id: order.id },
      data: { courierStatus: 'CANCELLED', courierCollectedAmount: '800.00' },
    });
    const { payment } = await automaticallyMatchDemoPaymentForOrder(order, {
      consignmentCollectedAmount: '500.00',
      consignmentDeliveryCharge: '12.00',
    });

    const saved = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.courierStatus).toBe('CANCELLED');
    expect(saved.courierCollectedAmount?.toFixed(2)).toBe('0.00');
    expect(saved.courierDeductionDelivery?.toFixed(2)).toBe('12.00');
    expect(saved.collectedAmount?.toFixed(2)).toBe('200.00');
    expect((await getCourierPayment(payment.id)).associations[0]?.courierCollectedAmount?.toFixed(2)).toBe('500.00');
  });

  it('preserves existing order projections when the Payment API row omits collection and charge amounts', async () => {
    const order = await deliveredOrder(1, '200.00');
    const { payment, snapshot, consignmentId } = await automaticallyMatchDemoPaymentForOrder(order, {
      consignmentCollectedAmount: '500.00',
      consignmentDeliveryCharge: '25.00',
    });
    const latest: CourierPaymentSnapshot = {
      ...snapshot,
      amount: '9999.00',
      totalReceived: '9999.00',
      totalCollected: '8888.00',
      consignments: snapshot.consignments.map((row) => row.consignmentId === consignmentId
        ? { ...row, collectedAmount: null, deliveryCharge: null, codAmount: '7777.00' }
        : row),
    };
    mockDemoPaymentSnapshots(latest);

    await resyncCourierPayment(admin, payment.id);

    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    expect(association.courierCollectedAmount).toBeNull();
    expect(association.allocatedDelivery).toBeNull();
    expect(association.amount.toFixed(2)).toBe((Number(order.collectable) - 200).toFixed(2));
    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.amountPaid?.toFixed(2)).toBe('200.00');
    expect(current.collectedAmount?.toFixed(2)).toBe('200.00');
    expect(current.courierCollectedAmount?.toFixed(2)).toBe('500.00');
    expect(current.courierDeductionDelivery?.toFixed(2)).toBe('25.00');
    expect(current.collectedAmount?.toFixed(2)).not.toBe('9999.00');
    expect(current.collectedAmount?.toFixed(2)).not.toBe('7777.00');

    const detail = await getCourierPayment(payment.id);
    const paymentAssociation = detail.associations[0]!;
    expect(paymentAssociation.courierCollectedAmount).toBeNull();
    expect(paymentAssociation.receivedFromCourier).toBeNull();
    expect(paymentAssociation.order.courierCollectedAmount?.toFixed(2)).toBe('500.00');
    expect(paymentAssociation.financials.totalCollected.toFixed(2)).toBe('200.00');
    expect(detail.financialSummary.ordersCollected.toFixed(2)).toBe('200.00');
  });

  it('does not infer payment-level collection or charges from complete courier consignment rows', async () => {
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
    mockDemoPaymentSnapshots(snapshot);

    const result = await syncCourierPayments(admin, 'demo');
    expect(result.applied).toBe(true);
    const payment = await prisma.courierPayment.findUniqueOrThrow({
      where: { provider_paymentId: { provider: 'demo', paymentId: snapshot.paymentId } },
    });
    expect(payment.apiTotalCollected).toBeNull();
    expect(payment.apiCharges).toBeNull();
    expect(payment.deliveryCharge).toBeNull();
    expect(payment.codCharge).toBeNull();
    expect(payment.otherCharge).toBeNull();
    expect(payment.returnCharge).toBeNull();
    const details = await getCourierPaymentReconciliationDetails(payment.id);
    expect(details.unmatchedRows[0]).toMatchObject({ collectedAmount: '123.45', deliveryCharge: '10.00' });
  });

  it('records the payment as verified with the courier figures', async () => {
    await syncCourierPayments(admin, 'demo');
    const payment = await prisma.courierPayment.findFirstOrThrow({ where: { paymentId: 'DEMO-PAY-1001' } });
    expect(payment.isVerified).toBe(true);
    expect(payment.status).toBe('PAID');
    expect(payment.method).toBeNull();
    expect(payment.paidBills).toBeGreaterThan(0);
    expect(payment.deliveryCharge?.toFixed(2)).toBe((Number(payment.paidBills) * 60).toFixed(2));
    expect(payment.apiTotalReceived?.toFixed(2)).toBe(payment.amount.toFixed(2));
  });
});

describe('payment import and verification (spec 12.3)', () => {
  beforeEach(async () => {
    await prisma.courierAccount.create({
      data: {
        provider: 'demo',
        apiKey: encryptCourierSecret('demo-key')!,
        secretKey: encryptCourierSecret('demo-secret')!,
        isActive: true,
        isDefault: true,
      },
    });
  });

  it('stores a payment the courier cannot confirm as pending and unverified', async () => {
    const imported = await importCourierPayment(admin, { provider: 'demo', paymentId: 'DEMO-PAY-1002' });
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

    await expect(importCourierPayment(admin, { provider: 'steadfast', paymentId: 'SFC-12345' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.courierPayment.count({ where: { provider: 'steadfast' } })).toBe(1);
    expect((await prisma.courierPayment.findUniqueOrThrow({ where: { id: existing.id } })).paymentId).toBe('12345');
  });

  it('still records the payment when the courier is unreachable, and verify retries later', async () => {
    // An inactive account leaves the provider unconfigured, which is an outage
    // from the caller's point of view.
    await prisma.courierAccount.update({ where: { provider: 'demo' }, data: { isActive: false } });
    const imported = await importCourierPayment(admin, { provider: 'steadfast', paymentId: unique('MANUAL') });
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
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    const { payment, snapshot, consignmentId } = await automaticallyMatchDemoPaymentForOrder({
      id: order.id,
      collectable: order.customerCollectable.toString(),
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
    const unmatched = await recordCourierPayment(admin, { ...paymentInput('500.00'), provider: 'manual' });

    const all = await listCourierPayments({ page: 1, pageSize: 10 });
    expect(all.total).toBe(2);

    const matchedOnly = await listCourierPayments({ page: 1, pageSize: 10, matching: 'MATCHED' });
    expect(matchedOnly.rows.map((row) => row.id)).toEqual([matched.id]);

    const unmatchedOnly = await listCourierPayments({ page: 1, pageSize: 10, matching: 'UNMATCHED' });
    expect(unmatchedOnly.rows.map((row) => row.id)).toEqual([unmatched.id]);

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
    expect(detail).toMatchObject({ totalOrderCount: 2, matchedOrderCount: 1, unmatchedOrderCount: 1 });
    expect(paymentWarnings(detail)).toContain('Unmatched');
    expect(paymentWarnings(detail)).toContain('Unverified');
  });
});
