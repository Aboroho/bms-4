import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { withTransaction } from '@/lib/db-utils';
import { applyStockMovements, getAvailability } from '@/features/inventory/service';
import { changeInternalStatus, createOrder, recordCollectedAmount } from '@/features/orders/service';
import {
  cancelExchangeOrder,
  createExchangeOrder,
  createReturn,
  getExchangeDraft,
  getReturnContext,
  inspectReturn,
  inspectReturnLines,
  linkExchange,
  markReturned,
  splitLineForReturn,
  receiveExchangeGoods,
  receiveReturn,
  recordRefund,
} from '@/features/returns/service';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
let replacementItemId: string;

async function makeOrder(quantity = 2): Promise<{ id: string; code: string; lineId: string }> {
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
    lines: [{ stockItemId, quantity, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('return-order'),
  });
  await changeInternalStatus(admin, { orderId: created.id, status: 'CONFIRMED', reason: 'Test confirm' });
  await changeInternalStatus(admin, { orderId: created.id, status: 'DISPATCHED', reason: 'Test dispatch' });
  const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: created.id } });
  return { id: created.id, code: created.code, lineId: line.id };
}

async function deliver(orderId: string) {
  await changeInternalStatus(admin, { orderId, status: 'DELIVERED', reason: 'Courier delivered' });
}

const balanceOf = async (itemId = stockItemId) => (await getAvailability(storeId, [itemId])).get(itemId)!;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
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
        lines: [{ orderLineId: line.id, quantity: 1, damagedQuantity: 0 }],
        reasonKind: 'OTHER',
        note: null,
        receiveNow: true,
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
          lines: [{ orderLineId: order.lineId, quantity: 1, damagedQuantity: 0 }],
          reasonKind: 'OTHER',
          note: 'Refused at the door',
          receiveNow: true,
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

  it('receives returned goods into quarantine, not straight onto the shelf', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    // Dispatch consumed the reservation: 10 in, 2 sold.
    expect(await balanceOf()).toMatchObject({ onHand: 8, reserved: 0 });

    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1, damagedQuantity: 0 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
      receiveNow: true,
    });
    expect(created.entryIds).toHaveLength(1);

    const balance = await balanceOf();
    expect(balance.onHand).toBe(8);
    expect(balance.pendingInspection).toBe(1);

    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.returnedQuantity).toBe(1);
    expect(line.inspectionStatus).toBe('PENDING');
    const entry = await prisma.returnEntry.findFirstOrThrow({ where: { orderLineId: order.lineId } });
    expect(entry.code).toMatch(/^RET-/);
    expect(entry.status).toBe('PENDING_INSPECTION');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('RETURN_PROCESSING');
  });

  it('refuses more units than were delivered', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    await expect(
      createReturn(admin, {
        orderId: order.id,
        lines: [{ orderLineId: order.lineId, quantity: 2, damagedQuantity: 0 }],
        reasonKind: 'DEFECTIVE',
        note: null,
        receiveNow: true,
      }),
    ).rejects.toMatchObject({ code: 'RETURN_EXCEEDS_QUANTITY' });

    // Returning the full quantity then a second time must also fail.
    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1, damagedQuantity: 0 }],
      reasonKind: 'DEFECTIVE',
      note: null,
      receiveNow: true,
    });
    await expect(
      createReturn(admin, {
        orderId: order.id,
        lines: [{ orderLineId: order.lineId, quantity: 1, damagedQuantity: 0 }],
        reasonKind: 'DEFECTIVE',
        note: null,
        receiveNow: true,
      }),
    ).rejects.toMatchObject({ code: 'RETURN_EXCEEDS_QUANTITY' });
  });

  it('can start a return before the parcel arrives and receive it later', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1, damagedQuantity: 0 }],
      reasonKind: 'COURIER_RETURN',
      note: null,
      receiveNow: false,
    });
    expect((await balanceOf()).pendingInspection).toBe(0);
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: created.entryIds[0] } });
    expect(entry.status).toBe('RETURN_PROCESSING');
    expect(entry.receivedAt).toBeNull();

    await receiveReturn(admin, entry.id);
    expect((await balanceOf()).pendingInspection).toBe(1);
    await expect(receiveReturn(admin, entry.id)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('inspectReturn', () => {
  it('splits the return into sellable and damaged stock and closes the line', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 2, damagedQuantity: 0 }],
      reasonKind: 'DEFECTIVE',
      note: null,
      receiveNow: true,
    });
    const entryId = created.entryIds[0];

    // Spec 9.4: both inputs together must account for the pending quantity.
    await expect(inspectReturn(admin, { returnEntryId: entryId, restocked: 1, damaged: 0, note: null })).rejects.toMatchObject({ code: 'VALIDATION' });

    await inspectReturn(admin, { returnEntryId: entryId, restocked: 1, damaged: 1, note: 'Torn' });
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: entryId } });
    const balance = await balanceOf();
    expect(balance.onHand).toBe(9);
    expect(balance.damaged).toBe(1);
    expect(balance.pendingInspection).toBe(0);

    expect(entry.status).toBe('INSPECTED');
    // A mixed outcome cannot live on one line, so the damaged unit was split
    // onto its own line and each line now carries exactly one outcome (9.2/9.4).
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.inspectionStatus).toBe('INSPECTED');
    expect(line.restockedQuantity).toBe(1);
    expect(line.damagedQuantity).toBe(0);
    expect(line.status).toBe('RETURNED');
    const damagedLine = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id, status: 'DAMAGED' } });
    expect(damagedLine.damagedQuantity).toBe(1);
    expect(damagedLine.quantity).toBe(1);
    expect(damagedLine.sourceOrderLineId).toBe(line.id);

    // Everything has been accounted for: no more inspection is possible.
    // The outcome is recorded once; changing it needs an audited correction.
    await expect(inspectReturn(admin, { returnEntryId: entryId, restocked: 1, damaged: 0, note: null })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('cannot inspect goods that have not arrived', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1, damagedQuantity: 0 }],
      reasonKind: 'WRONG_ITEM',
      note: null,
      receiveNow: false,
    });
    await expect(inspectReturn(admin, { returnEntryId: created.entryIds[0], restocked: 1, damaged: 0, note: null })).rejects.toMatchObject({
      code: 'RETURN_NOT_RECEIVED',
    });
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

  it('never exceeds the delivered quantity across returns and exchanges together', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1, damagedQuantity: 0 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
      receiveNow: true,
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

    await changeInternalStatus(admin, { orderId: created.orderId, status: 'CONFIRMED', reason: 'confirmed' });
    await changeInternalStatus(admin, { orderId: created.orderId, status: 'DISPATCHED', reason: 'dispatched' });
    await changeInternalStatus(admin, { orderId: created.orderId, status: 'DELIVERED', reason: 'delivered' });

    const original = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(original.internalStatus).toBe('EXCHANGED');
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.status).toBe('EXCHANGED');
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } })).status).toBe('EXCHANGED');
  });
});

