import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { getAvailability } from '@/features/inventory/server';
import { bulkChangeStatus, previewBulkStatus } from '@/features/orders/server';
import { assertOrderEditable, changeOrderStatus, createOrder, deleteCancelledOrder, markOrderDispatched, recordCollectedAmount, recordLineStatusChanges, resolveDeliveryAttention, updateOrder } from '@/features/orders/server';
import { bookConsignment, cancelConsignment, processCourierWebhook, recordManualConsignment, simulateDemoCourierTick, syncCourierStatus } from '@/features/courier/server';
import { demoWebhookPayload, demoWebhookSignature } from '@/integrations/courier/demo';
import { cancelExchange, cancelExchangeOrder, createExchangeOrder, createReturn, getExchangeDraft, getExchangeOriginalStoreId, getReturnContext, listReturns, markReturned, receiveExchangeGoods, recordRefund, recordReturnAwareLineChanges, returnsAndExchanges } from '@/features/returns/server';
import type { CreateExchangeOrderInput } from '@/features/returns/shared';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
let replacementItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;

function setNodeEnv(value: string | undefined) {
  env.NODE_ENV = value;
}

/** Confirm → book with the demo courier → dispatch. */
async function dispatchOrder(orderId: string): Promise<void> {
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
  if (order.status === 'PENDING') {
    await changeOrderStatus(admin, { orderId, status: 'CONFIRMED' });
  }
  const booked = await prisma.courierConsignment.findUnique({ where: { orderId }, select: { id: true } });
  if (!booked) {
    await bookConsignment(admin, {
      orderId,
      recipientName: 'Return Buyer',
      recipientPhone: '01712345678',
      recipientAddress: '9 Return Road, Bogura',
      codAmount: '1000.00',
      note: null,
      consignmentId: unique('DEMO-C'),
    });
  }
  const current = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } });
  if (current.status === 'READY_TO_DISPATCH') {
    await markOrderDispatched(admin, { orderId, confirmRackOutWarning: true });
  }
}

async function makeOrder(
  quantity = 2,
  discountType: 'FIXED' | 'PERCENT' | null = null,
  discountValue: string | null = null,
  options: { dispatch?: boolean } = {},
): Promise<{ id: string; code: string; lineId: string }> {
  const created = await createOrder(admin, {
    storeId,
    channel: 'FACEBOOK',
    orderDate: '',
    customerId: null,
    customerName: unique('Return Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: false,
    internalNote: null,
    deliveryAddress: '9 Return Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    lines: [{ stockItemId, quantity, unitPrice: '1000.00', discountType, discountValue }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('return-order'),
  });
  if (options.dispatch !== false) await dispatchOrder(created.id);
  const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.id } });
  return { id: created.id, code: created.code, lineId: line.id };
}

/** Moves every dispatched unit to Delivered, which is what a courier POD does. */
async function deliver(orderId: string) {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    // Lines never become DISPATCHED: the order does, and its undelivered lines
    // stay in a reserving status until the courier reports an outcome.
    select: { status: true, lines: { where: { status: { in: ['DISPATCHED', 'READY_TO_DISPATCH', 'CONFIRMED', 'PENDING'] } }, select: { id: true, quantity: true } } },
  });
  if (order.lines.length === 0) return;
  await recordLineStatusChanges(admin, {
    orderId,
    reason: 'Courier delivered the parcel',
    changes: order.lines.map((line) => ({ lineId: line.id, quantity: line.quantity, targetStatus: 'DELIVERED' as const })),
  });
}

const balanceOf = async (itemId = stockItemId) => (await getAvailability(storeId, [itemId])).get(itemId)!;

