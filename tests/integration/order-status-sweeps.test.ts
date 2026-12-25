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
  bulkMarkAllConfirmed,
  bulkMarkAllDispatched,
  changeOrderStatus,
  createOrder,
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
async function packageOrder(orderId: string): Promise<string> {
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
  const rack = await createRack(admin, { storeId, number: 1, idempotencyKey: unique('sweep-rack') });
  const pending = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId } } });
  await applyRackTask(admin, {
    rackId: rack.id,
    stockItemId,
    task: 'IN',
    quantity: 10,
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
    permissions: ['orders.view', 'orders.create', 'orders.confirm', 'orders.mark_dispatched', 'courier.booking.create'],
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

  it('dispatches Ready to dispatch and Packaged orders together; Packaged racks out nothing twice', async () => {
    const packagedId = (await createOrder(clerk, baseOrder())).id;
    const rackId = await packageOrder(packagedId);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: packagedId } })).status).toBe('PACKAGED');
    expect((await prisma.rackStock.findUniqueOrThrow({ where: { rackId_stockItemId: { rackId, stockItemId } } })).quantity).toBe(8);
    const readyId = await readyOrder();

    const result = await bulkMarkAllDispatched(clerk);
    expect(result.failed).toEqual([]);
    expect(result.updated.map((row) => row.orderId).sort()).toEqual([packagedId, readyId].sort());
    expect((await prisma.order.findUniqueOrThrow({ where: { id: packagedId } })).status).toBe('DISPATCHED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: readyId } })).status).toBe('DISPATCHED');
    // The Packaged order already racked out at Ready Parcel: dispatching it
    // must not pull the rack again or create a second pending rack-out.
    expect((await prisma.rackStock.findUniqueOrThrow({ where: { rackId_stockItemId: { rackId, stockItemId } } })).quantity).toBe(8);
    const pending = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId } } });
    // Only the Ready order's normal dispatch rack-out task (2 units) exists.
    expect(pending.pendingOut).toBe(2);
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
    const goodId = await readyOrder();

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

    expect(await statusWideCounts(clerk)).toEqual({
      pending: 2,
      confirmedBookable: 1,
      readyToDispatch: 1,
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