describe('exchange cancellation', () => {
  it('returns the linked units to Delivered when the exchange order is cancelled', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));

    await cancelExchangeOrder(admin, created.orderId, 'Customer changed their mind');

    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.status).toBe('DELIVERED');
    expect(line.exchangedQuantity).toBe(0);
    const original = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(original.internalStatus).toBe('DELIVERED');
    const link = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } });
    expect(link.status).toBe('CANCELLED');
    expect(link.reversalReason).toBe('Customer changed their mind');
  });

  it('refuses the reverse receipt once the returned goods were inspected', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));

    // The original goods came back (10.3) and were inspected as damaged.
    await receiveExchangeGoods(admin, { linkIds: linked.linkIds });
    await inspectReturnLines(admin, { orderId: order.id, orderLineId: order.lineId, restocked: 0, damaged: 1, note: 'torn' });

    await expect(cancelExchangeOrder(admin, created.orderId, 'Too late now')).rejects.toMatchObject({ code: 'EXCHANGE_GOODS_INSPECTED' });
  });

  it('refuses to cancel an exchange that already completed', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));
    await changeInternalStatus(admin, { orderId: created.orderId, status: 'CONFIRMED', reason: 'confirmed' });
    await changeInternalStatus(admin, { orderId: created.orderId, status: 'DISPATCHED', reason: 'dispatched' });
    await changeInternalStatus(admin, { orderId: created.orderId, status: 'DELIVERED', reason: 'delivered' });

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
  it('summarises what can still be returned, inspected and refunded', async () => {
    const order = await makeOrder(3);
    await deliver(order.id);
    await recordCollectedAmount(admin, order.id, '1000.00', null);
    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1, damagedQuantity: 0 }],
      reasonKind: 'DEFECTIVE',
      note: null,
      receiveNow: true,
    });
    await recordRefund(
      admin,
      { orderId: order.id, amount: '200.00', method: 'CASH', reasonKind: 'RETURNED_ITEM', refundDate: null, note: null, orderLineId: null, overrideReason: null, idempotencyKey: undefined },
      { canOverride: false },
    );

    const context = await getReturnContext(order.id);
    expect(context.lines[0].returnable).toBe(2);
    expect(context.pendingInspection).toBe(1);
    expect(context.refundable.toFixed(2)).toBe('800.00');
    expect(context.canStartReturn).toBe(true);
    expect(context.canRefund).toBe(true);
  });
});

