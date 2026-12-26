import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { applyRackTask, createRack, getAvailability } from '@/features/inventory/server';
import { confirmReadyParcelBatch, setReadyParcelDecision, startReadyParcelBatch } from '@/features/inventory/server';
import { bookConsignment } from '@/features/courier/server';
import {
  bulkBookAllConfirmed,
  bulkChangeStatus,
  bulkMarkAllConfirmed,
  bulkMarkAllDispatched,
  changeOrderStatus,
  createOrder,
  createStatusWideOperation,
  getStatusWideOperation,
  processStatusWideOperationChunk,
  retryFailedStatusWideOperation,
  statusWideCandidates,
  statusWideCounts,
} from '@/features/orders/server';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let clerk: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let otherStoreId: string;
let stockItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;
function setNodeEnv(value: string | undefined) { env.NODE_ENV = value; }

async function makeProduct(title: string, price = '1000.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('SWP').toUpperCase(),
    productType: 'VARIANT',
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
    variants: [{ sku: unique('SWV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: price, cost: '600.00', isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

async function stockIn(quantity: number, itemId = stockItemId, store = storeId): Promise<void> {
  await seedStockIn(prisma, { storeId: store, stockItemId: itemId, quantity, actorName: admin.name });
}

const baseOrder = (store = storeId, quantity = 2, district = 'Bogura') => ({
  storeId: store,
  channel: 'FACEBOOK' as const,
  orderDate: '',
  customerId: null,
  customerName: unique('Buyer'),
  customerPhone: '01712345678',
  customerAltPhone: null,
  saveCustomer: true,
  internalNote: null,
  deliveryAddress: '12 Test Road',
  deliveryDistrict: district,
  deliveryUpazila: 'Sadar',
  deliveryNote: null,
  lines: [{ stockItemId, quantity, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
  deliveryCharge: '60.00',
  orderDiscountType: null as null,
  orderDiscountValue: null as null,
  amountPaid: null as null,
  idempotencyKey: unique('sweep-order'),
});

/** Confirm + book, then package through a full Ready Parcel batch. Returns the rack id. */
async function packageOrder(orderId: string, rackNumber = 1): Promise<string> {
  await changeOrderStatus(clerk, { orderId, status: 'CONFIRMED' });
  await bookConsignment(clerk, {
    orderId,
    recipientName: 'Test Receiver',
    recipientPhone: '01712345678',
    recipientAddress: '12 Test Road, Bogura',
    codAmount: '2060.00',
    note: null,
    consignmentId: unique('DEMO-SWP'),
  });
  const rack = await createRack(admin, { storeId, number: rackNumber, idempotencyKey: unique('sweep-rack') });
  const pending = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId } } });
  await applyRackTask(admin, {
    rackId: rack.id,
    stockItemId,
    task: 'IN',
    // Only what is actually pending for this order — a second packageOrder
    // call in the same test has just its own 2 units waiting.
    quantity: pending.pendingIn,
    expectedStockVersion: 0,
    expectedPendingVersion: pending.version,
    idempotencyKey: unique('sweep-rack-in'),
  });
  const started = await startReadyParcelBatch(admin, { storeId, idempotencyKey: unique('sweep-start') });
  const batch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: started.batchId } });
  const entry = await prisma.readyParcelBatchOrder.findFirstOrThrow({ where: { batchId: batch.id, orderId } });
  await setReadyParcelDecision(admin, {
    storeId,
    batchId: batch.id,
    expectedBatchVersion: batch.version,
    entryId: entry.id,
    expectedEntryVersion: entry.version,
    decision: 'PACKAGED',
    idempotencyKey: unique('sweep-package'),
  });
  const current = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batch.id } });
  await confirmReadyParcelBatch(admin, {
    storeId,
    batchId: batch.id,
    expectedBatchVersion: current.version,
    idempotencyKey: unique('sweep-confirm'),
  });
  return rack.id;
}