const exchangeOrderInput = (
  originalOrderId: string,
  selections: Array<{ orderLineId: string; quantity: number }>,
  overrides: Partial<CreateExchangeOrderInput> = {},
): CreateExchangeOrderInput => ({
  originalOrderId,
  selections,
  storeId,
  channel: 'FACEBOOK',
  orderDate: '',
  customerId: null,
  customerName: 'Exchange Buyer',
  customerPhone: '01712345678',
  customerAltPhone: null,
  saveCustomer: false,
  deliveryAddress: '9 Return Road',
  deliveryDistrict: 'Bogura',
  deliveryUpazila: 'Sadar',
  deliveryNote: null,
  internalNote: null,
  courierNote: null,
  lines: [{ stockItemId: replacementItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
  deliveryCharge: '60.00',
  orderDiscountType: null,
  orderDiscountValue: null,
  amountPaid: null,
  idempotencyKey: unique('exchange-create'),
  ...overrides,
});

const refundInput = (orderId: string, amount: string, overrides: Record<string, unknown> = {}) => ({
  orderId,
  amount,
  method: 'CASH' as const,
  reasonKind: 'RETURNED_ITEM' as const,
  refundDate: null,
  note: null,
  orderLineId: null,
  overrideReason: null,
  idempotencyKey: undefined,
  ...overrides,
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
  // The demo courier only runs in development builds; dispatch needs it.
  setNodeEnv('development');
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  const makeItem = async (title: string) => {
    const category = await createCategory(prisma);
    const { id } = await createProduct(admin, {
      title: unique(title),
      baseSku: unique('RET').toUpperCase(),
      productType: 'VARIANT',
      categoryId: category.id,
      brandId: null,
      description: null,
      sellingPrice: '1000.00',
      discountPrice: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [],
      seoTitle: null,
      seoDescription: null,
      attributeIds: [],
      variants: [{ sku: unique('RV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
    });
    return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
  };
  stockItemId = await makeItem('Returned shoe');
  replacementItemId = await makeItem('Replacement shoe');
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 10, actorName: admin.name });
  await seedStockIn(prisma, { storeId, stockItemId: replacementItemId, quantity: 10, actorName: admin.name });
});

describe('createReturn', () => {
  it('refuses a return on an order that has not been dispatched', async () => {
    const created = await createOrder(admin, {
      storeId,
      channel: 'FACEBOOK',
      orderDate: '',
      customerId: null,
      customerName: unique('Pending Buyer'),
      customerPhone: '01712345678',
      customerAltPhone: null,
      saveCustomer: false,
      internalNote: null,
      deliveryAddress: '9 Return Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid: null,
      idempotencyKey: unique('pending-order'),
    });
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.id } });
    await expect(
      createReturn(admin, {
        orderId: created.id,
        lines: [{ orderLineId: line.id, quantity: 1 }],
        reasonKind: 'OTHER',
        note: null,
      }),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_DISPATCHABLE' });
  });

  describe('return eligibility by order status', () => {
    it('allows a return once the order is dispatched but not yet delivered', async () => {
      const order = await makeOrder(2);
      const context = await getReturnContext(order.id, admin);
      expect(context.canStartReturn).toBe(true);

      await expect(
        createReturn(admin, {
          orderId: order.id,
          lines: [{ orderLineId: order.lineId, quantity: 1 }],
          reasonKind: 'OTHER',
          note: 'Refused at the door',
        }),
      ).resolves.toBeTruthy();
    });

    it('offers no return on an order that has not been dispatched', async () => {
      const created = await createOrder(admin, {
        storeId,
        channel: 'FACEBOOK',
        orderDate: '',
        customerId: null,
        customerName: unique('Undispatched Buyer'),
        customerPhone: '01712345678',
        customerAltPhone: null,
        saveCustomer: false,
        internalNote: null,
        deliveryAddress: '9 Return Road',
        deliveryDistrict: 'Bogura',
        deliveryUpazila: 'Sadar',
        deliveryNote: null,
        lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
        deliveryCharge: '60.00',
        orderDiscountType: null,
        orderDiscountValue: null,
        amountPaid: null,
        idempotencyKey: unique('undispatched-order'),
      });
      const context = await getReturnContext(created.id, admin);
      expect(context.canStartReturn).toBe(false);
    });

    it('allows an exchange only on a delivered order', async () => {
      const inTransit = await makeOrder(2);
      expect((await getReturnContext(inTransit.id, admin)).canExchange).toBe(false);

      await deliver(inTransit.id);
      expect((await getReturnContext(inTransit.id, admin)).canExchange).toBe(true);
    });
  });

  it('records a direct courier return only after physical receipt and inspection', async () => {
    const order = await makeOrder(2);
    await expect(recordReturnAwareLineChanges(admin, {
      orderId: order.id,
      reason: 'Courier parcel came back',
      reasonKind: 'COURIER_RETURN',
      changes: [{ lineId: order.lineId, quantity: 1, targetStatus: 'RETURNED' }],
    })).rejects.toMatchObject({ code: 'RETURN_NOT_RECEIVED_OR_INSPECTED' });

    expect(await balanceOf()).toMatchObject({ onHand: 8, outgoingTransit: 2 });
    expect(await prisma.returnEntry.count({ where: { orderId: order.id } })).toBe(0);

    await recordReturnAwareLineChanges(admin, {
      orderId: order.id,
      reason: 'Courier return physically received and inspected',
      reasonKind: 'COURIER_RETURN',
      note: 'Packaging checked; item is sellable.',
      changes: [{
        lineId: order.lineId,
        quantity: 1,
        targetStatus: 'RETURNED',
        physicallyReceivedAndInspected: true,
      }],
    });

    const returnedLine = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id, status: 'RETURNED' } });
    const returnedLineOpen = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id, status: 'DISPATCHED' } });
    const entry = await prisma.returnEntry.findFirstOrThrow({ where: { orderId: order.id } });
    expect(returnedLine).toMatchObject({ quantity: 1, status: 'RETURNED' });
    expect(returnedLineOpen).toMatchObject({ quantity: 1, status: 'DISPATCHED' });
    expect(entry).toMatchObject({
      orderLineId: returnedLine.id,
      quantity: 1,
      reasonKind: 'COURIER_RETURN',
      status: 'RETURNED',
      note: 'Packaging checked; item is sellable.',
      transitStoreId: storeId,
    });
    expect(entry.metadata).toMatchObject({ directFromDispatch: true, physicallyReceivedAndInspected: true });
    expect(await balanceOf()).toMatchObject({ onHand: 9, outgoingTransit: 1 });

    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { orderLineId: returnedLine.id, destinationBucket: 'AVAILABLE' } });
    expect(movement).toMatchObject({ sourceBucket: 'OUTGOING_TRANSIT', destinationBucket: 'AVAILABLE', quantity: 1 });
  });

  it('moves the expected quantity into Return processing without receiving it yet', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    // 10 on hand, 2 dispatched and delivered: the shelf holds 8, 2 sit in Complete.
    expect(await balanceOf()).toMatchObject({ onHand: 8, complete: 2, incomingTransit: 0 });

    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: created.entryIds[0] } });
    expect(entry.code).toMatch(/^RET-/);
    expect(created.code).toBe(order.code); // Legacy compatibility: `code` identifies the source order.
    expect(created.returnCode).toBe(entry.code);
    expect(created.returnCodes).toEqual([entry.code]);
    expect(entry.quantity).toBe(1);
    expect(entry.status).toBe('RETURN_PROCESSING');

    // Completing a return promise moves the unit out of Complete into Incoming
    // transit; nothing is back Available until the parcel is physically received.
    expect(await balanceOf()).toMatchObject({ onHand: 8, complete: 1, incomingTransit: 1 });

    const returnLine = await prisma.orderLine.findUniqueOrThrow({ where: { id: entry.orderLineId } });
    expect(returnLine.quantity).toBe(1);
    expect(returnLine.returnedQuantity).toBe(1);
    expect(returnLine.status).toBe('RETURN_PROCESSING');
    // Delivered + Return processing has its own derived order status.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PD_PROCESSING');
  });

  it('serializes competing return starts against the same available quantity', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const requests = await Promise.allSettled([
      createReturn(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], reasonKind: 'DEFECTIVE', note: null }),
      createReturn(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], reasonKind: 'WRONG_SIZE', note: null }),
    ]);
    expect(requests.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const entries = await prisma.returnEntry.findMany({ where: { orderId: order.id, status: { not: 'CANCELLED' } }, select: { quantity: true } });
    expect(entries.reduce((total, entry) => total + entry.quantity, 0)).toBe(1);
  });

  it('reverses an unreceived return commitment back to Delivered', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 2 }],
      reasonKind: 'OTHER',
      note: 'Customer changed their mind',
    });
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: created.entryIds[0] } });

    await recordReturnAwareLineChanges(admin, {
      orderId: order.id,
      reason: 'Cancel unreceived return',
      changes: [{ lineId: entry.orderLineId, quantity: 2, targetStatus: 'DELIVERED' }],
    });

    expect(await prisma.returnEntry.findUniqueOrThrow({ where: { id: entry.id }, select: { status: true } })).toEqual({ status: 'CANCELLED' });
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: entry.orderLineId }, select: { status: true, returnedQuantity: true } });
    expect(line.status).toBe('DELIVERED');
    expect(line.returnedQuantity).toBe(0);
    // The units are back in Complete, not Available: nothing was physically received.
    expect(await balanceOf()).toMatchObject({ onHand: 8, complete: 2, incomingTransit: 0 });

    const history = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: order.id, orderLineId: entry.orderLineId, fromStatus: 'RETURN_PROCESSING', toStatus: 'DELIVERED' },
      select: { quantity: true, reason: true, actorName: true, createdAt: true },
    });
    expect(history).toMatchObject({ quantity: 2, reason: 'Cancel unreceived return', actorName: admin.name });
    expect(history.createdAt).toBeInstanceOf(Date);
  });

  it('refuses more units than were delivered', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    await expect(
      createReturn(admin, {
        orderId: order.id,
        lines: [{ orderLineId: order.lineId, quantity: 2 }],
        reasonKind: 'DEFECTIVE',
        note: null,
      }),
    ).rejects.toMatchObject({ code: 'RETURN_EXCEEDS_QUANTITY' });

    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'DEFECTIVE',
      note: null,
    });
    await expect(
      createReturn(admin, {
        orderId: order.id,
        lines: [{ orderLineId: order.lineId, quantity: 1 }],
        reasonKind: 'DEFECTIVE',
        note: null,
      }),
    ).rejects.toMatchObject({ code: 'RETURN_EXCEEDS_QUANTITY' });
  });
});

