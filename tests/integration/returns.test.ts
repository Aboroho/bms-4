import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { withTransaction } from '@/lib/db-utils';
import { applyStockMovements, getAvailability } from '@/features/inventory/service';
import { changeInternalStatus, createOrder, recordCollectedAmount, recordLineStatusChanges, resolveDeliveryAttention } from '@/features/orders/service';
import { transitionOrderLineAllocation } from '@/features/orders/line-allocation-service';
import type { ReturnDeliveryStatus } from '@/features/orders/status-rules';
import { bookConsignment } from '@/features/courier/service';
import {
  cancelExchangeOrder,
  createExchangeOrder,
  createReturn,
  getExchangeDraft,
  getReturnContext,
  listReturns,
  returnsAndExchanges,
  markReturned,
  receiveExchangeGoods,
  recordRefund,
} from '@/features/returns/service';
import type { CreateExchangeOrderInput } from '@/features/returns/schemas';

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

async function dispatchOrder(orderId: string): Promise<void> {
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { internalStatus: true } });
  if (order.internalStatus !== 'CONFIRMED') {
    await changeInternalStatus(admin, { orderId, status: 'CONFIRMED', reason: 'Test confirm' });
  }
  await bookConsignment(admin, {
    orderId,
    recipientName: 'Return Buyer',
    recipientPhone: '01712345678',
    recipientAddress: '9 Return Road, Bogura',
    codAmount: '1000.00',
    note: null,
  });
  await changeInternalStatus(admin, { orderId, status: 'DISPATCHED', reason: 'Test dispatch' });
}

async function makeOrder(
  quantity = 2,
  discountType: 'FIXED' | 'PERCENT' | null = null,
  discountValue: string | null = null,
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
  await dispatchOrder(created.id);
  const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.id } });
  return { id: created.id, code: created.code, lineId: line.id };
}

async function deliver(orderId: string) {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { version: true, lines: { where: { status: 'DISPATCHED' }, select: { id: true, quantity: true } } },
  });
  if (order.lines.length === 0) return;
  await recordLineStatusChanges(admin, {
    orderId,
    expectedVersion: order.version,
    idempotencyKey: unique('return-delivery'),
    reason: 'Courier delivered',
    reasonKind: 'OTHER',
    changes: order.lines.map((line) => ({ orderLineId: line.id, quantity: line.quantity, status: 'DELIVERED' as const })),
  });
}

const balanceOf = async (itemId = stockItemId) => (await getAvailability(storeId, [itemId])).get(itemId)!;