/** Confirm + book so the order sits at Ready to dispatch with a live parcel. */
async function readyOrder(quantity = 2): Promise<string> {
  const { id } = await createOrder(clerk, baseOrder(storeId, quantity));
  await changeOrderStatus(clerk, { orderId: id, status: 'CONFIRMED' });
  await bookConsignment(clerk, {
    orderId: id,
    recipientName: 'Test Receiver',
    recipientPhone: '01712345678',
    recipientAddress: '12 Test Road, Bogura',
    codAmount: '2060.00',
    note: null,
    consignmentId: unique('DEMO-SWP'),
  });
  expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('READY_TO_DISPATCH');
  return id;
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
  otherStoreId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  stockItemId = await makeProduct(unique('Sweep item'));
  clerk = await createUserContext(prisma, {
    permissions: ['orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.confirm', 'orders.mark_dispatched', 'courier.booking.create'],
    storeIds: [storeId],
  });
  await stockIn(10);
  await stockIn(10, stockItemId, otherStoreId);
  expect(await getAvailability(storeId, [stockItemId])).toBeDefined();
});

afterAll(() => {
  setNodeEnv(originalNodeEnv);
});

describe('status-wide actions', () => {
  it('confirms every in-scope Pending order regardless of non-status attributes, leaving other stores alone', async () => {
    const a = await createOrder(clerk, baseOrder(storeId, 2, 'Bogura'));
    const b = await createOrder(clerk, baseOrder(storeId, 2, 'Dhaka'));
    const foreign = await createOrder(admin, baseOrder(otherStoreId));

    const result = await bulkMarkAllConfirmed(clerk);
    expect(result.failed).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.updated.map((row) => row.orderId).sort()).toEqual([a.id, b.id].sort());
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('CONFIRMED');
    // The other store's Pending order is outside the clerk's assignment scope.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: foreign.id } })).status).toBe('PENDING');
  });

  it('processes more orders than one internal chunk with no artificial cap', async () => {
    await stockIn(200);
    const ids: string[] = [];
    for (let index = 0; index < 105; index += 1) {
      ids.push((await createOrder(clerk, baseOrder(storeId, 1))).id);
    }
    const result = await bulkMarkAllConfirmed(clerk);
    expect(result.updated).toHaveLength(105);
    expect(result.failed).toEqual([]);
    expect(new Set(result.updated.map((row) => row.orderId))).toEqual(new Set(ids));
  }, 180_000);

  it('dispatches Packaged orders only; Ready to dispatch orders are never swept', async () => {
    const packagedId = (await createOrder(clerk, baseOrder())).id;
    const rackId = await packageOrder(packagedId);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: packagedId } })).status).toBe('PACKAGED');
    expect((await prisma.rackStock.findUniqueOrThrow({ where: { rackId_stockItemId: { rackId, stockItemId } } })).quantity).toBe(8);
    // A Ready to dispatch order deliberately sits in scope: its packaging
    // step has not happened, so the sweep must not touch it — it is
    // dispatched one order at a time (which warns that packaging is bypassed).
    const readyId = await readyOrder();

    const result = await bulkMarkAllDispatched(clerk);
    expect(result.failed).toEqual([]);
    expect(result.updated.map((row) => row.orderId).sort()).toEqual([packagedId]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: packagedId } })).status).toBe('DISPATCHED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: readyId } })).status).toBe('READY_TO_DISPATCH');
    // The Packaged order already racked out at Ready Parcel: dispatching it
    // must not pull the rack again or create a second pending rack-out.
    expect((await prisma.rackStock.findUniqueOrThrow({ where: { rackId_stockItemId: { rackId, stockItemId } } })).quantity).toBe(8);
    const pending = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId } } });
    expect(pending.pendingOut).toBe(0);
  });

  it('continues past an undispatchable Packaged order and reports it', async () => {
    const { id: blockedId } = await createOrder(clerk, baseOrder());
    await packageOrder(blockedId);
    // Cancel the booking underneath it: dispatch must refuse this one order
    // without stopping the sweep.
    await prisma.courierConsignment.update({
      where: { orderId: blockedId },
      data: { cancelledAt: new Date(), status: 'cancelled' },
    });
    // A second, dispatchable Packaged order: the sweep continues past the
    // blocked one and dispatches only this one. Packaging it needs its own
    // pending rack-in stock (the seeded 10 units already went into rack 1).
    await stockIn(10);
    const goodId = (await createOrder(clerk, baseOrder())).id;
    await packageOrder(goodId, 2);

    const result = await bulkMarkAllDispatched(clerk);
    expect(result.updated.map((row) => row.orderId)).toEqual([goodId]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.orderId).toBe(blockedId);
    expect(result.failed[0]?.reason).toBeTruthy();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: blockedId } })).status).toBe('PACKAGED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: goodId } })).status).toBe('DISPATCHED');
  });

  it('counts candidates from store scope alone, never from list filters', async () => {
    await createOrder(clerk, baseOrder());
    await createOrder(clerk, baseOrder());
    const confirmed = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: confirmed.id, status: 'CONFIRMED' });
    await readyOrder();
    await createOrder(admin, baseOrder(otherStoreId));

    // No readyToDispatch key exists any more: Ready orders are counted only
    // alongside their own status, and the dispatch sweep is Packaged-only.
    expect(await statusWideCounts(clerk)).toEqual({
      pending: 2,
      confirmedBookable: 1,
      packaged: 0,
    });
    // A super admin's scope is every store.
    expect((await statusWideCounts(admin)).pending).toBe(3);
  });
});

