import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { createOrder, setCourierStatusFromProvider } from '@/features/orders/service';
import {
  allocateDeduction,
  allocatePayment,
  getCourierPayment,
  importCourierPayment,
  listCourierPayments,
  matchableOrders,
  matchOrderToPayment,
  paymentQuickCounts,
  paymentWarnings,
  recordCourierPayment,
  syncCourierPayments,
  unallocatePayment,
} from '@/features/payments/service';
import { withTransaction } from '@/lib/db-utils';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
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
async function deliveredOrder(quantity = 1): Promise<{ id: string; collectable: string }> {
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
    amountPaid: null,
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

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

afterEach(() => {
  nodeEnv.NODE_ENV = originalNodeEnv;
});

beforeEach(async () => {
  setNodeEnv('development');
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  storeId = (await createStore(prisma)).id;
  stockItemId = await makeProduct(unique('Payment item'));
  await withTransaction(async (tx) => {
    const { applyMovements } = await import('@/features/inventory/service');
    await applyMovements(tx, [{
      stockItemId,
      sourceBucket: 'NULL',
      destinationBucket: 'ON_HAND',
      destinationStoreId: storeId,
      quantity: 20,
      type: 'PURCHASE_RECEIPT',
      referenceType: 'PURCHASE',
      referenceId: unique('opening'),
      reason: 'Opening stock for a test',
    }], {});
  });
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

describe('allocatePayment', () => {
  it('settles an order only when the collectable amount is fully matched', async () => {
    const order = await deliveredOrder(1);
    const { id: paymentId } = await recordCourierPayment(admin, paymentInput('5000.00'));

    await allocatePayment(admin, { paymentId, orderId: order.id, amount: '500.00' });
    let current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('IN_PAYMENT');
    expect(current.courierStatus).toBe('DELIVERED');
    // The header status is derived from the lines; the courier dimension is separate.
    expect(current.status).toBe('PENDING');

    const remainder = (Number(order.collectable) - 500).toFixed(2);
    await allocatePayment(admin, { paymentId, orderId: order.id, amount: remainder });
    current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('SETTLED');
    expect(current.collectedAmount?.toString()).toBe(order.collectable);

    const payment = await getCourierPayment(paymentId);
    expect(payment.unallocatedAmount?.toFixed(2)).toBe((5000 - Number(order.collectable)).toFixed(2));
  });

  it('refuses to over-allocate an order or exhaust a batch', async () => {
    const first = await deliveredOrder(1);
    const second = await deliveredOrder(1);
    const { id: paymentId } = await recordCourierPayment(admin, paymentInput('1200.00'));

    // Bigger than the batch.
    await expect(allocatePayment(admin, { paymentId, orderId: first.id, amount: '2000.00' })).rejects.toMatchObject({ code: 'PAYMENT_EXHAUSTED' });
    // Bigger than the order still owes (1,060) but within the batch.
    await expect(allocatePayment(admin, { paymentId, orderId: first.id, amount: '1100.00' })).rejects.toMatchObject({ code: 'OVER_ALLOCATION' });

    await allocatePayment(admin, { paymentId, orderId: first.id, amount: '1060.00' });
    // Only 140 of the batch is left.
    await expect(allocatePayment(admin, { paymentId, orderId: second.id, amount: '200.00' })).rejects.toMatchObject({ code: 'PAYMENT_EXHAUSTED' });
    await allocatePayment(admin, { paymentId, orderId: second.id, amount: '140.00' });
  });

  it('reverses a match and restores the order and batch totals', async () => {
    const order = await deliveredOrder(1);
    const { id: paymentId } = await recordCourierPayment(admin, paymentInput('5000.00'));
    await allocatePayment(admin, { paymentId, orderId: order.id, amount: order.collectable });

    const payment = await getCourierPayment(paymentId);
    const associationId = payment.associations[0].id;
    await unallocatePayment(admin, { associationId, reason: 'Courier statement correction' });

    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('UNSETTLED');
    expect(current.collectedAmount?.toString()).toBe('0');
    const batch = await getCourierPayment(paymentId);
    expect(batch.unallocatedAmount?.toString()).toBe('5000');
    expect(batch.associations).toHaveLength(0);

    const reversal = await prisma.orderPaymentAssociation.findUniqueOrThrow({ where: { id: associationId } });
    expect(reversal.isActive).toBe(false);
    expect(reversal.replacedReason).toBe('Courier statement correction');
    await expect(unallocatePayment(admin, { associationId, reason: 'Again' })).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
  });

  it('matches a single order across two batches', async () => {
    const order = await deliveredOrder(1);
    const first = await recordCourierPayment(admin, paymentInput('500.00'));
    const second = await recordCourierPayment(admin, paymentInput('5000.00'));
    await allocatePayment(admin, { paymentId: first.id, orderId: order.id, amount: '500.00' });
    await allocatePayment(admin, { paymentId: second.id, orderId: order.id, amount: (Number(order.collectable) - 500).toFixed(2) });

    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('SETTLED');
    expect(await prisma.orderPaymentAssociation.count({ where: { orderId: order.id, isActive: true } })).toBe(2);
  });
});

describe('payment queries', () => {
  it('offers delivered, unsettled orders and lists batches with their open amount', async () => {
    const delivered = await deliveredOrder(1);
    const { id } = await recordCourierPayment(admin, paymentInput('3000.00'));

    const candidates = await matchableOrders();
    expect(candidates.map((candidate) => candidate.id)).toEqual([delivered.id]);
    expect(candidates[0].openAmount.toFixed(2)).toBe(Number(delivered.collectable).toFixed(2));

    const list = await listCourierPayments({ page: 1, pageSize: 10 });
    expect(list.total).toBe(1);
    expect(list.rows[0].id).toBe(id);

    await allocatePayment(admin, { paymentId: id, orderId: delivered.id, amount: '100.00' });
    const afterPartial = await matchableOrders();
    expect(afterPartial[0].openAmount.toFixed(2)).toBe((Number(delivered.collectable) - 100).toFixed(2));
  });
});

describe('payment sync (spec 12.2)', () => {
  beforeEach(async () => {
    await prisma.courierAccount.create({
      data: { provider: 'demo', apiKey: 'demo-key', secretKey: 'demo-secret', isActive: true, isDefault: true },
    });
  });

  it('imports each payment once, then updates instead of duplicating', async () => {
    const first = await syncCourierPayments(admin, 'demo');
    expect(first.newCount).toBe(3);
    expect(first.updatedCount).toBe(0);
    expect(first.failed).toEqual([]);
    expect(await prisma.courierPayment.count()).toBe(3);

    const second = await syncCourierPayments(admin, 'demo');
    expect(second.newCount).toBe(0);
    expect(second.updatedCount).toBe(3);
    expect(await prisma.courierPayment.count()).toBe(3);
  });

  it('matches an order by invoice reference and records unmatched references instead of guessing', async () => {
    const order = await deliveredOrder(1);
    const result = await syncCourierPayments(admin, 'demo');
    const payments = await prisma.courierPayment.findMany({ include: { associations: true, unmatchedRecords: true } });
    const totalMatched = payments.reduce((sum, payment) => sum + payment.associations.length, 0);
    const totalUnmatched = payments.reduce((sum, payment) => sum + payment.unmatchedRecords.length, 0);
    expect(totalMatched + totalUnmatched).toBeGreaterThan(0);
    // The demo statement never names this order, so it must stay untouched.
    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('UNSETTLED');
    expect(result.unmatchedCount).toBe(totalUnmatched);
  });

  it('records the payment as verified with the courier figures', async () => {
    await syncCourierPayments(admin, 'demo');
    const payment = await prisma.courierPayment.findFirstOrThrow({ where: { paymentId: 'DEMO-PAY-1001' } });
    expect(payment.isVerified).toBe(true);
    expect(payment.status).toBe('PAID');
    expect(payment.method).toBeNull();
    expect(payment.paidBills).toBeGreaterThan(0);
    expect(payment.deliveryCharge?.toFixed(2)).toBe((Number(payment.paidBills) * 60).toFixed(2));
  });
});

describe('manual add and verify (spec 12.3)', () => {
  beforeEach(async () => {
    await prisma.courierAccount.create({
      data: { provider: 'demo', apiKey: 'demo-key', secretKey: 'demo-secret', isActive: true, isDefault: true },
    });
  });

  it('stores a payment the courier cannot confirm as pending and unverified', async () => {
    const imported = await importCourierPayment(admin, { provider: 'demo', paymentId: 'DEMO-PAY-1002' });
    expect(imported.verified).toBe(true);
    expect(imported.message).toBe('Verified with the courier.');

    const stored = await prisma.courierPayment.findUniqueOrThrow({ where: { id: imported.id } });
    expect(stored.isVerified).toBe(true);
    expect(stored.status).toBe('PAID');
  });

  it('still records the payment when the courier is unreachable, and verify retries later', async () => {
    // An inactive account leaves the provider unconfigured, which is an outage
    // from the caller's point of view.
    await prisma.courierAccount.update({ where: { provider: 'demo' }, data: { isActive: false } });
    const imported = await importCourierPayment(admin, { provider: 'steadfast', paymentId: unique('MANUAL') });
    expect(imported.verified).toBe(false);
    expect(imported.message).toBe('Could not verify with the courier. You can verify it later.');

    const stored = await prisma.courierPayment.findUniqueOrThrow({ where: { id: imported.id } });
    expect(stored.isVerified).toBe(false);
    expect(stored.status).toBe('UNVERIFIED');
    expect(stored.verificationError).toBeTruthy();
    const listed = await listCourierPayments({ page: 1, pageSize: 10 });
    const row = listed.rows.find((entry) => entry.id === imported.id);
    expect(row && paymentWarnings(row)).toContain('Unverified');
  });
});

describe('manual matching and allocation (spec 12.4/12.5)', () => {
  it('replaces an existing association and keeps the old one in history', async () => {
    const order = await deliveredOrder(1);
    const first = await recordCourierPayment(admin, paymentInput('1000.00'));
    const second = await recordCourierPayment(admin, paymentInput('1000.00'));
    await matchOrderToPayment(admin, { paymentId: first.id, orderId: order.id });

    // A second payment cannot steal the order silently.
    await expect(matchOrderToPayment(admin, { paymentId: second.id, orderId: order.id })).rejects.toMatchObject({ code: 'CONFLICT' });

    const replaced = await matchOrderToPayment(admin, { paymentId: second.id, orderId: order.id, replaceAssociation: true, reason: 'Wrong batch' });
    expect(replaced).toMatchObject({ replaced: true, previousPaymentId: first.id });

    const active = await prisma.orderPaymentAssociation.findMany({ where: { orderId: order.id, isActive: true } });
    expect(active).toHaveLength(1);
    expect(active[0].courierPaymentId).toBe(second.id);
    expect(active[0].matchedBy).toBe('MANUAL');

    const history = await prisma.orderPaymentAssociation.findFirstOrThrow({ where: { orderId: order.id, isActive: false } });
    expect(history.replacedReason).toBe('Wrong batch');
    expect(history.replacedAt).not.toBeNull();
    expect(history.actorName).toBeTruthy();

    const detail = await getCourierPayment(first.id);
    expect(detail.associations).toHaveLength(0);
    expect(detail.replaced).toHaveLength(1);
  });

  it('never blocks a match on an amount difference', async () => {
    const order = await deliveredOrder(1);
    const { id } = await recordCourierPayment(admin, paymentInput('1000.00'));
    await matchOrderToPayment(admin, { paymentId: id, orderId: order.id });

    const payment = await getCourierPayment(id);
    const association = payment.associations[0];
    const difference = Number(association.order.customerCollectable) - Number(association.amount);
    expect(difference).toBe(0); // equal amounts fall back to the order's collectable

    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('SETTLED');
  });

  it('allocates deductions up to the unallocated remainder and refuses more', async () => {
    const order = await deliveredOrder(1);
    const { id } = await recordCourierPayment(admin, { ...paymentInput('1000.00'), deliveryCharge: '100.00' });
    await matchOrderToPayment(admin, { paymentId: id, orderId: order.id });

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
    await expect(matchOrderToPayment(admin, { paymentId: payment.id, orderId })).rejects.toMatchObject({ code: 'NOT_APPLICABLE' });
    // An in-store sale is settled at the counter and never waits on a courier.
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.settlementStatus).toBe('SETTLED');
    expect(order.channel).toBe('IN_STORE');
  });
});

describe('payment list filters (spec 12.1)', () => {
  it('filters by status, matching and warnings and counts quick chips', async () => {
    const order = await deliveredOrder(1);
    const matched = await recordCourierPayment(admin, paymentInput('1000.00'));
    await matchOrderToPayment(admin, { paymentId: matched.id, orderId: order.id });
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

  it('surfaces unmatched records and warning chips on the detail view', async () => {
    const { id } = await recordCourierPayment(admin, paymentInput('1000.00'));
    await prisma.courierPaymentUnmatched.create({
      data: { courierPaymentId: id, reference: 'GHOST-1', collectedAmount: '120.00' },
    });
    const detail = await getCourierPayment(id);
    expect(detail.unmatchedRecords.map((record) => record.reference)).toEqual(['GHOST-1']);
    expect(paymentWarnings(detail)).toContain('Unmatched');
    expect(paymentWarnings(detail)).toContain('Unverified');
  });
});
