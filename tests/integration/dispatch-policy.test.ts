import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { applyMovements, getAvailability } from '@/features/inventory/service';
import { bookConsignment } from '@/features/courier/service';
import { withTransaction } from '@/lib/db-utils';
import {
  changeOrderStatus,
  createOrder,
  deleteCancelledOrder,
  getOrderDetail,
  listOrders,
  markOrderDispatched,
  recordCollectedAmount,
  recordLineStatusChanges,
  updateOrder,
} from '@/features/orders/service';
import { deriveOrderStatus, POST_DISPATCH_ORDER_STATUSES } from '@/features/orders/status';
import { getReturnContext } from '@/features/returns/service';
import { orderProfitDetail } from '@/features/reports/order-profit';

/*
 * Dispatch policy: `DISPATCHED` is an order-level status.
 *
 * The parcel leaves the shop once, so the order header carries the fact and the
 * line rows keep the status their quantity is really in (Confirmed while it is
 * still reserved for this order). These tests walk every interaction that can
 * touch a dispatched order — dispatch, delivery, partial delivery, recall,
 * returns, exchanges, cancelling, editing, reporting — and check that the stock
 * ledger and the derived header still tell the same story.
 */

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let clerk: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
let secondStockItemId: string;
const env = process.env as Record<string, string | undefined>;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  env.NODE_ENV = 'development';
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  storeId = (await createStore(prisma)).id;
  stockItemId = await makeProduct(unique('Policy item'));
  secondStockItemId = await makeProduct(unique('Policy item B'), '1500.00', '900.00');
  clerk = await createUserContext(prisma, {
    permissions: [
      'orders.view', 'orders.create', 'orders.edit', 'orders.confirm', 'orders.hold',
      'orders.cancel', 'orders.courier', 'orders.book_courier', 'orders.mark_dispatched',
      'returns.delivery_result', 'returns.process', 'returns.outcome', 'exchanges.manage',
    ],
    storeIds: [storeId],
  });
  await stockIn(10);
  await stockIn(10, secondStockItemId);
});

async function makeProduct(title: string, price = '1000.00', cost: string | null = '600.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('POL').toUpperCase(),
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
    variants: [{ sku: unique('PV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: price, cost, isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

async function stockIn(quantity: number, itemId = stockItemId): Promise<void> {
  await withTransaction(async (tx) => {
    await applyMovements(tx, [{
      stockItemId: itemId,
      sourceBucket: 'NULL',
      destinationBucket: 'ON_HAND',
      destinationStoreId: storeId,
      quantity,
      type: 'PURCHASE_RECEIPT',
      referenceType: 'Test',
      referenceId: unique('opening'),
      reason: 'Opening stock for a test',
    }], { actorId: admin.id, actorName: admin.name });
  });
}

const balanceOf = async (itemId = stockItemId) => (await getAvailability(storeId, [itemId])).get(itemId)!;

const baseOrder = (overrides: { quantity?: number; itemId?: string } = {}) => ({
  storeId,
  channel: 'FACEBOOK' as const,
  orderDate: '',
  customerId: null,
  customerName: unique('Policy Buyer'),
  customerPhone: '01712345678',
  customerAltPhone: null,
  saveCustomer: false,
  internalNote: null,
  deliveryAddress: '12 Policy Road',
  deliveryDistrict: 'Bogura',
  deliveryUpazila: 'Sadar',
  deliveryNote: null,
  lines: [{
    stockItemId: overrides.itemId ?? stockItemId,
    quantity: overrides.quantity ?? 2,
    unitPrice: '1000.00',
    discountType: null as null,
    discountValue: null as null,
  }],
  deliveryCharge: '60.00',
  orderDiscountType: null as null,
  orderDiscountValue: null as null,
  amountPaid: null as null,
  idempotencyKey: unique('policy-order'),
});

async function confirmAndBook(orderId: string): Promise<void> {
  await changeOrderStatus(admin, { orderId, status: 'CONFIRMED' });
  await bookConsignment(admin, {
    orderId,
    recipientName: 'Policy Receiver',
    recipientPhone: '01712345678',
    recipientAddress: '12 Policy Road, Bogura',
    codAmount: '2060.00',
    note: null,
  });
}

/** The ordinary journey: create → confirm → book → dispatch. */
async function dispatchedOrder(overrides: { quantity?: number; items?: Array<{ itemId: string; quantity: number }> } = {}): Promise<{ id: string; lineIds: string[] }> {
  const input = overrides.items
    ? {
      ...baseOrder(),
      lines: overrides.items.map((item) => ({
        stockItemId: item.itemId,
        quantity: item.quantity,
        unitPrice: '1000.00',
        discountType: null as null,
        discountValue: null as null,
      })),
    }
    : baseOrder({ quantity: overrides.quantity });
  const created = await createOrder(clerk, input);
  await confirmAndBook(created.id);
  await markOrderDispatched(admin, { orderId: created.id });
  const lines = await prisma.orderLine.findMany({ where: { orderId: created.id }, orderBy: { position: 'asc' }, select: { id: true } });
  return { id: created.id, lineIds: lines.map((line) => line.id) };
}

const orderStatus = async (orderId: string) => (await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } })).status;
const lineStatuses = async (orderId: string) => prisma.orderLine.findMany({
  where: { orderId },
  orderBy: { position: 'asc' },
  select: { id: true, status: true, quantity: true },
});

describe('dispatch is recorded once, on the order', () => {
  it('leaves every line in its reserving status and takes the units out of the shelf', async () => {
    const { id } = await dispatchedOrder();

    expect(await orderStatus(id)).toBe('DISPATCHED');
    // 2 units left On hand for this order and are still reserved for it.
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 2, complete: 0, available: 6 });

    const lines = await lineStatuses(id);
    expect(lines.map((line) => line.status)).toEqual(['CONFIRMED']);
    // No line ever reports Dispatched.
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id, scope: 'LINE', toStatus: 'DISPATCHED' } })).toBe(0);
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id, scope: 'ORDER', toStatus: 'DISPATCHED' } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id }, select: { dispatchedAt: true } })).dispatchedAt).toBeInstanceOf(Date);
  });

  it('cannot be recorded by a plain status change, a bulk action, or twice', async () => {
    const { id } = await dispatchedOrder();

    await expect(changeOrderStatus(admin, { orderId: id, status: 'DISPATCHED' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(markOrderDispatched(admin, { orderId: id })).rejects.toMatchObject({ code: 'NOTHING_TO_DISPATCH' });
    expect(await orderStatus(id)).toBe('DISPATCHED');
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 2 });
  });

  it('refuses dispatch for an order whose courier was never booked', async () => {
    const created = await createOrder(clerk, baseOrder());
    await changeOrderStatus(admin, { orderId: created.id, status: 'CONFIRMED' });
    await expect(markOrderDispatched(admin, { orderId: created.id })).rejects.toMatchObject({ code: 'COURIER_NOT_BOOKED' });
    expect(await orderStatus(created.id)).toBe('CONFIRMED');
    expect(await balanceOf()).toMatchObject({ booked: 2, complete: 0 });
  });
});

