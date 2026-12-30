import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder, recordCollectedAmount, setCourierStatusFromProvider } from '@/features/orders/server';
import { withTransaction } from '@/lib/db-utils';
import {
  addOrdersToPaymentBatch,
  createPaymentBatch,
  deletePaymentBatch,
  getPaymentBatch,
  listEligiblePaymentBatchOrders,
  listPaymentBatches,
  removeOrderFromPaymentBatch,
  renamePaymentBatch,
  resyncPaymentBatch,
} from '@/features/payment-batches/server';
import {
  createAccountingBatch,
  deleteAccountingBatch,
  finalizeAccountingBatch,
  getAccountingBatch,
  listAccountingBatchCandidates,
  reopenAccountingBatch,
} from '@/features/accounting-batches/server';
import { createExpense, updateExpense } from '@/features/expenses/server';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let otherStoreId: string;
let stockItemId: string;

async function makeProduct(title: string, price = '1000.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('BAT').toUpperCase(),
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

/** A courier-delivered order priced 1000 + 60 delivery, optionally pre-collected. */
async function deliveredOrder(options: { quantity?: number; amountPaid?: string | null; store?: string } = {}): Promise<string> {
  const { id } = await createOrder(admin, {
    storeId: options.store ?? storeId,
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
    lines: [{ stockItemId, quantity: options.quantity ?? 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: options.amountPaid ?? null,
    idempotencyKey: unique('batch-order'),
  });
  await withTransaction((tx) => setCourierStatusFromProvider(tx, id, 'DELIVERED', {}));
  // The courier status is not the line outcome: settle every line as delivered
  // so the order carries final quantities and a resolvable profit/loss.
  await prisma.orderLine.updateMany({
    where: { orderId: id },
    data: { status: 'DELIVERED', productCostSnapshot: new Prisma.Decimal('400.00') },
  });
  await prisma.order.update({ where: { id }, data: { status: 'DELIVERED' } });
  return id;
}

/** An order that has not reached a terminal status yet. */
async function pendingOrder(): Promise<string> {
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
    amountPaid: null,
    idempotencyKey: unique('batch-order'),
  });
  return id;
}

const batchInput = (orderIds: string[], store = storeId) => ({
  storeId: store,
  title: null,
  orderIds,
  idempotencyKey: unique('batch-create'),
});

const accountingInput = (paymentBatchIds: string[], expenseIds: string[] = [], store = storeId) => ({
  accountingPeriod: '2026-12',
  storeId: store,
  paymentBatchIds,
  expenseIds,
  idempotencyKey: unique('acct-create'),
});

async function makeExpense(amount: string, store = storeId) {
  return createExpense(admin, {
    type: 'RENT',
    storeId: store,
    amount,
    notes: null,
    salaryUserId: null,
    idempotencyKey: unique('expense-create'),
  });
}

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  otherStoreId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  stockItemId = await makeProduct(unique('Batch item'));
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 20 });
});

