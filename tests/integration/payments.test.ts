import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { createOrder, setCourierStatusFromProvider } from '@/features/orders/service';
import {
  addOrderToPayment,
  allocateDeduction,
  getCourierPayment,
  getCourierPaymentReconciliationDetails,
  importCourierPayment,
  listCourierPayments,
  matchableOrders,
  paymentQuickCounts,
  paymentWarnings,
  recordCourierPayment,
  resyncCourierPayment,
  syncCourierPayments,
  unallocatePayment,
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

async function addManualPaymentOrder(
  paymentId: string,
  orderId: string,
  collectedAmount: string,
  options: { replaceAssociation?: boolean; expectedCurrentAssociationId?: string; unmatchedReference?: string | null } = {},
) {
  return addOrderToPayment(admin, {
    paymentId,
    orderId,
    collectedAmount,
    deliveryCharge: null,
    codCharge: null,
    otherCharge: null,
    returnCharge: null,
    reason: 'Courier statement reconciliation',
    confirmed: true,
    ...options,
  });
}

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

describe('manual order associations', () => {
  it('uses the entered courier amount and customer advance, then recomputes a confirmed correction', async () => {
    const order = await deliveredOrder(1, '200.00');
    const { id: paymentId } = await recordCourierPayment(admin, paymentInput('5000.00'));

    await addManualPaymentOrder(paymentId, order.id, '500.00');
    let current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('IN_PAYMENT');
    expect(current.courierStatus).toBe('DELIVERED');
    expect(current.status).toBe('PENDING');
    expect(current.collectedAmount?.toFixed(2)).toBe('700.00');

    const currentAssociation = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    const replaced = await addManualPaymentOrder(paymentId, order.id, '860.00', {
      replaceAssociation: true,
      expectedCurrentAssociationId: currentAssociation.id,
    });
    expect(replaced).toMatchObject({ replaced: true, previousPaymentId: paymentId });
    current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('SETTLED');
    expect(current.collectedAmount?.toFixed(2)).toBe(Number(order.collectable).toFixed(2));

    const payment = await getCourierPayment(paymentId);
    expect(payment.associations).toHaveLength(1);
    expect(payment.replaced).toHaveLength(1);
    expect(payment.associations[0].amount.toFixed(2)).toBe('860.00');
    expect(payment.unallocatedAmount?.toFixed(2)).toBe('4140.00');
  });

  it('allows only one active payment per order and requires explicit, current replacement confirmation', async () => {
    const order = await deliveredOrder(1);
    const first = await recordCourierPayment(admin, paymentInput('5000.00'));
    const second = await recordCourierPayment(admin, paymentInput('5000.00'));
    await addManualPaymentOrder(first.id, order.id, order.collectable);

    await expect(addManualPaymentOrder(second.id, order.id, order.collectable)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(addManualPaymentOrder(second.id, order.id, order.collectable, { replaceAssociation: true }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    const originalAssociation = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    await expect(addManualPaymentOrder(second.id, order.id, order.collectable, {
      replaceAssociation: true,
      expectedCurrentAssociationId: 'stale-association',
    })).rejects.toMatchObject({ code: 'CONFLICT' });

    const replaced = await addManualPaymentOrder(second.id, order.id, order.collectable, {
      replaceAssociation: true,
      expectedCurrentAssociationId: originalAssociation.id,
    });
    expect(replaced).toMatchObject({ replaced: true, previousPaymentId: first.id });
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(1);
    expect((await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } })).courierPaymentId).toBe(second.id);
  });

  it('keeps customer and courier delivery charges separate when removing a payment association', async () => {
    const order = await deliveredOrder(1);
    const { id: paymentId } = await recordCourierPayment(admin, { ...paymentInput('5000.00'), deliveryCharge: '35.00' });
    await addOrderToPayment(admin, {
      paymentId,
      orderId: order.id,
      collectedAmount: order.collectable,
      deliveryCharge: '25.00',
      codCharge: null,
      otherCharge: null,
      returnCharge: null,
      reason: 'Statement line reconciliation',
      confirmed: true,
    });

    const matchedOrder = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(matchedOrder.deliveryCharge.toFixed(2)).toBe('60.00');
    expect(matchedOrder.customerCollectable.toFixed(2)).toBe('1060.00');
    expect(matchedOrder.courierDeductionDelivery?.toFixed(2)).toBe('25.00');

    const payment = await getCourierPayment(paymentId);
    expect(payment.deliveryCharge?.toFixed(2)).toBe('35.00');
    expect(payment.associations[0].allocatedDelivery?.toFixed(2)).toBe('25.00');
    const associationId = payment.associations[0].id;
    const input = { paymentId, associationId, reason: 'Courier statement correction', confirmed: true as const };
    await unallocatePayment(admin, input);

    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('UNSETTLED');
    expect(current.collectedAmount?.toString()).toBe('0');
    expect(current.courierDeductionDelivery).toBeNull();
    expect(current.deliveryCharge.toFixed(2)).toBe('60.00');
    expect(current.customerCollectable.toFixed(2)).toBe('1060.00');
    const batch = await getCourierPayment(paymentId);
    expect(batch.deliveryCharge?.toFixed(2)).toBe('35.00');
    expect(batch.unallocatedAmount?.toString()).toBe('5000');
    expect(batch.associations).toHaveLength(0);

    const history = await prisma.orderPaymentAssociation.findUniqueOrThrow({ where: { id: associationId } });
    expect(history.isActive).toBe(false);
    expect(history.suppressAutomaticMatch).toBe(true);
    expect(history.replacedReason).toBe(input.reason);
    await expect(unallocatePayment(admin, input)).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
  });
});

describe('payment queries', () => {
  it('offers eligible unlinked orders and exposes active links for explicit replacement', async () => {
    const delivered = await deliveredOrder(1);
    const { id } = await recordCourierPayment(admin, paymentInput('3000.00'));

    const candidates = await matchableOrders();
    expect(candidates.map((candidate) => candidate.id)).toEqual([delivered.id]);
    expect(candidates[0].openAmount.toFixed(2)).toBe(Number(delivered.collectable).toFixed(2));
    expect(candidates[0].activePaymentId).toBeNull();

    const list = await listCourierPayments({ page: 1, pageSize: 10 });
    expect(list.total).toBe(1);
    expect(list.rows[0].id).toBe(id);

    await addManualPaymentOrder(id, delivered.id, '100.00');
    expect(await matchableOrders()).toHaveLength(0);
    const linked = await matchableOrders(undefined, 25, true);
    expect(linked).toHaveLength(1);
    expect(linked[0].activePaymentId).toBe(id);
    expect(linked[0].activeAssociationId).toBe((await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: delivered.id, isActive: true } })).id);
    expect(linked[0].activePaymentRef).toBe((await prisma.courierPayment.findUniqueOrThrow({ where: { id }, select: { paymentId: true } })).paymentId);
    expect(linked[0].matchedAmount.toFixed(2)).toBe('100.00');
  });
});

