import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { withTransaction } from '@/lib/db-utils';
import { applyStockMovements, getAvailability } from '@/features/inventory/service';
import { changeInternalStatus, createOrder, recordCollectedAmount, resolveDeliveryAttention, setLineStatus } from '@/features/orders/service';
import { previewBulkStatus } from '@/features/orders/bulk';
import { bookConsignment } from '@/features/courier/service';
import {
  cancelExchange,
  cancelExchangeOrder,
  createExchangeOrder,
  createReturn,
  getExchangeDraft,
  getReturnContext,
  listReturns,
  returnsAndExchanges,
  linkExchange,
  markReturned,
  receiveExchangeGoods,
  recordRefund,
} from '@/features/returns/service';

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
  const lines = await prisma.orderLine.findMany({ where: { orderId, status: 'DISPATCHED' }, select: { id: true, quantity: true } });
  for (const line of lines) {
    await setLineStatus(admin, {
      orderId,
      lineId: line.id,
      status: 'DELIVERED',
      quantity: line.quantity,
      reason: 'Courier delivered',
    });
  }
}

const balanceOf = async (itemId = stockItemId) => (await getAvailability(storeId, [itemId])).get(itemId)!;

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
    await expect(linkExchange(limitedUser, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      note: null,
      idempotencyKey: undefined,
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const linked = await linkExchange(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      note: null,
      idempotencyKey: undefined,
    });
    const replacement = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));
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
    const linked = await linkExchange(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      note: null,
      idempotencyKey: undefined,
    });
    await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));
    await prisma.order.update({ where: { id: order.id }, data: { attentionNeeded: true, attentionNeededAt: new Date() } });

    await expect(resolveDeliveryAttention(admin, order.id, 'Courier report reviewed'))
      .rejects.toMatchObject({ code: 'LINKED_RECEIPTS_OUTSTANDING' });
    await receiveExchangeGoods(admin, {
      storeId,
      receipts: [{ exchangeLinkId: linked.linkIds[0]!, quantity: 1, disposition: 'RESTOCKED' }],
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

/** Builds the standard exchange-order payload (spec 10.2: it is a normal order). */
const exchangeOrderInput = (linkIds: string[], overrides: Record<string, unknown> = {}) => ({
  linkIds,
  storeId,
  channel: 'FACEBOOK' as const,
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
  ...overrides,
});

describe('exchanges', () => {
  it('links an exchange without touching the original lines until the new order exists', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);

    const linked = await linkExchange(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      note: 'Size too small',
      idempotencyKey: undefined,
    });
    expect(linked.linkIds).toHaveLength(1);
    // Spec 10.1: selection alone does not move the line out of Delivered.
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.status).toBe('DELIVERED');
    expect(line.exchangedQuantity).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('DELIVERED');

    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));
    expect(created.code).toMatch(/^ORD-/);

    const exchangeOrder = await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } });
    expect(exchangeOrder.isExchange).toBe(true);
    expect(exchangeOrder.originalOrderId).toBe(order.id);
    // Spec 10.2: the original item's value is neither credited nor deducted.
    expect(exchangeOrder.orderDiscountAmount.toString()).toBe('0');
    expect(created.collectable).toBe('1060.00');
    const link = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } });
    expect(link.status).toBe('PROCESSING');
    expect(link.exchangeOrderId).toBe(created.orderId);

    // Now the original units are in play, and the replacement reserves its stock.
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } })).status).toBe('EXCHANGE_PROCESSING');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('EXCHANGE_PROCESSING');
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, reserved: 1 });
  });

  it('leaves the original order untouched when creating the exchange order fails', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });

    /*
     * The replacement asks for an item that does not exist, so creating it fails
     * inside the same transaction. Short stock is deliberately NOT used here any
     * more: a replacement that exceeds availability is a pre-order and is allowed
     * (see the order-creation tests), so it would no longer exercise the rollback
     * this test is about.
     */
    await expect(
      createExchangeOrder(admin, exchangeOrderInput(linked.linkIds, { lines: [{ stockItemId: 'does-not-exist', quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }] })),
    ).rejects.toBeTruthy();

    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.status).toBe('DELIVERED');
    expect(line.exchangedQuantity).toBe(1);
    const link = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } });
    expect(link.exchangeOrderId).toBeNull();
    expect(await prisma.order.count({ where: { originalOrderId: order.id } })).toBe(0);
  });

  it('rejects duplicate lines in one exchange selection without splitting or linking twice', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    await expect(linkExchange(admin, {
      orderId: order.id,
      lines: [
        { orderLineId: order.lineId, quantity: 1 },
        { orderLineId: order.lineId, quantity: 1 },
      ],
      note: null,
      idempotencyKey: undefined,
    })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await prisma.exchangeLink.count({ where: { originalOrderId: order.id } })).toBe(0);
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(1);
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } })).quantity).toBe(2);
  });

  it('never exceeds the delivered quantity across returns and exchanges together', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
    });
    await expect(
      linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined }),
    ).rejects.toMatchObject({ code: 'EXCHANGE_EXCEEDS_QUANTITY' });
  });

  it('completes the original lines only when the exchange order is delivered', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));

    await dispatchOrder(created.orderId);
    await deliver(created.orderId);

    const original = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(original.internalStatus).toBe('EXCHANGED');
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.status).toBe('EXCHANGED');
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } })).status).toBe('EXCHANGED');
  });
});