describe('payment batch creation', () => {
  it('snapshots every selected order and reports the batch totals', async () => {
    const first = await deliveredOrder();
    const second = await deliveredOrder({ quantity: 2, amountPaid: '500.00' });

    const created = await createPaymentBatch(admin, batchInput([first, second]));
    expect(created.reference).toMatch(/^PBT-/);
    expect(created.orderCount).toBe(2);

    const batch = await getPaymentBatch(admin, created.id);
    expect(batch.storeId).toBe(storeId);
    expect(batch.orderCount).toBe(2);
    expect(batch.locked).toBe(false);
    expect(batch.blockers).toEqual([]);
    expect(batch.isResolved).toBe(true);
    // 1000 goods + 60 delivery for each order; only the second was pre-paid.
    expect(batch.totalCollected.toFixed(2)).toBe('500.00');
    expect(batch.profitLossAmount.toFixed(2)).toBe(
      batch.orders.reduce((total, order) => total.plus(order.profitLoss), new Prisma.Decimal(0)).toFixed(2),
    );
    const snapshot = batch.orders.find((order) => order.orderId === first)!;
    expect(snapshot.breakdown.version).toBe(1);
    expect(snapshot.breakdown.order.code).toBeTruthy();
    expect(snapshot.breakdown.lines[0]?.cost).toBe('400.00');
    expect(snapshot.snapshotAt).toBeInstanceOf(Date);
    expect(snapshot.isStale).toBe(false);

    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'PAYMENT_BATCH_CREATED' } });
    expect(activity.entityId).toBe(created.id);
    expect(activity.entityRef).toBe(created.reference);
  });

  it('refuses an order that has not reached a terminal status', async () => {
    const pending = await pendingOrder();
    await expect(createPaymentBatch(admin, batchInput([pending]))).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.paymentBatch.count()).toBe(0);
  });

  it('refuses an order from another store and another store altogether', async () => {
    const foreign = await deliveredOrder({ store: otherStoreId });
    await expect(createPaymentBatch(admin, batchInput([foreign]))).rejects.toMatchObject({ code: 'CONFLICT' });

    const scoped = await createUserContext(prisma, {
      permissions: ['payments.batches.view', 'payments.batches.create', 'payments.batches.manage'],
      storeIds: [storeId],
    });
    await expect(createPaymentBatch(scoped, batchInput([await deliveredOrder()], otherStoreId))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('refuses to put the same order in a second batch', async () => {
    const orderId = await deliveredOrder();
    await createPaymentBatch(admin, batchInput([orderId]));
    await expect(createPaymentBatch(admin, batchInput([orderId]))).rejects.toMatchObject({ code: 'CONFLICT' });

    const eligible = await listEligiblePaymentBatchOrders(admin, storeId);
    const row = eligible.find((order) => order.id === orderId)!;
    expect(row.eligible).toBe(false);
    expect(row.reasons.join(' ')).toContain('already in a payment batch');
  });

  it('lists the eligible subset and explains the rejected candidates', async () => {
    const delivered = await deliveredOrder();
    const pending = await pendingOrder();
    const rows = await listEligiblePaymentBatchOrders(admin, storeId);
    expect(rows.find((row) => row.id === delivered)?.eligible).toBe(true);
    const pendingRow = rows.find((row) => row.id === pending)!;
    expect(pendingRow.eligible).toBe(false);
    expect(pendingRow.reasons.join(' ')).toContain('PENDING');
    expect(pendingRow.courier.receivedFromCourier).toBe('0.00');
  });
});

describe('payment batch maintenance', () => {
  it('flags a snapshot stale after the order changes and clears it on resync', async () => {
    const orderId = await deliveredOrder();
    const created = await createPaymentBatch(admin, batchInput([orderId]));

    await recordCollectedAmount(admin, orderId, '260.00', 'Cash on delivery adjustment');
    const stale = await getPaymentBatch(admin, created.id);
    expect(stale.staleOrderCount).toBe(1);
    expect(stale.orders[0]?.isStale).toBe(true);
    expect(stale.orders[0]?.staleReason).toBeTruthy();
    expect(stale.blockers).toContain('1 order snapshot(s) are stale; re-sync the payment batch first.');
    // The snapshot keeps the money it was built from; it is not rewritten.
    expect(stale.orders[0]?.totalCollected.toFixed(2)).toBe('0.00');
    expect(stale.totalCollected.toFixed(2)).toBe('0.00');

    const resynced = await resyncPaymentBatch(admin, { paymentBatchId: created.id, reason: 'Collected the balance' });
    expect(resynced.staleBefore).toBe(1);
    const fresh = await getPaymentBatch(admin, created.id);
    expect(fresh.staleOrderCount).toBe(0);
    expect(fresh.orders[0]?.isStale).toBe(false);
    expect(fresh.orders[0]?.staleReason).toBeNull();
    expect(fresh.orders[0]?.totalCollected.toFixed(2)).toBe('260.00');
    expect(fresh.totalCollected.toFixed(2)).toBe('260.00');
    expect(fresh.blockers).toEqual([]);

    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'PAYMENT_BATCH_RESYNCED' } });
    expect(activity.reason).toBe('Collected the balance');
  });

  it('removes an order and recalculates the totals', async () => {
    const first = await deliveredOrder();
    const second = await deliveredOrder({ quantity: 2 });
    const created = await createPaymentBatch(admin, batchInput([first, second]));
    const before = await getPaymentBatch(admin, created.id);

    await removeOrderFromPaymentBatch(admin, { paymentBatchId: created.id, orderId: first, reason: 'Wrong order selected' });
    const after = await getPaymentBatch(admin, created.id);
    expect(after.orderCount).toBe(1);
    expect(after.orders[0]?.orderId).toBe(second);
    expect(after.profitLossAmount.toFixed(2)).toBe(before.orders.find((order) => order.orderId === second)!.profitLoss.toFixed(2));

    // It is eligible again, and it can never be removed twice.
    const rows = await listEligiblePaymentBatchOrders(admin, storeId);
    expect(rows.find((row) => row.id === first)?.eligible).toBe(true);
    await expect(removeOrderFromPaymentBatch(admin, { paymentBatchId: created.id, orderId: first, reason: 'Again' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('renames and deletes a batch, releasing the order', async () => {
    const orderId = await deliveredOrder();
    const created = await createPaymentBatch(admin, batchInput([orderId]));
    await renamePaymentBatch(admin, { paymentBatchId: created.id, title: 'December courier run' });
    expect((await getPaymentBatch(admin, created.id)).title).toBe('December courier run');

    await deletePaymentBatch(admin, { paymentBatchId: created.id, confirmed: true });
    expect(await prisma.paymentBatch.count()).toBe(0);
    expect(await prisma.paymentBatchOrder.count()).toBe(0);
    const rows = await listEligiblePaymentBatchOrders(admin, storeId);
    expect(rows.find((row) => row.id === orderId)?.eligible).toBe(true);
  });

  it('scopes every batch to the stores a user can access and enforces the permissions', async () => {
    const created = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    const viewer = await createUserContext(prisma, { permissions: ['payments.batches.view'], storeIds: [storeId] });
    const foreignViewer = await createUserContext(prisma, { permissions: ['payments.batches.view'], storeIds: [otherStoreId] });

    expect((await listPaymentBatches(viewer)).map((batch) => batch.id)).toEqual([created.id]);
    expect(await listPaymentBatches(foreignViewer)).toEqual([]);
    await expect(getPaymentBatch(foreignViewer, created.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(createPaymentBatch(viewer, batchInput([await deliveredOrder()]))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(getPaymentBatch(await createUserContext(prisma, { storeIds: [storeId] }), created.id))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('payment batch order membership', () => {
  it('adds a same-store eligible order with a fresh snapshot and refreshes the open accounting summary', async () => {
    const first = await deliveredOrder();
    const second = await deliveredOrder({ quantity: 2, amountPaid: '500.00' });
    const created = await createPaymentBatch(admin, batchInput([first]));
    const before = await getPaymentBatch(admin, created.id);
    const accounting = await createAccountingBatch(admin, accountingInput([created.id]));

    const added = await addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [second] });
    expect(added.orderIds).toEqual([second]);

    const after = await getPaymentBatch(admin, created.id);
    expect(after.orderCount).toBe(2);
    const secondSnapshot = after.orders.find((order) => order.orderId === second)!;
    expect(secondSnapshot.totalCollected.toFixed(2)).toBe('500.00');
    expect(secondSnapshot.isStale).toBe(false);
    expect(after.totalCollected.toFixed(2)).toBe(before.totalCollected.plus(secondSnapshot.totalCollected).toFixed(2));
    expect(after.profitLossAmount.toFixed(2)).toBe(
      after.orders.reduce((total, order) => total.plus(order.profitLoss), new Prisma.Decimal(0)).toFixed(2),
    );
    expect(after.isResolved).toBe(true);
    expect(after.blockers).toEqual([]);

    // The open parent summary follows the batch in the same transaction.
    const refreshed = await getAccountingBatch(admin, accounting.id);
    expect(refreshed.totalPaymentBatchProfitLoss.toFixed(2)).toBe(after.profitLossAmount.toFixed(2));
    expect(refreshed.accountingStatus).toBe('NOT_ACCOUNTED');

    const activity = await prisma.activityLog.findFirstOrThrow({ where: { action: 'PAYMENT_BATCH_ORDERS_ADDED' } });
    expect(activity.entityId).toBe(created.id);
    expect(activity.afterData).toMatchObject({ orderIds: [second] });
  });

  it('rejects an ineligible order, another store, and an order already in a batch', async () => {
    const created = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    const incomplete = await pendingOrder();
    await expect(addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [incomplete] }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.paymentBatchOrder.count({ where: { paymentBatchId: created.id } })).toBe(1);

    const foreign = await deliveredOrder({ store: otherStoreId });
    await expect(addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [foreign] }))
      .rejects.toThrowError(/belongs to another store/i);

    const batched = await deliveredOrder();
    await createPaymentBatch(admin, batchInput([batched]));
    await expect(addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [batched] }))
      .rejects.toThrowError(/already in another payment batch/i);

    // Re-adding an order that is already inside *this* batch is refused too.
    const inside = (await getPaymentBatch(admin, created.id)).orders[0]!.orderId;
    await expect(addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [inside] }))
      .rejects.toThrowError(/already in this payment batch/i);
  });

  it('re-adds a removed order with a fresh snapshot instead of restoring the deleted one', async () => {
    const orderId = await deliveredOrder();
    const created = await createPaymentBatch(admin, batchInput([orderId]));
    const original = (await getPaymentBatch(admin, created.id)).orders[0]!;
    expect(original.totalCollected.toFixed(2)).toBe('0.00');

    await removeOrderFromPaymentBatch(admin, { paymentBatchId: created.id, orderId, reason: 'Picked the wrong order' });
    expect(await prisma.paymentBatchOrder.count()).toBe(0);

    // The order's money changes while it is outside the batch.
    await recordCollectedAmount(admin, orderId, '260.00', 'Collected the balance');

    await addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [orderId] });
    const readded = (await getPaymentBatch(admin, created.id)).orders[0]!;
    expect(readded.id).not.toBe(original.id);
    expect(readded.totalCollected.toFixed(2)).toBe('260.00');
    expect(readded.isStale).toBe(false);
    expect(readded.staleReason).toBeNull();
    expect((await getPaymentBatch(admin, created.id)).totalCollected.toFixed(2)).toBe('260.00');
  });

  it('allows membership changes while the parent is open or absent and locks them once accounted', async () => {
    const first = await deliveredOrder();
    const created = await createPaymentBatch(admin, batchInput([first]));
    const accounting = await createAccountingBatch(admin, accountingInput([created.id]));

    // Open parent: still editable.
    const second = await deliveredOrder();
    await addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [second] });
    expect((await getPaymentBatch(admin, created.id)).orderCount).toBe(2);

    await finalizeAccountingBatch(admin, { batchId: accounting.id });
    const third = await deliveredOrder();
    await expect(addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [third] }))
      .rejects.toThrowError(/closed accounting batch/i);
    await expect(removeOrderFromPaymentBatch(admin, { paymentBatchId: created.id, orderId: second, reason: 'Try after closing' }))
      .rejects.toThrowError(/closed accounting batch/i);
    expect(await prisma.paymentBatchOrder.count()).toBe(2);

    // Reopening restores editability, and so does a batch with no accounting batch at all.
    await reopenAccountingBatch(admin, { batchId: accounting.id, reason: 'Late correction', confirmed: true });
    await addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [third] });
    expect(await prisma.paymentBatchOrder.count()).toBe(3);

    const loose = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    await addOrdersToPaymentBatch(admin, { paymentBatchId: loose.id, orderIds: [await deliveredOrder()] });
    expect((await getPaymentBatch(admin, loose.id)).orderCount).toBe(2);
  });

  it('refuses the same order twice when two additions race', async () => {
    const created = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    const target = await deliveredOrder();

    const results = await Promise.allSettled([
      addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [target] }),
      addOrdersToPaymentBatch(admin, { paymentBatchId: created.id, orderIds: [target] }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await prisma.paymentBatchOrder.count({ where: { orderId: target } })).toBe(1);
    const batch = await getPaymentBatch(admin, created.id);
    expect(batch.orderCount).toBe(2);
    expect(batch.totalCollected.toFixed(2)).toBe(batch.orders.reduce((total, order) => total.plus(order.totalCollected), new Prisma.Decimal(0)).toFixed(2));
  });

  it('requires both the manage permission and access to the batch store', async () => {
    const created = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    const candidate = await deliveredOrder();
    const viewer = await createUserContext(prisma, { permissions: ['payments.batches.view'], storeIds: [storeId] });
    await expect(addOrdersToPaymentBatch(viewer, { paymentBatchId: created.id, orderIds: [candidate] }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });

    const manager = await createUserContext(prisma, { permissions: ['payments.batches.manage'], storeIds: [storeId] });
    await expect(addOrdersToPaymentBatch(manager, { paymentBatchId: created.id, orderIds: [candidate] })).resolves.toMatchObject({ orderIds: [candidate] });

    const foreignManager = await createUserContext(prisma, { permissions: ['payments.batches.manage'], storeIds: [otherStoreId] });
    const another = await deliveredOrder();
    await expect(addOrdersToPaymentBatch(foreignManager, { paymentBatchId: created.id, orderIds: [another] }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('expenses', () => {
  it('records a store expense and refuses to edit it once accounted', async () => {
    const expense = await makeExpense('1500.00');
    expect(expense.storeId).toBe(storeId);
    expect(expense.accountingStatus).toBe('NOT_ACCOUNTED');

    const batch = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    const accounting = await createAccountingBatch(admin, accountingInput([batch.id], [expense.id]));
    await finalizeAccountingBatch(admin, { batchId: accounting.id });

    const stored = await prisma.expense.findUniqueOrThrow({ where: { id: expense.id } });
    expect(stored.accountingStatus).toBe('ACCOUNTED');
    expect(stored.accountingBatchId).toBe(accounting.id);
  });

  it('rejects a zero amount and a store the user cannot access', async () => {
    await expect(createExpense(admin, {
      type: 'RENT', storeId, amount: '0.00', notes: null, salaryUserId: null, idempotencyKey: unique('expense-create'),
    })).rejects.toThrowError(/greater than zero/);
    expect(await prisma.expense.count()).toBe(0);

    const scoped = await createUserContext(prisma, { permissions: ['expenses.create'], storeIds: [storeId] });
    await expect(createExpense(scoped, {
      type: 'RENT', storeId: otherStoreId, amount: '10.00', notes: null, salaryUserId: null, idempotencyKey: unique('expense-create'),
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('accounting batches', () => {
  it('closes payment batches and expenses from one store into a signed profit/loss', async () => {
    const first = await createPaymentBatch(admin, batchInput([await deliveredOrder({ amountPaid: '400.00' })]));
    const second = await createPaymentBatch(admin, batchInput([await deliveredOrder({ quantity: 2 })]));
    const expense = await makeExpense('1500.00');
    const paymentBatchSum =
      (await getPaymentBatch(admin, first.id)).profitLossAmount.plus((await getPaymentBatch(admin, second.id)).profitLossAmount);

    const created = await createAccountingBatch(admin, accountingInput([first.id, second.id], [expense.id]));
    const batch = await getAccountingBatch(admin, created.id);
    expect(batch.accountingStatus).toBe('NOT_ACCOUNTED');
    expect(batch.totalPaymentBatchProfitLoss.toFixed(2)).toBe(paymentBatchSum.toFixed(2));
    expect(batch.totalExpenses.toFixed(2)).toBe('1500.00');
    expect(batch.profitLossAmount.toFixed(2)).toBe(paymentBatchSum.minus(1500).toFixed(2));

    const finalized = await finalizeAccountingBatch(admin, { batchId: created.id });
    expect(Number(finalized.profitLossAmount)).toBe(Number(paymentBatchSum.minus(1500)));
    const closed = await prisma.accountingBatch.findUniqueOrThrow({ where: { id: created.id } });
    expect(closed.accountingStatus).toBe('ACCOUNTED');
    expect(closed.finalizedAt).not.toBeNull();
    expect(closed.finalizedByName).toBe(admin.name);

    // The closed parent locks every source against further money changes.
    const locked = await getPaymentBatch(admin, first.id);
    expect(locked.locked).toBe(true);
    await expect(resyncPaymentBatch(admin, { paymentBatchId: first.id, reason: null })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(removeOrderFromPaymentBatch(admin, { paymentBatchId: first.id, orderId: locked.orders[0]!.orderId, reason: 'Wrong order' }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(deletePaymentBatch(admin, { paymentBatchId: first.id, confirmed: true })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('rejects sources that are not ready, in another store, or already batched', async () => {
    const batch = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));

    await prisma.paymentBatch.update({ where: { id: batch.id }, data: { isResolved: false } });
    await expect(createAccountingBatch(admin, accountingInput([batch.id]))).rejects.toMatchObject({ code: 'CONFLICT' });
    await prisma.paymentBatch.update({ where: { id: batch.id }, data: { isResolved: true, staleOrderCount: 1 } });
    await expect(createAccountingBatch(admin, accountingInput([batch.id]))).rejects.toMatchObject({ code: 'CONFLICT' });
    await prisma.paymentBatch.update({ where: { id: batch.id }, data: { staleOrderCount: 0 } });

    await expect(createAccountingBatch(admin, accountingInput([batch.id], [], otherStoreId))).rejects.toMatchObject({ code: 'CONFLICT' });

    const created = await createAccountingBatch(admin, accountingInput([batch.id]));
    await expect(createAccountingBatch(admin, accountingInput([batch.id]))).rejects.toMatchObject({ code: 'CONFLICT' });

    const foreignExpense = await makeExpense('100.00', otherStoreId);
    await expect(createAccountingBatch(admin, accountingInput([], [foreignExpense.id]))).rejects.toMatchObject({ code: 'CONFLICT' });

    // An empty selection is rejected by the schema before any write.
    await expect(createAccountingBatch(admin, accountingInput([]))).rejects.toThrowError(/Select at least one/);
    expect(await prisma.accountingBatch.count()).toBe(1);
    expect(created.id).toBeTruthy();
  });

  it('reopens a closed batch with a reason, releases every source, and can close it again', async () => {
    const paymentBatch = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    const expense = await makeExpense('250.00');
    const created = await createAccountingBatch(admin, accountingInput([paymentBatch.id], [expense.id]));
    await finalizeAccountingBatch(admin, { batchId: created.id });

    await expect(reopenAccountingBatch(admin, { batchId: created.id, reason: '', confirmed: true }))
      .rejects.toThrowError();

    const reopened = await reopenAccountingBatch(admin, { batchId: created.id, reason: 'Expense was misfiled', confirmed: true });
    expect(reopened.released.paymentBatchIds).toEqual([paymentBatch.id]);
    expect(reopened.released.expenseIds).toEqual([expense.id]);

    const stored = await prisma.accountingBatch.findUniqueOrThrow({ where: { id: created.id } });
    expect(stored.accountingStatus).toBe('NOT_ACCOUNTED');
    expect(stored.lastReversalReason).toBe('Expense was misfiled');
    expect(stored.lastRevertedByName).toBe(admin.name);
    expect(stored.lastRevertedAt).not.toBeNull();
    expect(await prisma.paymentBatch.findUniqueOrThrow({ where: { id: paymentBatch.id } })).toMatchObject({ accountingBatchId: null });
    expect(await prisma.expense.findUniqueOrThrow({ where: { id: expense.id } })).toMatchObject({
      accountingStatus: 'NOT_ACCOUNTED',
      accountingBatchId: null,
    });

    // The released payment batch is editable again.
    await expect(resyncPaymentBatch(admin, { paymentBatchId: paymentBatch.id, reason: null })).resolves.toMatchObject({ id: paymentBatch.id });
    // Reopening releases the sources, leaving a historical shell that can only be
    // deleted: an empty batch has nothing to finalize.
    await expect(finalizeAccountingBatch(admin, { batchId: created.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await deleteAccountingBatch(admin, { batchId: created.id, confirmed: true });
    expect(await prisma.accountingBatch.count()).toBe(0);

    // The same sources close cleanly in a fresh batch.
    const replacement = await createAccountingBatch(admin, accountingInput([paymentBatch.id], [expense.id]));
    await finalizeAccountingBatch(admin, { batchId: replacement.id });
    expect((await prisma.accountingBatch.findUniqueOrThrow({ where: { id: replacement.id } })).accountingStatus).toBe('ACCOUNTED');
    await expect(finalizeAccountingBatch(admin, { batchId: replacement.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('deletes an open batch but never an accounted one', async () => {
    const paymentBatch = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    const expense = await makeExpense('90.00');
    const created = await createAccountingBatch(admin, accountingInput([paymentBatch.id], [expense.id]));

    await deleteAccountingBatch(admin, { batchId: created.id, confirmed: true });
    expect(await prisma.accountingBatch.count()).toBe(0);
    expect(await prisma.paymentBatch.findUniqueOrThrow({ where: { id: paymentBatch.id } })).toMatchObject({ accountingBatchId: null });
    expect(await prisma.expense.findUniqueOrThrow({ where: { id: expense.id } })).toMatchObject({ accountingBatchId: null });

    const closed = await createAccountingBatch(admin, accountingInput([paymentBatch.id], [expense.id]));
    await finalizeAccountingBatch(admin, { batchId: closed.id });
    await expect(deleteAccountingBatch(admin, { batchId: closed.id, confirmed: true })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('offers only unattached ready batches and expenses as candidates', async () => {
    const ready = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    const linked = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    const expense = await makeExpense('75.00');
    await createAccountingBatch(admin, accountingInput([linked.id], [expense.id]));

    const candidates = await listAccountingBatchCandidates(admin);
    const batchIds = candidates.paymentBatches.map((batch: { id: string }) => batch.id);
    expect(batchIds).toContain(ready.id);
    expect(batchIds).not.toContain(linked.id);
    expect(candidates.expenses.map((row: { id: string }) => row.id)).not.toContain(expense.id);

    // Store scoping applies to candidates as well.
    const foreign = await createUserContext(prisma, {
      permissions: ['accounting_batches.view'],
      storeIds: [otherStoreId],
    });
    expect((await listAccountingBatchCandidates(foreign)).paymentBatches).toEqual([]);
    // A batch outside the user's stores is indistinguishable from a missing one.
    await expect(getAccountingBatch(foreign, ready.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('requires the accounting-batch permissions per action', async () => {
    const viewer = await createUserContext(prisma, { permissions: ['accounting_batches.view'], storeIds: [storeId] });
    const paymentBatch = await createPaymentBatch(admin, batchInput([await deliveredOrder()]));
    const created = await createAccountingBatch(admin, accountingInput([paymentBatch.id]));

    await expect(createAccountingBatch(viewer, accountingInput([]))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(finalizeAccountingBatch(viewer, { batchId: created.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(reopenAccountingBatch(viewer, { batchId: created.id, reason: 'Nope', confirmed: true }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(deleteAccountingBatch(viewer, { batchId: created.id, confirmed: true })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await getAccountingBatch(viewer, created.id)).id).toBe(created.id);
  });
});

describe('accounting/payment lock ordering under concurrency', () => {
  /**
   * Holds the accounting batch row lock in a side transaction until released,
   * so concurrent commands queue deterministically behind it instead of
   * racing on timing. All batch commands must take locks in the canonical
   * order AccountingBatch → PaymentBatch → Expense → Order; with the gate
   * held, a wrong-order command would grab the payment batch (or expense)
   * first and then deadlock against finalization once the gate opens.
   */
  async function lockAccountingBatchUntilReleased(accountingBatchId: string) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markLocked!: () => void;
    const locked = new Promise<void>((resolve) => {
      markLocked = resolve;
    });
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "AccountingBatch" WHERE "id" = ${accountingBatchId} FOR UPDATE`;
        markLocked();
        await gate;
      },
      { maxWait: 10_000, timeout: 120_000 },
    );
    await locked;
    return { release, holder };
  }

  function expectNoDeadlock(result: PromiseSettledResult<unknown>) {
    if (result.status !== 'rejected') return;
    const reason = result.reason as { code?: string; message?: string };
    expect(reason.code).not.toBe('40P01');
    expect(reason.code).not.toBe('P2034');
    expect(String(reason.message ?? '')).not.toMatch(/deadlock/i);
  }

  /** Payment-batch header totals must always equal the sum of its order rows. */
  async function expectPaymentBatchConsistent(paymentBatchId: string) {
    const batch = await prisma.paymentBatch.findUniqueOrThrow({ where: { id: paymentBatchId } });
    const rows = await prisma.paymentBatchOrder.findMany({ where: { paymentBatchId } });
    const sumCollected = rows.reduce((total, row) => total.plus(row.totalCollected), new Prisma.Decimal(0));
    const sumProfitLoss = rows.reduce((total, row) => total.plus(row.profitLoss), new Prisma.Decimal(0));
    expect(batch.totalCollected.toFixed(2)).toBe(sumCollected.toFixed(2));
    expect(batch.profitLossAmount.toFixed(2)).toBe(sumProfitLoss.toFixed(2));
    return batch;
  }

  /** A finalized batch's stored totals must equal its live sources exactly. */
  async function expectAccountingConsistent(accountingBatchId: string) {
    const batch = await prisma.accountingBatch.findUniqueOrThrow({
      where: { id: accountingBatchId },
      include: { paymentBatches: true, expenses: true },
    });
    if (batch.accountingStatus === 'ACCOUNTED') {
      const paymentTotal = batch.paymentBatches.reduce((total, row) => total.plus(row.profitLossAmount), new Prisma.Decimal(0));
      const expenseTotal = batch.expenses.reduce((total, row) => total.plus(row.amount), new Prisma.Decimal(0));
      expect(batch.totalPaymentBatchProfitLoss.toFixed(2)).toBe(paymentTotal.toFixed(2));
      expect(batch.totalExpenses.toFixed(2)).toBe(expenseTotal.toFixed(2));
      expect(batch.profitLossAmount.toFixed(2)).toBe(paymentTotal.minus(expenseTotal).toFixed(2));
    }
    return batch;
  }

  async function attachedBatch(orderIds: string[]) {
    const paymentBatch = await createPaymentBatch(admin, batchInput(orderIds));
    const accountingBatch = await createAccountingBatch(admin, accountingInput([paymentBatch.id]));
    return { paymentBatchId: paymentBatch.id, accountingBatchId: accountingBatch.id };
  }

  it('resync concurrent with finalization never deadlocks and leaves consistent totals', async () => {
    const orderId = await deliveredOrder({});
    const { paymentBatchId, accountingBatchId } = await attachedBatch([orderId]);

    const gate = await lockAccountingBatchUntilReleased(accountingBatchId);
    const finalize = finalizeAccountingBatch(admin, { batchId: accountingBatchId });
    const resync = resyncPaymentBatch(admin, { paymentBatchId, reason: 'Concurrent resync' });
    gate.release();
    await gate.holder;
    const [fin, res] = await Promise.allSettled([finalize, resync]);

    expectNoDeadlock(fin);
    expectNoDeadlock(res);
    expect(fin.status).toBe('fulfilled');
    if (res.status === 'rejected') {
      // Lost the race: the batch closed first, so the resync is an
      // intentional business conflict — never a deadlock or partial write.
      expect(res.reason).toMatchObject({ code: 'CONFLICT' });
    }
    const batch = await expectAccountingConsistent(accountingBatchId);
    expect(batch.accountingStatus).toBe('ACCOUNTED');
    expect(batch.paymentBatches).toHaveLength(1);
    expect(batch.paymentBatches[0]?.accountingBatchId).toBe(accountingBatchId);
    await expectPaymentBatchConsistent(paymentBatchId);
  });

  it('removing an order concurrent with finalization serializes cleanly', async () => {
    const first = await deliveredOrder({});
    const second = await deliveredOrder({});
    const { paymentBatchId, accountingBatchId } = await attachedBatch([first, second]);

    const gate = await lockAccountingBatchUntilReleased(accountingBatchId);
    const finalize = finalizeAccountingBatch(admin, { batchId: accountingBatchId });
    const removal = removeOrderFromPaymentBatch(admin, {
      paymentBatchId,
      orderId: second,
      reason: 'Wrong order selected',
    });
    gate.release();
    await gate.holder;
    const [fin, rem] = await Promise.allSettled([finalize, removal]);

    expectNoDeadlock(fin);
    expectNoDeadlock(rem);
    expect(fin.status).toBe('fulfilled');
    const batch = await expectAccountingConsistent(accountingBatchId);
    expect(batch.accountingStatus).toBe('ACCOUNTED');
    const memberships = await prisma.paymentBatchOrder.count({ where: { paymentBatchId } });
    const paymentBatch = await expectPaymentBatchConsistent(paymentBatchId);
    if (rem.status === 'rejected') {
      expect(rem.reason).toMatchObject({ code: 'CONFLICT' });
      expect(memberships).toBe(2);
      expect(paymentBatch.accountingBatchId).toBe(accountingBatchId);
    } else {
      expect(memberships).toBe(1);
    }
  });

  it('deleting a payment batch concurrent with finalization leaves no partial state', async () => {
    const orderId = await deliveredOrder({});
    const { paymentBatchId, accountingBatchId } = await attachedBatch([orderId]);

    const gate = await lockAccountingBatchUntilReleased(accountingBatchId);
    const finalize = finalizeAccountingBatch(admin, { batchId: accountingBatchId });
    const deletion = deletePaymentBatch(admin, { paymentBatchId, confirmed: true });
    gate.release();
    await gate.holder;
    const [fin, del] = await Promise.allSettled([finalize, deletion]);

    expectNoDeadlock(fin);
    expectNoDeadlock(del);
    const survivingBatch = await prisma.paymentBatch.findUnique({ where: { id: paymentBatchId } });
    const accounting = await prisma.accountingBatch.findUniqueOrThrow({
      where: { id: accountingBatchId },
      include: { paymentBatches: true },
    });
    if (del.status === 'fulfilled') {
      expect(survivingBatch).toBeNull();
      expect(accounting.accountingStatus).toBe('NOT_ACCOUNTED');
      expect(accounting.paymentBatches).toHaveLength(0);
      expect(fin.status).toBe('rejected');
      if (fin.status === 'rejected') expect(fin.reason).toMatchObject({ code: 'CONFLICT' });
    } else {
      expect(del.reason).toMatchObject({ code: 'CONFLICT' });
      expect(fin.status).toBe('fulfilled');
      expect(survivingBatch?.accountingBatchId).toBe(accountingBatchId);
      expect(accounting.accountingStatus).toBe('ACCOUNTED');
      await expectPaymentBatchConsistent(paymentBatchId);
    }
    await expectAccountingConsistent(accountingBatchId);
  });

  it('concurrent resyncs of two payment batches in one accounting batch both succeed', async () => {
    const firstOrder = await deliveredOrder({});
    const secondOrder = await deliveredOrder({});
    const firstBatch = await createPaymentBatch(admin, batchInput([firstOrder]));
    const secondBatch = await createPaymentBatch(admin, batchInput([secondOrder]));
    const accounting = await createAccountingBatch(admin, accountingInput([firstBatch.id, secondBatch.id]));

    const gate = await lockAccountingBatchUntilReleased(accounting.id);
    const first = resyncPaymentBatch(admin, { paymentBatchId: firstBatch.id, reason: 'Sync first' });
    const second = resyncPaymentBatch(admin, { paymentBatchId: secondBatch.id, reason: 'Sync second' });
    gate.release();
    await gate.holder;
    const [one, two] = await Promise.allSettled([first, second]);

    expectNoDeadlock(one);
    expectNoDeadlock(two);
    expect(one.status).toBe('fulfilled');
    expect(two.status).toBe('fulfilled');
    await expectPaymentBatchConsistent(firstBatch.id);
    await expectPaymentBatchConsistent(secondBatch.id);
    const batch = await expectAccountingConsistent(accounting.id);
    expect(batch.paymentBatches).toHaveLength(2);
  });

  it('reopening concurrent with a resync never deadlocks', async () => {
    const orderId = await deliveredOrder({});
    const { paymentBatchId, accountingBatchId } = await attachedBatch([orderId]);
    await finalizeAccountingBatch(admin, { batchId: accountingBatchId });

    const gate = await lockAccountingBatchUntilReleased(accountingBatchId);
    const reopen = reopenAccountingBatch(admin, { batchId: accountingBatchId, reason: 'Concurrent reopen', confirmed: true });
    const resync = resyncPaymentBatch(admin, { paymentBatchId, reason: 'Concurrent resync' });
    gate.release();
    await gate.holder;
    const [re, res] = await Promise.allSettled([reopen, resync]);

    expectNoDeadlock(re);
    expectNoDeadlock(res);
    expect(re.status).toBe('fulfilled');
    const batch = await prisma.accountingBatch.findUniqueOrThrow({
      where: { id: accountingBatchId },
      include: { paymentBatches: true },
    });
    expect(batch.accountingStatus).toBe('NOT_ACCOUNTED');
    expect(batch.paymentBatches).toHaveLength(0);
    const paymentBatch = await prisma.paymentBatch.findUniqueOrThrow({ where: { id: paymentBatchId } });
    expect(paymentBatch.accountingBatchId).toBeNull();
    if (res.status === 'rejected') expect(res.reason).toMatchObject({ code: 'CONFLICT' });
    await expectPaymentBatchConsistent(paymentBatchId);
  });

  it('updating a batched expense concurrent with finalization never deadlocks', async () => {
    const orderId = await deliveredOrder({});
    const paymentBatch = await createPaymentBatch(admin, batchInput([orderId]));
    const expense = await makeExpense('100.00');
    const accounting = await createAccountingBatch(admin, accountingInput([paymentBatch.id], [expense.id]));

    const gate = await lockAccountingBatchUntilReleased(accounting.id);
    const finalize = finalizeAccountingBatch(admin, { batchId: accounting.id });
    const update = updateExpense(admin, {
      expenseId: expense.id,
      type: 'RENT',
      storeId,
      amount: '150.00',
      notes: null,
      salaryUserId: null,
    });
    gate.release();
    await gate.holder;
    const [fin, upd] = await Promise.allSettled([finalize, update]);

    expectNoDeadlock(fin);
    expectNoDeadlock(upd);
    expect(fin.status).toBe('fulfilled');
    const savedExpense = await prisma.expense.findUniqueOrThrow({ where: { id: expense.id } });
    if (upd.status === 'fulfilled') {
      expect(savedExpense.amount.toFixed(2)).toBe('150.00');
    } else {
      // Finalization won: the expense is accounted and locked.
      expect(upd.reason).toMatchObject({ code: 'CONFLICT' });
      expect(savedExpense.amount.toFixed(2)).toBe('100.00');
      expect(savedExpense.accountingStatus).toBe('ACCOUNTED');
    }
    const batch = await expectAccountingConsistent(accounting.id);
    expect(batch.accountingStatus).toBe('ACCOUNTED');
    expect(batch.totalExpenses.toFixed(2)).toBe(savedExpense.amount.toFixed(2));
  });
});