describe('return and exchange store permissions', () => {
  it('rejects return, refund, and exchange mutations for an order outside the user stores', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const otherStoreId = (await createStore(prisma)).id;
    const limitedUser = await createUserContext(prisma, {
      permissions: ['returns.view', 'returns.inspect', 'orders.lines.mark_delivered', 'returns.lines.start_processing', 'returns.lines.mark_returned', 'returns.lines.mark_damaged', 'returns.lines.mark_lost', 'refunds.record', 'exchanges.view', 'exchanges.create', 'exchanges.cancel', 'exchanges.receive', 'orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.cancel'],
      storeIds: [otherStoreId],
    });

    await expect(createReturn(limitedUser, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'DEFECTIVE',
      note: null,
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(recordRefund(limitedUser, refundInput(order.id, '100.00'), { canOverride: false })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const exchangeInput = exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]);
    await expect(createExchangeOrder(limitedUser, exchangeInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const replacement = await createExchangeOrder(admin, exchangeInput);
    await expect(cancelExchangeOrder(limitedUser, replacement.orderId, 'Not my store'))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('resolves exchange initiation against the ORIGINAL order\'s store, not the active store', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const otherStore = await createStore(prisma);
    // The user holds every exchange capability and order creation in the
    // ORIGINAL order's store; their globally selected store is a different
    // branch entirely. The draft read and the creation must both succeed —
    // nothing in the flow consults the active store.
    const exchangeAgent = await createUserContext(prisma, {
      permissions: ['exchanges.view', 'exchanges.create', 'orders.view', 'orders.create', 'orders.create.facebook'],
      storeIds: [otherStore.id, storeId],
    });
    const selection = [{ orderLineId: order.lineId, quantity: 1 }];
    await expect(getExchangeOriginalStoreId(order.id)).resolves.toBe(storeId);
    await expect(getExchangeOriginalStoreId('missing-order')).resolves.toBeNull();
    const draft = await getExchangeDraft(exchangeAgent, order.id, selection);
    expect(draft).toMatchObject({ originalOrder: { id: order.id }, storeId });
    expect(draft!.selections).toHaveLength(1);
    const created = await createExchangeOrder(exchangeAgent, exchangeOrderInput(order.id, selection));
    expect(created).toMatchObject({ originalOrderId: order.id });
    // Without the exchange permissions in the original order's store the same
    // flow is refused (direct navigation or API alike).
    const viewerOnly = await createUserContext(prisma, { permissions: ['exchanges.view'], storeIds: [storeId] });
    await expect(getExchangeDraft(viewerOnly, order.id, selection)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(createExchangeOrder(viewerOnly, exchangeOrderInput(order.id, selection))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('markReturned: outcomes and dispositions', () => {
  it('restocks a returned unit and damages another', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 2 }],
      reasonKind: 'DEFECTIVE',
      note: null,
    });
    // Two units promised on one return entry; the dispositions arrive separately.
    const returned = await prisma.returnEntry.findFirstOrThrow({ where: { id: created.entryIds[0] } });

    const first = await markReturned(admin, {
      orderId: order.id,
      changes: [{ lineId: returned!.orderLineId, quantity: 1, targetStatus: 'RETURNED', storeId }],
      reason: 'First unit was sellable',
      idempotencyKey: unique('return-receipt'),
    });
    expect(first.entries).toBe(1);
    expect(await balanceOf()).toMatchObject({ onHand: 9, damaged: 0, incomingTransit: 1, complete: 0 });

    const second = await markReturned(admin, {
      orderId: order.id,
      changes: [{ lineId: returned!.orderLineId, quantity: 1, targetStatus: 'DAMAGED', storeId }],
      reason: 'Second unit was torn',
      idempotencyKey: unique('return-receipt'),
    });
    expect(second.entries).toBe(1);
    expect(await balanceOf()).toMatchObject({ onHand: 9, damaged: 1, incomingTransit: 0 });

    // One line came back sellable, the other is damaged: the header says so.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('MIXED');
    const entries = await prisma.returnEntry.findMany({ where: { orderId: order.id }, select: { status: true } });
    expect(entries.map((entry) => entry.status).sort()).toEqual(['DAMAGED', 'RETURNED']);
  });

  it('records the outcome history for each received quantity', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'COURIER_RETURN',
      note: null,
    });
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: created.entryIds[0] } });
    await markReturned(admin, {
      orderId: order.id,
      changes: [{ lineId: entry.orderLineId, quantity: 1, targetStatus: 'RETURNED', storeId }],
      reason: 'Parcel came back intact',
      idempotencyKey: unique('return-receipt'),
    });

    const history = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: order.id, orderLineId: entry.orderLineId, fromStatus: 'RETURN_PROCESSING', toStatus: 'RETURNED' },
      select: { scope: true, quantity: true, actorName: true, reason: true },
    });
    expect(history).toMatchObject({ scope: 'LINE', quantity: 1, actorName: admin.name, reason: 'Parcel came back intact' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('RETURNED');
    expect(await balanceOf()).toMatchObject({ onHand: 10, incomingTransit: 0 });
  });

  it('refuses to receive more than is in transit, and rejects a missing store', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'COURIER_RETURN',
      note: null,
    });
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: created.entryIds[0] } });
    await markReturned(admin, {
      orderId: order.id,
      changes: [{ lineId: entry.orderLineId, quantity: 1, targetStatus: 'RETURNED', storeId }],
      reason: 'Returned intact',
      idempotencyKey: unique('return-receipt'),
    });
    await expect(markReturned(admin, {
      orderId: order.id,
      changes: [{ lineId: entry.orderLineId, quantity: 1, targetStatus: 'RETURNED', storeId }],
      reason: 'Again',
      idempotencyKey: unique('return-receipt'),
    })).rejects.toMatchObject({ code: 'INVALID_LINE_TRANSITION' });

    const other = await makeOrder(1);
    await deliver(other.id);
    const second = await createReturn(admin, {
      orderId: other.id,
      lines: [{ orderLineId: other.lineId, quantity: 1 }],
      reasonKind: 'COURIER_RETURN',
      note: null,
    });
    const secondEntry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: second.entryIds[0] } });
    // A transit store that does not exist cannot receive the unit.
    await expect(markReturned(admin, {
      orderId: other.id,
      changes: [{ lineId: secondEntry.orderLineId, quantity: 1, targetStatus: 'RETURNED', storeId: 'missing-store' }],
      reason: 'Bad store',
      idempotencyKey: unique('return-receipt'),
    })).rejects.toBeTruthy();
  });
});

describe('delivery-attention receipt gate', () => {
  it('blocks resolution while dispatched quantities still have no outcome', async () => {
    const order = await makeOrder(1);
    await prisma.order.update({
      where: { id: order.id },
      data: { courierStatus: 'DELIVERED', attentionNeeded: true, attentionNeededAt: new Date() },
    });

    await expect(resolveDeliveryAttention(admin, order.id, 'Courier report reviewed'))
      .rejects.toMatchObject({ code: 'DELIVERY_OUTCOMES_OUTSTANDING' });
  });

  it('rejects the retired orders.dispatch grant when resolving a reconciled attention flag', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    await prisma.order.update({
      where: { id: order.id },
      data: { attentionNeeded: true, attentionNeededAt: new Date() },
    });
    // A stale database grant is not treated as one of the current granular keys.
    const legacyDispatcher = await createUserContext(prisma, {
      permissions: ['orders.view', 'orders.dispatch'],
      storeIds: [storeId],
    });

    await expect(resolveDeliveryAttention(legacyDispatcher, order.id, 'Courier result reconciled'))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).attentionNeeded).toBe(true);
  });

  it('keeps a courier attention flag open until the linked exchange goods are received', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const replacement = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: replacement.orderId } });
    await prisma.order.update({ where: { id: order.id }, data: { attentionNeeded: true, attentionNeededAt: new Date() } });

    await expect(resolveDeliveryAttention(admin, order.id, 'Courier report reviewed'))
      .rejects.toMatchObject({ code: 'LINKED_RECEIPTS_OUTSTANDING' });
    await receiveExchangeGoods(admin, { exchangeLinkId: link.id, storeId, note: 'Original received', idempotencyKey: unique('exchange-receipt') });
    await resolveDeliveryAttention(admin, order.id, 'Exchange goods received and reconciled');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).attentionNeeded).toBe(false);
  });
});