describe('spec 9.2 — partial quantities split the line', () => {
  it('keeps the rest of the line Delivered and moves only the returned units', async () => {
    const order = await makeOrder(4);
    await deliver(order.id);
    const original = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(original.lineTotal.toString()).toBe('4000');

    const split = await splitLineForReturn(admin, { orderId: order.id, orderLineId: order.lineId, quantity: 1 });
    expect(split.splitLineId).toBeTruthy();

    const kept = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    const moved = await prisma.orderLine.findUniqueOrThrow({ where: { id: split.splitLineId! } });
    expect(kept.quantity).toBe(3);
    expect(kept.status).toBe('DELIVERED');
    expect(kept.lineTotal.toString()).toBe('3000');
    expect(moved.quantity).toBe(1);
    expect(moved.lineTotal.toString()).toBe('1000');
    expect(moved.sourceOrderLineId).toBe(kept.id);
    expect(moved.splitFromPosition).toBe(1);
    // The order total is unchanged: the split divides, never re-prices.
    expect(kept.lineTotal.plus(moved.lineTotal).toString()).toBe(original.lineTotal.toString());

    await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: moved.id, quantity: 1, damagedQuantity: 0 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
      receiveNow: false,
    });
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: moved.id } })).status).toBe('RETURN_PROCESSING');
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: kept.id } })).status).toBe('DELIVERED');
  });
});

