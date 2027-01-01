import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createPurchaseMovementReference, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { applyMovements, getAvailability } from '@/features/inventory/server';
import { applyRackTask, createRack } from '@/features/inventory/server';
import { confirmReadyParcelBatch, getReadyParcelLandingData, loadReadyParcelWorkspace, pauseReadyParcelBatch, resetReadyParcelAllocation, resumeReadyParcelBatch, setReadyParcelDecision, skipReadyParcelOrder, startReadyParcelBatch } from '@/features/inventory/server';
import { bookConsignment, cancelConsignment } from '@/features/courier/server';
import { loadCourierInvoicePrintRows, searchCourierInvoiceOrders } from '@/features/pos/server';
import { withTransaction } from '@/lib/db-utils';
import { businessDateKey, parseBusinessDate } from '@/lib/dates';
import { bulkBookAllConfirmed, bulkChangeStatus, bulkBookCourier, commonTargets, overridePreview, previewBulkStatus } from '@/features/orders/server';
import { canTransitionLine, deriveOrderStatusFromLines, permissionForTransition } from '@/features/orders/shared';
import { addManualOrderLabel, assertOrderEditable, changeOrderStatus, createOrder, deleteCancelledOrder, getOrderDetail, listOrders, orderStatusCountsFor, markOrderDispatched, recordCollectedAmount, recordLineStatusChanges, removeManualOrderLabel, removeSystemOrderLabel, setCourierStatusFromProvider, upsertSystemOrderLabel, stockShortagesFor, updateOrder, updateOrderLines } from '@/features/orders/server';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let clerk: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
let secondStockItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;

function setNodeEnv(value: string | undefined) {
  env.NODE_ENV = value;
}

/** Books the parcel with the demo courier, which moves lines to Ready to dispatch. */
async function bookOrder(orderId: string, codAmount = '2060.00') {
  return bookConsignment(clerk, {
    orderId,
    recipientName: 'Test Receiver',
    recipientPhone: '01712345678',
    recipientAddress: '12 Test Road, Bogura',
    codAmount,
    note: null,
    consignmentId: unique('DEMO-C'),
  });
}

/** Confirm, book, dispatch: the ordinary journey to physical dispatch. */
async function dispatchOrder(orderId: string, codAmount = '2060.00') {
  await changeOrderStatus(admin, { orderId, status: 'CONFIRMED' });
  await bookOrder(orderId, codAmount);
  // Ready-to-dispatch orders create pending rack-out work, so dispatch needs the
  // same explicit confirmation the dispatch dialog asks the operator for.
  await markOrderDispatched(admin, { orderId, confirmRackOutWarning: true });
}