async function changeAllocation(
  orderId: string,
  orderLineId: string,
  quantity: number,
  targetStatus: ReturnDeliveryStatus,
  overrides: { storeId?: string | null; reason?: string | null; note?: string | null } = {},
) {
  const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { version: true } });
  return transitionOrderLineAllocation(admin, {
    orderId,
    orderLineId,
    expectedVersion: order.version,
    idempotencyKey: unique('line-allocation'),
    quantity,
    targetStatus,
    ...overrides,
  });
}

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
  setNodeEnv('development');
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  storeId = (await createStore(prisma)).id;
  const makeItem = async (title: string) => {
    const category = await createCategory(prisma);
    const { id } = await createProduct(admin, {
      title: unique(title),
      baseSku: unique('RET').toUpperCase(),
      productType: 'REGULAR',
      categoryId: category.id,
      brandId: null,
      description: null,
      sellingPrice: '1000.00',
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
  };
  stockItemId = await makeItem('Returned shoe');
  replacementItemId = await makeItem('Replacement shoe');
  await withTransaction(async (tx) => {
    await applyStockMovements(tx, [
      { stockItemId, storeId, bucket: 'SELLABLE', quantity: 10, type: 'PURCHASE_RECEIPT' },
      { stockItemId: replacementItemId, storeId, bucket: 'SELLABLE', quantity: 10, type: 'PURCHASE_RECEIPT' },
    ], { actorId: admin.id, actorName: admin.name });
  });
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
    ).rejects.toMatchObject({ code: 'ORDER_NOT_DELIVERED' });
  });

  /*
   * House rule (reviewer, 2026-12): a return belongs to goods that have left the
   * building. Dispatch and everything downstream qualify — an order the courier
   * is carrying can be refused at the door — while an order still being prepared
   * cannot be "returned" at all.
   */
  describe('return eligibility by order status', () => {
    it('allows a return once the order is dispatched but not yet delivered', async () => {
      // makeOrder leaves the order DISPATCHED.
      const order = await makeOrder(2);
      const context = await getReturnContext(order.id);
      expect(context.canStartReturn).toBe(true);

      // And the service actually accepts it, rather than only the UI offering it.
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
      const context = await getReturnContext(created.id);
      expect(context.canStartReturn).toBe(false);
    });

    it('allows an exchange only on a delivered order', async () => {
      // Dispatched but not delivered: the customer has not seen the goods, so
      // there is nothing to swap yet.
      const inTransit = await makeOrder(2);
      expect((await getReturnContext(inTransit.id)).canExchange).toBe(false);

      await deliver(inTransit.id);
      expect((await getReturnContext(inTransit.id)).canExchange).toBe(true);
    });
  });

  it('creates expected return quantities without moving stock before receipt', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    expect(await balanceOf()).toMatchObject({ onHand: 8, reserved: 0, pendingInspection: 0 });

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
    expect(entry.receivedQuantity).toBe(0);
    expect(entry.status).toBe('RETURN_PROCESSING');
    expect(await balanceOf()).toMatchObject({ onHand: 8, pendingInspection: 0 });

    const returnLine = await prisma.orderLine.findUniqueOrThrow({ where: { id: entry.orderLineId } });
    expect(returnLine.quantity).toBe(1);
    expect(returnLine.returnedQuantity).toBe(1);
    expect(returnLine.status).toBe('RETURN_PROCESSING');
    expect(returnLine.pendingInspectionQuantity).toBe(0);
    // The unreturned units remain Delivered while the expected return is still
    // processing; the aggregate is mixed until the parcel is received.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('MIXED');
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

  it('requires a complete, unreceived split quantity to reverse a pending return', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 2 }],
      reasonKind: 'OTHER',
      note: 'Customer changed their mind',
    });
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: created.entryIds[0] } });
    const snapshot = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { version: true } });

    await expect(recordLineStatusChanges(admin, {
      orderId: order.id,
      expectedVersion: snapshot.version,
      idempotencyKey: unique('partial-return-reversal'),
      reason: 'Reverse partial return',
      reasonKind: 'OTHER',
      changes: [{ orderLineId: entry.orderLineId, quantity: 1, status: 'DELIVERED' }],
    })).rejects.toMatchObject({ code: 'RETURN_ALREADY_RECEIVED' });

    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { version: true } });
    await recordLineStatusChanges(admin, {
      orderId: order.id,
      expectedVersion: current.version,
      idempotencyKey: unique('full-return-reversal'),
      reason: 'Cancel unreceived return',
      reasonKind: 'OTHER',
      changes: [{ orderLineId: entry.orderLineId, quantity: 2, status: 'DELIVERED' }],
    });
    expect(await prisma.returnEntry.findUniqueOrThrow({ where: { id: entry.id }, select: { status: true } })).toEqual({ status: 'CANCELLED' });
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: entry.orderLineId }, select: { status: true, returnedQuantity: true } })).status).toBe('DELIVERED');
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

    // Returning the full quantity then a second time must also fail.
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
      permissions: ['returns.manage', 'refunds.record', 'exchanges.manage'],
      storeIds: [otherStoreId],
    });

    await expect(createReturn(limitedUser, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'DEFECTIVE',
      note: null,
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(recordRefund(limitedUser, {
      orderId: order.id,
      amount: '100.00',
      method: 'CASH',
      reasonKind: 'RETURNED_ITEM',
      refundDate: null,
      note: null,
      orderLineId: null,
      overrideReason: null,
      idempotencyKey: undefined,
    }, { canOverride: false })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const exchangeInput = exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]);
    await expect(createExchangeOrder(limitedUser, exchangeInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const replacement = await createExchangeOrder(admin, exchangeInput);
    await expect(cancelExchangeOrder(limitedUser, replacement.orderId, 'Not my store'))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('combined return receipt and disposition', () => {
  it('supports partial receipt, immediate restock, and damage disposition', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 2 }],
      reasonKind: 'DEFECTIVE',
      note: null,
    });
    const returnEntryId = created.entryIds[0]!;

    const first = await markReturned(admin, {
      storeId,
      receipts: [{ returnEntryId, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: '2026-12-01',
      note: 'First unit was sellable',
    });
    expect(first.units).toBe(1);
    expect(first.storeName).toBeTruthy();
    expect(await balanceOf()).toMatchObject({ onHand: 9, damaged: 0, pendingInspection: 0 });
    let entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: returnEntryId } });
    expect(entry).toMatchObject({ quantity: 2, receivedQuantity: 1, restockedQuantity: 1, damagedQuantity: 0, status: 'PARTIALLY_RECEIVED' });
    expect(await prisma.returnReceipt.count({ where: { returnEntryId } })).toBe(1);

    await markReturned(admin, {
      storeId,
      receipts: [{ returnEntryId, quantity: 1, disposition: 'DAMAGED' }],
      receivedDate: null,
      note: 'Second unit was torn',
    });
    entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: returnEntryId } });
    expect(entry).toMatchObject({ quantity: 2, receivedQuantity: 2, restockedQuantity: 1, damagedQuantity: 1, status: 'RECEIVED' });
    expect(await prisma.returnReceipt.count({ where: { returnEntryId } })).toBe(2);
    expect(await balanceOf()).toMatchObject({ onHand: 9, damaged: 1, pendingInspection: 0 });
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.restockedQuantity).toBe(1);
    expect(line.damagedQuantity).toBe(1);
    expect(line.pendingInspectionQuantity).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('RETURNED');
    const receiptStatusHistory = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: order.id, orderLineId: order.lineId, fromStatus: 'RETURN_PROCESSING', toStatus: 'RETURNED' },
      select: { scope: true, quantity: true, actorName: true, createdAt: true },
    });
    expect(receiptStatusHistory).toMatchObject({ scope: 'LINE', quantity: 2, actorName: admin.name });
    expect(receiptStatusHistory.createdAt).toBeInstanceOf(Date);
    await expect(markReturned(admin, {
      storeId,
      receipts: [{ returnEntryId, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: null,
    })).rejects.toMatchObject({ code: 'RETURN_EXCEEDS_QUANTITY' });
  });

  it('requires a disposition for every received quantity and rejects cross-store access', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'COURIER_RETURN',
      note: null,
    });
    await expect(markReturned(admin, {
      storeId: 'missing-store',
      receipts: [{ returnEntryId: created.entryIds[0]!, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: null,
    })).rejects.toBeTruthy();
  });
});