describe('recordRefund', () => {
  it('caps refunds at the collected amount and allows an administrator override with a reason', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    await recordCollectedAmount(admin, order.id, '1060.00', 'COD received');

    const refund = await recordRefund(admin, refundInput(order.id, '500.00', { method: 'BKASH' }), { canOverride: false });
    expect(refund.code).toMatch(/^RFD-/);
    expect(refund.refundedTotal).toBe('500.00');

    await expect(
      recordRefund(admin, refundInput(order.id, '600.00', { reasonKind: 'PRICE_ADJUSTMENT' }), { canOverride: false }),
    ).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_COLLECTED' });

    // The same over-refund goes through for an actor with the override permission,
    // but only with a justification attached to the document.
    const overridden = await recordRefund(
      admin,
      refundInput(order.id, '600.00', { reasonKind: 'PRICE_ADJUSTMENT', overrideReason: 'Courier damaged the packaging' }),
      { canOverride: true },
    );
    expect(overridden.refundedTotal).toBe('1100.00');
    const saved = await prisma.refund.findUniqueOrThrow({ where: { id: overridden.id } });
    expect(saved.isOverride).toBe(true);
    expect(saved.overrideReason).toBe('Courier damaged the packaging');
    const refunds = await prisma.refund.findMany({ where: { orderId: order.id }, select: { amount: true } });
    expect(refunds.reduce((total, row) => total.plus(row.amount), new Prisma.Decimal(0)).toFixed(2)).toBe('1100.00');
  });

  it('refuses refunds on an order that was never dispatched', async () => {
    const order = await makeOrder(1, null, null, { dispatch: false });
    await expect(
      recordRefund(admin, refundInput(order.id, '100.00', { reasonKind: 'OTHER' }), { canOverride: true }),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_REFUNDABLE' });
  });

  it('blocks refunds while the order sits in a closed accounting batch', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    await recordCollectedAmount(admin, order.id, '1060.00', 'COD received');
    // Accounting lock lives on the payment batch snapshot's parent accounting
    // batch: refunds must not land after that period was closed.
    const accountingBatch = await prisma.accountingBatch.create({
      data: {
        reference: unique('ACCT'),
        accountingPeriod: '2026-12',
        accountingStatus: 'ACCOUNTED',
        storeId,
      },
      select: { id: true },
    });
    const paymentBatch = await prisma.paymentBatch.create({
      data: {
        reference: unique('PB'),
        storeId,
        accountingBatchId: accountingBatch.id,
        isResolved: true,
      },
      select: { id: true },
    });
    await prisma.paymentBatchOrder.create({
      data: {
        paymentBatchId: paymentBatch.id,
        orderId: order.id,
        orderCode: order.code,
        totalCollected: '1060.00',
        totalCharges: '0.00',
        netReceived: '1060.00',
        totalRefunds: '0.00',
        productCost: '600.00',
        originalExchangedCost: '0.00',
        profitLoss: '460.00',
        resolved: true,
        breakdown: { version: 1 },
        snapshotAt: new Date(),
      },
    });

    await expect(
      recordRefund(admin, refundInput(order.id, '100.00'), { canOverride: false }),
    ).rejects.toMatchObject({ code: 'ACCOUNTED_PAYMENT_REFUND_BLOCKED' });
    expect(await prisma.refund.count({ where: { orderId: order.id } })).toBe(0);
    // Refunded money is now derived from refund records, never a cached column.
    expect(await prisma.refund.count({ where: { orderId: order.id, amount: { gt: 0 } } })).toBe(0);
  });

  it('refunds an order that is not part of a payment batch', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    await recordCollectedAmount(admin, order.id, '1060.00', 'COD received');
    const refund = await recordRefund(admin, refundInput(order.id, '100.00'), { canOverride: false });
    expect(refund.amount).toBe('100.00');
    const refunds = await prisma.refund.findMany({ where: { orderId: order.id }, select: { amount: true } });
    expect(refunds.reduce((total, row) => total.plus(row.amount), new Prisma.Decimal(0)).toFixed(2)).toBe('100.00');
  });

  it('blocks refunds on an order inside an open accounting batch until it is reopened', async () => {
    // An open batch does not lock the period, so the same refund is allowed.
    const order = await makeOrder(1);
    await deliver(order.id);
    await recordCollectedAmount(admin, order.id, '1060.00', 'COD received');
    const accountingBatch = await prisma.accountingBatch.create({
      data: { reference: unique('ACCT'), accountingPeriod: '2026-12', accountingStatus: 'NOT_ACCOUNTED', storeId },
      select: { id: true },
    });
    const paymentBatch = await prisma.paymentBatch.create({
      data: { reference: unique('PB'), storeId, accountingBatchId: accountingBatch.id, isResolved: true },
      select: { id: true },
    });
    await prisma.paymentBatchOrder.create({
      data: {
        paymentBatchId: paymentBatch.id,
        orderId: order.id,
        orderCode: order.code,
        totalCollected: '1060.00',
        totalCharges: '0.00',
        netReceived: '1060.00',
        totalRefunds: '0.00',
        productCost: '600.00',
        originalExchangedCost: '0.00',
        profitLoss: '460.00',
        resolved: true,
        breakdown: { version: 1 },
        snapshotAt: new Date(),
      },
    });
    await expect(recordRefund(admin, refundInput(order.id, '100.00'), { canOverride: false })).resolves.toMatchObject({ amount: '100.00' });
  });
});