async function makeProduct(title: string, price = '1000.00', cost: string | null = '600.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('ORD').toUpperCase(),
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
    variants: [{ sku: unique('VAR').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: price, cost, isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

async function stockIn(quantity: number, itemId = stockItemId): Promise<void> {
  await seedStockIn(prisma, { storeId, stockItemId: itemId, quantity, actorName: admin.name });
}

async function balanceOf(itemId = stockItemId) {
  const availability = await getAvailability(storeId, [itemId]);
  return availability.get(itemId)!;
}

const baseOrder = () => ({
  storeId,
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
  idempotencyKey: unique('order-create'),
});

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

afterEach(() => {
  setNodeEnv(originalNodeEnv);
});

beforeEach(async () => {
  // The demo courier only runs in development builds; booking tests rely on it.
  setNodeEnv('development');
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  stockItemId = await makeProduct(unique('Order item'));
  secondStockItemId = await makeProduct(unique('Order item B'), '1500.00', '900.00');
  clerk = await createUserContext(prisma, {
    permissions: [
      'orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.edit', 'orders.edit_after_dispatch',
      'orders.confirm', 'orders.hold', 'orders.cancel', 'orders.mark_dispatched',
      'courier.booking.create', 'courier.booking.manual', 'courier.booking.cancel', 'courier.booking.resume', 'courier.status.sync',
      'returns.view', 'orders.lines.mark_delivered', 'returns.lines.start_processing', 'returns.lines.mark_returned', 'returns.lines.mark_damaged', 'returns.lines.mark_lost', 'exchanges.view', 'exchanges.create', 'exchanges.cancel', 'exchanges.receive',
    ],
    storeIds: [storeId],
  });
  await stockIn(10);
  await stockIn(10, secondStockItemId);
});

describe('createOrder', () => {
  it('prices the order, snapshots the customer and books stock without touching on-hand', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true, collectable: true } });

    expect(order.status).toBe('PENDING');
    expect(order.courierStatus).toBe('NOT_BOOKED');
    expect(order.settlementStatus).toBe('UNSETTLED');
    expect(order.grossAmount.toString()).toBe('2000');
    expect(order.deliveryCharge.toString()).toBe('60');
    expect(order.collectable?.amount.toString()).toBe('2060');
    expect(order.code).toMatch(/^ORD-/);
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0]).toMatchObject({ quantity: 2, status: 'PENDING' });
    // Cost is snapshotted from the variant at sale time (policy §6).
    expect(order.lines[0]!.productCostSnapshot?.toString()).toBe('600');

    const customer = await prisma.customer.findFirst({ where: { id: order.customerId ?? '' } });
    expect(customer?.primaryPhone).toBe('01712345678');

    // The reservation moves units from Available into Booked. Physical on-hand
    // stays the same, while only the remaining Available balance is sellable.
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 2, available: 8 });
  });

  it('rejects a duplicate line, a missing item and is idempotent per key', async () => {
    const duplicated = baseOrder();
    duplicated.lines = [duplicated.lines[0], { ...duplicated.lines[0], quantity: 1 }];
    await expect(createOrder(clerk, duplicated)).rejects.toMatchObject({ code: 'VALIDATION' });

    const single = baseOrder();
    await expect(createOrder(clerk, { ...single, lines: [{ ...single.lines[0], stockItemId: 'missing' }] })).rejects.toMatchObject({
      code: 'VALIDATION',
    });

    const keyed = baseOrder();
    const first = await createOrder(clerk, keyed);
    await expect(createOrder(clerk, keyed)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await prisma.order.count()).toBe(1);
    expect(first.id).toBeTruthy();
  });

  it('marks an overridden unit price and applies line discounts before the order discount', async () => {
    const input = baseOrder();
    const { id } = await createOrder(clerk, {
      ...input,
      lines: [{ stockItemId, quantity: 2, unitPrice: '900.00', discountType: 'PERCENT', discountValue: '10.00' }],
      orderDiscountType: 'FIXED',
      orderDiscountValue: '50.00',
    });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true, collectable: true } });

    expect(order.lines[0].isPriceOverridden).toBe(true);
    expect(order.lines[0].lineDiscount.toString()).toBe('180');
    expect(order.lines[0].lineTotal.toString()).toBe('1620');
    expect(order.orderDiscountAmount.toString()).toBe('50');
    expect(order.collectable?.amount.toString()).toBe('1630');
  });

  it('records a counter sale as handed over: delivered, settled and off the shelf', async () => {
    const { id } = await createOrder(clerk, { ...baseOrder(), channel: 'IN_STORE', deliveryCharge: null });

    const detail = await getOrderDetail(id);
    expect(detail.status).toBe('DELIVERED');
    expect(detail.settlementStatus).toBe('SETTLED');
    expect(detail.deliveryCharge.toFixed(2)).toBe('0.00');
    // The counter sale created a full collection; nothing is outstanding.
    expect(detail.collections.reduce((total, collection) => total + Number(collection.amount), 0).toFixed(2))
      .toBe(Number(detail.collectable?.amount ?? 0).toFixed(2));
    expect(detail.collectable?.amount.toNumber()).toBeGreaterThan(0);
    expect(detail.lines.every((line) => line.status === 'DELIVERED')).toBe(true);

    // Goods left the shop: On hand drops and nothing is booked.
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, complete: 2 });
  });

  it('saves an in-store sale with no customer details at all', async () => {
    const { id } = await createOrder(clerk, {
      ...baseOrder(),
      channel: 'IN_STORE',
      customerId: null,
      customerName: '',
      customerPhone: '',
      deliveryAddress: '',
      deliveryDistrict: '',
      deliveryUpazila: null,
      deliveryCharge: null,
    });
    const detail = await getOrderDetail(id);
    expect(detail.status).toBe('DELIVERED');
    expect(detail.customerPhone ?? '').toBe('');
  });

  it('still demands delivery details for an order that has to be shipped', async () => {
    await expect(createOrder(clerk, { ...baseOrder(), customerPhone: '', deliveryAddress: '' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });
});

describe('status chosen at creation', () => {
  it('opens a shipping order On hold when asked, reserving no stock', async () => {
    const { id } = await createOrder(admin, { ...baseOrder(), initialStatus: 'ON_HOLD' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true, lines: { select: { status: true } } } });
    expect(order.status).toBe('ON_HOLD');
    expect(order.lines.every((line) => line.status === 'ON_HOLD')).toBe(true);
    // §2: On hold is a pause, never a reservation.
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0, available: 10 });
  });

  it('uses a future Hold until date for On hold, saves the generated note, and reserves no stock', async () => {
    const holdUntil = '2099-04-15';
    const { id } = await createOrder(clerk, { ...baseOrder(), holdUntil });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(order).toMatchObject({ status: 'ON_HOLD', holdUntil: parseBusinessDate(holdUntil), internalNote: `Order hold until - ${holdUntil}` });
    expect(order.lines.every((line) => line.status === 'ON_HOLD')).toBe(true);
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0, available: 10 });
    expect(await prisma.orderStatusHistory.findFirstOrThrow({ where: { orderId: id, scope: 'ORDER' } })).toMatchObject({
      toStatus: 'ON_HOLD',
      reason: `Order hold until - ${holdUntil}`,
    });
  });

  it('keeps an explicitly selected Pre-order when a Hold until date is supplied', async () => {
    const holdUntil = '2099-04-16';
    const { id } = await createOrder(clerk, { ...baseOrder(), holdUntil, initialStatus: 'PRE_ORDER' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(order).toMatchObject({ status: 'PRE_ORDER', holdUntil: parseBusinessDate(holdUntil), internalNote: `Order hold until - ${holdUntil}` });
    expect(order.lines.every((line) => line.status === 'PRE_ORDER')).toBe(true);
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0, available: 10 });
  });

  it('rejects today, past, and impossible Hold until dates on the server', async () => {
    const today = businessDateKey(new Date());
    const past = businessDateKey(new Date(Date.now() - 3 * 24 * 60 * 60 * 1000));
    for (const holdUntil of [today, past, '2027-02-29']) {
      await expect(createOrder(clerk, { ...baseOrder(), holdUntil })).rejects.toMatchObject({ code: 'VALIDATION' });
    }
  });

  it('refuses On hold and Pre-order on a counter sale', async () => {
    await expect(createOrder(admin, { ...baseOrder(), channel: 'IN_STORE', initialStatus: 'ON_HOLD' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    await expect(createOrder(admin, { ...baseOrder(), channel: 'IN_STORE', holdUntil: '2099-04-15' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createOrder(admin, { ...baseOrder(), channel: 'IN_STORE', initialStatus: 'PRE_ORDER' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it('makes an under-stocked order a Pre-order automatically, with nothing reserved', async () => {
    const { id } = await createOrder(admin, {
      ...baseOrder(),
      lines: [{ stockItemId, quantity: 50, unitPrice: '1000.00', discountType: null, discountValue: null }],
    });
    const order = await prisma.order.findUniqueOrThrow({
      where: { id },
      select: {
        status: true,
        lines: { select: { status: true } },
        deliveries: { select: { event: true, detail: true } },
      },
    });
    expect(order.status).toBe('PRE_ORDER');
    expect(order.lines.every((line) => line.status === 'PRE_ORDER')).toBe(true);
    // The shortage is explained rather than silently downgraded.
    const log = order.deliveries.find((entry) => entry.event === 'PRE_ORDER_SHORTAGE');
    expect(log?.detail).toMatch(/exceed available stock/i);
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0, available: 10 });
  });

  it('keeps a short order On hold when that is what was asked for', async () => {
    const { id } = await createOrder(admin, {
      ...baseOrder(),
      initialStatus: 'ON_HOLD',
      lines: [{ stockItemId, quantity: 50, unitPrice: '1000.00', discountType: null, discountValue: null }],
    });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, select: { status: true, deliveries: true } });
    // §2: a deliberate On hold wins over the shortage, and still reserves nothing.
    expect(order.status).toBe('ON_HOLD');
    expect(order.deliveries.some((entry) => entry.event === 'PRE_ORDER_SHORTAGE')).toBe(true);
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0 });
  });
});

describe('changeOrderStatus', () => {
  it('moves PENDING → CONFIRMED → READY_TO_DISPATCH → DISPATCHED, moving stock Bucket by bucket', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('CONFIRMED');
    // Confirming an already-reserved order moves no stock.
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 2, available: 8 });

    await bookOrder(id);
    const booked = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(booked.status).toBe('READY_TO_DISPATCH');
    expect(booked.courierStatus).toBe('BOOKED');
    // The lines follow the order into Ready to dispatch, and stay reserved.
    expect(booked.lines[0]!.status).toBe('READY_TO_DISPATCH');
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 2 });

    await markOrderDispatched(clerk, { orderId: id, confirmRackOutWarning: true });
    const dispatched = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    // §3.3.5: the order and every line are Dispatched — the same value,
    // because the handover applies to the whole parcel.
    expect(dispatched.status).toBe('DISPATCHED');
    expect(dispatched.lines[0]!.status).toBe('DISPATCHED');
    // The handover moves the units Booked → Outgoing transit (§7).
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 2, complete: 0 });

    // The dispatch itself is one order-level history event.
    const dispatchHistory = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: id, toStatus: 'DISPATCHED', scope: 'ORDER' },
      select: { fromStatus: true, reason: true },
    });
    expect(dispatchHistory).toMatchObject({ fromStatus: 'READY_TO_DISPATCH' });

    // A second dispatch is refused outright.
    await expect(markOrderDispatched(clerk, { orderId: id })).rejects.toMatchObject({ code: 'ORDER_NOT_READY_TO_DISPATCH' });
    // Dispatch through the status menu shares the same gate: an order that is
    // no longer Ready to dispatch cannot be dispatched a second time.
    await expect(changeOrderStatus(clerk, { orderId: id, status: 'DISPATCHED' })).rejects.toMatchObject({ code: 'ORDER_NOT_READY_TO_DISPATCH' });
  });

  it('refuses to dispatch twice, and never releases the reservation a second time', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await dispatchOrder(id);
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: id } });
    await expect(markOrderDispatched(clerk, { orderId: id })).rejects.toMatchObject({ code: 'ORDER_NOT_READY_TO_DISPATCH' });
    // The parcel is out; the refused retry moves nothing a second time.
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('DISPATCHED');
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: line.id } })).status).toBe('DISPATCHED');
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 2, complete: 0 });
    // And no second dispatch history entry was written.
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id, toStatus: 'DISPATCHED', scope: 'ORDER' } })).toBe(1);
  });

  it('releases the booking on cancel, records the reason, and re-reserves when reopened', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: id, status: 'CANCELLED', reason: 'Customer changed mind' });

    const cancelled = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.cancelReason).toBe('Customer changed mind');
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0, available: 10 });

    await changeOrderStatus(clerk, { orderId: id, status: 'PENDING', reason: 'Customer came back' });
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 2, available: 8 });
  });

  it('requires a cancellation reason and the cancellation permission', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await expect(changeOrderStatus(clerk, { orderId: id, status: 'CANCELLED', reason: 'no' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    const holdOnly = await createUserContext(prisma, { permissions: ['orders.hold'], storeIds: [storeId] });
    await expect(changeOrderStatus(holdOnly, { orderId: id, status: 'CANCELLED', reason: 'Customer changed mind' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('PENDING');
  });

  it('refuses transitions outside the matrix and refuses derived statuses outright', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    // §3.4: Ready to dispatch is not manually pickable — only booking produces it.
    await expect(changeOrderStatus(clerk, { orderId: id, status: 'READY_TO_DISPATCH' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    await changeOrderStatus(clerk, { orderId: id, status: 'CONFIRMED' });

    for (const status of ['DELIVERED', 'PARTIALLY_DELIVERED', 'RETURNED', 'DAMAGED', 'EXCHANGED', 'MIXED'] as const) {
      await expect(changeOrderStatus(admin, { orderId: id, status, override: true, reason: 'Try a derived status' })).rejects.toMatchObject({
        code: 'VALIDATION',
      });
    }
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('CONFIRMED');
  });

  it('dispatches a Ready to dispatch order through the status change, like the courier card', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await bookOrder(id);

    // A checkout without the permission is refused: dispatch has its own right.
    const withoutDispatch = await createUserContext(prisma, { permissions: ['orders.confirm', 'orders.hold', 'orders.cancel'], storeIds: [storeId] });
    await expect(changeOrderStatus(withoutDispatch, { orderId: id, status: 'DISPATCHED' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // An administrator override cannot force the physical handover.
    await expect(changeOrderStatus(admin, { orderId: id, status: 'DISPATCHED', override: true, reason: 'Force it out' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('READY_TO_DISPATCH');

    const result = await changeOrderStatus(clerk, { orderId: id, status: 'DISPATCHED', reason: 'Handed to the courier', confirmRackOutWarning: true });
    expect(result).toEqual({ from: 'READY_TO_DISPATCH', to: 'DISPATCHED', affectedLines: 1 });
    const dispatched = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(dispatched.status).toBe('DISPATCHED');
    expect(dispatched.lines[0]!.status).toBe('DISPATCHED');
    expect(dispatched.dispatchedAt).toBeInstanceOf(Date);
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 2 });
    // The same history the courier card's dispatch writes: one order fact, one line stamp.
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id, toStatus: 'DISPATCHED', scope: 'ORDER' } })).toBe(1);
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id, toStatus: 'DISPATCHED', scope: 'LINE' } })).toBe(1);
    const history = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: id, toStatus: 'DISPATCHED', scope: 'ORDER' },
      select: { fromStatus: true, reason: true },
    });
    expect(history).toMatchObject({ fromStatus: 'READY_TO_DISPATCH', reason: 'Handed to the courier' });
    const actions = (await prisma.activityLog.findMany({ where: { entityId: id }, orderBy: { createdAt: 'asc' } })).map((entry) => entry.action);
    expect(actions).toContain('ORDER_DISPATCHED');
  });

  it('refuses dispatch order-level when the courier was never booked or the booking was cancelled', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    // Confirmed but not booked is not Ready to dispatch.
    await expect(changeOrderStatus(clerk, { orderId: id, status: 'DISPATCHED' })).rejects.toMatchObject({ code: 'ORDER_NOT_READY_TO_DISPATCH' });

    await bookOrder(id);
    // Pull the parcel at the courier: the order stays Ready to dispatch, but the
    // booking is gone, so the handover must use a live parcel.
    await prisma.courierConsignment.update({ where: { orderId: id }, data: { cancelledAt: new Date(), status: 'cancelled' } });
    await prisma.order.update({ where: { id }, data: { courierStatus: 'CANCELLED' } });
    await expect(changeOrderStatus(clerk, { orderId: id, status: 'DISPATCHED' })).rejects.toMatchObject({ code: 'COURIER_NOT_BOOKED' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('READY_TO_DISPATCH');
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 2, outgoingTransit: 0 });
  });

  it('requires a reason of at least 5 characters for a cancellation or any override', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    // Override with a missing or short reason is refused, and nothing changes.
    await expect(changeOrderStatus(admin, { orderId: id, status: 'CONFIRMED', override: true })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(changeOrderStatus(admin, { orderId: id, status: 'CONFIRMED', override: true, reason: 'no' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('PENDING');
    await changeOrderStatus(admin, { orderId: id, status: 'CONFIRMED', override: true, reason: 'Confirmed on the phone' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('CONFIRMED');
    // An ordinary move carries an optional note.
    await changeOrderStatus(clerk, { orderId: id, status: 'ON_HOLD', reason: 'Customer asked to wait' });
    const history = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: id, toStatus: 'ON_HOLD', scope: 'ORDER' },
      select: { reason: true },
    });
    expect(history.reason).toBe('Customer asked to wait');
  });

  it('records ORDER history and activity without touching courier or settlement', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    const history = await prisma.orderStatusHistory.findMany({ where: { orderId: id, scope: 'ORDER' }, orderBy: { createdAt: 'asc' } });
    expect(history.map((entry) => [entry.scope, entry.toStatus])).toEqual([
      ['ORDER', 'PENDING'],
      ['ORDER', 'CONFIRMED'],
    ]);
    const actions = (await prisma.activityLog.findMany({ where: { entityId: id }, orderBy: { createdAt: 'asc' } })).map((entry) => entry.action);
    expect(actions).toContain('ORDER_CREATED');
    expect(actions).toContain('ORDER_STATUS_CHANGED');
    const order = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(order.courierStatus).toBe('NOT_BOOKED');
    expect(order.settlementStatus).toBe('UNSETTLED');
  });
});