describe('status-wide courier sending', () => {
  it('books every Confirmed order without a parcel through the bulk endpoint', async () => {
    const a = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: a.id, status: 'CONFIRMED' });
    const b = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: b.id, status: 'CONFIRMED' });
    const pending = await createOrder(clerk, baseOrder());
    const foreign = await createOrder(admin, baseOrder(otherStoreId));
    await changeOrderStatus(admin, { orderId: foreign.id, status: 'CONFIRMED' });

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED' });
    expect(result.failed).toEqual([]);
    expect(result.updated.map((entry) => entry.orderId).sort()).toEqual([a.id, b.id].sort());
    for (const orderId of [a.id, b.id]) {
      expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('READY_TO_DISPATCH');
      const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId } });
      expect(consignment.trackingCode).toBeTruthy();
      expect(consignment.consignmentId).toBeTruthy();
    }
    expect((await prisma.order.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe('PENDING');
    expect(await prisma.courierConsignment.count({ where: { orderId: pending.id } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: foreign.id } })).status).toBe('CONFIRMED');
    expect(await prisma.courierConsignment.count({ where: { orderId: foreign.id } })).toBe(0);
  });

  it('refuses to fall back to individual bookings for a provider without bulk booking', async () => {
    const confirmed = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: confirmed.id, status: 'CONFIRMED' });

    const result = await bulkBookAllConfirmed(clerk, { mode: 'ALL_CONFIRMED', provider: 'manual' });
    expect(result.updated).toEqual([]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.orderId).toBe(confirmed.id);
    expect(result.failed[0]?.reason).toMatch(/does not support courier booking/);
    expect(await prisma.courierConsignment.count({ where: { orderId: confirmed.id } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: confirmed.id } })).status).toBe('CONFIRMED');
  });
});