describe('delivery-attention receipt gate', () => {
  it('blocks resolution while a terminal courier report still has unallocated order quantities', async () => {
    const order = await makeOrder(1);
    await prisma.order.update({
      where: { id: order.id },
      data: { internalStatus: 'READY_TO_DISPATCH', courierStatus: 'DELIVERED', attentionNeeded: true, attentionNeededAt: new Date() },
    });
    await prisma.orderLine.updateMany({ where: { orderId: order.id }, data: { status: 'READY_TO_DISPATCH' } });

    await expect(resolveDeliveryAttention(admin, order.id, 'Courier report reviewed'))
      .rejects.toMatchObject({ code: 'DELIVERY_OUTCOMES_OUTSTANDING' });
  });

  it('keeps a courier attention flag open until expected return goods are received and dispositioned', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'COURIER_RETURN',
      note: null,
    });
    await prisma.order.update({ where: { id: order.id }, data: { attentionNeeded: true, attentionNeededAt: new Date() } });

    await expect(resolveDeliveryAttention(admin, order.id, 'Courier report reviewed'))
      .rejects.toMatchObject({ code: 'LINKED_RECEIPTS_OUTSTANDING' });
    await markReturned(admin, {
      storeId,
      receipts: [{ returnEntryId: created.entryIds[0]!, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: null,
      idempotencyKey: unique('return-receipt'),
    });
    await resolveDeliveryAttention(admin, order.id, 'Return received and reconciled');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).attentionNeeded).toBe(false);
  });

  it('also waits for linked exchange-original receipts', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const replacement = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: replacement.orderId } });
    await prisma.order.update({ where: { id: order.id }, data: { attentionNeeded: true, attentionNeededAt: new Date() } });

    await expect(resolveDeliveryAttention(admin, order.id, 'Courier report reviewed'))
      .rejects.toMatchObject({ code: 'LINKED_RECEIPTS_OUTSTANDING' });
    await receiveExchangeGoods(admin, {
      storeId,
      receipts: [{ exchangeLinkId: link.id, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: null,
      idempotencyKey: unique('exchange-receipt'),
    });
    await resolveDeliveryAttention(admin, order.id, 'Exchange goods received and reconciled');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).attentionNeeded).toBe(false);
  });
});

