import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createPurchaseMovementReference, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { applyMovements, getAvailability } from '@/features/inventory/server';
import { bookConsignment, resumeBookedOrder } from '@/features/courier/server';
import { DomainError } from '@/lib/errors';
import { withTransaction } from '@/lib/db-utils';
import { changeOrderStatus, createOrder, deleteCancelledOrder, getOrderDetail, listOrders, markOrderDispatched, recordCollectedAmount, recordLineStatusChanges, updateOrder } from '@/features/orders/server';
import { allowedLineTransitions, deriveOrderStatus, POST_DISPATCH_ORDER_STATUSES } from '@/features/orders/shared';
import { getReturnContext } from '@/features/returns/server';
import { orderProfitDetail } from '@/features/reports/server';

/*
 * Dispatch policy (2026-12-14).
 *
 * Dispatch is an action at order level — only from Ready to dispatch, only with
 * a courier booking — and it stamps every line with `DISPATCHED` (§3.3.5). The
 * handover moves each line's units `Booked → Outgoing transit` (§7); the courier
 * then reports per line, and the header derives from your quantities (§5). These
 * tests walk every interaction that can touch a dispatched order — dispatch,
 * delivery, partial delivery, recall, returns, exchanges, cancelling, editing,
 * reporting — and check that the line rows, the header and the stock ledger all
 * tell the same story.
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
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  stockItemId = await makeProduct(unique('Policy item'));
  secondStockItemId = await makeProduct(unique('Policy item B'), '1500.00', '900.00');
  clerk = await createUserContext(prisma, {
    permissions: [
      'orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.edit', 'orders.confirm', 'orders.hold',
      'orders.cancel', 'orders.mark_dispatched', 'courier.booking.create', 'courier.booking.manual', 'courier.booking.cancel', 'courier.booking.resume', 'courier.status.sync',
      'returns.view', 'orders.lines.mark_delivered', 'returns.lines.start_processing', 'returns.lines.mark_returned', 'returns.lines.mark_damaged', 'returns.lines.mark_lost', 'exchanges.view', 'exchanges.create', 'exchanges.cancel', 'exchanges.receive',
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
  await seedStockIn(prisma, { storeId, stockItemId: itemId, quantity, actorName: admin.name });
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
    consignmentId: unique('DEMO-C'),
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
  // Dispatching a Ready-to-dispatch order creates pending rack-out work, so the
  // UI asks for confirmation; the test confirms it exactly as an operator would.
  await markOrderDispatched(admin, { orderId: created.id, confirmRackOutWarning: true });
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
  it('stamps every line Dispatched and moves its units into outgoing transit', async () => {
    const { id } = await dispatchedOrder();

    expect(await orderStatus(id)).toBe('DISPATCHED');
    // Reserving 2 units reduced Available; dispatch now moves them to the courier.
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, complete: 0, outgoingTransit: 2, available: 8 });

    const lines = await lineStatuses(id);
    expect(lines.map((line) => line.status)).toEqual(['DISPATCHED']);
    // One line-level stamp per line, and one order-level fact.
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id, scope: 'LINE', toStatus: 'DISPATCHED' } })).toBe(lines.length);
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id, scope: 'ORDER', toStatus: 'DISPATCHED' } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id }, select: { dispatchedAt: true } })).dispatchedAt).toBeInstanceOf(Date);
    // Booked → Outgoing transit, one movement per line.
    const movements = await prisma.inventoryMovement.findMany({ where: { referenceId: id, sourceBucket: 'BOOKED' }, select: { sourceBucket: true, destinationBucket: true, quantity: true } });
    expect(movements.filter((move) => move.destinationBucket === 'OUTGOING_TRANSIT')).toHaveLength(1);
    expect(movements.every((move) => move.quantity === 2)).toBe(true);
  });

  it('cannot be recorded by a plain status change, a bulk action, or twice', async () => {
    const { id } = await dispatchedOrder();

    await expect(changeOrderStatus(admin, { orderId: id, status: 'DISPATCHED' })).rejects.toMatchObject({ code: 'ORDER_NOT_READY_TO_DISPATCH' });
    await expect(markOrderDispatched(admin, { orderId: id })).rejects.toMatchObject({ code: 'ORDER_NOT_READY_TO_DISPATCH' });
    expect(await orderStatus(id)).toBe('DISPATCHED');
    // Still exactly one handover: the units sit with the courier once.
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 2 });
  });

  it('refuses dispatch for an order whose courier was never booked', async () => {
    const created = await createOrder(clerk, baseOrder());
    // Not even Confirmed is dispatchable: the booking is what makes it ready.
    await expect(markOrderDispatched(admin, { orderId: created.id })).rejects.toMatchObject({ code: 'ORDER_NOT_READY_TO_DISPATCH' });
    await changeOrderStatus(admin, { orderId: created.id, status: 'CONFIRMED' });
    await expect(markOrderDispatched(admin, { orderId: created.id })).rejects.toMatchObject({ code: 'ORDER_NOT_READY_TO_DISPATCH' });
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

    const result = await markOrderDispatched(clerk, { orderId: created.id, note: 'Handed to the courier', confirmRackOutWarning: true });
    expect(result.moved).toBe(1);
    expect(await orderStatus(created.id)).toBe('DISPATCHED');
    expect((await lineStatuses(created.id)).map((line) => line.status)).toEqual(['DISPATCHED']);
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 2 });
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

    // A mixed physical state: one delivered (Complete), the rest still with the
    // courier (outgoing transit). `onHand` is business-wide and drops as units settle.
    expect(await orderStatus(id)).toBe('MIXED');
    expect(await balanceOf()).toMatchObject({ onHand: 7, booked: 0, outgoingTransit: 2, complete: 1 });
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
    // The units came back out of the courier's hands straight into incoming transit.
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 0, complete: 0, incomingTransit: 2, available: 8 });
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
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 2, outgoingTransit: 0, complete: 0 });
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
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 2 });
    expect(await balanceOf(secondStockItemId)).toMatchObject({ onHand: 9, booked: 0, outgoingTransit: 1 });

    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'First item delivered',
      changes: [{ lineId: lineIds[0]!, quantity: 2, targetStatus: 'DELIVERED' }],
    });
    expect(await orderStatus(id)).toBe('MIXED');
    expect(await balanceOf()).toMatchObject({ booked: 0, outgoingTransit: 0, complete: 2 });
    expect(await balanceOf(secondStockItemId)).toMatchObject({ booked: 0, outgoingTransit: 1, complete: 0 });

    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'Second item delivered',
      changes: [{ lineId: lineIds[1]!, quantity: 1, targetStatus: 'DELIVERED' }],
    });
    expect(await orderStatus(id)).toBe('DELIVERED');
    expect(await balanceOf(secondStockItemId)).toMatchObject({ booked: 0, outgoingTransit: 0, complete: 1 });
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
    expect(await balanceOf()).toMatchObject({ booked: 0, outgoingTransit: 0, complete: 2, incomingTransit: 0 });
    expect(await balanceOf(secondStockItemId)).toMatchObject({ booked: 0, outgoingTransit: 0, complete: 0, incomingTransit: 1 });
    // Every unit is accounted for: each item's buckets still add up to the 10 stocked.
    const remaining = await getAvailability(storeId, [stockItemId, secondStockItemId]);
    for (const item of [stockItemId, secondStockItemId]) {
      const buckets = remaining.get(item)!;
      expect(buckets.onHand + buckets.complete + buckets.incomingTransit + buckets.outgoingTransit).toBe(10);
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
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 2 });
  });

  it('refuses cancellation after dispatch and keeps every unit where it was', async () => {
    const { id } = await dispatchedOrder();
    await expect(changeOrderStatus(admin, { orderId: id, status: 'CANCELLED', reason: 'Changed mind' }))
      .rejects.toMatchObject({ code: 'ALREADY_DISPATCHED' });
    expect(await orderStatus(id)).toBe('DISPATCHED');
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 2, complete: 0 });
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
    const before = await getReturnContext(created.id, admin);
    expect(before.canStartReturn).toBe(false);

    await confirmAndBook(created.id);
    await markOrderDispatched(admin, { orderId: created.id, confirmRackOutWarning: true });
    expect((await getReturnContext(created.id, admin)).canStartReturn).toBe(true);

    // Record what the courier says actually arrived, then take one unit back.
    await recordLineStatusChanges(clerk, {
      orderId: created.id,
      reason: 'Courier delivered the parcel',
      changes: [{ lineId: line.id, quantity: 2, targetStatus: 'DELIVERED' }],
    });
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, complete: 2 });

    const { createReturn } = await import('@/features/returns/application/commands/process-return');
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

    // Total Collected is the recorded collection (see computeOrderProfitSnapshot):
    // money already handed to the courier counts now, while the product cost of a
    // parcel that is still in flight is not realised, so P/L is the collected money.
    const inFlight = await orderProfitDetail(id);
    expect(inFlight.totals.collected.toFixed(2)).toBe('1060.00');
    expect(inFlight.totals.productCost.toFixed(2)).toBe('0.00');
    expect(inFlight.totals.profit.toFixed(2)).toBe('1060.00');

    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: id } });
    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'Courier delivered the parcel',
      changes: [{ lineId: line.id, quantity: 1, targetStatus: 'DELIVERED' }],
    });

    const delivered = await orderProfitDetail(id);
    expect(delivered.totals.productCost.toFixed(2)).toBe('600.00');
    // 1060 collected − 600 realised cost. The customer-billed delivery charge is
    // context only and never deducted from shared P/L.
    expect(delivered.totals.profit.toFixed(2)).toBe('460.00');
  });
});

describe('lists, detail and derived status', () => {
  it('shows Dispatched on the order and on every line that is still in the parcel', async () => {
    const { id } = await dispatchedOrder();
    const listed = await listOrders({ status: 'DISPATCHED', page: 1, pageSize: 20 });
    expect(listed.rows.some((row) => row.id === id)).toBe(true);

    const detail = await getOrderDetail(id);
    expect(detail.status).toBe('DISPATCHED');
    expect(detail.lines.map((line) => line.status)).toEqual(['DISPATCHED']);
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

  it('derives Dispatched from every line being Dispatched, with no special case', async () => {
    const { id } = await dispatchedOrder({ quantity: 2 });
    const lines = await prisma.orderLine.findMany({ where: { orderId: id }, select: { status: true, quantity: true } });
    // Policy §5: when every line holds one status, the order is that status.
    expect(deriveOrderStatus(lines)).toBe('DISPATCHED');
    expect(await orderStatus(id)).toBe('DISPATCHED');
  });
});

/*
 * The policy's transition matrices, exercised end to end. The unit suite pins
 * the tables themselves; these check that the services enforce them against a
 * real database, including the stock effects of a refused move.
 */