describe('Ready Parcel dispatch handoff', () => {
  it('freezes a rack pick, physically racks out at packaging, then posts the ledger movement at dispatch', async () => {
    const { id: orderId } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId, status: 'CONFIRMED' });
    await bookOrder(orderId);

    const rack = await createRack(admin, { storeId, number: 1, idempotencyKey: unique('ready-parcel-rack') });
    const pending = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId } } });
    await applyRackTask(admin, {
      rackId: rack.id,
      stockItemId,
      task: 'IN',
      quantity: 10,
      expectedStockVersion: 0,
      expectedPendingVersion: pending.version,
      idempotencyKey: unique('ready-parcel-rack-in'),
    });

    const started = await startReadyParcelBatch(admin, { storeId, idempotencyKey: unique('ready-parcel-start') });
    const batch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: started.batchId } });
    let entry = await prisma.readyParcelBatchOrder.findFirstOrThrow({ where: { batchId: batch.id } });
    expect(entry.decision).toBe('UNPROCESSED');
    expect(entry.suggestion).toMatchObject({ policyVersion: 'lowest-quantity-v1' });

    await setReadyParcelDecision(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: batch.version,
      entryId: entry.id,
      expectedEntryVersion: entry.version,
      decision: 'PACKAGED',
      idempotencyKey: unique('ready-parcel-package'),
    });
    let currentBatch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batch.id } });
    entry = await prisma.readyParcelBatchOrder.findUniqueOrThrow({ where: { id: entry.id } });
    expect(entry.savedAllocation).not.toBeNull();

    // A frozen pick is retained when unchecked and only replaced by the explicit reset action.
    await setReadyParcelDecision(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: currentBatch.version,
      entryId: entry.id,
      expectedEntryVersion: entry.version,
      decision: 'UNPROCESSED',
      idempotencyKey: unique('ready-parcel-uncheck'),
    });
    currentBatch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batch.id } });
    entry = await prisma.readyParcelBatchOrder.findUniqueOrThrow({ where: { id: entry.id } });
    expect(entry.savedAllocation).not.toBeNull();
    await resetReadyParcelAllocation(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: currentBatch.version,
      entryId: entry.id,
      expectedEntryVersion: entry.version,
      idempotencyKey: unique('ready-parcel-reset-pick'),
    });
    currentBatch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batch.id } });
    entry = await prisma.readyParcelBatchOrder.findUniqueOrThrow({ where: { id: entry.id } });
    expect(entry.savedAllocation).toBeNull();
    expect(entry.suggestion).toMatchObject({ policyVersion: 'lowest-quantity-v1' });

    await setReadyParcelDecision(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: currentBatch.version,
      entryId: entry.id,
      expectedEntryVersion: entry.version,
      decision: 'PACKAGED',
      idempotencyKey: unique('ready-parcel-package-again'),
    });
    currentBatch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batch.id } });
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId } });
    const movementCountBeforePackaging = await prisma.inventoryMovement.count({ where: { orderLineId: line.id } });
    const confirmation = await confirmReadyParcelBatch(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: currentBatch.version,
      idempotencyKey: unique('ready-parcel-confirm'),
    });
    expect(confirmation).toMatchObject({ packagedCount: 1, skippedCount: 0 });

    const packaged = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } });
    expect(packaged).toMatchObject({ status: 'PACKAGED', readyParcelRackOutBatchId: batch.id, packagedById: admin.id });
    expect(packaged.lines[0]!.status).toBe('PACKAGED');
    const movementCountAfterPackaging = await prisma.inventoryMovement.count({ where: { orderLineId: line.id } });
    expect(movementCountAfterPackaging).toBe(movementCountBeforePackaging);
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 2, outgoingTransit: 0 });
    expect(await prisma.rackStock.findUniqueOrThrow({ where: { rackId_stockItemId: { rackId: rack.id, stockItemId } } })).toMatchObject({ quantity: 8 });

    const labelSearch = await searchCourierInvoiceOrders(clerk, { query: packaged.code, storeId, page: 1 });
    expect(labelSearch.rows.map((row) => row.id)).toContain(orderId);
    expect((await loadCourierInvoicePrintRows([orderId], clerk, 'BMS', storeId))[0]).toMatchObject({ id: orderId, status: 'PACKAGED' });
    await withTransaction((tx) => setCourierStatusFromProvider(tx, orderId, 'CANCELLED', { note: 'Carrier cancelled', actorName: 'test' }));
    expect((await searchCourierInvoiceOrders(clerk, { query: packaged.code, storeId, page: 1 })).rows).toHaveLength(0);
    await expect(loadCourierInvoicePrintRows([orderId], clerk, 'BMS', storeId)).rejects.toMatchObject({ code: 'COURIER_LABEL_ORDERS_CHANGED' });
    await withTransaction((tx) => setCourierStatusFromProvider(tx, orderId, 'BOOKED', { note: 'Replacement booking recorded', actorName: 'test' }));

    await expect(cancelConsignment(clerk, { orderId, reason: 'Carrier changed pickup' }))
      .rejects.toMatchObject({ code: 'PACKAGED_ORDER_LOCKED' });
    // The courier status syncs above legitimately bump the order version, so the
    // stale-edit guard is fed the current one; the assertion is about the rule.
    const beforeHandoff = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { version: true } });
    await expect(recordLineStatusChanges(admin, {
      orderId,
      expectedVersion: beforeHandoff.version,
      reason: 'Delivery before courier handoff',
      changes: [{ lineId: line.id, quantity: line.quantity, targetStatus: 'DELIVERED' }],
    })).rejects.toMatchObject({ code: 'ORDER_NOT_DISPATCHED' });
    await expect(changeOrderStatus(admin, { orderId, status: 'CONFIRMED' })).rejects.toMatchObject({ code: 'PACKAGED_ORDER_LOCKED' });

    const packagedDispatchPreview = await previewBulkStatus(clerk, { orderIds: [orderId], target: 'DISPATCHED' });
    expect(packagedDispatchPreview.eligible.map((row) => row.orderId)).toEqual([orderId]);
    expect(packagedDispatchPreview.unitsToDispatch).toBe(2);
    expect(packagedDispatchPreview.unitsToRelease).toBe(0);
    const packagedOverridePreview = await previewBulkStatus(admin, {
      orderIds: [orderId],
      target: 'CONFIRMED',
      override: true,
    });
    expect(packagedOverridePreview.eligible).toHaveLength(0);
    expect(packagedOverridePreview.blocked[0]?.reason).toContain('only dispatch, On hold, Pre-order, or cancellation is allowed');
    const packagedDispatch = await bulkChangeStatus(clerk, {
      orderIds: [orderId],
      target: 'DISPATCHED',
      reason: 'Loaded on the pickup van',
    });
    expect(packagedDispatch.updated.map((row) => row.orderId)).toEqual([orderId]);
    const dispatched = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } });
    expect(dispatched.status).toBe('DISPATCHED');
    expect(dispatched.lines[0]!.status).toBe('DISPATCHED');
    expect(await prisma.inventoryMovement.count({ where: { orderLineId: line.id } })).toBe(movementCountAfterPackaging + 1);
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 2 });
  });

  it('requires direct rack-out acknowledgement and leaves physical rack quantities pending', async () => {
    const { id: orderId } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId, status: 'CONFIRMED' });
    await bookOrder(orderId);

    const rack = await createRack(admin, { storeId, number: 1, idempotencyKey: unique('direct-dispatch-rack') });
    const pendingBeforeRackIn = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId } } });
    await applyRackTask(admin, {
      rackId: rack.id,
      stockItemId,
      task: 'IN',
      quantity: 10,
      expectedStockVersion: 0,
      expectedPendingVersion: pendingBeforeRackIn.version,
      idempotencyKey: unique('direct-dispatch-rack-in'),
    });

    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId } });
    const movementCount = await prisma.inventoryMovement.count({ where: { orderLineId: line.id } });
    await expect(markOrderDispatched(admin, { orderId })).rejects.toMatchObject({ code: 'RACK_OUT_CONFIRMATION_REQUIRED' });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ status: 'READY_TO_DISPATCH' });
    expect(await prisma.inventoryMovement.count({ where: { orderLineId: line.id } })).toBe(movementCount);
    expect(await prisma.rackStock.findUniqueOrThrow({ where: { rackId_stockItemId: { rackId: rack.id, stockItemId } } })).toMatchObject({ quantity: 10 });

    await markOrderDispatched(admin, { orderId, confirmRackOutWarning: true });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ status: 'DISPATCHED' });
    expect(await prisma.inventoryMovement.count({ where: { orderLineId: line.id } })).toBe(movementCount + 1);
    expect(await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId } } })).toMatchObject({ pendingOut: 2 });
    expect(await prisma.rackStock.findUniqueOrThrow({ where: { rackId_stockItemId: { rackId: rack.id, stockItemId } } })).toMatchObject({ quantity: 10 });
    expect(await balanceOf()).toMatchObject({ onHand: 8, booked: 0, outgoingTransit: 2 });
  });

  it('keeps fixed membership and skipped decisions through pause/resume with store-scoped permissions', async () => {
    const firstOrder = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: firstOrder.id, status: 'CONFIRMED' });
    await bookOrder(firstOrder.id);

    // A Ready Parcel batch cannot start while a required product still has
    // pending rack work, so the put-away is completed first — the same thing a
    // staff member is now required to do. Starting before it is refused.
    await expect(startReadyParcelBatch(admin, { storeId, idempotencyKey: unique('ready-parcel-persist-blocked') }))
      .rejects.toMatchObject({ code: 'CONFLICT' });
    const membershipRack = await createRack(admin, { storeId, number: 1, idempotencyKey: unique('ready-parcel-persist-rack') });
    const membershipPending = await prisma.rackPending.findUniqueOrThrow({ where: { storeId_stockItemId: { storeId, stockItemId } } });
    await applyRackTask(admin, {
      rackId: membershipRack.id,
      stockItemId,
      task: 'IN',
      quantity: membershipPending.pendingIn,
      expectedStockVersion: 0,
      expectedPendingVersion: membershipPending.version,
      idempotencyKey: unique('ready-parcel-persist-rack-in'),
    });

    const started = await startReadyParcelBatch(admin, { storeId, idempotencyKey: unique('ready-parcel-persist-start') });
    let batch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: started.batchId } });
    let entry = await prisma.readyParcelBatchOrder.findFirstOrThrow({ where: { batchId: batch.id } });
    expect(started.totalOrders).toBe(1);

    const viewer = await createUserContext(prisma, {
      permissions: ['inventory.ready_parcel.view'],
      storeIds: [storeId],
    });
    const initialView = await loadReadyParcelWorkspace(viewer, storeId, batch.id);
    expect(initialView.entries.map((row) => row.order.id)).toEqual([firstOrder.id]);
    await expect(startReadyParcelBatch(viewer, { storeId, idempotencyKey: unique('ready-parcel-viewer-start') }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(pauseReadyParcelBatch(viewer, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: batch.version,
      idempotencyKey: unique('ready-parcel-viewer-pause'),
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(resumeReadyParcelBatch(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: batch.version,
      idempotencyKey: unique('ready-parcel-active-resume'),
    })).rejects.toMatchObject({ code: 'CONFLICT' });

    // New eligible orders do not alter the batch's persisted member snapshot.
    const laterOrder = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: laterOrder.id, status: 'CONFIRMED' });
    await bookOrder(laterOrder.id);
    const firstLine = await prisma.orderLine.findFirstOrThrow({ where: { orderId: firstOrder.id } });
    const movementCountBeforeSkip = await prisma.inventoryMovement.count({ where: { orderLineId: firstLine.id } });

    await skipReadyParcelOrder(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: batch.version,
      entryId: entry.id,
      expectedEntryVersion: entry.version,
      expectedSequence: 1,
      confirmation: 'SKIP',
      idempotencyKey: unique('ready-parcel-skip'),
    });
    batch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batch.id } });
    entry = await prisma.readyParcelBatchOrder.findUniqueOrThrow({ where: { id: entry.id } });
    expect(entry.decision).toBe('SKIPPED');
    expect(batch.currentSequence).toBe(2); // one-past-last is the persisted final overview step
    expect(await prisma.inventoryMovement.count({ where: { orderLineId: firstLine.id } })).toBe(movementCountBeforeSkip);

    // Browsing is client-side: there is no navigate operation, no NAVIGATED
    // event, and the resume bookmark only moves on meaningful mutations.
    expect(await prisma.readyParcelBatchEvent.count({ where: { batchId: batch.id, eventType: 'NAVIGATED' } })).toBe(0);
    expect(batch.currentSequence).toBe(2);

    await pauseReadyParcelBatch(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: batch.version,
      idempotencyKey: unique('ready-parcel-pause'),
    });
    batch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batch.id } });
    expect(batch.status).toBe('PAUSED');

    const otherStore = await createStore(prisma);
    const outsider = await createUserContext(prisma, {
      permissions: ['inventory.ready_parcel.view'],
      storeIds: [otherStore.id],
    });
    await expect(getReadyParcelLandingData(outsider, storeId)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const pausedLanding = await getReadyParcelLandingData(admin, storeId);
    expect(pausedLanding.eligibleOrderCount).toBe(2);
    const pausedView = await loadReadyParcelWorkspace(admin, storeId, batch.id);
    expect(pausedView.batch.status).toBe('PAUSED');
    expect(pausedView.entries).toHaveLength(1);
    expect(pausedView.entries[0]).toMatchObject({ order: { id: firstOrder.id }, decision: 'SKIPPED' });

    await resumeReadyParcelBatch(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: batch.version,
      idempotencyKey: unique('ready-parcel-resume'),
    });
    batch = await prisma.readyParcelBatch.findUniqueOrThrow({ where: { id: batch.id } });
    expect(batch).toMatchObject({ status: 'IN_PROGRESS', resumedById: admin.id });
    await expect(startReadyParcelBatch(admin, { storeId, idempotencyKey: unique('ready-parcel-second-active') }))
      .rejects.toMatchObject({ code: 'CONFLICT' });

    const confirmation = await confirmReadyParcelBatch(admin, {
      storeId,
      batchId: batch.id,
      expectedBatchVersion: batch.version,
      idempotencyKey: unique('ready-parcel-skip-confirm'),
    });
    expect(confirmation).toMatchObject({ packagedCount: 0, skippedCount: 1 });
    expect(await prisma.inventoryMovement.count({ where: { orderLineId: firstLine.id } })).toBe(movementCountBeforeSkip);
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 4, outgoingTransit: 0 });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: firstOrder.id } }))
      .toMatchObject({ status: 'READY_TO_DISPATCH', readyParcelRackOutBatchId: null });
    expect(await prisma.order.findUniqueOrThrow({ where: { id: laterOrder.id } }))
      .toMatchObject({ status: 'READY_TO_DISPATCH', readyParcelRackOutBatchId: null });
    const eventTypes = await prisma.readyParcelBatchEvent.findMany({
      where: { batchId: batch.id },
      select: { eventType: true },
    });
    expect(eventTypes.map((event) => event.eventType)).toEqual(expect.arrayContaining([
      'BATCH_STARTED', 'PARCEL_SKIPPED', 'BATCH_PAUSED', 'BATCH_RESUMED', 'BATCH_CONFIRMED',
    ]));
  });
});

