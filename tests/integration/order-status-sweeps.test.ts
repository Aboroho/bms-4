import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { applyRackTask, createRack, getAvailability } from '@/features/inventory/server';
import { confirmReadyParcelBatch, setReadyParcelDecision, startReadyParcelBatch } from '@/features/inventory/server';
import { bookConsignment } from '@/features/courier/server';
import {
  bulkMarkAllConfirmed,
  bulkMarkAllDispatched,
  changeOrderStatus,
  createOrder,
  previewStatusSweep,
  statusSweepCandidates,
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

const baseOrder = (store = storeId) => ({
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
  deliveryDistrict: 'Bogura',
  deliveryUpazila: 'Sadar',
  deliveryNote: null,
  lines: [{ stockItemId, quantity: 2, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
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

describe('filter-wide status sweeps', () => {
  it('previews then confirms every in-scope Pending order, leaving other stores alone', async () => {
    const a = await createOrder(clerk, baseOrder());
    const b = await createOrder(clerk, baseOrder());
    const foreign = await createOrder(admin, baseOrder(otherStoreId));

    const preview = await previewStatusSweep(clerk, 'PENDING', 'CONFIRMED', {});
    expect(preview).toMatchObject({ total: 2, eligibleCount: 2, blockedCount: 0 });

    const result = await bulkMarkAllConfirmed(clerk, {});
    expect(result.updated.map((row) => row.orderId).sort()).toEqual([a.id, b.id].sort());
    expect(result.failed).toEqual([]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('CONFIRMED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('CONFIRMED');
    // The other store's Pending order is outside the clerk's assignment scope.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: foreign.id } })).status).toBe('PENDING');
  });

  it('honours the accepted filters and the bounded limit', async () => {
    await createOrder(clerk, baseOrder());
    await createOrder(clerk, baseOrder());
    await createOrder(clerk, baseOrder());

    expect(await previewStatusSweep(clerk, 'PENDING', 'CONFIRMED', { filters: { district: 'Dhaka' } })).toMatchObject({ total: 0 });
    expect(await previewStatusSweep(clerk, 'PENDING', 'CONFIRMED', { limit: 2 })).toMatchObject({ total: 2, eligibleCount: 2 });

    const candidates = await statusSweepCandidates(clerk, 'PENDING', { limit: 1 });
    expect(candidates).toHaveLength(1);
  });

  it('dispatches Packaged orders without racking them out a second time', async () => {
    const { id: orderId } = await createOrder(clerk, baseOrder());
    const rackId = await packageOrder(orderId);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('PACKAGED');
    const rackAfterPackaging = await prisma.rackStock.findUniqueOrThrow({
      where: { rackId_stockItemId: { rackId, stockItemId } },
    });
    expect(rackAfterPackaging.quantity).toBe(8);

    const preview = await previewStatusSweep(clerk, 'PACKAGED', 'DISPATCHED', { storeId });
    expect(preview).toMatchObject({ total: 1, eligibleCount: 1, blockedCount: 0 });

    const result = await bulkMarkAllDispatched(clerk, { storeId });
    expect(result.updated.map((row) => row.orderId)).toEqual([orderId]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('DISPATCHED');
    // Standard dispatch suppressed the duplicate rack-out: the rack is untouched.
    expect(
      (await prisma.rackStock.findUniqueOrThrow({ where: { rackId_stockItemId: { rackId, stockItemId } } })).quantity,
    ).toBe(8);
  });

  it('refuses the whole Packaged sweep when an order has no live booking', async () => {
    // Package a booked order, then cancel the booking underneath it.
    const { id: secondId } = await createOrder(clerk, baseOrder());
    await packageOrder(secondId);
    await prisma.courierConsignment.update({
      where: { orderId: secondId },
      data: { cancelledAt: new Date(), status: 'cancelled' },
    });

    const preview = await previewStatusSweep(clerk, 'PACKAGED', 'DISPATCHED', { storeId });
    expect(preview.total).toBe(1);
    expect(preview.eligibleCount).toBe(0);
    expect(preview.blockedCount).toBe(1);
    expect(preview.blocked[0]?.reason).toBeTruthy();

    await expect(bulkMarkAllDispatched(clerk, { storeId })).rejects.toMatchObject({ code: 'BULK_INELIGIBLE' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: secondId } })).status).toBe('PACKAGED');
  });
});