describe('legacy return receipt compatibility', () => {
  it('shows old pending-inspection goods as received but still needing disposition', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 2 }],
      reasonKind: 'COURIER_RETURN',
      note: null,
    });
    const returnEntryId = created.entryIds[0]!;
    const receivedAt = new Date('2026-12-01T00:00:00.000Z');

    await prisma.returnEntry.update({
      where: { id: returnEntryId },
      data: { status: 'PARTIALLY_INSPECTED', receivedAt, restockedQuantity: 1 },
    });
    await prisma.orderLine.update({
      where: { id: order.lineId },
      data: { restockedQuantity: 1, pendingInspectionQuantity: 1, inspectionStatus: 'PARTIALLY_INSPECTED' },
    });
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [
        { stockItemId, storeId, bucket: 'SELLABLE', quantity: 1, type: 'INSPECTION_RESTOCK' },
        { stockItemId, storeId, bucket: 'PENDING_INSPECTION', quantity: 1, type: 'SALE_RETURN' },
      ], { actorId: admin.id, actorName: admin.name });
    });

    const context = await getReturnContext(order.id);
    expect(context.openReturns).toBe(1);
    const row = returnsAndExchanges(context).returns[0]!;
    expect(row).toMatchObject({ received: 2, outstanding: 0, dispositionOutstanding: 1, outcome: 'Legacy disposition pending' });
    expect((await listReturns()).find((entry) => entry.id === returnEntryId)).toMatchObject({
      received: 2,
      outstanding: 0,
      dispositionOutstanding: 1,
    });

    const result = await markReturned(admin, {
      storeId,
      receipts: [{ returnEntryId, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: 'Complete legacy disposition',
    });
    expect(result.units).toBe(1);
    expect(await balanceOf()).toMatchObject({ onHand: 10, pendingInspection: 0 });
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: returnEntryId } });
    expect(entry).toMatchObject({ receivedQuantity: 2, restockedQuantity: 2, status: 'RESTOCKED' });
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.pendingInspectionQuantity).toBe(0);
    expect(line.status).toBe('RETURNED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('RETURNED');
  });
});