describe('assertOrderEditable (spec 7.7)', () => {
  it('allows preparation edits but requires after-dispatch permission once a courier parcel is booked', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await expect(assertOrderEditable(clerk, id)).resolves.toBeUndefined();
    await changeOrderStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await expect(assertOrderEditable(clerk, id)).resolves.toBeUndefined();
    await bookOrder(id);
    await expect(assertOrderEditable(clerk, id)).resolves.toBeUndefined();

    const plainEditor = await createUserContext(prisma, {
      permissions: ['orders.edit'],
      storeIds: [storeId],
    });
    await expect(assertOrderEditable(plainEditor, id)).rejects.toMatchObject({ code: 'EDIT_REQUIRES_ADMIN' });
  });

  it('locks dispatched orders to the after-dispatch permission', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await dispatchOrder(id);
    const afterDispatchEditor = await createUserContext(prisma, {
      permissions: ['orders.edit', 'orders.edit_after_dispatch'],
      storeIds: [storeId],
    });
    await expect(assertOrderEditable(afterDispatchEditor, id)).resolves.toBeUndefined();
    const plainEditor = await createUserContext(prisma, { permissions: ['orders.edit'], storeIds: [storeId] });
    await expect(assertOrderEditable(plainEditor, id)).rejects.toMatchObject({ code: 'EDIT_REQUIRES_ADMIN' });
  });

  it('never allows editing a cancelled regular order — not with the after-dispatch permission, not as super admin — but still allows restoring it', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: id, status: 'CANCELLED', reason: 'Customer changed their mind' });

    // `clerk` holds BOTH orders.edit and orders.edit_after_dispatch here:
    // cancellation is not overridable by the elevated permission.
    await expect(assertOrderEditable(clerk, id)).rejects.toMatchObject({ code: 'ORDER_CANCELLED_READ_ONLY' });
    // ...nor by super-admin status, which satisfies every permission check.
    await expect(assertOrderEditable(admin, id)).rejects.toMatchObject({ code: 'ORDER_CANCELLED_READ_ONLY' });

    const cancelled = await prisma.order.findUniqueOrThrow({ where: { id }, select: { version: true, customerName: true } });
    await expect(
      updateOrder(clerk, {
        orderId: id,
        expectedVersion: cancelled.version,
        customerName: 'Edited Cancelled Buyer',
        customerPhone: '01712345678',
        customerAltPhone: null,
        deliveryAddress: '15 Updated Road',
        deliveryDistrict: 'Bogura',
        deliveryUpazila: 'Sadar',
        deliveryNote: null,
        internalNote: 'Corrected while cancelled',
        courierNote: null,
        lines: [{ stockItemId, quantity: 3, unitPrice: '1000.00', discountType: null, discountValue: null }],
        deliveryCharge: '60.00',
        orderDiscountType: null,
        orderDiscountValue: null,
        reason: 'Correct cancelled order details',
        idempotencyKey: unique('cancelled-order-edit'),
      }),
    ).rejects.toMatchObject({ code: 'ORDER_CANCELLED_READ_ONLY' });

    // The focused line-edit command enforces the same rule when called
    // directly, bypassing the server action entirely.
    await expect(
      updateOrderLines(clerk, {
        orderId: id,
        expectedVersion: cancelled.version,
        lines: [{ stockItemId, quantity: 5, unitPrice: '1000.00', discountType: null, discountValue: null }],
        deliveryCharge: '60.00',
        orderDiscountType: null,
        orderDiscountValue: null,
        reason: 'Sneaky direct line edit',
        idempotencyKey: unique('cancelled-order-lines-edit'),
      }),
    ).rejects.toMatchObject({ code: 'ORDER_CANCELLED_READ_ONLY' });

    // Nothing was written: header, lines and stock are exactly as cancelled.
    const untouched = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(untouched).toMatchObject({ status: 'CANCELLED', customerName: cancelled.customerName });
    expect(untouched.lines).toHaveLength(1);
    expect(untouched.lines[0]).toMatchObject({ quantity: 2, status: 'CANCELLED' });
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0 });

    // Restoring a mistakenly cancelled order stays a lifecycle transition.
    await changeOrderStatus(clerk, { orderId: id, status: 'PENDING', reason: 'Customer confirmed again' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('PENDING');
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 2 });
    await expect(assertOrderEditable(clerk, id)).resolves.toBeUndefined();
  });

  it('never allows editing a cancelled exchange order', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: id, status: 'CANCELLED', reason: 'Exchange cancelled' });
    // Fixture shortcut for the exchange flag: the edit guard keys on the
    // order's status + isExchange facts, and the full exchange lifecycle is
    // covered by the returns suite.
    await prisma.order.update({ where: { id }, data: { isExchange: true } });

    await expect(assertOrderEditable(clerk, id)).rejects.toMatchObject({ code: 'ORDER_CANCELLED_READ_ONLY' });
    await expect(assertOrderEditable(admin, id)).rejects.toMatchObject({ code: 'ORDER_CANCELLED_READ_ONLY' });
    const cancelled = await prisma.order.findUniqueOrThrow({ where: { id }, select: { version: true } });
    await expect(
      updateOrderLines(clerk, {
        orderId: id,
        expectedVersion: cancelled.version,
        lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
        deliveryCharge: '60.00',
        orderDiscountType: null,
        orderDiscountValue: null,
        reason: 'Edit a cancelled exchange',
        idempotencyKey: unique('cancelled-exchange-lines-edit'),
      }),
    ).rejects.toMatchObject({ code: 'ORDER_CANCELLED_READ_ONLY' });
  });

  it('rejects a user without orders.edit even on an editable order', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const viewer = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeId] });
    await expect(assertOrderEditable(viewer, id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('updateOrder', () => {
  const editInput = (overrides: Record<string, unknown> = {}) => ({
    orderId: '',
    expectedVersion: 0,
    customerName: 'Edited Buyer',
    customerPhone: '01712345678',
    customerAltPhone: null,
    deliveryAddress: '12 Test Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    internalNote: null,
    lines: [{ stockItemId, quantity: 2, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    reason: null,
    idempotencyKey: unique('order-update'),
    ...overrides,
  });

  it('adds, changes, and removes the generated Hold until note while preserving status and stock rules', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const before = await prisma.order.findUniqueOrThrow({ where: { id } });
    await updateOrder(clerk, editInput({
      orderId: id,
      expectedVersion: before.version,
      holdUntil: '2099-05-10',
      internalNote: 'Customer asked to receive after Eid',
    }));
    let order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(order).toMatchObject({
      status: 'ON_HOLD',
      holdUntil: parseBusinessDate('2099-05-10'),
      internalNote: 'Customer asked to receive after Eid\nOrder hold until - 2099-05-10',
    });
    expect(order.lines.every((line) => line.status === 'ON_HOLD')).toBe(true);
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0, available: 10 });

    await updateOrder(clerk, editInput({
      orderId: id,
      expectedVersion: order.version,
      holdUntil: '2099-05-12',
      internalNote: order.internalNote,
    }));
    order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(order.internalNote).toBe('Customer asked to receive after Eid\nOrder hold until - 2099-05-12');
    expect(order.holdUntil).toEqual(parseBusinessDate('2099-05-12'));
    expect(order.status).toBe('ON_HOLD');

    await updateOrder(clerk, editInput({
      orderId: id,
      expectedVersion: order.version,
      holdUntil: '',
      internalNote: order.internalNote,
    }));
    order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(order).toMatchObject({ status: 'ON_HOLD', holdUntil: null, internalNote: 'Customer asked to receive after Eid' });
    expect(order.lines.every((line) => line.status === 'ON_HOLD')).toBe(true);
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id, scope: 'ORDER', toStatus: 'ON_HOLD' } })).toBe(1);
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0, available: 10 });
  });

  it('applies a reservation delta and enforces the expected version', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const before = await prisma.order.findUniqueOrThrow({ where: { id } });

    await updateOrder(clerk, editInput({
      orderId: id,
      expectedVersion: before.version,
      internalNote: 'Customer increased the quantity',
      lines: [{ stockItemId, quantity: 5, unitPrice: '1000.00', discountType: null, discountValue: null }],
    }));
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 5, available: 5 });

    const stale = await updateOrder(clerk, editInput({
      orderId: id,
      expectedVersion: before.version,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
    })).catch((error) => error);
    expect(stale.code).toBe('VERSION_CONFLICT');
  });

  it('releases the difference when the quantity goes down, never touching on-hand', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const before = await prisma.order.findUniqueOrThrow({ where: { id } });
    await updateOrder(clerk, editInput({
      orderId: id,
      expectedVersion: before.version,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
    }));
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 1, available: 9 });
  });

  it('requires a reason and after-dispatch permission once the parcel is booked', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await bookOrder(id);
    const order = await prisma.order.findUniqueOrThrow({ where: { id } });

    await expect(updateOrder(admin, editInput({ orderId: id, expectedVersion: order.version }))).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    const plainEditor = await createUserContext(prisma, { permissions: ['orders.edit'], storeIds: [storeId] });
    await expect(updateOrder(plainEditor, editInput({
      orderId: id,
      expectedVersion: order.version,
      reason: 'Correcting a typo',
    }))).rejects.toMatchObject({ code: 'EDIT_AFTER_DISPATCH' });

    await expect(updateOrder(clerk, editInput({
      orderId: id,
      expectedVersion: order.version,
      reason: 'Correcting a typo',
      internalNote: 'post booking edit',
    }))).resolves.toBeUndefined();
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).internalNote).toBe('post booking edit');
  });

  it('refuses to remove quantities that already have a physical outcome', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await dispatchOrder(id);
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: id } });
    await recordLineStatusChanges(clerk, {
      orderId: id,
      reason: 'Delivered one unit',
      changes: [{ lineId: line.id, quantity: 1, targetStatus: 'DELIVERED' }],
    });

    const order = await prisma.order.findUniqueOrThrow({ where: { id } });
    await expect(updateOrder(clerk, editInput({
      orderId: id,
      expectedVersion: order.version,
      reason: 'Reduce the delivered item',
      lines: [{ stockItemId, quantity: 0, unitPrice: '1000.00', discountType: null, discountValue: null }],
    }))).rejects.toMatchObject({ code: 'OUTCOME_QUANTITY_LOCKED' });
  });
});