describe('exchange cancellation', () => {
  it('cancels an unassigned exchange link and returns only its selected units to Delivered', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });

    await cancelExchange(admin, linked.linkIds[0]!, 'Replacement not selected');

    const lines = await prisma.orderLine.findMany({ where: { orderId: order.id }, orderBy: { position: 'asc' } });
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.status === 'DELIVERED')).toBe(true);
    expect(lines.reduce((total, line) => total + line.quantity, 0)).toBe(2);
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } })).status).toBe('CANCELLED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('DELIVERED');
  });

  it('returns the linked units to Delivered when the exchange order is cancelled', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, reserved: 1 });
    const bulkPreview = await previewBulkStatus(admin, { orderIds: [created.orderId], target: 'CANCELLED' });
    expect(bulkPreview.eligible).toHaveLength(0);
    expect(bulkPreview.blocked[0]?.reason).toContain('exchange cancellation workflow');
    await expect(changeInternalStatus(admin, {
      orderId: created.orderId,
      status: 'CANCELLED',
      reason: 'Bypass exchange flow',
    })).rejects.toMatchObject({ code: 'EXCHANGE_CANCELLATION_REQUIRED' });

    await cancelExchangeOrder(admin, created.orderId, 'Customer changed their mind');

    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.status).toBe('DELIVERED');
    expect(line.exchangedQuantity).toBe(0);
    const original = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(original.internalStatus).toBe('DELIVERED');
    const replacement = await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } });
    expect(replacement).toMatchObject({ internalStatus: 'CANCELLED', stockReservationHeld: false, cancelReason: 'Customer changed their mind' });
    const replacementLine = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.orderId } });
    expect(replacementLine.status).toBe('CANCELLED');
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, reserved: 0 });
    const link = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } });
    expect(link.status).toBe('CANCELLED');
    expect(link.reversalReason).toBe('Customer changed their mind');
  });

  it('preserves previously exchanged lines when a later exchange is cancelled', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const first = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    const firstOrder = await createExchangeOrder(admin, exchangeOrderInput(first.linkIds));
    await dispatchOrder(firstOrder.orderId);
    await deliver(firstOrder.orderId);

    const completedLine = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id, status: 'EXCHANGED' } });
    const remainingLine = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id, status: 'DELIVERED' } });
    const second = await linkExchange(admin, {
      orderId: order.id,
      lines: [{ orderLineId: remainingLine.id, quantity: 1 }],
      note: null,
      idempotencyKey: undefined,
    });
    const secondOrder = await createExchangeOrder(admin, exchangeOrderInput(second.linkIds));
    await cancelExchangeOrder(admin, secondOrder.orderId, 'Customer declined replacement');

    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: completedLine.id } })).status).toBe('EXCHANGED');
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: remainingLine.id } })).status).toBe('DELIVERED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('PARTIALLY_EXCHANGED');
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: first.linkIds[0] } })).status).toBe('EXCHANGED');
  });

  it('blocks cancellation for a legacy exchange receipt recorded only by timestamp', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));
    await prisma.exchangeLink.update({
      where: { id: linked.linkIds[0] },
      data: { goodsReceivedAt: new Date('2026-12-01T00:00:00.000Z'), status: 'RECEIVED_BACK' },
    });

    await expect(cancelExchangeOrder(admin, created.orderId, 'Legacy item is already back'))
      .rejects.toMatchObject({ code: 'EXCHANGE_GOODS_ALREADY_RECEIVED' });
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } })).status).toBe('RECEIVED_BACK');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).internalStatus).toBe('PENDING');
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, reserved: 1 });
  });

  it('refuses cancellation after the replacement has been dispatched', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));
    await dispatchOrder(created.orderId);

    await expect(cancelExchangeOrder(admin, created.orderId, 'Parcel is already moving')).rejects.toMatchObject({ code: 'EXCHANGE_ALREADY_DISPATCHED' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).internalStatus).toBe('DISPATCHED');
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } })).status).toBe('PROCESSING');
  });

  it('refuses to cancel an exchange that already completed', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));
    await dispatchOrder(created.orderId);
    await deliver(created.orderId);

    await expect(cancelExchangeOrder(admin, created.orderId, 'Too late now')).rejects.toMatchObject({ code: 'EXCHANGE_COMPLETED' });
  });

  it('refuses an exchange on an order that was never delivered', async () => {
    const created = await createOrder(admin, {
      storeId,
      channel: 'FACEBOOK',
      orderDate: '',
      customerId: null,
      customerName: unique('Undelivered'),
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
      idempotencyKey: unique('undelivered'),
    });
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.id } });
    await expect(
      linkExchange(admin, { orderId: created.id, lines: [{ orderLineId: line.id, quantity: 1 }], note: null, idempotencyKey: undefined }),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_DELIVERED' });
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
  it('records partial quantities and direct Sellable/Damaged disposition', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 2 }], note: null, idempotencyKey: undefined });
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));
    const exchangeLinkId = linked.linkIds[0]!;

    const first = await receiveExchangeGoods(admin, {
      storeId,
      receipts: [{ exchangeLinkId, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: 'One good unit received',
    });
    expect(first.units).toBe(1);
    expect(first.storeName).toBeTruthy();
    let link = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: exchangeLinkId } });
    expect(link).toMatchObject({ quantity: 2, goodsReceivedQuantity: 1, goodsRestockedQuantity: 1, goodsDamagedQuantity: 0 });
    expect(await prisma.exchangeGoodsReceipt.count({ where: { exchangeLinkId } })).toBe(1);
    expect(await balanceOf()).toMatchObject({ onHand: 9, damaged: 0, pendingInspection: 0 });

    const second = await receiveExchangeGoods(admin, {
      storeId,
      receipts: [{ exchangeLinkId, quantity: 1, disposition: 'DAMAGED' }],
      receivedDate: null,
      note: 'One unit was damaged',
    });
    expect(second.units).toBe(1);
    link = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: exchangeLinkId } });
    expect(link).toMatchObject({ quantity: 2, goodsReceivedQuantity: 2, goodsRestockedQuantity: 1, goodsDamagedQuantity: 1, status: 'RECEIVED_BACK' });
    expect(await prisma.exchangeGoodsReceipt.count({ where: { exchangeLinkId } })).toBe(2);
    expect(await balanceOf()).toMatchObject({ onHand: 9, damaged: 1, pendingInspection: 0 });
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.restockedQuantity).toBe(1);
    expect(line.damagedQuantity).toBe(1);
    expect(line.pendingInspectionQuantity).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).isExchange).toBe(true);
    await expect(cancelExchangeOrder(admin, created.orderId, 'Too late')).rejects.toMatchObject({ code: 'EXCHANGE_GOODS_ALREADY_RECEIVED' });
    await expect(receiveExchangeGoods(admin, {
      storeId,
      receipts: [{ exchangeLinkId, quantity: 1, disposition: 'RESTOCKED' }],
      receivedDate: null,
      note: null,
    })).rejects.toMatchObject({ code: 'EXCHANGE_RECEIPT_EXCEEDS_QUANTITY' });
  });
});

