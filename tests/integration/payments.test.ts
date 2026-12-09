import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { changeInternalStatus, createOrder, setCourierStatusFromProvider } from '@/features/orders/service';
import { allocatePayment, getCourierPayment, listCourierPayments, matchableOrders, recordCourierPayment, unallocatePayment } from '@/features/payments/service';
import { withTransaction } from '@/lib/db-utils';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;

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
    purchaseCost: '600.00',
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

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  storeId = (await createStore(prisma)).id;
  stockItemId = await makeProduct(unique('Payment item'));
  await withTransaction(async (tx) => {
    const { applyStockMovements } = await import('@/features/inventory/service');
    await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: 20, type: 'PURCHASE_RECEIPT' }], {});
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
    expect(current.internalStatus).toBe('PENDING');

    const remainder = (Number(order.collectable) - 500).toFixed(2);
    await allocatePayment(admin, { paymentId, orderId: order.id, amount: remainder });
    current = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(current.settlementStatus).toBe('SETTLED');
    expect(current.collectedAmount?.toString()).toBe(order.collectable);

    const payment = await getCourierPayment(paymentId);
    expect(payment.unallocatedAmount?.toFixed(2)).toBe((5000 - Number(order.collectable)).toFixed(2));
    expect(payment.isVerified).toBe(true);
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