describe('spec 9.3 — mark returned', () => {
  it('puts the units into pending inspection with a Return Receipt movement', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    const created = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 2, damagedQuantity: 0 }],
      reasonKind: 'COURIER_RETURN',
      note: null,
      receiveNow: false,
    });
    const result = await markReturned(admin, { returnEntryIds: [created.entryIds[0]], receivedDate: '2026-12-01' });
    expect(result.units).toBe(2);

    expect((await balanceOf()).pendingInspection).toBe(2);
    const entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: created.entryIds[0] } });
    expect(entry.status).toBe('PENDING_INSPECTION');
    // Stored as the start of 1 December in the business timezone (Asia/Dhaka).
    expect(entry.receivedAt?.toISOString()).toBe('2026-11-30T18:00:00.000Z');
    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { referenceType: 'ReturnEntry', referenceId: entry.id, movementType: 'RETURN_RECEIPT' } });
    expect(movement.bucket).toBe('PENDING_INSPECTION');
    expect(movement.quantity).toBe(2);
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.pendingInspectionQuantity).toBe(2);
    expect(line.inspectionStatus).toBe('PENDING');
    await expect(markReturned(admin, { returnEntryIds: [entry.id] })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('spec 9.4 — inspection outcomes', () => {
  it('restocking reverses the cost, damaging keeps it as a loss', async () => {
    const returned = await makeOrder(2);
    await deliver(returned.id);
    const damagedOrder = await makeOrder(1);
    await deliver(damagedOrder.id);

    const a = await createReturn(admin, { orderId: returned.id, lines: [{ orderLineId: returned.lineId, quantity: 2, damagedQuantity: 0 }], reasonKind: 'WRONG_SIZE', note: null, receiveNow: true });
    const b = await createReturn(admin, { orderId: damagedOrder.id, lines: [{ orderLineId: damagedOrder.lineId, quantity: 1, damagedQuantity: 0 }], reasonKind: 'DEFECTIVE', note: null, receiveNow: true });
    void a;
    void b;

    await inspectReturnLines(admin, { orderId: returned.id, orderLineId: returned.lineId, restocked: 2, damaged: 0, note: null });
    await inspectReturnLines(admin, { orderId: damagedOrder.id, orderLineId: damagedOrder.lineId, restocked: 0, damaged: 1, note: 'Torn' });

    // Restocked: the cost leaves the line so the profit report recovers it.
    const restocked = await prisma.orderLine.findUniqueOrThrow({ where: { id: returned.lineId } });
    expect(restocked.status).toBe('RETURNED');
    expect(restocked.productCostSnapshot).toBeNull();
    // Damaged: the cost stays, so it remains a loss.
    const damaged = await prisma.orderLine.findUniqueOrThrow({ where: { id: damagedOrder.lineId } });
    expect(damaged.status).toBe('DAMAGED');
    expect(damaged.productCostSnapshot?.toString()).toBe('600');

    // Every returned unit damaged makes the whole order Damaged; otherwise Returned.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: damagedOrder.id } })).internalStatus).toBe('DAMAGED');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: returned.id } })).internalStatus).toBe('RETURNED');
  });

  it('refuses inputs that do not add up to the pending quantity', async () => {
    const order = await makeOrder(2);
    await deliver(order.id);
    await createReturn(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 2, damagedQuantity: 0 }], reasonKind: 'DEFECTIVE', note: null, receiveNow: true });
    await expect(inspectReturnLines(admin, { orderId: order.id, orderLineId: order.lineId, restocked: 1, damaged: 0, note: null })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(inspectReturnLines(admin, { orderId: order.id, orderLineId: order.lineId, restocked: 1, damaged: 2, note: null })).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('spec 10.3 — receive exchanged goods', () => {
  it('quarantines the original item and lets inspection settle it', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, { orderId: order.id, lines: [{ orderLineId: order.lineId, quantity: 1 }], note: null, idempotencyKey: undefined });
    const created = await createExchangeOrder(admin, exchangeOrderInput(linked.linkIds));

    const before = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } });
    expect(before.goodsReceivedAt).toBeNull();

    const received = await receiveExchangeGoods(admin, { linkIds: linked.linkIds, receivedDate: null });
    expect(received.units).toBe(1);
    expect((await balanceOf()).pendingInspection).toBe(1);
    const link = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } });
    expect(link.goodsReceivedAt).not.toBeNull();
    expect(link.status).toBe('RECEIVED_BACK');
    expect(link.goodsReceivedByName).toBeTruthy();

    await inspectReturnLines(admin, { orderId: order.id, orderLineId: order.lineId, restocked: 1, damaged: 0, note: null });
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.pendingInspectionQuantity).toBe(0);
    // The exchange order is still alive; inspection settles the goods, not the sale.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: created.orderId } })).isExchange).toBe(true);
    await expect(receiveExchangeGoods(admin, { linkIds: linked.linkIds })).rejects.toMatchObject({ code: 'CONFLICT' });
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
    // 10.2: the exchange order is an ordinary order — it is confirmed, dispatched and delivered like any other.
    await changeInternalStatus(admin, { orderId: created.orderId, status: 'CONFIRMED', reason: 'Test confirm' });
    await changeInternalStatus(admin, { orderId: created.orderId, status: 'DISPATCHED', reason: 'Test dispatch' });
    await changeInternalStatus(admin, { orderId: created.orderId, status: 'DELIVERED', reason: 'Courier delivered' });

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
    for (const status of ['CONFIRMED', 'DISPATCHED', 'DELIVERED'] as const) {
      await changeInternalStatus(admin, { orderId: created2.orderId, status, reason: `Test ${status}` });
    }
    const done = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { lines: true } });
    expect(done.internalStatus).toBe('EXCHANGED');
    expect(done.lines.every((line) => line.status === 'EXCHANGED')).toBe(true);
  });
});