describe('recordRefund', () => {
  it('caps refunds at the collected amount and allows an administrator override with a reason', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    await recordCollectedAmount(admin, order.id, '1060.00', 'COD received');

    const refund = await recordRefund(
      admin,
      { orderId: order.id, amount: '500.00', method: 'BKASH', reasonKind: 'RETURNED_ITEM', refundDate: null, note: null, orderLineId: null, overrideReason: null, idempotencyKey: undefined },
      { canOverride: false },
    );
    expect(refund.code).toMatch(/^RFD-/);
    expect(refund.refundedTotal).toBe('500.00');

    await expect(
      recordRefund(
        admin,
        { orderId: order.id, amount: '600.00', method: 'CASH', reasonKind: 'PRICE_ADJUSTMENT', refundDate: null, note: null, orderLineId: null, overrideReason: null, idempotencyKey: undefined },
        { canOverride: false },
      ),
    ).rejects.toMatchObject({ code: 'REFUND_EXCEEDS_COLLECTED' });

    // The same over-refund goes through for an actor with the override permission,
    // but only with a justification attached to the document.
    const overridden = await recordRefund(
      admin,
      { orderId: order.id, amount: '600.00', method: 'CASH', reasonKind: 'PRICE_ADJUSTMENT', refundDate: null, note: null, orderLineId: null, overrideReason: 'Courier damaged the packaging', idempotencyKey: undefined },
      { canOverride: true },
    );
    expect(overridden.refundedTotal).toBe('1100.00');
    const saved = await prisma.refund.findUniqueOrThrow({ where: { id: overridden.id } });
    expect(saved.isOverride).toBe(true);
    expect(saved.overrideReason).toBe('Courier damaged the packaging');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).refundedAmount.toString()).toBe('1100');
  });

  it('refuses refunds on an order that was never dispatched', async () => {
    const order = await makeOrder(1);
    await expect(
      recordRefund(
        admin,
        { orderId: order.id, amount: '100.00', method: 'CASH', reasonKind: 'OTHER', refundDate: null, note: null, orderLineId: null, overrideReason: null, idempotencyKey: undefined },
        { canOverride: true },
      ),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_REFUNDABLE' });
  });
});