describe('order labels', () => {
  it('supports typed manual and system labels without changing status or inventory, with permission checks', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const labelManager = await createUserContext(prisma, { permissions: ['orders.view', 'orders.labels.manage'], storeIds: [storeId] });
    const viewer = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeId] });
    const beforeBalance = await balanceOf();

    const danger = await addManualOrderLabel(labelManager, { orderId: id, text: '  Fragile   packaging ', type: 'danger' });
    expect(danger.created).toBe(true);
    const duplicate = await addManualOrderLabel(labelManager, { orderId: id, text: 'fragile packaging', type: 'danger' });
    expect(duplicate).toEqual({ id: danger.id, created: false });
    await addManualOrderLabel(labelManager, { orderId: id, text: 'Gift wrap', type: 'positive' });
    await addManualOrderLabel(labelManager, { orderId: id, text: 'Call before dispatch', type: 'attention' });
    await addManualOrderLabel(labelManager, { orderId: id, text: 'Customer request', type: 'general' });
    await expect(addManualOrderLabel(labelManager, { orderId: id, text: 'FRAGILE PACKAGING', type: 'positive' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(addManualOrderLabel(viewer, { orderId: id, text: 'No permission', type: 'general' })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const system = await withTransaction((tx) => upsertSystemOrderLabel(tx, { orderId: id, text: 'Priority review', type: 'attention' }));
    await withTransaction((tx) => upsertSystemOrderLabel(tx, { orderId: id, text: 'Priority review', type: 'danger' }));
    await expect(removeManualOrderLabel(labelManager, { orderId: id, labelId: system.id })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const listed = await listOrders({ storeId, page: 1, pageSize: 10, q: (await prisma.order.findUniqueOrThrow({ where: { id } })).code });
    expect(listed.rows[0]?.labels).toHaveLength(5);
    expect(listed.rows[0]?.labels.map((label) => label.type)).toEqual(expect.arrayContaining(['DANGER', 'ATTENTION', 'POSITIVE', 'GENERAL']));
    expect(listed.rows[0]?.labels.find((label) => label.id === system.id)?.source).toBe('SYSTEM');

    await removeManualOrderLabel(labelManager, { orderId: id, labelId: danger.id });
    await withTransaction((tx) => removeSystemOrderLabel(tx, { orderId: id, text: 'Priority review' }));
    const remaining = await prisma.orderLabel.findMany({ where: { orderId: id } });
    expect(remaining.map((label) => label.text)).toEqual(expect.arrayContaining(['Gift wrap', 'Call before dispatch', 'Customer request']));
    expect(remaining.some((label) => label.source === 'SYSTEM')).toBe(false);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).toBe('PENDING');
    expect(await balanceOf()).toMatchObject(beforeBalance);
    expect(await prisma.activityLog.count({ where: { entityId: id, action: { in: ['ORDER_LABEL_ADDED', 'ORDER_LABEL_REMOVED', 'SYSTEM_ORDER_LABEL_ADDED', 'SYSTEM_ORDER_LABEL_UPDATED', 'SYSTEM_ORDER_LABEL_REMOVED'] } } })).toBeGreaterThanOrEqual(8);
  });
});

describe('settlement and courier fields', () => {
  it('caps collected amounts at the customer collectable total', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await expect(recordCollectedAmount(clerk, id, '5000.00')).rejects.toMatchObject({ code: 'OVER_COLLECTION' });
    await recordCollectedAmount(clerk, id, '2060.00', 'Cash on delivery');
    const collections = await prisma.orderCollection.findMany({ where: { orderId: id }, select: { amount: true } });
    expect(collections.reduce((total, collection) => total.plus(collection.amount), new Prisma.Decimal(0)).toString()).toBe('2060');
    await expect(recordCollectedAmount(clerk, id, '-1')).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('accepts a courier status without completing the order, and flags a sync', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const applied = await withTransaction((tx) => setCourierStatusFromProvider(tx, id, 'DELIVERED', { note: 'POD received' }));
    expect(applied.changed).toBe(true);

    const order = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(order.courierStatus).toBe('DELIVERED');
    expect(order.status).toBe('PENDING');
    expect(order.settlementStatus).toBe('UNSETTLED');
    expect(order.courierSyncStatus).toBe('REQUIRED');

    const history = await prisma.orderStatusHistory.findFirstOrThrow({ where: { orderId: id, scope: 'COURIER' } });
    expect(history.toStatus).toBe('DELIVERED');
    expect(await prisma.orderDeliveryLog.count({ where: { orderId: id } })).toBeGreaterThanOrEqual(1);
  });
});

describe('listOrders', () => {
  it('filters Hold by date and Hold-end in the database with search, status, store, and pagination', async () => {
    const holdByDate = '2099-06-10';
    const otherDate = '2099-06-11';
    const sameDateOnHold = await createOrder(clerk, { ...baseOrder(), holdUntil: holdByDate });
    const sameDatePreOrder = await createOrder(clerk, { ...baseOrder(), holdUntil: holdByDate, initialStatus: 'PRE_ORDER' });
    const futureOtherDate = await createOrder(clerk, { ...baseOrder(), holdUntil: otherDate });
    const expired = await createOrder(clerk, { ...baseOrder(), holdUntil: otherDate });
    await prisma.order.update({ where: { id: expired.id }, data: { holdUntil: parseBusinessDate(businessDateKey(new Date())) } });

    const firstPage = await listOrders({ storeId, holdByDate, page: 1, pageSize: 1 });
    const secondPage = await listOrders({ storeId, holdByDate, page: 2, pageSize: 1 });
    expect(firstPage.total).toBe(2);
    expect(secondPage.total).toBe(2);
    expect(new Set([...firstPage.rows, ...secondPage.rows].map((row) => row.id))).toEqual(new Set([sameDateOnHold.id, sameDatePreOrder.id]));

    const onHoldOnly = await listOrders({ storeId, holdByDate, status: 'ON_HOLD', page: 1, pageSize: 10 });
    expect(onHoldOnly.rows.map((row) => row.id)).toEqual([sameDateOnHold.id]);
    const bySearch = await listOrders({ storeId, holdByDate, q: sameDatePreOrder.code, page: 1, pageSize: 10 });
    expect(bySearch.rows.map((row) => row.id)).toEqual([sameDatePreOrder.id]);

    const holdEnd = await listOrders({ storeId, holdEnd: true, page: 1, pageSize: 10 });
    expect(holdEnd.rows.map((row) => row.id)).toEqual([expired.id]);
    expect(holdEnd.rows.map((row) => row.id)).not.toContain(futureOtherDate.id);
    const futureDateAndEnd = await listOrders({ storeId, holdByDate, holdEnd: true, page: 1, pageSize: 10 });
    expect(futureDateAndEnd.total).toBe(0);
    const otherStore = await listOrders({ storeId: 'different-store', holdByDate, page: 1, pageSize: 10 });
    expect(otherStore.total).toBe(0);
    const counts = await orderStatusCountsFor({ storeId, holdByDate });
    expect(counts).toMatchObject({ ON_HOLD: 1, PRE_ORDER: 1 });
  });

  it('filters by stage, search text and workflow flags', async () => {
    const first = await createOrder(clerk, baseOrder());
    const secondInput = baseOrder();
    secondInput.lines = [{ ...secondInput.lines[0], quantity: 1 }];
    const second = await createOrder(clerk, secondInput);
    await changeOrderStatus(clerk, { orderId: second.id, status: 'CONFIRMED' });
    await withTransaction((tx) => setCourierStatusFromProvider(tx, second.id, 'DELIVERED', {}));

    const all = await listOrders({ page: 1, pageSize: 10, storeId });
    expect(all.total).toBe(2);

    const confirmed = await listOrders({ page: 1, pageSize: 10, storeId, status: 'CONFIRMED' });
    expect(confirmed.rows.map((row) => row.id)).toEqual([second.id]);

    const code = (await prisma.order.findUniqueOrThrow({ where: { id: first.id } })).code;
    const byCode = await listOrders({ page: 1, pageSize: 10, storeId, q: code });
    expect(byCode.total).toBe(1);

    const flagged = await listOrders({ page: 1, pageSize: 10, storeId, flag: 'courier_sync' });
    expect(flagged.rows.map((row) => row.id)).toEqual([second.id]);

    const courierFiltered = await listOrders({ page: 1, pageSize: 10, storeId, courierStatus: 'NOT_BOOKED' });
    expect(courierFiltered.rows.map((row) => row.id)).toEqual([first.id]);

    const detail = await getOrderDetail(first.id);
    expect(detail.lines).toHaveLength(1);
    expect(detail.statusHistory.length).toBeGreaterThan(0);
  });
});