describe('atomic exchange replacement workflow', () => {
  it('creates the replacement and the original links atomically', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    expect(await prisma.exchangeLink.count({ where: { originalOrderId: order.id } })).toBe(0);
    expect(await prisma.order.count({ where: { originalOrderId: order.id } })).toBe(0);

    const lineBefore = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(lineBefore).toMatchObject({ status: 'DELIVERED', exchangedQuantity: 0 });

    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    expect(created.code).toMatch(/^ORD-/);
    const replacement = await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } });
    expect(replacement).toMatchObject({ isExchange: true, originalOrderId: order.id });
    expect(replacement.orderDiscountAmount.toString()).toBe('0');
    expect(created.collectable).toBe('1060.00');

    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });
    expect(link).toMatchObject({ quantity: 1, status: 'PROCESSING' });
    const originalLine = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(originalLine).toMatchObject({ status: 'EXCHANGE_PROCESSING', exchangedQuantity: 1 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('EXCHANGE_PROCESSING');
    // The replacement unit is booked for this new order.
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, booked: 1 });
  });

  it('keeps the exchange flow available for delivered units while another quantity is returning', async () => {
    const order = await makeOrder(3);
    await deliver(order.id);
    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'DEFECTIVE',
      note: 'One unit is returning while the rest remain delivered.',
    });

    const context = await getReturnContext(order.id, admin);
    expect(context.order.status).toBe('PD_PROCESSING');
    expect(context.canExchange).toBe(true);
    const eligibleLine = context.lines.find((line) => line.status === 'DELIVERED' && line.returnable > 0);
    expect(eligibleLine).toBeDefined();
    const selection = [{ orderLineId: eligibleLine!.id, quantity: 1 }];

    expect(await getExchangeDraft(admin, order.id, selection)).not.toBeNull();
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, selection));
    const link = await prisma.exchangeLink.findFirstOrThrow({
      where: { originalOrderId: order.id, exchangeOrderId: created.orderId },
    });
    expect(link).toMatchObject({ originalLineId: expect.any(String), quantity: 1, status: 'PROCESSING' });
  });

  it('rolls back all exchange changes when replacement-order creation fails', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const input = exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }], {
      lines: [{ stockItemId: 'does-not-exist', quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
    });
    await expect(createExchangeOrder(admin, input)).rejects.toBeTruthy();

    expect(await prisma.exchangeLink.count({ where: { originalOrderId: order.id } })).toBe(0);
    expect(await prisma.order.count({ where: { originalOrderId: order.id } })).toBe(0);
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(1);
    expect(await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } })).toMatchObject({
      quantity: 1,
      status: 'DELIVERED',
      exchangedQuantity: 0,
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('DELIVERED');
  });

  it('rejects duplicate or excess selections without splitting the original line', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    await expect(createExchangeOrder(admin, exchangeOrderInput(order.id, [
      { orderLineId: order.lineId, quantity: 1 },
      { orderLineId: order.lineId, quantity: 1 },
    ]))).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(createExchangeOrder(admin, exchangeOrderInput(order.id, [
      { orderLineId: order.lineId, quantity: 3 },
    ]))).rejects.toMatchObject({ code: 'EXCHANGE_EXCEEDS_QUANTITY' });
    expect(await prisma.exchangeLink.count({ where: { originalOrderId: order.id } })).toBe(0);
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(1);
    expect(await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } })).toMatchObject({ quantity: 2, status: 'DELIVERED', exchangedQuantity: 0 });
  });

  it('splits a partial selection only inside successful replacement-order creation', async () => {
    const order = await makeOrder(3);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });
    const selected = await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } });
    const remaining = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(selected).toMatchObject({ quantity: 1, status: 'EXCHANGE_PROCESSING', exchangedQuantity: 1 });
    expect(remaining).toMatchObject({ quantity: 2, status: 'DELIVERED', exchangedQuantity: 0 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('PX_PROCESSING');
  });

  it('requires eligible delivered quantities and respects open return commitments', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    // One unit is promised to a return, so only one can still be exchanged.
    await expect(createExchangeOrder(admin, exchangeOrderInput(order.id, [
      { orderLineId: order.lineId, quantity: 2 },
    ]))).rejects.toMatchObject({ code: 'EXCHANGE_EXCEEDS_QUANTITY' });
  });

  it('does not complete the original exchange when the replacement is delivered; receipt does', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });

    await dispatchOrder(created.orderId);
    await deliver(created.orderId);
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } })).status).toBe('EXCHANGE_PROCESSING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('EXCHANGE_PROCESSING');
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('PROCESSING');

    await receiveExchangeGoods(admin, {
      exchangeLinkId: link.id,
      storeId,
      note: 'Original item physically received',
      idempotencyKey: unique('exchange-receipt'),
    });
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } })).status).toBe('EXCHANGED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('EXCHANGED');
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('EXCHANGED');
    expect((await balanceOf()).onHand).toBe(10);
    await expect(cancelExchangeOrder(admin, created.orderId, 'Customer changed their mind'))
      .rejects.toMatchObject({ code: 'EXCHANGE_RECEIVED' });
  });

  it('requires separate creation, cancellation, and receipt permissions', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const input = exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]);
    const created = await createExchangeOrder(admin, input);
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });
    /*
     * `exchanges.manage` no longer exists. The four exchange capabilities are
     * independent, and a user granted creation must not automatically receive
     * cancellation or receipt.
     */
    const exchangeCreator = await createUserContext(prisma, {
      permissions: ['exchanges.view', 'exchanges.create', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other'],
      storeIds: [storeId],
    });
    const exchangeViewer = await createUserContext(prisma, { permissions: ['exchanges.view'], storeIds: [storeId] });
    const orderCreator = await createUserContext(prisma, { permissions: ['orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other'], storeIds: [storeId] });
    const orderCanceller = await createUserContext(prisma, { permissions: ['orders.cancel'], storeIds: [storeId] });

    // Creation needs exchanges.create (and visibility), not merely orders.create.
    await expect(createExchangeOrder(orderCreator, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }])))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(createExchangeOrder(exchangeViewer, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }])))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    // An exchange creator may create, but may not cancel or receive.
    await expect(cancelExchangeOrder(exchangeCreator, created.orderId, 'No cancellation right'))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(cancelExchange(exchangeCreator, link.id, 'No cancellation right'))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(receiveExchangeGoods(exchangeCreator, {
      exchangeLinkId: link.id,
      storeId,
      note: null,
      idempotencyKey: unique('creator-cannot-receive'),
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // Viewing exchanges grants none of the mutations either.
    await expect(cancelExchangeOrder(exchangeViewer, created.orderId, 'No cancellation right'))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(receiveExchangeGoods(exchangeViewer, {
      exchangeLinkId: link.id,
      storeId,
      note: null,
      idempotencyKey: unique('viewer-cannot-receive'),
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // Order cancellation on its own is not exchange cancellation or receipt.
    await expect(cancelExchange(orderCanceller, link.id, 'No exchange right'))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(receiveExchangeGoods(orderCanceller, {
      exchangeLinkId: link.id,
      storeId,
      note: null,
      idempotencyKey: unique('unauthorized-exchange-receipt'),
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('PROCESSING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).status).toBe('PENDING');
  });

  it('blocks generic line changes from bypassing exchange receipt and cancellation', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });

    await expect(recordLineStatusChanges(admin, {
      orderId: order.id,
      reason: 'Manual exchange completion attempt',
      idempotencyKey: unique('exchange-generic-delivered'),
      changes: [{ lineId: link.originalLineId, quantity: 1, targetStatus: 'DELIVERED' }],
    })).rejects.toMatchObject({ code: 'EXCHANGE_MANAGED' });
    await expect(recordLineStatusChanges(admin, {
      orderId: order.id,
      reason: 'Manual exchange completion attempt',
      idempotencyKey: unique('exchange-generic-exchanged'),
      changes: [{ lineId: link.originalLineId, quantity: 1, targetStatus: 'EXCHANGED' }],
    })).rejects.toMatchObject({ code: 'EXCHANGE_MANAGED' });

    expect(await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } })).toMatchObject({ status: 'EXCHANGE_PROCESSING', exchangedQuantity: 1 });
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('PROCESSING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).status).toBe('PENDING');
  });

  it('refuses cancellation after the replacement has been dispatched', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });
    await dispatchOrder(created.orderId);

    await expect(cancelExchangeOrder(admin, created.orderId, 'Customer changed their mind'))
      .rejects.toMatchObject({ code: 'ALREADY_DISPATCHED' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).status).toBe('DISPATCHED');
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } })).status).toBe('EXCHANGE_PROCESSING');
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('PROCESSING');
  });

  it('cancels a booked replacement without cancelling its live courier booking', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    await changeOrderStatus(admin, { orderId: created.orderId, status: 'CONFIRMED' });
    const booking = await bookConsignment(admin, {
      orderId: created.orderId,
      recipientName: 'Return Buyer',
      recipientPhone: '01712345678',
      recipientAddress: '9 Return Road, Bogura',
      codAmount: '1000.00',
      note: null,
      consignmentId: unique('DEMO-C'),
    });

    await cancelExchangeOrder(admin, created.orderId, 'Customer changed their mind');

    await expect(simulateDemoCourierTick(admin, created.orderId))
      .rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });
    const replacement = await prisma.order.findUniqueOrThrow({ where: { id: created.orderId }, select: { status: true, consignment: { select: { cancelledAt: true } } } });
    expect(replacement.status).toBe('CANCELLED');
    expect(replacement.consignment?.cancelledAt).toBeNull();
    expect(await prisma.orderDeliveryLog.findFirstOrThrow({
      where: { orderId: created.orderId, event: 'EXCHANGE_CANCELLED_WITH_ACTIVE_COURIER_BOOKING' },
    })).toMatchObject({ detail: expect.stringContaining('remains active') });
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, booked: 0 });

    // A live carrier may still report on its parcel after exchange cancellation.
    // Keep that external fact current, but never revive the cancelled order/lines.
    const event = demoWebhookPayload(booking.trackingCode!, 'delivered', 'Carrier delivered after cancellation', new Date().toISOString(), booking.consignmentId);
    const rawBody = JSON.stringify(event);
    const report = await processCourierWebhook({
      provider: 'demo',
      rawBody,
      headers: new Headers({ 'x-demo-signature': demoWebhookSignature(rawBody) }),
      payload: event,
    });
    expect(report).toMatchObject({ accepted: true, duplicate: false, orderId: created.orderId });
    const afterReport = await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } });
    expect(afterReport).toMatchObject({ status: 'CANCELLED', courierStatus: 'DELIVERED', attentionNeeded: true });
    expect((await prisma.orderLine.findMany({ where: { orderId: created.orderId }, select: { status: true } }))
      .every((line) => line.status === 'CANCELLED')).toBe(true);
  });

  it('cancels a replacement atomically, releases its reservation and reverses the original exchange movement', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });
    const exchangeMovement = await prisma.inventoryMovement.findFirstOrThrow({
      where: {
        referenceType: 'ORDER',
        referenceId: order.id,
        orderLineId: link.originalLineId,
        movementType: 'EXCHANGE',
        sourceBucket: 'COMPLETE',
        destinationBucket: 'INCOMING_TRANSIT',
        reversesMovementId: null,
      },
    });

    await expect(changeOrderStatus(admin, {
      orderId: created.orderId,
      status: 'CANCELLED',
      reason: 'Customer changed their mind',
    })).rejects.toMatchObject({ code: 'EXCHANGE_MANAGED' });
    await cancelExchangeOrder(admin, created.orderId, 'Customer changed their mind');

    expect(await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } })).toMatchObject({
      status: 'DELIVERED',
      exchangedQuantity: 0,
    });
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('CANCELLED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).status).toBe('CANCELLED');
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, booked: 0 });

    const reversal = await prisma.inventoryMovement.findFirstOrThrow({ where: { reversesMovementId: exchangeMovement.id } });
    expect(reversal).toMatchObject({
      movementType: 'REVERSAL',
      sourceBucket: 'INCOMING_TRANSIT',
      destinationBucket: 'COMPLETE',
      quantity: link.quantity,
      orderLineId: link.originalLineId,
    });
    const replacementRelease = await prisma.inventoryMovement.findMany({
      where: { referenceType: 'ORDER', referenceId: created.orderId, sourceBucket: 'BOOKED', destinationBucket: 'AVAILABLE' },
    });
    expect(replacementRelease).toHaveLength(1);
    expect(replacementRelease[0]).toMatchObject({ movementType: 'ORDER_STATUS', quantity: 1 });
  });

  it('rejects exchange creation before the original order has a Delivered outcome', async () => {
    const order = await makeOrder(1);
    await expect(createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }])))
      .rejects.toMatchObject({ code: 'ORDER_NOT_DELIVERED' });
  });

  it('prefills the create form from unpersisted quantities and rejects stale selections', async () => {
    const order = await makeOrder(3);
    await deliver(order.id);
    const selection = [{ orderLineId: order.lineId, quantity: 2 }];
    const draft = await getExchangeDraft(admin, order.id, selection);
    expect(draft?.originalOrder).toEqual({ id: order.id, code: order.code });
    expect(draft?.storeId).toBe(storeId);
    expect(draft?.channel).toBe('FACEBOOK');
    expect(draft?.customer.name).toContain('Return Buyer');
    expect(draft?.customer.address).toBe('9 Return Road');
    expect(draft?.customer.district).toBe('Bogura');
    expect(draft?.selections).toMatchObject([{ orderLineId: order.lineId, quantity: 2 }]);
    expect(await prisma.exchangeLink.count({ where: { originalOrderId: order.id } })).toBe(0);

    expect(await getExchangeDraft(admin, order.id, [{ orderLineId: order.lineId, quantity: 4 }])).toBeNull();
    const other = await makeOrder(1);
    await deliver(other.id);
    expect(await getExchangeDraft(admin, order.id, [{ orderLineId: other.lineId, quantity: 1 }])).toBeNull();
  });

  it('blocks exchange mutations outside a user’s store scope', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const otherStoreId = (await createStore(prisma)).id;
    const limitedUser = await createUserContext(prisma, { permissions: ['exchanges.view', 'exchanges.create', 'exchanges.cancel', 'exchanges.receive', 'orders.view', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other', 'orders.cancel'], storeIds: [otherStoreId] });
    const input = exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]);
    await expect(createExchangeOrder(limitedUser, input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await prisma.exchangeLink.count({ where: { originalOrderId: order.id } })).toBe(0);
  });
});