describe('status-wide store scope (selected store, not every assigned store)', () => {
  it('pins a multi-store regular user to their ONE selected store for counts and processing', async () => {
    const multi = await createUserContext(prisma, {
      permissions: ['orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.confirm', 'orders.mark_dispatched', 'courier.booking.create'],
      storeIds: [storeId, otherStoreId],
    });
    const home = await createOrder(multi, baseOrder(storeId));
    const away = await createOrder(multi, baseOrder(otherStoreId));

    // activeStoreId defaults to the first assigned store in the factory.
    expect((await statusWideCounts(multi)).pending).toBe(1);
    const result = await bulkMarkAllConfirmed(multi);
    expect(result.updated.map((row) => row.orderId)).toEqual([home.id]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: away.id } })).status).toBe('PENDING');

    // Switching the selected store (server-side context) switches the sweep scope.
    const switched = { ...multi, activeStoreId: otherStoreId };
    expect((await statusWideCounts(switched)).pending).toBe(1);
    const second = await bulkMarkAllConfirmed(switched);
    expect(second.updated.map((row) => row.orderId)).toEqual([away.id]);
  });

  it('confines a SuperAdmin to the selected store, and aggregates only on explicit All Stores', async () => {
    await createOrder(admin, baseOrder(storeId));
    await createOrder(admin, baseOrder(otherStoreId));

    const selected = { ...admin, activeStoreId: storeId };
    expect((await statusWideCounts(selected)).pending).toBe(1);
    const run = await bulkMarkAllConfirmed(selected);
    expect(run.updated).toHaveLength(1);

    const all = { ...admin, activeStoreId: 'all' };
    expect((await statusWideCounts(all)).pending).toBe(1);
  });

  it('excludes inactive and deleted stores from every scope', async () => {
    const thirdStoreId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
    await stockIn(5, stockItemId, thirdStoreId);
    await createOrder(admin, baseOrder(thirdStoreId));

    await prisma.store.update({ where: { id: thirdStoreId }, data: { isActive: false } });
    const all = { ...admin, activeStoreId: 'all' };
    expect((await statusWideCounts(all)).pending).toBe(0);

    // Hand-edited deleted-but-active rows are excluded by the deletion marker too.
    await prisma.store.update({ where: { id: thirdStoreId }, data: { isActive: true, deletedAt: new Date() } });
    expect((await statusWideCounts(all)).pending).toBe(0);
    const selected = { ...admin, activeStoreId: thirdStoreId };
    expect((await statusWideCounts(selected)).pending).toBe(0);
  });
});

describe('durable status-wide operations', () => {
  it('freezes the candidate snapshot, resumes across chunks, and paginates progress', async () => {
    const a = await createOrder(clerk, baseOrder());
    const b = await createOrder(clerk, baseOrder());
    const c = await createOrder(clerk, baseOrder());

    const operation = await createStatusWideOperation(clerk, 'CONFIRM_ALL');
    expect(operation.candidateCount).toBe(3);
    expect(operation.remainingCount).toBe(3);

    // A new Pending order created AFTER the snapshot must not join this operation.
    const late = await createOrder(clerk, baseOrder());

    const first = await processStatusWideOperationChunk(clerk, operation.id, 2);
    expect(first.successCount).toBe(2);
    expect(first.remainingCount).toBe(1);
    expect(first.status).toBe('PROCESSING');

    const page = await getStatusWideOperation(clerk, operation.id, 2, 2);
    expect(page.total).toBe(3);
    expect(page.pageCount).toBe(2);
    expect(page.candidates).toHaveLength(1);

    const done = await processStatusWideOperationChunk(clerk, operation.id, 2);
    expect(done.status).toBe('COMPLETED');
    expect(done.successCount).toBe(3);
    expect(done.remainingCount).toBe(0);
    for (const order of [a, b, c]) {
      expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
    }
    expect((await prisma.order.findUniqueOrThrow({ where: { id: late.id } })).status).toBe('PENDING');
  });

  it('never processes one candidate twice under concurrent chunk workers', async () => {
    await createOrder(clerk, baseOrder());
    await createOrder(clerk, baseOrder());
    await createOrder(clerk, baseOrder());
    const operation = await createStatusWideOperation(clerk, 'CONFIRM_ALL');

    const [one, two] = await Promise.all([
      processStatusWideOperationChunk(clerk, operation.id, 2),
      processStatusWideOperationChunk(clerk, operation.id, 2),
    ]);
    // Each worker returns a recount taken when its own chunk settles; a
    // worker that loses every claim returns before the other's settlements
    // land. The safety invariant is the drained end state below: every
    // candidate claimed and settled exactly once.
    expect(one.candidateCount).toBe(3);
    expect(two.candidateCount).toBe(3);
    const final = await processStatusWideOperationChunk(clerk, operation.id, 10);
    expect(final.successCount).toBe(3);
    expect(final.failureCount).toBe(0);
    const candidates = await prisma.bulkOperationCandidate.findMany({ where: { operationId: operation.id } });
    expect(candidates.map((row) => row.attempts)).toEqual([1, 1, 1]);
    expect(candidates.every((row) => row.state === 'SUCCEEDED')).toBe(true);
  });

  it('skips candidates whose store left the frozen scope mid-operation', async () => {
    const order = await createOrder(clerk, baseOrder());
    const operation = await createStatusWideOperation(clerk, 'CONFIRM_ALL');
    await prisma.store.update({ where: { id: storeId }, data: { isActive: false } });

    const summary = await processStatusWideOperationChunk(clerk, operation.id, 10);
    expect(summary.skippedCount).toBe(1);
    expect(summary.successCount).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
    const progress = await getStatusWideOperation(clerk, operation.id);
    expect(progress.candidates[0]?.reason).toMatch(/outside the operation/);
  });

  it('retries only definitively failed candidates after the cause is fixed', async () => {
    // A Packaged order (the only status the dispatch sweep processes) whose
    // booking is cancelled under it, so its first dispatch attempt fails.
    const readyId = (await createOrder(clerk, baseOrder())).id;
    await packageOrder(readyId);
    await prisma.courierConsignment.update({
      where: { orderId: readyId },
      data: { cancelledAt: new Date(), status: 'cancelled' },
    });
    const operation = await createStatusWideOperation(clerk, 'DISPATCH_ALL');
    const first = await processStatusWideOperationChunk(clerk, operation.id, 10);
    expect(first.failureCount).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: readyId } })).status).toBe('PACKAGED');

    await prisma.courierConsignment.update({ where: { orderId: readyId }, data: { cancelledAt: null, status: 'booked' } });
    await retryFailedStatusWideOperation(clerk, operation.id);
    const second = await processStatusWideOperationChunk(clerk, operation.id, 10);
    expect(second.successCount).toBe(1);
    expect(second.failureCount).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: readyId } })).status).toBe('DISPATCHED');
  });
});