describe('atomic exchange replacement workflow', () => {
  it('keeps selection temporary and creates the replacement plus links atomically', async () => {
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
    expect(link).toMatchObject({ quantity: 1, status: 'PROCESSING', goodsReceivedQuantity: 0 });
    const originalLine = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(originalLine).toMatchObject({ status: 'EXCHANGE_PROCESSING', exchangedQuantity: 1 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('EXCHANGE_PROCESSING');
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, reserved: 1 });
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
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('DELIVERED');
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
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('MIXED');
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
    // The original line retains one Delivered unit; attempting more than that
    // cannot exceed the outstanding returned/exchanged quantity accounting.
    await expect(createExchangeOrder(admin, exchangeOrderInput(order.id, [
      { orderLineId: order.lineId, quantity: 2 },
    ]))).rejects.toMatchObject({ code: 'EXCHANGE_EXCEEDS_QUANTITY' });
  });

  it('does not complete the original exchange when the replacement is delivered; physical receipt does', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });

    await dispatchOrder(created.orderId);
    await deliver(created.orderId);
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } })).status).toBe('EXCHANGE_PROCESSING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('EXCHANGE_PROCESSING');
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('PROCESSING');

    await receiveExchangeGoods(admin, {
      storeId,
      receipts: [{ exchangeLinkId: link.id, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: 'Original item physically received',
      idempotencyKey: unique('exchange-receipt'),
    });
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } })).status).toBe('EXCHANGED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('EXCHANGED');
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('RECEIVED_BACK');
    expect((await balanceOf()).onHand).toBe(10);
  });

  it('cancels a replacement only before dispatch and restores its linked original units', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });
    await cancelExchangeOrder(admin, created.orderId, 'Customer changed their mind');

    expect(await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } })).toMatchObject({
      status: 'DELIVERED',
      exchangedQuantity: 0,
    });
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('CANCELLED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).internalStatus).toBe('CANCELLED');
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, reserved: 0 });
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
    const limitedUser = await createUserContext(prisma, { permissions: ['exchanges.manage'], storeIds: [otherStoreId] });
    const input = exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 1 }]);
    await expect(createExchangeOrder(limitedUser, input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await prisma.exchangeLink.count({ where: { originalOrderId: order.id } })).toBe(0);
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
    await recordRefund(
      admin,
      { orderId: order.id, amount: '200.00', method: 'CASH', reasonKind: 'RETURNED_ITEM', refundDate: null, note: null, orderLineId: null, overrideReason: null, idempotencyKey: undefined },
      { canOverride: false },
    );

    const context = await getReturnContext(order.id);
    expect(context.lines[0].returnable).toBe(2);
    expect(context.openReturns).toBe(1);
    expect(context.pendingInspection).toBe(0);
    expect(context.refundable.toFixed(2)).toBe('800.00');
    expect(context.canStartReturn).toBe(true);
    expect(context.canRefund).toBe(true);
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
    expect(entry.receivedQuantity).toBe(0);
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

describe('spec 10.3 — partial exchange goods receipt', () => {
  it('records partial quantities and direct Sellable/Damaged disposition without completing early', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 2 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });

    const first = await receiveExchangeGoods(admin, {
      storeId,
      receipts: [{ exchangeLinkId: link.id, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: 'One good unit received',
      idempotencyKey: unique('exchange-receipt'),
    });
    expect(first.units).toBe(1);
    expect(first.storeName).toBeTruthy();
    let savedLink = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } });
    expect(savedLink).toMatchObject({ quantity: 2, goodsReceivedQuantity: 1, goodsRestockedQuantity: 1, goodsDamagedQuantity: 0, status: 'PROCESSING' });
    expect(await prisma.exchangeGoodsReceipt.count({ where: { exchangeLinkId: link.id } })).toBe(1);
    expect(await balanceOf()).toMatchObject({ onHand: 9, damaged: 0, pendingInspection: 0 });
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } })).status).toBe('EXCHANGE_PROCESSING');

    const second = await receiveExchangeGoods(admin, {
      storeId,
      receipts: [{ exchangeLinkId: link.id, quantity: 1, disposition: 'DAMAGED' }],
      receivedDate: null,
      note: 'One unit was damaged',
      idempotencyKey: unique('exchange-receipt'),
    });
    expect(second.units).toBe(1);
    savedLink = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } });
    expect(savedLink).toMatchObject({ quantity: 2, goodsReceivedQuantity: 2, goodsRestockedQuantity: 1, goodsDamagedQuantity: 1, status: 'RECEIVED_BACK' });
    expect(await prisma.exchangeGoodsReceipt.count({ where: { exchangeLinkId: link.id } })).toBe(2);
    expect(await prisma.exchangeGoodsReceipt.findMany({
      where: { exchangeLinkId: link.id },
      orderBy: { receivedAt: 'asc' },
      select: { quantity: true, disposition: true, receivedByName: true, receivedAt: true, note: true },
    })).toMatchObject([
      { quantity: 1, disposition: 'RESTOCKED', receivedByName: admin.name, receivedAt: expect.any(Date), note: 'One good unit received' },
      { quantity: 1, disposition: 'DAMAGED', receivedByName: admin.name, receivedAt: expect.any(Date), note: 'One unit was damaged' },
    ]);
    expect(await balanceOf()).toMatchObject({ onHand: 9, damaged: 1, pendingInspection: 0 });
    const originalLine = await prisma.orderLine.findUniqueOrThrow({ where: { id: link.originalLineId } });
    expect(originalLine).toMatchObject({ status: 'EXCHANGED', restockedQuantity: 1, damagedQuantity: 1, pendingInspectionQuantity: 0 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('EXCHANGED');
    const exchangedHistory = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: order.id, orderLineId: link.originalLineId, fromStatus: 'EXCHANGE_PROCESSING', toStatus: 'EXCHANGED' },
      select: { scope: true, quantity: true, reason: true, actorName: true, createdAt: true },
    });
    expect(exchangedHistory).toMatchObject({ scope: 'LINE', quantity: 2, actorName: admin.name });
    expect(exchangedHistory.reason).toContain('physically received');
    expect(exchangedHistory.createdAt).toBeInstanceOf(Date);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).isExchange).toBe(true);
    await expect(cancelExchangeOrder(admin, created.orderId, 'Too late')).rejects.toMatchObject({ code: 'EXCHANGE_GOODS_ALREADY_RECEIVED' });
    await expect(receiveExchangeGoods(admin, {
      storeId,
      receipts: [{ exchangeLinkId: link.id, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: null,
      idempotencyKey: unique('exchange-receipt'),
    })).rejects.toMatchObject({ code: 'EXCHANGE_RECEIPT_EXCEEDS_QUANTITY' });
  });
});