describe('the dispatch action the courier card calls', () => {
  it('is guarded by orders.mark_dispatched and records the handover once', async () => {
    const created = await createOrder(clerk, baseOrder());
    await confirmAndBook(created.id);

    const withoutPermission = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeId] });
    await expect(markOrderDispatched(withoutPermission, { orderId: created.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await orderStatus(created.id)).toBe('READY_TO_DISPATCH');

    const result = await markOrderDispatched(clerk, { orderId: created.id, note: 'Handed to the courier' });
    expect(result.moved).toBe(1);
    expect(await orderStatus(created.id)).toBe('DISPATCHED');
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 2 });
  });
});

describe('delivery outcomes from a dispatched parcel', () => {
  it('delivers in full: one movement, header Delivered, nothing left reserved', async () => {
    const { id, lineIds } = await dispatchedOrder();

    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'Courier delivered the parcel',
      changes: [{ lineId: lineIds[0]!, quantity: 2, targetStatus: 'DELIVERED' }],
    });

    expect(await orderStatus(id)).toBe('DELIVERED');
    expect((await lineStatuses(id)).map((line) => line.status)).toEqual(['DELIVERED']);
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, complete: 2, available: 8 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id }, select: { deliveredAt: true } })).deliveredAt).toBeInstanceOf(Date);
  });

  it('keeps the header Dispatched while part of the parcel has no outcome yet', async () => {
    const { id, lineIds } = await dispatchedOrder({ quantity: 3 });

    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'One unit delivered',
      changes: [{ lineId: lineIds[0]!, quantity: 1, targetStatus: 'DELIVERED' }],
    });

    // A mixed physical state: one delivered (Complete), the rest still in the parcel
    // (reserved here). `onHand` is business-wide and drops as units settle.
    expect(await orderStatus(id)).toBe('MIXED');
    expect(await balanceOf()).toMatchObject({ onHand: 7, booked: 2, complete: 1 });
    // The dispatched stamp is on the order and stays there.
    const dispatchedAt = await prisma.order.findUniqueOrThrow({ where: { id }, select: { dispatchedAt: true } });
    expect(dispatchedAt.dispatchedAt).toBeInstanceOf(Date);
  });

  it('reports a recall of the undelivered parcel as return processing, not as stock coming back', async () => {
    const { id, lineIds } = await dispatchedOrder();

    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'Customer refused the parcel',
      changes: [{ lineId: lineIds[0]!, quantity: 2, targetStatus: 'RETURN_PROCESSING' }],
    });

    expect(await orderStatus(id)).toBe('RETURN_PROCESSING');
    // The units are in incoming transit, not on the shelf.
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, complete: 0, incomingTransit: 2, available: 8 });
  });

  it('refuses an outcome for an order that never left the shop', async () => {
    const created = await createOrder(clerk, baseOrder());
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.id } });

    await expect(recordLineStatusChanges(clerk, {
      orderId: created.id,
      reason: 'Not dispatched yet',
      changes: [{ lineId: line.id, quantity: 2, targetStatus: 'DELIVERED' }],
    })).rejects.toMatchObject({ code: 'ORDER_NOT_DISPATCHED' });

    expect(await orderStatus(created.id)).toBe('PENDING');
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: line.id } })).status).toBe('PENDING');
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 2, complete: 0 });
  });

  it('allows a booked-but-not-dispatched order to take no delivery outcome either', async () => {
    const created = await createOrder(clerk, baseOrder());
    await confirmAndBook(created.id);
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.id } });

    await expect(recordLineStatusChanges(clerk, {
      orderId: created.id,
      reason: 'Courier says delivered',
      changes: [{ lineId: line.id, quantity: 2, targetStatus: 'DELIVERED' }],
    })).rejects.toMatchObject({ code: 'ORDER_NOT_DISPATCHED' });
    expect(await orderStatus(created.id)).toBe('READY_TO_DISPATCH');
  });
});