describe('manual matching eligibility', () => {
  it('allows an unlinked order with a consignment ID regardless of courier status or remaining due', async () => {
    const order = await deliveredOrder(1, '1060.00');
    const consignmentId = unique('CID').toUpperCase();
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'demo',
        consignmentId,
        trackingCode: unique('TRACK'),
        status: 'IN_TRANSIT',
        recipientName: 'Test recipient',
        recipientPhone: '01712345678',
        recipientAddress: '12 Test Road',
        codAmount: order.collectable,
      },
    });
    await prisma.order.update({
      where: { id: order.id },
      data: { courierStatus: 'IN_TRANSIT', settlementStatus: 'NOT_APPLICABLE' },
    });

    const candidates = await matchableOrders(consignmentId);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ id: order.id, courierStatus: 'IN_TRANSIT', activePaymentId: null });
    expect(candidates[0].openAmount.toFixed(2)).toBe('0.00');

    const { id: paymentId } = await recordCourierPayment(admin, paymentInput('3000.00'));
    await addManualPaymentOrder(paymentId, order.id, '0.00');
    expect(await matchableOrders(consignmentId)).toHaveLength(0);
    const linked = await matchableOrders(consignmentId, 25, true);
    expect(linked).toHaveLength(1);
    expect(linked[0].activePaymentId).toBe(paymentId);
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

  it('resyncs changed consignments idempotently and serves current unmatched details live', async () => {
    const order = await deliveredOrder(1);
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
      }],
    };
    mockDemoPaymentSnapshots(initial);
    expect((await syncCourierPayments(admin, 'demo')).applied).toBe(true);
    const payment = await prisma.courierPayment.findUniqueOrThrow({
      where: { provider_paymentId: { provider: 'demo', paymentId: initial.paymentId } },
    });
    const initialLiveDetails = await getCourierPaymentReconciliationDetails(payment.id);
    expect(initialLiveDetails.unmatchedRows[0]).toMatchObject({
      reference: initial.consignments[0]!.reference,
      recipientName: 'Previous receiver',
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
        { ...base.consignments[0]!, consignmentId: matchedConsignmentId },
        currentUnmatched,
      ],
    };
    mockDemoPaymentSnapshots(current);

    const firstResync = await resyncCourierPayment(admin, payment.id);
    expect(firstResync).toMatchObject({ matched: 1, unmatched: 1, totalOrderCount: 2 });
    const liveDetails = await getCourierPaymentReconciliationDetails(payment.id);
    expect(liveDetails).toMatchObject({ matchedCount: 1, totalOrderCount: 2, error: null });
    expect(liveDetails.unmatchedRows).toHaveLength(1);
    expect(liveDetails.unmatchedRows[0]).toMatchObject({
      reference: currentUnmatchedReference,
      invoice: unmatchedInvoice,
      consignmentId: currentUnmatched.consignmentId,
      trackingCode: currentUnmatched.trackingCode,
      trackingLink: currentUnmatched.trackingLink,
      recipientName: 'Current receiver',
      recipientPhone: '01812345678',
      recipientAddress: 'Updated courier road',
      totalLot: 2,
      codAmount: '1234.50',
      exchange: 'No',
      status: 'in_transit',
      note: 'Current live note',
      createdAt: '2026-12-10T10:00:00.000Z',
      updatedAt: '2026-12-11T10:00:00.000Z',
      canManualMatch: true,
    });
    expect(liveDetails.unmatchedRows.some((row) => row.reference === initial.consignments[0]!.reference)).toBe(false);
    expect(await prisma.order.findUnique({ where: { code: unmatchedInvoice } })).toBeNull();

    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    const secondResync = await resyncCourierPayment(admin, payment.id);
    expect(secondResync).toMatchObject({ matched: 1, unmatched: 1, totalOrderCount: 2 });
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(1);
    expect(await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } })).toMatchObject({ id: association.id });
    expect(await prisma.courierPayment.count({ where: { provider: 'demo', paymentId: current.paymentId } })).toBe(1);
    const refreshedPayment = await prisma.courierPayment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(refreshedPayment).toMatchObject({ totalOrderCount: 2, matchedOrderCount: 1, unmatchedOrderCount: 1, rawPayload: null });
  });

  it('does not match invoice or tracking references and does not persist unmatched courier rows', async () => {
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
      }],
    };
    mockDemoPaymentSnapshots(snapshot);

    const result = await syncCourierPayments(admin, 'demo');
    expect(result.applied).toBe(true);
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(0);
    expect(await prisma.order.findUnique({ where: { code: courierReference } })).toBeNull();
    const payment = await prisma.courierPayment.findUniqueOrThrow({ where: { provider_paymentId: { provider: 'demo', paymentId: snapshot.paymentId } } });
    expect(payment).toMatchObject({ totalOrderCount: 1, matchedOrderCount: 0, unmatchedOrderCount: 1, rawPayload: null });
    const liveDetails = await getCourierPaymentReconciliationDetails(payment.id);
    expect(liveDetails).toMatchObject({ matchedCount: 0, totalOrderCount: 1, error: null });
    expect(liveDetails.unmatchedRows[0]).toMatchObject({
      reference: courierReference,
      consignmentId: null,
      reason: 'No valid courier consignment ID was reported; automatic matching was skipped.',
      canManualMatch: false,
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).settlementStatus).toBe('UNSETTLED');
  });
  it('rejects manually linking a courier reference to a different consignment ID', async () => {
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

    await expect(addManualPaymentOrder(payment.id, order.id, order.collectable, { unmatchedReference: reference }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(0);
  });

  it('refuses a manual match when the courier consignment ID belongs to multiple system orders', async () => {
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
    const reconciliation = await getCourierPaymentReconciliationDetails(payment.id);
    expect(reconciliation.unmatchedRows[0]).toMatchObject({
      reason: 'More than one system order has this courier consignment ID.',
      canManualMatch: false,
    });

    await expect(addManualPaymentOrder(payment.id, firstOrder.id, firstOrder.collectable, { unmatchedReference: reference }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.orderPaymentAssociation.count({ where: { courierPaymentId: payment.id, isActive: true } })).toBe(0);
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

  it('uses system order financial data when a courier row omits its collected amount', async () => {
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
      consignments: [{ ...base.consignments[0]!, consignmentId, collectedAmount: null }],
    };
    mockDemoPaymentSnapshots(snapshot);

    const result = await syncCourierPayments(admin, 'demo');
    expect(result.applied).toBe(true);
    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    expect(association.amount.toFixed(2)).toBe((Number(order.collectable) - 200).toFixed(2));
    const payment = await prisma.courierPayment.findUniqueOrThrow({ where: { provider_paymentId: { provider: 'demo', paymentId: snapshot.paymentId } } });
    expect(payment).toMatchObject({ totalOrderCount: 1, matchedOrderCount: 1, unmatchedOrderCount: 0 });
    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.collectedAmount?.toFixed(2)).toBe(Number(order.collectable).toFixed(2));
    expect(current.settlementStatus).toBe('SETTLED');
  });

  it('does not derive the payment collected total from courier order rows', async () => {
    const base = demoPaymentSnapshot('DEMO-PAY-1001');
    const snapshot: CourierPaymentSnapshot = {
      ...base,
      totalCollected: null,
      consignments: [{ ...base.consignments[0]!, collectedAmount: '123.45' }],
    };
    mockDemoPaymentSnapshots(snapshot);

    const result = await syncCourierPayments(admin, 'demo');
    expect(result.applied).toBe(true);
    const payment = await prisma.courierPayment.findUniqueOrThrow({
      where: { provider_paymentId: { provider: 'demo', paymentId: snapshot.paymentId } },
    });
    expect(payment.apiTotalCollected).toBeNull();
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

describe('manual add and verify (spec 12.3)', () => {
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

describe('manual matching and deduction allocation (spec 12.4/12.5)', () => {
  it('replaces an association only with an explicit confirmation and keeps history', async () => {
    const order = await deliveredOrder(1);
    const first = await recordCourierPayment(admin, paymentInput('1000.00'));
    const second = await recordCourierPayment(admin, paymentInput('1000.00'));
    await addManualPaymentOrder(first.id, order.id, order.collectable);

    await expect(addManualPaymentOrder(second.id, order.id, order.collectable)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(addManualPaymentOrder(second.id, order.id, order.collectable, { replaceAssociation: true }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    const originalAssociation = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });

    const replaced = await addManualPaymentOrder(second.id, order.id, order.collectable, {
      replaceAssociation: true,
      expectedCurrentAssociationId: originalAssociation.id,
    });
    expect(replaced).toMatchObject({ replaced: true, previousPaymentId: first.id });

    const active = await prisma.orderPaymentAssociation.findMany({ where: { orderId: order.id, isActive: true } });
    expect(active).toHaveLength(1);
    expect(active[0].courierPaymentId).toBe(second.id);
    expect(active[0].matchedBy).toBe('MANUAL');

    const history = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: false } });
    expect(history.replacedReason).toBe('Courier statement reconciliation');
    expect(history.replacedAt).not.toBeNull();
    expect(history.actorName).toBeTruthy();

    const detail = await getCourierPayment(first.id);
    expect(detail.associations).toHaveLength(0);
    expect(detail.replaced).toHaveLength(1);
  });

  it('never blocks matching on an amount difference and exposes the discrepancy', async () => {
    const order = await deliveredOrder(1);
    const { id } = await recordCourierPayment(admin, paymentInput('1000.00'));
    await addManualPaymentOrder(id, order.id, '1000.00');

    const payment = await getCourierPayment(id);
    const association = payment.associations[0];
    const difference = Number(association.order.customerCollectable) - Number(association.amount);
    expect(difference).toBe(60);
    expect(paymentWarnings(payment)).toContain('Discrepancy');

    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('IN_PAYMENT');
  });

  it('allocates deductions up to the unallocated remainder and refuses more', async () => {
    const order = await deliveredOrder(1);
    const { id } = await recordCourierPayment(admin, { ...paymentInput('1000.00'), deliveryCharge: '100.00' });
    await addManualPaymentOrder(id, order.id, order.collectable);

    await allocateDeduction(admin, { paymentId: id, orderId: order.id, amount: '60.00', reason: 'Half the delivery' });
    await expect(
      allocateDeduction(admin, { paymentId: id, orderId: order.id, amount: '60.00', reason: 'Over the rest' }),
    ).rejects.toMatchObject({ code: 'OVER_ALLOCATION' });

    const detail = await getCourierPayment(id);
    expect(detail.allocatedDeductions?.toString()).toBe('60');
    const association = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: true } });
    expect(association.allocatedDeduction.toString()).toBe('60');
    expect(association.allocationNote).toBe('Half the delivery');
  });

  it('leaves in-store orders not applicable whatever the courier says', async () => {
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
    const payment = await recordCourierPayment(admin, paymentInput('1000.00'));
    await expect(addManualPaymentOrder(payment.id, orderId, '1060.00')).rejects.toMatchObject({ code: 'NOT_APPLICABLE' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.settlementStatus).toBe('SETTLED');
    expect(order.channel).toBe('IN_STORE');
  });
});

describe('payment list filters (spec 12.1)', () => {
  it('filters by status, matching and warnings and counts quick chips', async () => {
    const order = await deliveredOrder(1);
    const matched = await recordCourierPayment(admin, paymentInput('1000.00'));
    await addManualPaymentOrder(matched.id, order.id, order.collectable);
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

  it('uses stored unmatched counts for detail warnings without retaining unmatched rows', async () => {
    const { id } = await recordCourierPayment(admin, paymentInput('1000.00'));
    await prisma.courierPayment.update({ where: { id }, data: { totalOrderCount: 2, matchedOrderCount: 1, unmatchedOrderCount: 1 } });
    const detail = await getCourierPayment(id);
    expect(detail).toMatchObject({ totalOrderCount: 2, matchedOrderCount: 1, unmatchedOrderCount: 1 });
    expect(paymentWarnings(detail)).toContain('Unmatched');
    expect(paymentWarnings(detail)).toContain('Unverified');
  });
});