describe('selected-order bulk status atomicity', () => {
  it('rolls back the whole selected set when a later order fails inside the transaction', async () => {
    const itemId = await makeProduct(unique('Atomic item'));
    const payload = () => ({
      ...baseOrder(storeId, 1),
      lines: [{ stockItemId: itemId, quantity: 1, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
    });
    const first = await createOrder(clerk, payload());
    const second = await createOrder(clerk, payload());
    expect((await prisma.order.findUniqueOrThrow({ where: { id: first.id } })).status).toBe('PRE_ORDER');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: second.id } })).status).toBe('PRE_ORDER');

    // Exactly one unit exists: each order passes the preview on its own, but
    // confirming the first consumes the unit the second needs.
    await stockIn(1, itemId, storeId);
    await expect(bulkChangeStatus(clerk, { orderIds: [first.id, second.id], target: 'CONFIRMED' })).rejects.toThrow();

    expect((await prisma.order.findUniqueOrThrow({ where: { id: first.id } })).status).toBe('PRE_ORDER');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: second.id } })).status).toBe('PRE_ORDER');
    expect((await getAvailability(storeId, [itemId])).get(itemId)?.available).toBe(1);
  });

  it('applies a fully eligible selected set and reports every order', async () => {
    const a = await createOrder(clerk, baseOrder());
    const b = await createOrder(clerk, baseOrder());
    const result = await bulkChangeStatus(clerk, { orderIds: [a.id, b.id], target: 'CONFIRMED' });
    expect(result.failed).toEqual([]);
    expect(result.updated.map((row) => row.orderId).sort()).toEqual([a.id, b.id].sort());
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('CONFIRMED');
  });
});