describe('cancelled exchange read-only policy', () => {
  it('blocks changes, preserves regular permission boundaries, and allows admin deletion', async () => {
    const original = await makeOrder(1);
    await deliver(original.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(original.id, [{ orderLineId: original.lineId, quantity: 1 }]));
    await cancelExchangeOrder(admin, created.orderId, 'Customer changed their mind');

    const replacementLine = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.orderId } });
    const cancelledReplacement = await prisma.order.findUniqueOrThrow({ where: { id: created.orderId }, select: { version: true } });
    // Edit paths answer with the general cancelled-order guard (a cancelled
    // order of any kind is never editable); the workflow paths below keep
    // the exchange-specific read-only error.
    await expect(assertOrderEditable(admin, created.orderId)).rejects.toMatchObject({ code: 'ORDER_CANCELLED_READ_ONLY' });
    await expect(updateOrder(admin, {
      orderId: created.orderId,
      expectedVersion: cancelledReplacement.version,
      customerName: 'Edited Exchange Buyer',
      customerPhone: '01712345678',
      customerAltPhone: null,
      deliveryAddress: '9 Return Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      internalNote: null,
      courierNote: null,
      lines: [{ stockItemId: replacementLine.stockItemId, quantity: replacementLine.quantity, unitPrice: replacementLine.unitPrice.toString(), discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      reason: 'Attempt to edit cancelled exchange',
      idempotencyKey: unique('cancelled-exchange-edit'),
    })).rejects.toMatchObject({ code: 'ORDER_CANCELLED_READ_ONLY' });
    await expect(changeOrderStatus(admin, { orderId: created.orderId, status: 'PENDING', reason: 'Attempt to reinstate' }))
      .rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });
    await expect(recordLineStatusChanges(admin, {
      orderId: created.orderId,
      reason: 'Attempt to change cancelled exchange line',
      changes: [{ lineId: replacementLine.id, quantity: 1, targetStatus: 'DELIVERED' }],
    })).rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });
    await expect(markOrderDispatched(admin, { orderId: created.orderId }))
      .rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });
    await expect(recordCollectedAmount(admin, created.orderId, '100.00'))
      .rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });
    await expect(resolveDeliveryAttention(admin, created.orderId, 'Attempt to resolve'))
      .rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });
    await expect(recordRefund(admin, refundInput(created.orderId, '100.00'), { canOverride: false }))
      .rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });
    expect(await prisma.refund.count({ where: { orderId: created.orderId } })).toBe(0);

    await expect(bookConsignment(admin, {
      orderId: created.orderId,
      recipientName: 'Exchange Buyer',
      recipientPhone: '01712345678',
      recipientAddress: '9 Return Road, Bogura',
      codAmount: '1000.00',
      note: null,
      consignmentId: unique('DEMO-C'),
    })).rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });
    await expect(recordManualConsignment(admin, {
      orderId: created.orderId,
      trackingCode: 'cancelled-exchange-track',
      consignmentId: null,
      note: null,
      reason: 'Attempt to add tracking',
    })).rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });
    await expect(cancelConsignment(admin, { orderId: created.orderId, reason: 'Attempt to cancel booking' }))
      .rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });
    await expect(syncCourierStatus(admin, created.orderId))
      .rejects.toMatchObject({ code: 'EXCHANGE_CANCELLED_READ_ONLY' });

    const bulk = await previewBulkStatus(admin, { orderIds: [created.orderId], target: 'PENDING' });
    expect(bulk.eligible).toHaveLength(0);
    expect(bulk.blocked[0]?.reason).toContain('view-only');
    await expect(bulkChangeStatus(admin, { orderIds: [created.orderId], target: 'PENDING' })).rejects.toMatchObject({
      code: 'BULK_INELIGIBLE',
      message: expect.stringContaining('view-only'),
    });

    const staffWithDeleteGrant = await createUserContext(prisma, { permissions: ['orders.delete'], storeIds: [storeId] });
    await expect(deleteCancelledOrder(staffWithDeleteGrant, { orderId: created.orderId, reason: 'Remove cancelled exchange' }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(deleteCancelledOrder(admin, { orderId: created.orderId, reason: 'Remove cancelled exchange' }))
      .rejects.toMatchObject({ code: 'HAS_INVENTORY_HISTORY' });

    expect(await prisma.order.findUnique({ where: { id: created.orderId } })).not.toBeNull();
    const auditLink = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: original.id, status: 'CANCELLED' } });
    expect(auditLink.exchangeOrderId).toBe(created.orderId);
  });
});

describe('getReturnContext', () => {
  it('summarises what can still be returned and refunded', async () => {
    const order = await makeOrder(3);
    await deliver(order.id);
    await recordCollectedAmount(admin, order.id, '1000.00', null);
    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'DEFECTIVE',
      note: null,
    });
    await recordRefund(admin, refundInput(order.id, '200.00'), { canOverride: false });

    const context = await getReturnContext(order.id, admin);
    expect(context.lines[0]!.returnable).toBe(2);
    expect(context.openReturns).toBe(1);
    expect(context.inTransit).toBe(1);
    expect(context.refundable.toFixed(2)).toBe('800.00');
    expect(context.canStartReturn).toBe(true);
    expect(context.canRefund).toBe(true);
  });

  it('lists open return entries with their in-transit outcome', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    const context = await getReturnContext(order.id, admin);
    const row = returnsAndExchanges(context).returns[0]!;
    expect(row).toMatchObject({ expected: 1, received: 0, outstanding: 1, outcome: 'In transit' });
    const listed = (await listReturns(admin)).find((entry) => entry.id === created.entryIds[0]);
    expect(listed).toMatchObject({ quantity: 1, status: 'RETURN_PROCESSING' });
  });
});