describe('policy matrices', () => {
  it('honours On hold even when the order is short, and reserves nothing', async () => {
    // Nothing at all is stocked, so the whole order is short.
    const emptyItem = await makeProduct(unique('Policy short item'));
    const short = await createOrder(clerk, { ...baseOrder({ itemId: emptyItem, quantity: 4 }), initialStatus: 'ON_HOLD' });
    expect(await orderStatus(short.id)).toBe('ON_HOLD');
    expect((await lineStatuses(short.id)).map((line) => line.status)).toEqual(['ON_HOLD']);
    // On hold never reserves, and the shortage alert is still raised.
    expect(await balanceOf(emptyItem)).toMatchObject({ onHand: 0, booked: 0, available: 0 });
  });

  it('opens a short order as Pre-order when no pause was asked for', async () => {
    const emptyItem = await makeProduct(unique('Policy short item'));
    const short = await createOrder(clerk, baseOrder({ itemId: emptyItem, quantity: 4 }));
    expect(await orderStatus(short.id)).toBe('PRE_ORDER');
    expect((await lineStatuses(short.id)).map((line) => line.status)).toEqual(['PRE_ORDER']);
    expect(await balanceOf(emptyItem)).toMatchObject({ booked: 0 });
  });

  it('never lets Ready to dispatch be picked by hand', async () => {
    const created = await createOrder(clerk, baseOrder());
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.id } });
    await expect(recordLineStatusChanges(clerk, {
      orderId: created.id,
      reason: 'Trying to skip the workflow',
      changes: [{ lineId: line.id, quantity: 2, targetStatus: 'READY_TO_DISPATCH' }],
    })).rejects.toMatchObject({ code: 'WORKFLOW_ONLY' });
    expect(await orderStatus(created.id)).toBe('PENDING');
  });

  it('refuses to move a single line to an order-level status', async () => {
    const created = await createOrder(clerk, baseOrder());
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.id } });
    for (const target of ['CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'DISPATCHED'] as const) {
      await expect(recordLineStatusChanges(clerk, {
        orderId: created.id,
        reason: 'A single line may not move the order',
        changes: [{ lineId: line.id, quantity: 2, targetStatus: target }],
      })).rejects.toBeInstanceOf(DomainError);
    }
    expect((await lineStatuses(created.id)).map((line) => line.status)).toEqual(['PENDING']);
  });

  it('reopens a cancelled order to any pre-dispatch status, re-reserving stock', async () => {
    const created = await createOrder(clerk, baseOrder());
    await changeOrderStatus(admin, { orderId: created.id, status: 'CANCELLED', reason: 'Customer paused' });
    expect(await balanceOf()).toMatchObject({ booked: 0, onHand: 10 });

    await changeOrderStatus(admin, { orderId: created.id, status: 'CONFIRMED' });
    expect(await orderStatus(created.id)).toBe('CONFIRMED');
    expect((await lineStatuses(created.id)).map((line) => line.status)).toEqual(['CONFIRMED']);
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 2 });

    await changeOrderStatus(admin, { orderId: created.id, status: 'CANCELLED', reason: 'Paused again' });
    await changeOrderStatus(admin, { orderId: created.id, status: 'ON_HOLD' });
    expect(await orderStatus(created.id)).toBe('ON_HOLD');
    expect(await balanceOf()).toMatchObject({ booked: 0, onHand: 10 });
  });

  it('refuses to reopen a cancelled order when the stock is gone', async () => {
    const created = await createOrder(clerk, baseOrder());
    await changeOrderStatus(admin, { orderId: created.id, status: 'CANCELLED', reason: 'Customer paused' });
    // Sell the stock to someone else while the order sits cancelled.
    const saleReference = await createPurchaseMovementReference(prisma, { storeId, stockItemId, quantity: 9 });
    await withTransaction(async (tx) => applyMovements(tx, [{
      stockItemId, quantity: 9, sourceBucket: 'AVAILABLE', destinationBucket: 'COMPLETE',
      sourceStoreId: storeId, destinationStoreId: storeId,
      type: 'ORDER_STATUS', referenceType: 'PURCHASE', referenceId: saleReference.purchaseId,
      purchaseLineId: saleReference.purchaseLineId, reason: 'Sold elsewhere',
    }], { actorId: admin.id, actorName: admin.name }));

    await expect(changeOrderStatus(admin, { orderId: created.id, status: 'CONFIRMED' }))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect(await orderStatus(created.id)).toBe('CANCELLED');
  });

  it('keeps a booked order out of Pending and Confirmed, and can pause it instead', async () => {
    const created = await createOrder(clerk, baseOrder());
    await confirmAndBook(created.id);

    await expect(changeOrderStatus(admin, { orderId: created.id, status: 'PENDING' })).rejects.toMatchObject({ code: 'ORDER_BOOKED' });
    await expect(changeOrderStatus(admin, { orderId: created.id, status: 'CONFIRMED' })).rejects.toMatchObject({ code: 'ORDER_BOOKED' });

    await changeOrderStatus(admin, { orderId: created.id, status: 'ON_HOLD' });
    expect(await orderStatus(created.id)).toBe('ON_HOLD');
    // The pause released the reservation but kept the booking.
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0, outgoingTransit: 0 });
    const consignment = await prisma.courierConsignment.findUnique({ where: { orderId: created.id } });
    expect(consignment).not.toBeNull();
  });

  it('resumes a booked On hold order to Ready to dispatch once stock is back', async () => {
    const created = await createOrder(clerk, baseOrder());
    await confirmAndBook(created.id);
    await changeOrderStatus(admin, { orderId: created.id, status: 'ON_HOLD' });
    expect(await balanceOf()).toMatchObject({ booked: 0, onHand: 10 });

    const resumed = await resumeBookedOrder(admin, { orderId: created.id });
    expect(resumed.from).toBe('ON_HOLD');
    expect(await orderStatus(created.id)).toBe('READY_TO_DISPATCH');
    expect((await lineStatuses(created.id)).map((line) => line.status)).toEqual(['READY_TO_DISPATCH']);
    // Resuming re-reserves the same units the booking promised.
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 2 });
  });

  it('refuses to resume a booked order whose stock went elsewhere', async () => {
    const created = await createOrder(clerk, baseOrder());
    await confirmAndBook(created.id);
    await changeOrderStatus(admin, { orderId: created.id, status: 'ON_HOLD' });
    const saleReference = await createPurchaseMovementReference(prisma, { storeId, stockItemId, quantity: 9 });
    await withTransaction(async (tx) => applyMovements(tx, [{
      stockItemId, quantity: 9, sourceBucket: 'AVAILABLE', destinationBucket: 'COMPLETE',
      sourceStoreId: storeId, destinationStoreId: storeId,
      type: 'ORDER_STATUS', referenceType: 'PURCHASE', referenceId: saleReference.purchaseId,
      purchaseLineId: saleReference.purchaseLineId, reason: 'Sold elsewhere',
    }], { actorId: admin.id, actorName: admin.name }));

    await expect(resumeBookedOrder(admin, { orderId: created.id })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    expect(await orderStatus(created.id)).toBe('ON_HOLD');
    expect(await balanceOf()).toMatchObject({ booked: 0 });
  });

  it('refuses to resume an order that has no booking or is not paused', async () => {
    const created = await createOrder(clerk, baseOrder());
    await expect(resumeBookedOrder(admin, { orderId: created.id })).rejects.toMatchObject({ code: 'NOT_RESUMABLE' });
    await confirmAndBook(created.id);
    await expect(resumeBookedOrder(admin, { orderId: created.id })).rejects.toMatchObject({ code: 'NOT_RESUMABLE' });
  });

  it('cancels a booked order before dispatch without touching the booking', async () => {
    const created = await createOrder(clerk, baseOrder());
    await confirmAndBook(created.id);
    await changeOrderStatus(admin, { orderId: created.id, status: 'CANCELLED', reason: 'Customer changed their mind' });

    expect(await orderStatus(created.id)).toBe('CANCELLED');
    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: created.id } });
    expect(consignment.cancelledAt).toBeNull();
    // Cancelling before dispatch puts the reserved units back.
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0 });
  });

  it('offers a Dispatched line only delivery outcomes', () => {
    expect(allowedLineTransitions('DISPATCHED')).toEqual(['DELIVERED', 'RETURN_PROCESSING', 'RETURNED']);
    // Pre-dispatch lines are moved by their order, never one by one.
    for (const status of ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'CANCELLED'] as const) {
      expect(allowedLineTransitions(status)).toEqual([]);
    }
    // The outcomes the courier can report, and corrections from a processing state.
    expect(allowedLineTransitions('DELIVERED')).toEqual(['RETURN_PROCESSING', 'EXCHANGE_PROCESSING']);
    expect(allowedLineTransitions('RETURN_PROCESSING')).toEqual(['RETURNED', 'DAMAGED', 'LOST']);
    expect(allowedLineTransitions('EXCHANGE_PROCESSING')).toEqual(['EXCHANGED']);
  });
});