describe('bulk order actions (spec 7.2)', () => {
  it('offers only statuses every selected order can reach', () => {
    expect(commonTargets(['PENDING', 'PENDING'])).toContain('CONFIRMED');
    expect(commonTargets(['PACKAGED'])).toContain('DISPATCHED');
    expect(commonTargets(['PACKAGED', 'READY_TO_DISPATCH'])).not.toContain('DISPATCHED');
    expect(commonTargets(['READY_TO_DISPATCH', 'PACKAGED'])).not.toContain('DISPATCHED');
    expect(commonTargets(['PACKAGED', 'CONFIRMED'])).not.toContain('DISPATCHED');
    expect(commonTargets(['PENDING', 'RETURN_PROCESSING'])).toHaveLength(0);
    expect(commonTargets([])).toHaveLength(0);
  });

  it('previews eligible and blocked orders separately, with reasons', async () => {
    const pending = await createOrder(clerk, baseOrder());
    const second = await createOrder(clerk, baseOrder());
    await dispatchOrder(second.id);

    const preview = await previewBulkStatus(clerk, { orderIds: [pending.id, second.id], target: 'CANCELLED' });
    expect(preview.eligible.map((entry) => entry.orderId)).toEqual([pending.id]);
    expect(preview.blocked).toHaveLength(1);
    expect(preview.blocked[0]?.reason).toContain('cancellation is not allowed after dispatch');
  });

  it('rejects the whole selection when any order is incompatible, changing nothing', async () => {
    const a = await createOrder(clerk, baseOrder());
    const b = await createOrder(clerk, baseOrder());
    const tooLate = await createOrder(clerk, baseOrder());
    await dispatchOrder(tooLate.id);

    await expect(
      bulkChangeStatus(clerk, { orderIds: [a.id, b.id, tooLate.id], target: 'CANCELLED', reason: 'customer changed mind' }),
    ).rejects.toMatchObject({
      code: 'BULK_INELIGIBLE',
      message: expect.stringContaining('cancellation is not allowed after dispatch'),
    });

    // Not even the two eligible orders move: a bulk action either takes the
    // whole submitted set or none of it.
    const statuses = await prisma.order.findMany({ where: { id: { in: [a.id, b.id, tooLate.id] } }, select: { status: true } });
    expect(statuses.filter((order) => order.status === 'CANCELLED')).toHaveLength(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: tooLate.id } })).status).toBe('DISPATCHED');
  });

  it('requires a reason before a cancellation reaches the service', async () => {
    const order = await createOrder(clerk, baseOrder());
    const preview = await previewBulkStatus(clerk, { orderIds: [order.id], target: 'CANCELLED' });
    expect(preview.eligible).toHaveLength(1);
    await expect(bulkChangeStatus(clerk, { orderIds: [order.id], target: 'CANCELLED' })).rejects.toThrow(/cancellation reason/i);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PENDING');
  });

  it('requires a live booking for bulk Dispatch and blocks other pre-dispatch states', async () => {
    const ready = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: ready.id, status: 'CONFIRMED' });
    await bookOrder(ready.id);
    expect(commonTargets(['READY_TO_DISPATCH', 'READY_TO_DISPATCH'])).toContain('DISPATCHED');
    // Any status that is not Ready to dispatch drops it from the common list.
    expect(commonTargets(['READY_TO_DISPATCH', 'CONFIRMED'])).not.toContain('DISPATCHED');

    const notBooked = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: notBooked.id, status: 'CONFIRMED' });
    // Ready to dispatch but the courier booking was cancelled: dispatch is refused.
    const cancelledBooking = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: cancelledBooking.id, status: 'CONFIRMED' });
    await bookOrder(cancelledBooking.id);
    await prisma.courierConsignment.update({ where: { orderId: cancelledBooking.id }, data: { cancelledAt: new Date(), status: 'cancelled' } });
    await prisma.order.update({ where: { id: cancelledBooking.id }, data: { courierStatus: 'CANCELLED' } });

    const preview = await previewBulkStatus(admin, { orderIds: [ready.id, notBooked.id, cancelledBooking.id], target: 'DISPATCHED' });
    expect(preview.eligible.map((entry) => entry.orderId)).toEqual([ready.id]);
    expect(preview.blocked).toHaveLength(2);
    expect(preview.blocked.find((entry) => entry.orderId === notBooked.id)?.reason).toContain('only a Ready to dispatch or Packaged order can be dispatched');
    expect(preview.blocked.find((entry) => entry.orderId === cancelledBooking.id)?.reason).toContain('courier booking was cancelled');
    expect(preview.unitsToDispatch).toBe(2);
    expect(preview.unitsToRelease).toBe(0);

    // The override path still refuses Dispatch outright.
    const overridePreviewResult = await previewBulkStatus(admin, { orderIds: [ready.id], target: 'DISPATCHED', override: true });
    expect(overridePreviewResult.eligible).toHaveLength(0);
    expect(overridePreviewResult.blocked[0]?.reason).toContain('stock-aware standard workflow');

    await expect(
      bulkChangeStatus(clerk, { orderIds: [ready.id, notBooked.id, cancelledBooking.id], target: 'DISPATCHED', reason: 'Loaded on the pickup van', confirmRackOutWarning: true }),
    ).rejects.toMatchObject({ code: 'BULK_INELIGIBLE' });

    // The one eligible order is not dispatched either, and no stock moved.
    const readyAfter = await prisma.order.findUniqueOrThrow({ where: { id: ready.id }, include: { lines: true } });
    expect(readyAfter.status).toBe('READY_TO_DISPATCH');
    expect(readyAfter.lines[0]!.status).toBe('READY_TO_DISPATCH');
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 6, outgoingTransit: 0 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: notBooked.id } })).status).toBe('CONFIRMED');
  });

  it('refuses courier booking for orders that are not confirmed', async () => {
    const order = await createOrder(clerk, baseOrder());
    const courierClerk = await createUserContext(prisma, { permissions: ['courier.booking.create', 'courier.booking.manual'], storeIds: [storeId] });
    await expect(bulkBookCourier(courierClerk, { orderIds: [order.id] })).rejects.toMatchObject({
      code: 'BULK_COURIER_INELIGIBLE',
      message: expect.stringContaining('Must be Confirmed before courier booking'),
    });
  });
});

describe('status transition permissions (spec 7.2/7.6)', () => {
  it('authorises each target against its own permission', () => {
    expect(permissionForTransition('CONFIRMED')).toBe('orders.confirm');
    expect(permissionForTransition('ON_HOLD')).toBe('orders.hold');
    expect(permissionForTransition('CANCELLED')).toBe('orders.cancel');
    expect(permissionForTransition('DISPATCHED')).toBe('orders.mark_dispatched');
    expect(permissionForTransition('READY_TO_DISPATCH')).toBe('courier.booking.create');
    expect(permissionForTransition('CANCELLED', true)).toBe('orders.status.override');
  });

  it('resolves the confirm permission in the store that OWNS the order, not the active store', async () => {
    const otherStore = await createStore(prisma);
    const { id } = await createOrder(clerk, baseOrder());
    // Permission held in a different store never grants this order's store —
    // a direct request is rejected exactly as the UI's hidden button would be.
    const otherStoreOnly = await createUserContext(prisma, { permissions: ['orders.confirm'], storeIds: [otherStore.id] });
    await expect(changeOrderStatus(otherStoreOnly, { orderId: id, status: 'CONFIRMED' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    // Held in the order's own store: allowed, even while the user's active
    // (globally selected) store is the other one.
    const confirmsBoth = await createUserContext(prisma, { permissions: ['orders.confirm'], storeIds: [otherStore.id, storeId] });
    await expect(changeOrderStatus(confirmsBoth, { orderId: id, status: 'CONFIRMED' })).resolves.toMatchObject({
      from: 'PENDING',
      to: 'CONFIRMED',
    });
    // Held only in the order's store, active store elsewhere: still allowed.
    const hereOnly = await createUserContext(prisma, { permissions: ['orders.confirm'], storeIds: [storeId] });
    const { id: second } = await createOrder(clerk, baseOrder());
    await expect(changeOrderStatus(hereOnly, { orderId: second, status: 'CONFIRMED' })).resolves.toMatchObject({
      from: 'PENDING',
      to: 'CONFIRMED',
    });
  });
});

describe('per-line status rules (spec 7.5, BP-47/48)', () => {
  it('only allows the physical outcomes a line can reach', () => {
    // §4: the courier's report is the only thing a line does after dispatch.
    // The pre-dispatch statuses move with the order, never one line at a time.
    expect(canTransitionLine('DISPATCHED', 'DELIVERED')).toBe(true);
    expect(canTransitionLine('DISPATCHED', 'RETURN_PROCESSING')).toBe(true);
    expect(canTransitionLine('PENDING', 'DELIVERED')).toBe(false);
    expect(canTransitionLine('CONFIRMED', 'DELIVERED')).toBe(false);
    expect(canTransitionLine('READY_TO_DISPATCH', 'DELIVERED')).toBe(false);
    expect(canTransitionLine('READY_TO_DISPATCH', 'DISPATCHED')).toBe(false);
    expect(canTransitionLine('DELIVERED', 'RETURN_PROCESSING')).toBe(true);
    expect(canTransitionLine('RETURN_PROCESSING', 'RETURNED')).toBe(true);
    // A dispatched line can be recorded Returned directly after physical
    // receipt and inspection; the returns service requires that confirmation.
    expect(canTransitionLine('DISPATCHED', 'RETURNED')).toBe(true);
    expect(canTransitionLine('DELIVERED', 'DELIVERED')).toBe(false);
    expect(canTransitionLine('CANCELLED', 'DELIVERED')).toBe(false);
    // Terminal outcomes have no ordinary edge; a correction is a reversal.
    expect(canTransitionLine('RETURNED', 'DELIVERED')).toBe(false);
    expect(canTransitionLine('DAMAGED', 'DISPATCHED')).toBe(false);
  });

  it('derives the order status from line quantities', () => {
    expect(deriveOrderStatusFromLines(['DISPATCHED', 'DISPATCHED'])).toBe('DISPATCHED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'DELIVERED'])).toBe('DELIVERED');
    expect(deriveOrderStatusFromLines(['RETURNED', 'RETURNED'])).toBe('RETURNED');
    // One delivered, one still out is a mixed physical state, not a clean partial.
    expect(deriveOrderStatusFromLines(['DELIVERED', 'DISPATCHED'])).toBe('MIXED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'RETURN_PROCESSING'])).toBe('PD_PROCESSING');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'EXCHANGED'])).toBe('PARTIALLY_EXCHANGED');
    expect(deriveOrderStatusFromLines(['CANCELLED', 'DELIVERED'])).toBe('MIXED');
    expect(deriveOrderStatusFromLines(['CANCELLED', 'CANCELLED'])).toBe('CANCELLED');
    // §5: every line holding one status derives that status.
    expect(deriveOrderStatusFromLines(['PENDING', 'PENDING'])).toBe('PENDING');
    expect(deriveOrderStatusFromLines([])).toBeNull();
  });

  it('refuses delivery before dispatch and leaves the line untouched', async () => {
    const order = await createOrder(clerk, baseOrder());
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id }, select: { id: true } });
    await expect(recordLineStatusChanges(clerk, {
      orderId: order.id,
      reason: 'Not dispatched yet',
      changes: [{ lineId: line.id, quantity: 1, targetStatus: 'DELIVERED' }],
    })).rejects.toMatchObject({ code: 'ORDER_NOT_DISPATCHED' });
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: line.id }, select: { status: true } })).status).toBe('PENDING');
  });

  it('splits partial delivery into its own line and derives the mixed header', async () => {
    const order = await createOrder(clerk, baseOrder());
    await dispatchOrder(order.id);
    const dispatched = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { version: true, lines: { orderBy: { position: 'asc' }, select: { id: true, quantity: true } } },
    });

    // §3.3.5: the handover is one order-level event *and* one stamp per line.
    expect(await prisma.orderStatusHistory.count({
      where: { orderId: order.id, toStatus: 'DISPATCHED', orderLineId: dispatched.lines[0]!.id },
    })).toBe(1);
    const dispatchHistory = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: order.id, toStatus: 'DISPATCHED', scope: 'ORDER' },
      select: { quantity: true, actorId: true, reason: true },
    });
    expect(dispatchHistory).toMatchObject({ quantity: null, reason: 'Parcel dispatched' });

    await recordLineStatusChanges(clerk, {
      orderId: order.id,
      expectedVersion: dispatched.version,
      reason: 'First unit delivered',
      changes: [{ lineId: dispatched.lines[0]!.id, quantity: 1, targetStatus: 'DELIVERED' }],
    });

    const lines = await prisma.orderLine.findMany({
      where: { orderId: order.id },
      orderBy: { position: 'asc' },
      select: { quantity: true, status: true, lineTotal: true },
    });
    // The split keeps money proportional, so the two rows still add up to 2000.
    // The undelivered remainder is still with the courier; the split-off unit is out.
    expect(lines.map((line) => [line.status, line.quantity])).toEqual([['DISPATCHED', 1], ['DELIVERED', 1]]);
    expect(lines.reduce((total, line) => total + Number(line.lineTotal), 0)).toBe(2000);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('MIXED');

    const deliveryHistory = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: order.id, orderLineId: { not: dispatched.lines[0]!.id }, toStatus: 'DELIVERED' },
      select: { fromStatus: true, scope: true, quantity: true, reason: true, actorId: true },
    });
    expect(deliveryHistory).toMatchObject({
      // The split-off units left the courier's hands, so the row started Dispatched.
      fromStatus: 'DISPATCHED',
      scope: 'LINE',
      quantity: 1,
      reason: 'First unit delivered',
      actorId: clerk.id,
    });
    // The delivered unit reached the customer; the other is still with the courier.
    expect(await balanceOf()).toMatchObject({ booked: 0, complete: 1, outgoingTransit: 1 });
  });

  it('delivers the remaining quantity and derives the completed order', async () => {
    const order = await createOrder(clerk, baseOrder());
    await dispatchOrder(order.id);
    const remaining = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id }, select: { id: true, quantity: true } });
    await recordLineStatusChanges(clerk, {
      orderId: order.id,
      reason: 'Delivered in full',
      changes: [{ lineId: remaining.id, quantity: remaining.quantity, targetStatus: 'DELIVERED' }],
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('DELIVERED');
    expect(await balanceOf()).toMatchObject({ booked: 0, complete: 2, outgoingTransit: 0 });
  });
});