describe('spec 9.2 — partial quantities split atomically with the return', () => {
  it('keeps the unreturned units Delivered and moves only the expected quantity', async () => {
    const order = await makeOrder(4);
    await deliver(order.id);
    const original = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(original.lineTotal.toString()).toBe('4000');

    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: created.entryIds[0] } });
    // The return entry points at the split row, not the kept one.
    const kept = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    const moved = await prisma.orderLine.findUniqueOrThrow({ where: { id: entry.orderLineId } });

    expect(kept.quantity).toBe(3);
    expect(kept.status).toBe('DELIVERED');
    expect(kept.lineTotal.toString()).toBe('3000');
    expect(moved.quantity).toBe(1);
    expect(moved.lineTotal.toString()).toBe('1000');
    expect(moved.status).toBe('RETURN_PROCESSING');
    expect(moved.sourceOrderLineId).toBe(kept.id);
    expect(moved.splitFromPosition).toBe(1);
    expect(kept.lineTotal.plus(moved.lineTotal).toString()).toBe(original.lineTotal.toString());
    expect(kept.productCostSnapshot?.toString()).toBe(original.productCostSnapshot?.toString());
    expect(moved.productCostSnapshot?.toString()).toBe(original.productCostSnapshot?.toString());
    expect(entry.quantity).toBe(1);
  });

  it('allocates a fixed line discount proportionally across a partial split', async () => {
    const order = await makeOrder(4, 'FIXED', '40.00');
    const original = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: created.entryIds[0] } });
    const kept = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    const moved = await prisma.orderLine.findUniqueOrThrow({ where: { id: entry.orderLineId } });

    expect(original.lineDiscount.toFixed(2)).toBe('40.00');
    expect(kept.discountType).toBe('FIXED');
    expect(moved.discountType).toBe('FIXED');
    expect(kept.discountValue?.toFixed(2)).toBe('30.00');
    expect(moved.discountValue?.toFixed(2)).toBe('10.00');
    expect(kept.lineDiscount.toFixed(2)).toBe('30.00');
    expect(moved.lineDiscount.toFixed(2)).toBe('10.00');
    expect(kept.lineTotal.toFixed(2)).toBe('2970.00');
    expect(moved.lineTotal.toFixed(2)).toBe('990.00');
    expect(kept.lineDiscount.plus(moved.lineDiscount).toFixed(2)).toBe(original.lineDiscount.toFixed(2));
  });

  it('keeps a percentage discount rate unchanged across a partial split', async () => {
    const order = await makeOrder(4, 'PERCENT', '10.00');
    const original = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: created.entryIds[0] } });
    const kept = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    const moved = await prisma.orderLine.findUniqueOrThrow({ where: { id: entry.orderLineId } });

    expect(original.lineDiscount.toFixed(2)).toBe('400.00');
    expect(kept.discountType).toBe('PERCENT');
    expect(moved.discountType).toBe('PERCENT');
    expect(kept.discountValue?.toFixed(2)).toBe('10.00');
    expect(moved.discountValue?.toFixed(2)).toBe('10.00');
    expect(kept.lineDiscount.toFixed(2)).toBe('300.00');
    expect(moved.lineDiscount.toFixed(2)).toBe('100.00');
    expect(kept.lineTotal.toFixed(2)).toBe('2700.00');
    expect(moved.lineTotal.toFixed(2)).toBe('900.00');
    expect(kept.lineDiscount.plus(moved.lineDiscount).toFixed(2)).toBe(original.lineDiscount.toFixed(2));
  });
});

describe('spec 10.3 — exchange goods receipt', () => {
  it('receives the linked original quantity once and completes the exchange', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 2 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });

    await receiveExchangeGoods(admin, {
      exchangeLinkId: link.id,
      storeId,
      note: 'Original goods received',
      idempotencyKey: unique('exchange-receipt'),
    });
    const savedLink = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } });
    expect(savedLink.status).toBe('EXCHANGED');
    expect(savedLink.acceptedByName).toBe(admin.name);
    expect(await balanceOf()).toMatchObject({ onHand: 10, incomingTransit: 0 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('EXCHANGED');

    await expect(receiveExchangeGoods(admin, {
      exchangeLinkId: link.id,
      storeId,
      note: null,
      idempotencyKey: unique('exchange-receipt'),
    })).rejects.toMatchObject({ code: 'EXCHANGE_SETTLED' });
  });

  it('cancels the entire replacement through the backward-compatible exchange-link endpoint', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });

    const result = await cancelExchange(admin, link.id, 'Customer kept the original after all');
    expect(result).toMatchObject({ orderId: order.id, exchangeOrderId: created.orderId });
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('CANCELLED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).status).toBe('CANCELLED');
    expect(await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } })).toMatchObject({ status: 'DELIVERED', exchangedQuantity: 0 });
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, booked: 0 });
  });
});