describe('two parcels in one order', () => {
  it('settles each line separately and derives the mixed header', async () => {
    const { id, lineIds } = await dispatchedOrder({
      items: [{ itemId: stockItemId, quantity: 2 }, { itemId: secondStockItemId, quantity: 1 }],
    });
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 2 });
    expect(await balanceOf(secondStockItemId)).toMatchObject({ onHand: 9, booked: 1 });

    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'First item delivered',
      changes: [{ lineId: lineIds[0]!, quantity: 2, targetStatus: 'DELIVERED' }],
    });
    expect(await orderStatus(id)).toBe('MIXED');
    expect(await balanceOf()).toMatchObject({ booked: 0, complete: 2 });
    expect(await balanceOf(secondStockItemId)).toMatchObject({ booked: 1, complete: 0 });

    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'Second item delivered',
      changes: [{ lineId: lineIds[1]!, quantity: 1, targetStatus: 'DELIVERED' }],
    });
    expect(await orderStatus(id)).toBe('DELIVERED');
    expect(await balanceOf(secondStockItemId)).toMatchObject({ booked: 0, complete: 1 });
  });

  it('mixes a delivery and a recall without losing a unit', async () => {
    const { id, lineIds } = await dispatchedOrder({
      items: [{ itemId: stockItemId, quantity: 2 }, { itemId: secondStockItemId, quantity: 1 }],
    });

    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'One delivered, one coming back',
      changes: [
        { lineId: lineIds[0]!, quantity: 2, targetStatus: 'DELIVERED' },
        { lineId: lineIds[1]!, quantity: 1, targetStatus: 'RETURN_PROCESSING' },
      ],
    });

    // One quantity delivered while another is expected back: PD processing.
    expect(await orderStatus(id)).toBe('PD_PROCESSING');
    expect(await balanceOf()).toMatchObject({ booked: 0, complete: 2, incomingTransit: 0 });
    expect(await balanceOf(secondStockItemId)).toMatchObject({ booked: 0, complete: 0, incomingTransit: 1 });
    // Every unit is accounted for: each item's buckets still add up to the 10 stocked.
    const remaining = await getAvailability(storeId, [stockItemId, secondStockItemId]);
    for (const item of [stockItemId, secondStockItemId]) {
      const buckets = remaining.get(item)!;
      expect(buckets.onHand + buckets.complete + buckets.incomingTransit + buckets.booked).toBe(10);
    }
  });
});