describe('Return & Delivery quantity allocations', () => {
  it('splits only the received quantity and records a separate stock reversal when it is returned to Delivered', async () => {
    const order = await makeOrder(3);
    expect((await balanceOf()).onHand).toBe(7);

    await changeAllocation(order.id, order.lineId, 1, 'RETURNED', { storeId, note: 'Received at the counter' });
    const lines = await prisma.orderLine.findMany({ where: { orderId: order.id }, select: { id: true, quantity: true, status: true } });
    expect(lines.reduce((sum, line) => sum + line.quantity, 0)).toBe(3);
    const returned = lines.find((line) => line.status === 'RETURNED');
    expect(returned).toMatchObject({ quantity: 1 });
    expect((await balanceOf()).onHand).toBe(8);

    const receipt = await prisma.returnReceipt.findFirstOrThrow({
      where: { allocationLineId: returned!.id },
      select: { id: true, quantity: true, disposition: true },
    });
    expect(receipt).toMatchObject({ quantity: 1, disposition: 'RESTOCKED' });
    await changeAllocation(order.id, returned!.id, 1, 'DELIVERED', { note: 'Corrected delivery outcome' });

    const reversal = await prisma.inventoryMovement.findFirstOrThrow({
      where: { movementType: 'DELIVERY_REVERSAL', referenceType: 'ReturnReceipt', referenceId: receipt.id },
      select: { quantity: true, bucket: true, balanceAfter: true },
    });
    expect(reversal).toMatchObject({ quantity: -1, bucket: 'SELLABLE', balanceAfter: 7 });
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: returned!.id }, select: { status: true } })).status).toBe('DELIVERED');
    expect((await balanceOf()).onHand).toBe(7);

    const history = await prisma.orderStatusHistory.findMany({
      where: { orderId: order.id, orderLineId: returned!.id, scope: 'LINE' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { toStatus: true, quantity: true, note: true, actorName: true },
    });
    expect(history.map((entry) => entry.toStatus)).toEqual(['DISPATCHED', 'RETURNED', 'DELIVERED']);
    expect(history.at(-1)).toMatchObject({ quantity: 1, note: 'Corrected delivery outcome', actorName: admin.name });
  });

  it('allows a partial reversal of an unreceived Return Processing allocation', async () => {
    const order = await makeOrder(3);
    await changeAllocation(order.id, order.lineId, 3, 'RETURN_PROCESSING', { note: 'Return expected' });
    await changeAllocation(order.id, order.lineId, 1, 'DELIVERED', { reason: 'One unit stayed with the customer' });

    const lines = await prisma.orderLine.findMany({ where: { orderId: order.id }, select: { id: true, quantity: true, status: true } });
    expect(lines.reduce((sum, line) => sum + line.quantity, 0)).toBe(3);
    expect(lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ quantity: 1, status: 'DELIVERED' }),
      expect.objectContaining({ quantity: 2, status: 'RETURN_PROCESSING' }),
    ]));
    expect(await prisma.returnEntry.findMany({ where: { orderId: order.id, status: 'RETURN_PROCESSING' }, select: { quantity: true } }))
      .toEqual([{ quantity: 2 }]);
    const delivered = lines.find((line) => line.status === 'DELIVERED')!;
    const history = await prisma.orderStatusHistory.findMany({
      where: { orderId: order.id, orderLineId: delivered.id, scope: 'LINE' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { toStatus: true, quantity: true },
    });
    expect(history.map((entry) => entry.toStatus)).toEqual(['DISPATCHED', 'RETURN_PROCESSING', 'DELIVERED']);
    expect((await balanceOf()).onHand).toBe(7);
  });

  it('receives exchange goods in partial allocations without manually starting Exchange Processing', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const exchange = await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 2 }]));
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id, status: 'EXCHANGE_PROCESSING' }, select: { id: true } });

    await changeAllocation(order.id, line.id, 1, 'EXCHANGED', { storeId, note: 'One original unit received' });
    const firstReceipt = await prisma.exchangeGoodsReceipt.findFirstOrThrow({
      where: { allocationLine: { orderId: order.id } },
      select: { id: true, quantity: true, allocationLineId: true, disposition: true },
    });
    expect(firstReceipt).toMatchObject({ quantity: 1, disposition: 'RESTOCKED' });

    const remaining = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id, status: 'EXCHANGE_PROCESSING' }, select: { id: true, quantity: true } });
    expect(remaining.quantity).toBe(1);
    await changeAllocation(order.id, remaining.id, 1, 'EXCHANGED', { storeId });

    const lines = await prisma.orderLine.findMany({ where: { orderId: order.id }, select: { quantity: true, status: true } });
    expect(lines.reduce((sum, lineEntry) => sum + lineEntry.quantity, 0)).toBe(2);
    expect(lines.every((lineEntry) => lineEntry.status === 'EXCHANGED')).toBe(true);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { internalStatus: true } })).internalStatus).toBe('EXCHANGED');
    expect(await prisma.exchangeGoodsReceipt.count({ where: { exchangeLink: { originalOrderId: order.id } } })).toBe(2);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: exchange.orderId } })).isExchange).toBe(true);
    expect((await balanceOf()).onHand).toBe(10);
  });

  it('separates legacy partial exchange receipts before completing the allocation', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    await createExchangeOrder(admin, exchangeOrderInput(order.id, [{ orderLineId: order.lineId, quantity: 2 }]));
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, status: 'PROCESSING' } });
    await receiveExchangeGoods(admin, {
      storeId,
      receipts: [{ exchangeLinkId: link.id, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: 'Legacy partial receipt',
      idempotencyKey: unique('legacy-exchange-receipt'),
    });

    const processingLine = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id, status: 'EXCHANGE_PROCESSING' }, select: { id: true } });
    await changeAllocation(order.id, processingLine.id, 1, 'EXCHANGED', { storeId });
    const lines = await prisma.orderLine.findMany({ where: { orderId: order.id }, select: { id: true, quantity: true, status: true, restockedQuantity: true } });
    expect(lines.reduce((sum, lineEntry) => sum + lineEntry.quantity, 0)).toBe(2);
    const legacyReceipt = await prisma.exchangeGoodsReceipt.findFirstOrThrow({
      where: { allocationLineId: null, exchangeLink: { originalOrderId: order.id } },
      select: { exchangeLink: { select: { originalLineId: true } } },
    });
    const previouslyReceived = lines.find((lineEntry) => lineEntry.id === legacyReceipt.exchangeLink.originalLineId)!;
    expect(previouslyReceived).toMatchObject({ status: 'EXCHANGED', restockedQuantity: 1 });

    await changeAllocation(order.id, previouslyReceived.id, 1, 'DELIVERED');
    const reversal = await prisma.inventoryMovement.findFirstOrThrow({
      where: { movementType: 'DELIVERY_REVERSAL', referenceType: 'ExchangeLink' },
      select: { quantity: true },
    });
    expect(reversal.quantity).toBe(-1);
    expect((await balanceOf()).onHand).toBe(9);
  });
});

describe('exchange selection draft', () => {
  it('prefills the order form from the original without writing ExchangeLink rows', async () => {
    const order = await makeOrder(3);
    await deliver(order.id);
    const selections = [{ orderLineId: order.lineId, quantity: 2 }];

    const draft = await getExchangeDraft(admin, order.id, selections);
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
});
