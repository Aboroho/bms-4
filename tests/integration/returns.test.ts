import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { withTransaction } from '@/lib/db-utils';
import { applyStockMovements, getAvailability } from '@/features/inventory/service';
import { changeInternalStatus, createOrder, recordCollectedAmount } from '@/features/orders/service';
import {
  cancelExchange,
  createExchangeOrder,
  createReturn,
  getReturnContext,
  inspectReturn,
  linkExchange,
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

    await inspectReturn(admin, { returnEntryId: entryId, restocked: 1, damaged: 0, note: null });
    expect((await balanceOf()).pendingInspection).toBe(1);
    let entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: entryId } });
    expect(entry.status).toBe('PARTIALLY_INSPECTED');

    await inspectReturn(admin, { returnEntryId: entryId, restocked: 0, damaged: 1, note: 'Torn' });
    const balance = await balanceOf();
    expect(balance.onHand).toBe(9);
    expect(balance.damaged).toBe(1);
    expect(balance.pendingInspection).toBe(0);

    entry = await prisma.returnEntry.findUniqueOrThrow({ where: { id: entryId } });
    expect(entry.status).toBe('INSPECTED');
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } });
    expect(line.inspectionStatus).toBe('INSPECTED');
    expect(line.restockedQuantity).toBe(1);
    expect(line.damagedQuantity).toBe(1);

    // Everything has been accounted for: no more inspection is possible.
    await expect(inspectReturn(admin, { returnEntryId: entryId, restocked: 1, damaged: 0, note: null })).rejects.toMatchObject({
      code: 'INSPECTION_EXCEEDS_QUANTITY',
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

describe('exchanges', () => {
  it('links an exchange, creates the replacement order and records the original goods coming back', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);

    const linked = await linkExchange(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      note: 'Size too small',
      idempotencyKey: undefined,
    });
    expect(linked.linkIds).toHaveLength(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('EXCHANGE_PROCESSING');
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } })).exchangedQuantity).toBe(1);

    const replacement = await createExchangeOrder(admin, {
      exchangeLinkId: linked.linkIds[0],
      stockItemId: replacementItemId,
      quantity: 1,
      unitPrice: '1000.00',
      deliveryCharge: '60.00',
      amountPaid: null,
      idempotencyKey: undefined,
    });
    expect(replacement.code).toMatch(/^ORD-/);

    const exchangeOrder = await prisma.order.findUniqueOrThrow({ where: { id: replacement.orderId } });
    expect(exchangeOrder.isExchange).toBe(true);
    expect(exchangeOrder.originalOrderId).toBe(order.id);
    // Same price both ways: the customer only owes the new delivery charge.
    expect(exchangeOrder.orderDiscountAmount.toString()).toBe('1000');
    expect(replacement.collectable).toBe('60.00');
    const link = await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } });
    expect(link.status).toBe('EXCHANGED');
    expect(link.exchangeOrderId).toBe(replacement.orderId);

    // The replacement is a normal order: it reserves its own stock.
    expect(await balanceOf(replacementItemId)).toMatchObject({ onHand: 10, reserved: 1 });
    // Creating a second replacement for the same link is refused.
    await expect(
      createExchangeOrder(admin, {
        exchangeLinkId: linked.linkIds[0],
        stockItemId: replacementItemId,
        quantity: 1,
        unitPrice: '1000.00',
        deliveryCharge: '60.00',
        amountPaid: null,
        idempotencyKey: undefined,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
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
});

describe('exchange pricing', () => {
  it('credits the original item and charges only the difference plus delivery', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      note: null,
      idempotencyKey: undefined,
    });
    const upgrade = await createExchangeOrder(admin, {
      exchangeLinkId: linked.linkIds[0],
      stockItemId: replacementItemId,
      quantity: 1,
      unitPrice: '1400.00',
      deliveryCharge: '60.00',
      amountPaid: null,
      idempotencyKey: undefined,
    });
    expect(upgrade.collectable).toBe('460.00');
    const exchangeOrder = await prisma.order.findUniqueOrThrow({ where: { id: upgrade.orderId } });
    expect(exchangeOrder.orderDiscountAmount.toString()).toBe('1000');
    expect(exchangeOrder.customerCollectable.toString()).toBe('460');
    // The replacement line keeps its own price so the catalogue value is auditable.
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: upgrade.orderId } });
    expect(line.unitPrice.toString()).toBe('1400');
  });

  it('refuses a cheaper replacement and points at a refund instead', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      note: null,
      idempotencyKey: undefined,
    });
    await expect(
      createExchangeOrder(admin, {
        exchangeLinkId: linked.linkIds[0],
        stockItemId: replacementItemId,
        quantity: 1,
        unitPrice: '700.00',
        deliveryCharge: '60.00',
        amountPaid: null,
        idempotencyKey: undefined,
      }),
    ).rejects.toMatchObject({ code: 'EXCHANGE_REFUND_NEEDED' });
    // Nothing was created or reserved.
    expect(await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } })).toMatchObject({ status: 'PROCESSING', exchangeOrderId: null });
    expect(await balanceOf(replacementItemId)).toMatchObject({ reserved: 0 });
  });
});

describe('cancelling an exchange', () => {
  it('releases the units so they can be returned again, and refuses an order that already has a replacement', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      note: null,
      idempotencyKey: undefined,
    });
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } })).exchangedQuantity).toBe(1);

    await cancelExchange(admin, linked.linkIds[0], 'Customer kept the item');
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: order.lineId } })).exchangedQuantity).toBe(0);
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: linked.linkIds[0] } })).status).toBe('CANCELLED');

    // The unit is available again, so a return can take it.
    const returned = await createReturn(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1, damagedQuantity: 0 }],
      reasonKind: 'WRONG_SIZE',
      note: null,
      receiveNow: true,
    });
    expect(returned.entryIds).toHaveLength(1);

    // A replacement order cannot be created from a cancelled link.
    await expect(
      createExchangeOrder(admin, {
        exchangeLinkId: linked.linkIds[0],
        stockItemId: replacementItemId,
        quantity: 1,
        unitPrice: '1000.00',
        deliveryCharge: '60.00',
        amountPaid: null,
        idempotencyKey: undefined,
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses to cancel an exchange that already has a replacement order', async () => {
    const order = await makeOrder(1);
    await deliver(order.id);
    const linked = await linkExchange(admin, {
      orderId: order.id,
      lines: [{ orderLineId: order.lineId, quantity: 1 }],
      note: null,
      idempotencyKey: undefined,
    });
    await createExchangeOrder(admin, {
      exchangeLinkId: linked.linkIds[0],
      stockItemId: replacementItemId,
      quantity: 1,
      unitPrice: '1000.00',
      deliveryCharge: '60.00',
      amountPaid: null,
      idempotencyKey: undefined,
    });
    await expect(cancelExchange(admin, linked.linkIds[0], 'Too late now')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('refuses an exchange on an order that was not delivered', async () => {
    const created = await createOrder(admin, {
      storeId,
      channel: 'FACEBOOK',
      orderDate: '',
      customerId: null,
      customerName: unique('Undelivered Buyer'),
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
      idempotencyKey: unique('exchange-undelivered'),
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