describe('editing, cancelling and removing a dispatched order', () => {
  it('keeps the parcel immutable: no quantity edit without the after-dispatch permission', async () => {
    const { id } = await dispatchedOrder();
    const order = await prisma.order.findUniqueOrThrow({
      where: { id },
      select: { version: true, customerName: true, customerPhone: true, deliveryAddress: true, deliveryDistrict: true, deliveryUpazila: true },
    });
    const plainEditor = await createUserContext(prisma, { permissions: ['orders.edit'], storeIds: [storeId] });

    await expect(updateOrder(plainEditor, {
      orderId: id,
      expectedVersion: order.version,
      customerName: order.customerName ?? '',
      customerPhone: order.customerPhone ?? '',
      deliveryAddress: order.deliveryAddress ?? '',
      deliveryDistrict: order.deliveryDistrict ?? '',
      deliveryUpazila: order.deliveryUpazila ?? '',
      deliveryNote: null,
      customerAltPhone: null,
      internalNote: null,
      lines: [{ stockItemId, quantity: 2, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      reason: 'Correcting a typo',
      idempotencyKey: unique('policy-edit'),
    })).rejects.toMatchObject({ code: 'EDIT_AFTER_DISPATCH' });
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 2 });
  });

  it('refuses cancellation after dispatch and keeps every unit where it was', async () => {
    const { id } = await dispatchedOrder();
    await expect(changeOrderStatus(admin, { orderId: id, status: 'CANCELLED', reason: 'Changed mind' }))
      .rejects.toMatchObject({ code: 'ALREADY_DISPATCHED' });
    expect(await orderStatus(id)).toBe('DISPATCHED');
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 2, complete: 0 });
  });

  it('refuses deletion of anything that is not a cancelled order', async () => {
    const { id } = await dispatchedOrder();
    await expect(deleteCancelledOrder(admin, { orderId: id, reason: 'Remove it' })).rejects.toMatchObject({ code: 'NOT_CANCELLED' });
    expect(await orderStatus(id)).toBe('DISPATCHED');
  });
});

describe('returns, exchanges and money on a dispatched order', () => {
  it('starts a return only once dispatched, and moves the units into incoming transit', async () => {
    const created = await createOrder(clerk, baseOrder());
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.id } });
    const before = await getReturnContext(created.id);
    expect(before.canStartReturn).toBe(false);

    await confirmAndBook(created.id);
    await markOrderDispatched(admin, { orderId: created.id });
    expect((await getReturnContext(created.id)).canStartReturn).toBe(true);

    // Record what the courier says actually arrived, then take one unit back.
    await recordLineStatusChanges(clerk, {
      orderId: created.id,
      reason: 'Courier delivered the parcel',
      changes: [{ lineId: line.id, quantity: 2, targetStatus: 'DELIVERED' }],
    });
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, complete: 2 });

    const { createReturn } = await import('@/features/returns/service');
    await createReturn(admin, {
      orderId: created.id,
      lines: [{ orderLineId: line.id, quantity: 1 }],
      reasonKind: 'DEFECTIVE',
      note: 'Arrived scratched',
    });
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, complete: 1, incomingTransit: 1 });
  });

  it('keeps collected money and profit honest while the parcel is out', async () => {
    const { id } = await dispatchedOrder({ quantity: 1 });
    await recordCollectedAmount(admin, id, '1060.00', 'Courier collected the COD');

    // An online order's money only counts once something was delivered, so a
    // parcel in flight is neither revenue nor a cost: it nets to zero.
    const inFlight = await orderProfitDetail(id);
    expect(inFlight.totals.collected.toFixed(2)).toBe('0.00');
    expect(inFlight.totals.productCost.toFixed(2)).toBe('0.00');
    expect(inFlight.totals.profit.toFixed(2)).toBe('0.00');

    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: id } });
    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'Courier delivered the parcel',
      changes: [{ lineId: line.id, quantity: 1, targetStatus: 'DELIVERED' }],
    });

    const delivered = await orderProfitDetail(id);
    expect(delivered.totals.productCost.toFixed(2)).toBe('600.00');
    expect(delivered.totals.profit.toFixed(2)).toBe('400.00');
  });
});

describe('lists, detail and derived status', () => {
  it('shows the dispatched status on the order and never on a line', async () => {
    const { id } = await dispatchedOrder();
    const listed = await listOrders({ status: 'DISPATCHED', page: 1, pageSize: 20 });
    expect(listed.rows.some((row) => row.id === id)).toBe(true);

    const detail = await getOrderDetail(id);
    expect(detail.status).toBe('DISPATCHED');
    expect(detail.lines.every((line) => line.status !== 'DISPATCHED')).toBe(true);
  });

  it('treats every post-dispatch order status as "the parcel is out"', () => {
    // The delivery-outcome guard and the detail page share this list, so a
    // status can never be in one place and missing from the other.
    for (const status of ['DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'MIXED', 'PD_PROCESSING'] as const) {
      expect(POST_DISPATCH_ORDER_STATUSES).toContain(status);
    }
    for (const status of ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH'] as const) {
      expect(POST_DISPATCH_ORDER_STATUSES).not.toContain(status);
    }
  });

  it('derives Dispatched from a fully in-flight order but never from lines alone', async () => {
    const { id } = await dispatchedOrder({ quantity: 2 });
    const lines = await prisma.orderLine.findMany({ where: { orderId: id }, select: { status: true, quantity: true } });
    // The line statuses alone would derive "Confirmed" — the order keeps Dispatched.
    expect(deriveOrderStatus(lines)).toBe('CONFIRMED');
    expect(await orderStatus(id)).toBe('DISPATCHED');
  });
});