describe('stock shortage on confirm (spec 7.6)', () => {
  it('reports required, available and short-by per pre-order line after stock is consumed elsewhere', async () => {
    const order = await createOrder(clerk, { ...baseOrder(), initialStatus: 'PRE_ORDER' });
    // Pre-orders hold no reservation. Consume all but one unit from Available.
    const saleReference = await createPurchaseMovementReference(prisma, { storeId, stockItemId, quantity: 9 });
    await withTransaction(async (tx) => {
      await applyMovements(tx, [{
        stockItemId,
        sourceBucket: 'AVAILABLE',
        destinationBucket: 'COMPLETE',
        sourceStoreId: storeId,
        destinationStoreId: storeId,
        quantity: 9,
        type: 'ORDER_STATUS',
        referenceType: 'PURCHASE',
        referenceId: saleReference.purchaseId,
        purchaseLineId: saleReference.purchaseLineId,
        reason: 'Exceptional counter sale',
      }], { actorId: admin.id, actorName: admin.name });
    });
    const shortages = await stockShortagesFor(order.id);
    expect(shortages).toHaveLength(1);
    expect(shortages[0]).toMatchObject({ required: 2, available: 1, shortBy: 1 });
  });

  it('keeps a pending order covered when unrelated sales consume only Available stock', async () => {
    const order = await createOrder(clerk, baseOrder());
    // The order's two units are already in Booked; this sale uses seven of the
    // eight remaining Available units and must not create a false shortage.
    const saleReference = await createPurchaseMovementReference(prisma, { storeId, stockItemId, quantity: 7 });
    await withTransaction(async (tx) => {
      await applyMovements(tx, [{
        stockItemId,
        sourceBucket: 'AVAILABLE',
        destinationBucket: 'COMPLETE',
        sourceStoreId: storeId,
        destinationStoreId: storeId,
        quantity: 7,
        type: 'ORDER_STATUS',
        referenceType: 'PURCHASE',
        referenceId: saleReference.purchaseId,
        purchaseLineId: saleReference.purchaseLineId,
        reason: 'Exceptional counter sale',
      }], { actorId: admin.id, actorName: admin.name });
    });
    expect(await stockShortagesFor(order.id)).toHaveLength(0);
  });

  it('does not disclose another store’s shortage figures', async () => {
    const order = await createOrder(clerk, baseOrder());
    const otherStore = await createStore(prisma);
    const outsider = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [otherStore.id] });
    await expect(stockShortagesFor(order.id, outsider)).rejects.toThrow(/access to that order/i);
  });

  it('leaves a fully stocked order confirmable', async () => {
    const order = await createOrder(clerk, baseOrder());
    expect(await stockShortagesFor(order.id)).toHaveLength(0);
    await changeOrderStatus(clerk, { orderId: order.id, status: 'CONFIRMED' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CONFIRMED');
  });
});

describe('pre-order status progression', () => {
  it('blocks advancement until every active line is stocked, then waits for staff', async () => {
    const line = baseOrder().lines[0];
    const order = await createOrder(admin, {
      ...baseOrder(),
      lines: [
        { ...line, quantity: 50 },
        { ...line, stockItemId: secondStockItemId, quantity: 20 },
      ],
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PRE_ORDER');
    expect((await prisma.orderLine.findMany({ where: { orderId: order.id }, select: { status: true } })).map((l) => l.status)).toEqual(['PRE_ORDER', 'PRE_ORDER']);

    const shortages = await stockShortagesFor(order.id);
    expect(shortages).toHaveLength(2);
    expect(shortages.map(({ required, available, shortBy }) => ({ required, available, shortBy }))).toEqual([
      { required: 50, available: 10, shortBy: 40 },
      { required: 20, available: 10, shortBy: 10 },
    ]);

    // The bulk preview refuses with the numbers, and nothing is written.
    const preview = await previewBulkStatus(admin, { orderIds: [order.id], target: 'PENDING' });
    expect(preview.eligible).toHaveLength(0);
    expect(preview.blocked[0]?.reason).toMatch(/short by 40/);
    await expect(changeOrderStatus(admin, { orderId: order.id, status: 'CONFIRMED' })).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
    });
    const unchanged = await prisma.orderLine.findMany({ where: { orderId: order.id }, select: { status: true } });
    expect(unchanged.map((entry) => entry.status)).toEqual(['PRE_ORDER', 'PRE_ORDER']);

    // Receiving the missing units only changes inventory; no status is promoted.
    await stockIn(40, stockItemId);
    await stockIn(10, secondStockItemId);
    expect(await stockShortagesFor(order.id)).toHaveLength(0);
    const afterReceipt = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { status: true, lines: { select: { status: true } } },
    });
    expect(afterReceipt.status).toBe('PRE_ORDER');
    expect(afterReceipt.lines.every((entry) => entry.status === 'PRE_ORDER')).toBe(true);

    // Stock is now sufficient, but only the staff action advances it.
    await changeOrderStatus(admin, { orderId: order.id, status: 'CONFIRMED' });
    const confirmed = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { status: true, lines: { select: { status: true } } },
    });
    expect(confirmed.status).toBe('CONFIRMED');
    expect(confirmed.lines.every((entry) => entry.status === 'CONFIRMED')).toBe(true);
    // Confirming the pre-order is what reserves its stock: units leave Available.
    expect(await balanceOf()).toMatchObject({ onHand: 50, booked: 50, available: 0 });
    expect(await balanceOf(secondStockItemId)).toMatchObject({ onHand: 20, booked: 20, available: 0 });
  });
});