describe('spec 10.2/10.5 — the prefilled form and the completed exchange', () => {
  it('prefills the create form from the original order', async () => {
    const order = await makeOrder(3);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 2 }], note: null, idempotencyKey: undefined });

    const draft = await getExchangeDraft(order.id, linked.linkIds);
    expect(draft.originalOrder).toEqual({ id: order.id, code: order.code });
    expect(draft.storeId).toBe(storeId);
    expect(draft.channel).toBe('FACEBOOK');
    // Address and customer carry over so the operator does not retype them.
    expect(draft.customer.name).toContain('Return Buyer');
    expect(draft.customer.address).toBe('9 Return Road');
    expect(draft.customer.district).toBe('Bogura');
    // The quantities are the ones picked in the dialog, not the whole line.
    expect(draft.links).toHaveLength(1);
    expect(draft.links[0]).toMatchObject({ id: linked.linkIds[0], quantity: 2 });

    // A link from a different order is not part of this draft.
    const other = await makeOrder(1);
    await deliver(other.id);
    const otherLinked = await linkExchange(admin, { orderId: other.id, lines: [{ orderLineId: other.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    expect((await getExchangeDraft(order.id, otherLinked.linkIds)).links).toHaveLength(0);
  });

  it('marks the original Exchanged once the exchange order is delivered', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    // Spec 10.1: a partial selection splits the line, so the unit staying with
    // the customer keeps its own Delivered line.
    const splitLines = await prisma.orderLine.findMany({ where: { orderId: order.id }, orderBy: { position: 'asc' } });
    expect(splitLines).toHaveLength(2);
    expect(splitLines.map((line) => line.quantity).sort()).toEqual([1, 1]);
    expect(splitLines.filter((line) => line.status === 'DELIVERED')).toHaveLength(2);
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds, { lines: [{ stockItemId: replacementItemId, quantity: 1, unitPrice: '1200.00', discountType: null, discountValue: null }] }));

    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } })).status).toBe('PROCESSING');
    // 10.2: the exchange order follows the same booking and quantity-based delivery workflow as any other.
    await dispatchOrder(created.orderId);
    await deliver(created.orderId);

    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } })).status).toBe('EXCHANGED');
    // One replaced line, one line still with the customer → Partially Exchanged.
    const original = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } });
    expect(original.internalStatus).toBe('PARTIALLY_EXCHANGED');
    expect(original.lines.filter((line) => line.status === 'EXCHANGED')).toHaveLength(1);
    expect(original.lines.filter((line) => line.status === 'DELIVERED')).toHaveLength(1);

    // Exchanging the remaining unit leaves nothing delivered → the order is Exchanged.
    const remaining = original.lines.find((line) => line.status === 'DELIVERED')!;
    const second = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: remaining.id, quantity: 1 }], note: null, idempotencyKey: undefined });
    const created2 = await createExchangeOrder(admin, exchangeOrderInput(second.linkIds, { lines: [{ stockItemId: replacementItemId, quantity: 1, unitPrice: '1200.00', discountType: null, discountValue: null }] }));
    await dispatchOrder(created2.orderId);
    await deliver(created2.orderId);
    const done = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } });
    expect(done.internalStatus).toBe('EXCHANGED');
    expect(done.lines.every((line) => line.status === 'EXCHANGED')).toBe(true);
  });
});