describe('partial return/exchange counter integrity', () => {
  async function orderLinesOf(orderId: string) {
    return prisma.orderLine.findMany({ where: { orderId }, orderBy: { position: 'asc' } });
  }

  /** returnedQuantity/exchangedQuantity are ACTIVE commitments, not lifetime totals. */
  async function assertLineCounterInvariants(orderId: string) {
    for (const line of await orderLinesOf(orderId)) {
      expect(line.returnedQuantity).toBeGreaterThanOrEqual(0);
      expect(line.exchangedQuantity).toBeGreaterThanOrEqual(0);
      expect(line.returnedQuantity).toBeLessThanOrEqual(line.quantity);
      expect(line.exchangedQuantity).toBeLessThanOrEqual(line.quantity);
      expect(line.returnedQuantity + line.exchangedQuantity).toBeLessThanOrEqual(line.quantity);
    }
  }

  const cancelReturnUnits = (orderId: string, lineId: string, quantity: number) =>
    recordReturnAwareLineChanges(admin, {
      orderId,
      reason: 'Customer kept part of the return after all',
      changes: [{ lineId, quantity, targetStatus: 'DELIVERED' }],
    });

  it('return 3, cancel 1: the restored unit has returnedQuantity 0 and is returnable again', async () => {
    const order = await makeOrder(3);
    await deliver(order.id);
    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 3 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    let lines = await orderLinesOf(order.id);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ status: 'RETURN_PROCESSING', quantity: 3, returnedQuantity: 3, exchangedQuantity: 0 });
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 7, complete: 0, incomingTransit: 3 });

    await cancelReturnUnits(order.id, order.lineId, 1);

    lines = await orderLinesOf(order.id);
    expect(lines).toHaveLength(2);
    const restored = lines.find((line) => line.status === 'DELIVERED')!;
    const processing = lines.find((line) => line.status === 'RETURN_PROCESSING')!;
    expect(restored).toMatchObject({ quantity: 1, returnedQuantity: 0, exchangedQuantity: 0 });
    expect(processing).toMatchObject({ quantity: 2, returnedQuantity: 2, exchangedQuantity: 0 });
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 7, complete: 1, incomingTransit: 2 });

    const entries = await prisma.returnEntry.findMany({ where: { orderId: order.id }, orderBy: { createdAt: 'asc' } });
    expect(entries.map((entry) => [entry.status, entry.quantity])).toEqual([
      ['RETURN_PROCESSING', 2],
      ['CANCELLED', 1],
    ]);
    expect(entries.find((entry) => entry.status === 'CANCELLED')?.orderLineId).toBe(restored.id);
    expect(entries.find((entry) => entry.status === 'RETURN_PROCESSING')?.orderLineId).toBe(processing.id);

    // The restored unit can enter return processing again.
    const again = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: restored.id, quantity: 1 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    expect(again.entryIds).toHaveLength(1);
    const restoredAfter = (await orderLinesOf(order.id)).find((line) => line.id === restored.id)!;
    expect(restoredAfter).toMatchObject({ status: 'RETURN_PROCESSING', quantity: 1, returnedQuantity: 1 });
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 7, complete: 0, incomingTransit: 3 });
  });

  it('return 5, cancel 2, then receive the remaining 3 as Returned', async () => {
    const order = await makeOrder(5);
    await deliver(order.id);
    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 5 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    await assertLineCounterInvariants(order.id);

    await cancelReturnUnits(order.id, order.lineId, 2);

    let lines = await orderLinesOf(order.id);
    expect(lines).toHaveLength(2);
    expect(lines.find((line) => line.status === 'DELIVERED')).toMatchObject({ quantity: 2, returnedQuantity: 0 });
    expect(lines.find((line) => line.status === 'RETURN_PROCESSING')).toMatchObject({ quantity: 3, returnedQuantity: 3 });
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 5, complete: 2, incomingTransit: 3 });

    const processing = lines.find((line) => line.status === 'RETURN_PROCESSING')!;
    await markReturned(admin, {
      orderId: order.id,
      changes: [{ lineId: processing.id, quantity: 3, targetStatus: 'RETURNED', storeId }],
      reason: 'All three remaining units were sellable',
      idempotencyKey: unique('return-receipt'),
    });

    lines = await orderLinesOf(order.id);
    expect(lines.find((line) => line.status === 'RETURNED')).toMatchObject({ quantity: 3, returnedQuantity: 0 });
    expect(lines.find((line) => line.status === 'DELIVERED')).toMatchObject({ quantity: 2, returnedQuantity: 0 });
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 8, complete: 2, incomingTransit: 0 });

    const entries = await prisma.returnEntry.findMany({ where: { orderId: order.id }, orderBy: { code: 'asc' } });
    expect(entries.map((entry) => [entry.status, entry.quantity])).toEqual([
      ['RETURNED', 3],
      ['CANCELLED', 2],
    ]);
  });

  it('starts returns on different portions of one line and cancels them separately', async () => {
    const order = await makeOrder(6);
    await deliver(order.id);

    const firstReturn = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 2 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    const firstProcessingId = (await prisma.returnEntry.findUniqueOrThrow({ where: { id: firstReturn.entryIds[0] } })).orderLineId;

    const secondReturn = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 3 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    const secondProcessingId = (await prisma.returnEntry.findUniqueOrThrow({ where: { id: secondReturn.entryIds[0] } })).orderLineId;
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 4, complete: 1, incomingTransit: 5 });

    await cancelReturnUnits(order.id, firstProcessingId, 1);
    await assertLineCounterInvariants(order.id);
    await cancelReturnUnits(order.id, secondProcessingId, 2);
    await assertLineCounterInvariants(order.id);

    const lines = await orderLinesOf(order.id);
    expect(lines).toHaveLength(5);
    const byStatusAndQty = lines.map((line) => [line.status, line.quantity, line.returnedQuantity]).sort();
    expect(byStatusAndQty).toEqual([
      ['DELIVERED', 1, 0],
      ['DELIVERED', 1, 0],
      ['DELIVERED', 2, 0],
      ['RETURN_PROCESSING', 1, 1],
      ['RETURN_PROCESSING', 1, 1],
    ]);
    expect(await balanceOf()).toMatchObject({ onHand: 4, complete: 4, incomingTransit: 2 });

    const entries = await prisma.returnEntry.findMany({ where: { orderId: order.id }, orderBy: { code: 'asc' } });
    expect(entries.map((entry) => [entry.status, entry.quantity])).toEqual([
      ['RETURN_PROCESSING', 1],
      ['RETURN_PROCESSING', 1],
      ['CANCELLED', 1],
      ['CANCELLED', 2],
    ]);
  });

  it('partially processes a return (Returned, then Damaged) and cancels the remainder', async () => {
    const order = await makeOrder(5);
    await deliver(order.id);
    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 5 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    await assertLineCounterInvariants(order.id);

    await markReturned(admin, {
      orderId: order.id,
      changes: [{ lineId: order.lineId, quantity: 2, targetStatus: 'RETURNED', storeId }],
      reason: 'Two units were sellable',
      idempotencyKey: unique('return-receipt'),
    });
    let lines = await orderLinesOf(order.id);
    expect(lines.find((line) => line.status === 'RETURNED')).toMatchObject({ quantity: 2, returnedQuantity: 0 });
    expect(lines.find((line) => line.status === 'RETURN_PROCESSING')).toMatchObject({ quantity: 3, returnedQuantity: 3 });
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 7, complete: 0, incomingTransit: 3, damaged: 0 });

    const processing = lines.find((line) => line.status === 'RETURN_PROCESSING')!;
    await markReturned(admin, {
      orderId: order.id,
      changes: [{ lineId: processing.id, quantity: 1, targetStatus: 'DAMAGED', storeId }],
      reason: 'One unit arrived damaged',
      idempotencyKey: unique('return-receipt'),
    });
    lines = await orderLinesOf(order.id);
    expect(lines.find((line) => line.status === 'DAMAGED')).toMatchObject({ quantity: 1, returnedQuantity: 0 });
    expect(lines.find((line) => line.status === 'RETURN_PROCESSING')).toMatchObject({ quantity: 2, returnedQuantity: 2 });
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 7, incomingTransit: 2, damaged: 1 });

    await cancelReturnUnits(order.id, processing.id, 2);
    lines = await orderLinesOf(order.id);
    expect(lines.find((line) => line.status === 'DELIVERED')).toMatchObject({ quantity: 2, returnedQuantity: 0 });
    expect(lines.some((line) => line.status === 'RETURN_PROCESSING')).toBe(false);
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 7, complete: 2, incomingTransit: 0, damaged: 1 });

    const entries = await prisma.returnEntry.findMany({ where: { orderId: order.id }, orderBy: { code: 'asc' } });
    expect(entries.map((entry) => [entry.status, entry.quantity])).toEqual([
      ['CANCELLED', 2],
      ['RETURNED', 2],
      ['DAMAGED', 1],
    ]);
  });

  it('partial exchange splits the counters, and receiving the goods completes only the exchanged portion', async () => {
    const order = await makeOrder(4);
    await deliver(order.id);
    const created = await createExchangeOrder(
      admin,
      exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 2 }]),
    );
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });

    let lines = await orderLinesOf(order.id);
    expect(lines).toHaveLength(2);
    expect(lines.find((line) => line.status === 'EXCHANGE_PROCESSING')).toMatchObject({ quantity: 2, exchangedQuantity: 2, returnedQuantity: 0 });
    expect(lines.find((line) => line.status === 'DELIVERED')).toMatchObject({ quantity: 2, exchangedQuantity: 0, returnedQuantity: 0 });
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 6, complete: 2, incomingTransit: 2 });

    await receiveExchangeGoods(admin, {
      exchangeLinkId: link.id,
      storeId,
      note: 'Original goods received',
      idempotencyKey: unique('exchange-receipt'),
    });

    lines = await orderLinesOf(order.id);
    const exchanged = lines.find((line) => line.id === link.originalLineId)!;
    expect(exchanged).toMatchObject({ status: 'EXCHANGED', quantity: 2, exchangedQuantity: 2 });
    expect(lines.find((line) => line.status === 'DELIVERED')).toMatchObject({ quantity: 2, exchangedQuantity: 0 });
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 8, complete: 2, incomingTransit: 0 });
  });

  it('cancelling a partial exchange restores the exchanged portion with exchangedQuantity 0', async () => {
    const order = await makeOrder(4);
    await deliver(order.id);
    const created = await createExchangeOrder(
      admin,
      exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 2 }]),
    );
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });
    let lines = await orderLinesOf(order.id);
    expect(lines.find((line) => line.status === 'EXCHANGE_PROCESSING')).toMatchObject({ quantity: 2, exchangedQuantity: 2 });
    await assertLineCounterInvariants(order.id);

    await cancelExchangeOrder(admin, created.orderId, 'Customer changed their mind');

    lines = await orderLinesOf(order.id);
    expect(lines).toHaveLength(2);
    expect(lines.find((line) => line.id === link.originalLineId)).toMatchObject({ status: 'DELIVERED', quantity: 2, exchangedQuantity: 0 });
    expect(lines.find((line) => line.id === order.lineId)).toMatchObject({ status: 'DELIVERED', quantity: 2, exchangedQuantity: 0 });
    await assertLineCounterInvariants(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 6, complete: 4, incomingTransit: 0 });
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, booked: 0 });
  });
});