describe('cancelling, reinstating and deleting', () => {
  it('brings every line back when a cancelled order is reinstated', async () => {
    const order = await createOrder(clerk, baseOrder());
    await changeOrderStatus(admin, { orderId: order.id, status: 'CANCELLED', reason: 'Customer changed their mind' });
    const cancelled = await getOrderDetail(order.id);
    expect(cancelled.lines.every((line) => line.status === 'CANCELLED')).toBe(true);

    await changeOrderStatus(admin, { orderId: order.id, status: 'PENDING', reason: 'Customer came back' });
    const restored = await getOrderDetail(order.id);
    expect(restored.status).toBe('PENDING');
    expect(restored.lines.every((line) => line.status !== 'CANCELLED')).toBe(true);
  });

  it('reopens a booked cancelled order only to On hold or Pre-order, never Pending or Confirmed', async () => {
    const order = await createOrder(clerk, baseOrder());
    await changeOrderStatus(admin, { orderId: order.id, status: 'CONFIRMED' });
    await bookOrder(order.id);
    await changeOrderStatus(admin, { orderId: order.id, status: 'CANCELLED', reason: 'Customer changed their mind' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CANCELLED');

    // §3.2: the booking still exists, so the order can never go back to Pending or Confirmed.
    await expect(changeOrderStatus(admin, { orderId: order.id, status: 'PENDING' })).rejects.toMatchObject({ code: 'ORDER_BOOKED' });
    await expect(changeOrderStatus(admin, { orderId: order.id, status: 'CONFIRMED' })).rejects.toMatchObject({ code: 'ORDER_BOOKED' });
    // Not even an administrator override lifts the booking rule.
    await expect(changeOrderStatus(admin, { orderId: order.id, status: 'PENDING', override: true, reason: 'Force it back' })).rejects.toMatchObject({ code: 'ORDER_BOOKED' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CANCELLED');

    await changeOrderStatus(admin, { orderId: order.id, status: 'ON_HOLD', reason: 'Customer asked to wait' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('ON_HOLD');
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0 });
  });

  it('reopens an unbooked cancelled order to any pre-dispatch status, including On hold and Pre-order', async () => {
    const order = await createOrder(clerk, baseOrder());
    await changeOrderStatus(admin, { orderId: order.id, status: 'CANCELLED', reason: 'Customer changed their mind' });
    await changeOrderStatus(admin, { orderId: order.id, status: 'ON_HOLD', reason: 'Customer asked to wait' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('ON_HOLD');
    await changeOrderStatus(admin, { orderId: order.id, status: 'CANCELLED', reason: 'Still not wanted' });
    await changeOrderStatus(admin, { orderId: order.id, status: 'PRE_ORDER', reason: 'Waiting for the next shipment' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PRE_ORDER');
    expect(await balanceOf()).toMatchObject({ onHand: 10, booked: 0 });
  });

  it('deletes a cancelled order with no ledger history and leaves the customer record alone', async () => {
    const order = await createOrder(clerk, { ...baseOrder(), initialStatus: 'ON_HOLD', saveCustomer: true });
    const detail = await getOrderDetail(order.id);
    expect(detail.customerId).not.toBeNull();
    expect(await prisma.inventoryMovement.count({ where: { orderLine: { is: { orderId: order.id } } } })).toBe(0);
    await changeOrderStatus(admin, { orderId: order.id, status: 'CANCELLED', reason: 'Entered twice' });

    await deleteCancelledOrder(admin, { orderId: order.id, reason: 'Duplicate entry' });
    expect(await prisma.order.findUnique({ where: { id: order.id } })).toBeNull();
    expect(await prisma.customer.findUnique({ where: { id: detail.customerId! } })).not.toBeNull();
  });

  it('preserves immutable inventory movements by refusing to delete an order that reserved stock', async () => {
    const order = await createOrder(clerk, baseOrder());
    await changeOrderStatus(admin, { orderId: order.id, status: 'CANCELLED', reason: 'Customer changed their mind' });
    const movementCount = await prisma.inventoryMovement.count({ where: { orderLine: { is: { orderId: order.id } } } });
    expect(movementCount).toBeGreaterThan(0);

    await expect(deleteCancelledOrder(admin, { orderId: order.id, reason: 'Duplicate entry' }))
      .rejects.toMatchObject({ code: 'HAS_INVENTORY_HISTORY' });
    expect(await prisma.inventoryMovement.count({ where: { orderLine: { is: { orderId: order.id } } } })).toBe(movementCount);
    expect(await prisma.order.findUnique({ where: { id: order.id } })).not.toBeNull();
  });

  it('refuses to delete a live order or one that has taken money', async () => {
    const live = await createOrder(clerk, baseOrder());
    await expect(deleteCancelledOrder(admin, { orderId: live.id, reason: 'Mistake' })).rejects.toMatchObject({ code: 'NOT_CANCELLED' });

    const paid = await createOrder(clerk, { ...baseOrder(), amountPaid: '500.00' });
    // Collections are append-only: reducing the recorded total is refused here.
    await expect(recordCollectedAmount(admin, paid.id, '100.00', 'Counter payment'))
      .rejects.toMatchObject({ code: 'VALIDATION' });
    await changeOrderStatus(admin, { orderId: paid.id, status: 'CANCELLED', reason: 'No longer wanted' });
    await expect(deleteCancelledOrder(admin, { orderId: paid.id, reason: 'Tidy up' })).rejects.toMatchObject({ code: 'HAS_MONEY' });
    expect(await prisma.order.findUnique({ where: { id: paid.id } })).not.toBeNull();
  });

  it('retains a cancelled order that still has a courier parcel', async () => {
    const order = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: order.id, status: 'CONFIRMED' });
    await bookOrder(order.id);
    await changeOrderStatus(admin, { orderId: order.id, status: 'CANCELLED', reason: 'Customer changed mind' });

    await expect(deleteCancelledOrder(admin, { orderId: order.id, reason: 'Remove duplicate' }))
      .rejects.toMatchObject({ code: 'HAS_CONSIGNMENT' });
    expect(await prisma.order.findUnique({ where: { id: order.id } })).toMatchObject({ status: 'CANCELLED' });
    expect(await prisma.courierConsignment.findUnique({ where: { orderId: order.id } })).not.toBeNull();
  });
});

describe('administrator override preview (spec 7.6)', () => {
  it('explains that forcing a dispatched order back changes no stock', async () => {
    const order = await createOrder(clerk, baseOrder());
    await dispatchOrder(order.id);

    const preview = await overridePreview(order.id, 'PENDING');
    expect(preview.from).toBe('DISPATCHED');
    expect(preview.to).toBe('PENDING');
    expect(preview.stock.every((line) => line.effect === 'none')).toBe(true);
    expect(preview.stock[0]?.note).toContain('No stock change');
  });

  it('shows that forcing a pending order straight to dispatched will not touch stock', async () => {
    const order = await createOrder(clerk, baseOrder());
    const preview = await overridePreview(order.id, 'DISPATCHED');
    expect(preview.stock.every((line) => line.effect === 'none')).toBe(true);
    expect(preview.courier).toContain('No courier action');
  });
});

describe('workflow boundary regressions', () => {
  it('keeps courier sync and conflict flags live when the order is terminal', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: id, status: 'CANCELLED', reason: 'Customer changed mind' });
    await prisma.order.update({
      where: { id },
      data: { courierSyncStatus: 'REQUIRED', courierStatus: 'UNKNOWN' },
    });

    const syncRequired = await listOrders({ page: 1, pageSize: 10, storeId, flag: 'courier_sync' });
    const conflicts = await listOrders({ page: 1, pageSize: 10, storeId, flag: 'courier_conflict' });
    expect(syncRequired.rows.map((row) => row.id)).toContain(id);
    expect(conflicts.rows.map((row) => row.id)).toContain(id);
  });

  it('refuses a bulk Ready change because booking is the only route', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    const preview = await previewBulkStatus(admin, { orderIds: [id], target: 'READY_TO_DISPATCH' });
    expect(preview.eligible).toHaveLength(0);
    expect(preview.blocked[0]?.reason).toContain('individual courier booking');
  });

  it('blocks a bulk status change for mixed line quantities', async () => {
    const { id } = await createOrder(clerk, {
      ...baseOrder(),
      lines: [
        { stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null },
        { stockItemId: secondStockItemId, quantity: 1, unitPrice: '1500.00', discountType: null, discountValue: null },
      ],
    });
    await changeOrderStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: id, stockItemId: secondStockItemId } });
    await prisma.orderLine.update({ where: { id: line.id }, data: { status: 'PENDING' } });

    const preview = await previewBulkStatus(admin, { orderIds: [id], target: 'PENDING' });
    expect(preview.eligible).toHaveLength(0);
    expect(preview.blocked[0]?.reason).toMatch(/mixed line quantity states/i);
  });
});

describe('integration database reset regression', () => {
  it('clears ledger and Ready Parcel references before orders and includes Ecommerce and role join tables', async () => {
    const { id: orderId } = await createOrder(clerk, baseOrder());
    const orderLine = await prisma.orderLine.findFirstOrThrow({ where: { orderId } });
    expect(await prisma.inventoryMovement.count({ where: { orderLineId: orderLine.id } })).toBeGreaterThan(0);

    const site = await prisma.ecommerceSite.create({
      data: { name: unique('Reset Site'), slug: unique('reset-site') },
    });
    await prisma.ecommerceOrder.create({
      data: { siteId: site.id, orderId, externalOrderId: unique('reset-external') },
    });

    const batch = await prisma.readyParcelBatch.create({
      data: { storeId, createdById: admin.id, createdByName: admin.name },
    });
    await prisma.readyParcelBatchOrder.create({
      data: {
        batchId: batch.id,
        orderId,
        sequence: 1,
        orderSnapshot: { id: orderId, status: 'READY_TO_DISPATCH' },
        suggestion: { policyVersion: 'lowest-quantity-v1', allocations: [] },
      },
    });
    await prisma.readyParcelBatchEvent.create({
      data: { batchId: batch.id, eventType: 'STARTED', actorId: admin.id, actorName: admin.name },
    });
    // Exercise the restrictive order-to-batch FK as well as child membership.
    await prisma.order.update({
      where: { id: orderId },
      data: { readyParcelRackOutBatchId: batch.id },
    });
    expect(await prisma.rolePermission.count()).toBeGreaterThan(0);

    await resetDatabase(prisma);

    expect(await prisma.inventoryMovement.count()).toBe(0);
    expect(await prisma.orderLine.count()).toBe(0);
    expect(await prisma.order.count()).toBe(0);
    expect(await prisma.readyParcelBatchEvent.count()).toBe(0);
    expect(await prisma.readyParcelBatchOrder.count()).toBe(0);
    expect(await prisma.readyParcelBatch.count()).toBe(0);
    expect(await prisma.ecommerceOrder.count()).toBe(0);
    expect(await prisma.ecommerceSite.count()).toBe(0);
    expect(await prisma.rolePermission.count()).toBe(0);
  });
});

/*
 * All-or-nothing guardrails (spec sections 3, 5 and 11): a bulk request is
 * validated as a set, the Confirmed sweep rebuilds its own scope, and a parcel
 * that already exists is never booked twice.
 */
describe('bulk order guardrails (spec 3 / 11)', () => {
  it('refuses a bulk status change that includes an order from a store the caller cannot access', async () => {
    const own = await createOrder(clerk, baseOrder());
    const manipulated = await createOrder(clerk, baseOrder());
    const otherStore = await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' });
    // A stale or tampered request points at a store outside the caller's scope.
    await prisma.order.update({ where: { id: manipulated.id }, data: { storeId: otherStore.id } });

    await expect(
      bulkChangeStatus(clerk, { orderIds: [own.id, manipulated.id], target: 'CANCELLED', reason: 'cross store attempt' }),
    ).rejects.toMatchObject({
      code: 'BULK_INELIGIBLE',
      message: expect.stringContaining('do not have access'),
    });

    // The accessible order in the same request did not move either.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: own.id } })).status).toBe('PENDING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: manipulated.id } })).status).toBe('PENDING');
  });

  it('rejects a courier selection that mixes an eligible and an ineligible order without booking either', async () => {
    const confirmed = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: confirmed.id, status: 'CONFIRMED' });
    const pending = await createOrder(clerk, baseOrder());

    await expect(bulkBookCourier(clerk, { orderIds: [confirmed.id, pending.id] })).rejects.toMatchObject({
      code: 'BULK_COURIER_INELIGIBLE',
    });
    expect(await prisma.courierConsignment.count({ where: { orderId: { in: [confirmed.id, pending.id] } } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: confirmed.id } })).status).toBe('CONFIRMED');
  });

  it('prevents a duplicate courier booking for an order that already has a parcel', async () => {
    const order = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: order.id, status: 'CONFIRMED' });
    await bulkBookCourier(clerk, { orderIds: [order.id], consignmentIds: { [order.id]: unique('DEMO-C') } });
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(1);

    // An order that already carries a parcel is a reconciliation case (§4):
    // it is reported in `unknown` with the already-booked reason, never
    // re-booked, and no second consignment is created.
    const duplicate = await bulkBookCourier(clerk, { orderIds: [order.id], consignmentIds: { [order.id]: unique('DEMO-C') } });
    expect(duplicate.updated).toEqual([]);
    expect(duplicate.failed).toEqual([]);
    expect(duplicate.unknown).toHaveLength(1);
    expect(duplicate.unknown?.[0]).toMatchObject({ orderId: order.id });
    expect(duplicate.unknown?.[0]?.reason).toMatch(/already has a courier booking/);
    expect(await prisma.courierConsignment.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('refuses Send All for an order that is not inside the eligible Confirmed scope', async () => {
    const pending = await createOrder(clerk, baseOrder());

    await expect(bulkBookAllConfirmed(clerk, { mode: 'SELECTED', orderIds: [pending.id] })).rejects.toMatchObject({
      code: 'BULK_COURIER_SCOPE',
    });
    expect(await prisma.courierConsignment.count({ where: { orderId: pending.id } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: pending.id } })).status).toBe('PENDING');
  });

  it('books every confirmed candidate when the sweep is given no client list at all', async () => {
    const confirmed = await createOrder(clerk, baseOrder());
    await changeOrderStatus(clerk, { orderId: confirmed.id, status: 'CONFIRMED' });
    const pending = await createOrder(clerk, baseOrder());

    const result = await bulkBookAllConfirmed(clerk, {
      mode: 'ALL_CONFIRMED',
      consignmentIds: { [confirmed.id]: unique('DEMO-C') },
    });
    expect(result.updated.map((entry) => entry.orderId)).toContain(confirmed.id);
    expect(result.updated.map((entry) => entry.orderId)).not.toContain(pending.id);
    expect(await prisma.courierConsignment.count({ where: { orderId: pending.id } })).toBe(0);
  });
});