describe('bulk preview selection (explicit + deselected sets)', () => {
  async function pendingOrder(store = storeId): Promise<string> {
    // The clerk is only assigned to storeId; foreign orders are created by
    // the super-admin so they exist outside the clerk's scope.
    const order = await createOrder(store === storeId ? clerk : admin, baseOrder(store));
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
    return order.id;
  }

  async function drain(operationId: string) {
    let summary = await processStatusWideOperationChunk(clerk, operationId, 50);
    while (summary.remainingCount > 0) {
      summary = await processStatusWideOperationChunk(clerk, operationId, 50);
    }
    return summary;
  }

  it('lists only server-authorized candidates (id/code/status) for the preview dialog', async () => {
    const mine = await pendingOrder();
    const foreign = await pendingOrder(otherStoreId);
    const candidates = await statusWideCandidates(clerk, 'CONFIRM_ALL');
    expect(candidates.map((candidate) => candidate.orderId)).toEqual([mine]);
    expect(candidates[0]).toMatchObject({ status: 'PENDING' });
    expect(typeof candidates[0]?.code).toBe('string');
    expect(foreign).not.toBe(mine);
  });

  it('confirm-all with an explicit selection processes exactly those orders', async () => {
    const a = await pendingOrder();
    const b = await pendingOrder();
    const c = await pendingOrder();
    const operation = await createStatusWideOperation(clerk, 'CONFIRM_ALL', { orderIds: [a, b] });
    expect(operation.candidateCount).toBe(2);
    await drain(operation.id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a } })).status).toBe('CONFIRMED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: b } })).status).toBe('CONFIRMED');
    // Unchecked in the preview: untouched.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: c } })).status).toBe('PENDING');
  });

  it('confirm-all with a deselected set processes all eligible minus the exclusions', async () => {
    const a = await pendingOrder();
    const b = await pendingOrder();
    const c = await pendingOrder();
    const operation = await createStatusWideOperation(clerk, 'CONFIRM_ALL', { deselectedOrderIds: [c] });
    expect(operation.candidateCount).toBe(2);
    await drain(operation.id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a } })).status).toBe('CONFIRMED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: c } })).status).toBe('PENDING');
    expect(b).toBeTruthy();
  });

  it('rejects an explicit selection containing another store\'s order and creates no operation', async () => {
    const mine = await pendingOrder();
    const foreign = await pendingOrder(otherStoreId);
    const before = await prisma.bulkOperation.count();
    await expect(createStatusWideOperation(clerk, 'CONFIRM_ALL', { orderIds: [mine, foreign] })).rejects.toThrow(/not Pending orders in your selected store scope/);
    expect(await prisma.bulkOperation.count()).toBe(before);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: mine } })).status).toBe('PENDING');
  });

  it('rejects an empty explicit selection instead of falling back to process-all', async () => {
    await pendingOrder();
    await expect(createStatusWideOperation(clerk, 'CONFIRM_ALL', { orderIds: [] })).rejects.toThrow(/Select at least one order/);
    await expect(createStatusWideOperation(clerk, 'DISPATCH_ALL', { orderIds: [] })).rejects.toThrow(/Select at least one order/);
  });

  it('dispatch-all selection can never include a Ready-to-dispatch order (Packaged only)', async () => {
    const packagedId = (await createOrder(clerk, baseOrder())).id;
    await packageOrder(packagedId);
    const readyId = await readyOrder();
    // Explicitly selecting the Ready order is a scope error, never a bypass
    // of the Ready Parcel packaging step.
    await expect(createStatusWideOperation(clerk, 'DISPATCH_ALL', { orderIds: [readyId] })).rejects.toThrow(/not Packaged orders/);
    const operation = await createStatusWideOperation(clerk, 'DISPATCH_ALL', { orderIds: [packagedId] });
    await drain(operation.id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: packagedId } })).status).toBe('DISPATCHED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: readyId } })).status).toBe('READY_TO_DISPATCH');
  });

  it('revalidates at processing time: an order that left Pending is skipped, not forced', async () => {
    const a = await pendingOrder();
    const b = await pendingOrder();
    const operation = await createStatusWideOperation(clerk, 'CONFIRM_ALL', { orderIds: [a, b] });
    await changeOrderStatus(clerk, { orderId: b, status: 'CONFIRMED' });
    const summary = await drain(operation.id);
    expect(summary.successCount).toBe(1);
    expect(summary.skippedCount).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a } })).status).toBe('CONFIRMED');
  });
});
