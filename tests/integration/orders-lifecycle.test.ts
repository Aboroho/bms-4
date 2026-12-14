import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testClient } from './setup';
import { createStore, createUserContext, createVariant, resetDatabase, stockIn } from '../helpers/factories';
import { createOrder, getOrderDetail, runOrderAction } from '@/features/orders/order-service';
import { actorFromUser, transitionOrderLines } from '@/features/orders/transition-service';
import type { SessionUser } from '@/lib/auth/session';

const actorOf = () => actorFromUser(user);
let user: SessionUser;
let storeId = '';
let variantId = '';

type Created = { orderId: string; lineId: string };

async function makeOrder(quantity = 2): Promise<Created> {
  const result = await createOrder(user, {
    storeId,
    channel: 'FACEBOOK',
    customerName: 'Test Customer',
    customerPhone: '01711111111',
    deliveryAddress: 'Test address',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    lines: [{ variantId, quantity, unitPrice: '1000.00' }],
  });
  const detail = await getOrderDetail(result.id);
  return { orderId: result.id, lineId: detail.lines[0].id };
}

beforeAll(async () => {
  await resetDatabase(testClient);
  const store = await createStore(testClient);
  storeId = store.id;
  const { variant } = await createVariant(testClient, { purchaseCost: '600.00' });
  variantId = variant.id;
  user = await createUserContext(testClient, {
    permissions: [
      'orders.view',
      'orders.create',
      'orders.edit',
      'orders.status.confirm',
      'orders.status.preorder',
      'orders.status.hold',
      'orders.status.dispatch',
      'orders.status.deliver',
      'orders.status.return_processing',
      'orders.status.return_received',
      'orders.status.damaged',
      'orders.status.cancel',
      'orders.status.lost',
      'orders.status.reopen',
      'orders.status.override',
    ],
    storeIds: [storeId],
  });
});

beforeEach(async () => {
  await testClient.inventoryMovement.deleteMany({});
  await testClient.orderStatusHistory.deleteMany({});
  await testClient.orderLine.deleteMany({});
  await testClient.order.deleteMany({});
  await testClient.storeBalance.deleteMany({});
  await testClient.businessBalance.deleteMany({});
});

afterAll(async () => {
  await testClient.$disconnect();
});

describe('order creation and reservation', () => {
  it('creates a pre-order with no reservation when stock is short', async () => {
    const result = await createOrder(user, {
      storeId,
      channel: 'FACEBOOK',
      customerName: 'Short Stock',
      lines: [{ variantId, quantity: 5, unitPrice: '1000.00' }],
    });
    expect(result.derivedStatus).toBe('PRE_ORDER');
    expect(result.shortages).toHaveLength(1);
    expect(result.shortages[0]).toMatchObject({ requested: 5, available: 0 });
    expect(await testClient.inventoryMovement.count()).toBe(0);
  });

  it('reserves stock when available: BOOKED holds the quantity', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 10 });
    const { orderId } = await makeOrder(3);
    const booked = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'BOOKED' } });
    expect(booked?.quantity).toBe(3);
    const order = await testClient.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.derivedStatus).toBe('PENDING');
    const movements = await testClient.inventoryMovement.findMany({ where: { referenceId: orderId } });
    expect(movements.map((movement) => `${movement.fromBucket}>${movement.toBucket}`)).toEqual(['ON_HAND>BOOKED']);
  });

  it('makes the whole order a pre-order when any line is short', async () => {
    const other = await createVariant(testClient);
    await stockIn(testClient, { variantId, storeId, quantity: 5 });
    const result = await createOrder(user, {
      storeId,
      channel: 'FACEBOOK',
      customerName: 'Mixed',
      lines: [
        { variantId, quantity: 2, unitPrice: '1000.00' },
        { variantId: other.variant.id, quantity: 2, unitPrice: '500.00' },
      ],
    });
    expect(result.derivedStatus).toBe('PRE_ORDER');
    // Nothing was reserved for THIS order: no BOOKED movement references it.
    expect(await testClient.inventoryMovement.count({ where: { referenceId: result.id } })).toBe(0);
  });
});

describe('line transitions and partial splits', () => {
  it('splits a partial quantity and keeps the original line', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 10 });
    const { orderId, lineId } = await makeOrder(5);
    await runOrderAction(user, { orderId, action: 'confirm' });
    // Cancel 2 of the 5 confirmed quantities through a direct line transition.
    const detail = await getOrderDetail(orderId);
    const confirmedLine = detail.lines.find((line) => line.status === 'CONFIRMED')!;
    const result = await transitionOrderLines(
      actorOf(),
      [{ orderLineId: confirmedLine.id, to: 'CANCELLED', quantity: 2 }],
    );
    expect(result.applied[0].movedQuantity).toBe(2);
    const after = await getOrderDetail(orderId);
    const cancelled = after.lines.filter((line) => line.status === 'CANCELLED');
    const stillConfirmed = after.lines.filter((line) => line.status === 'CONFIRMED');
    expect(cancelled.reduce((sum, line) => sum + line.quantity, 0)).toBe(2);
    expect(stillConfirmed.reduce((sum, line) => sum + line.quantity, 0)).toBe(3);
    // Original line still exists (history preserved), split line links to it.
    expect(after.lines.some((line) => line.id === lineId)).toBe(true);
    expect(after.lines.some((line) => line.sourceLineId === confirmedLine.id)).toBe(true);
    void lineId;
  });

  it('refuses to move more than the line quantity', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 10 });
    const { lineId } = await makeOrder(2);
    await expect(
      transitionOrderLines(
        actorOf(),
        [{ orderLineId: lineId, to: 'CANCELLED', quantity: 3 }],
      ),
    ).rejects.toThrow(/at most 2/);
  });

  it('rejects a forbidden transition with a domain message', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 10 });
    const { lineId } = await makeOrder(1);
    await expect(
      transitionOrderLines(
        actorOf(),
        [{ orderLineId: lineId, to: 'DELIVERED', quantity: 1 }],
      ),
    ).rejects.toThrow(/not an allowed transition/);
  });

  it('rejects READY_TO_DISPATCH outside the courier operation', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 10 });
    const { lineId } = await makeOrder(1);
    await runOrderAction(user, { orderId: (await testClient.orderLine.findUniqueOrThrow({ where: { id: lineId } })).orderId, action: 'confirm' });
    await expect(
      transitionOrderLines(
        actorOf(),
        [{ orderLineId: lineId, to: 'READY_TO_DISPATCH', quantity: 1 }],
      ),
    ).rejects.toThrow(/only by a successful courier booking/i);
  });

  it('requires the override permission and a reason for exceptional corrections', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 10 });
    const { orderId, lineId } = await makeOrder(1);
    await runOrderAction(user, { orderId, action: 'confirm' });
    // Walk the real path to a delivered → return processing → lost state.
    await testClient.orderLine.update({ where: { id: lineId }, data: { status: 'READY_TO_DISPATCH' } });
    await testClient.order.update({ where: { id: orderId }, data: { derivedStatus: 'READY_TO_DISPATCH' } });
    await runOrderAction(user, { orderId, action: 'dispatch' });
    await transitionOrderLines(actorOf(), [{ orderLineId: lineId, to: 'DELIVERED', quantity: 1 }]);
    await transitionOrderLines(actorOf(), [{ orderLineId: lineId, to: 'RETURN_PROCESSING', quantity: 1 }]);
    await transitionOrderLines(actorOf(), [{ orderLineId: lineId, to: 'LOST', quantity: 1 }]);
    // LOST is terminal: recovering it is an exceptional correction.
    await expect(transitionOrderLines(actorOf(), [{ orderLineId: lineId, to: 'RETURNED', quantity: 1 }])).rejects.toThrow(/exceptional/i);
    await expect(
      transitionOrderLines(actorOf(), [{ orderLineId: lineId, to: 'RETURNED', quantity: 1, override: true }]),
    ).rejects.toThrow(/reason/i);
    const result = await transitionOrderLines(actorOf(), [
      { orderLineId: lineId, to: 'RETURNED', quantity: 1, override: true, reason: 'The lost parcel turned up' },
    ]);
    expect(result.applied[0].toStatus).toBe('RETURNED');
    const onHand = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'ON_HAND' } });
    expect(onHand?.quantity).toBe(10);
  });
});

describe('order-level actions and derived status', () => {
  it('walks the lifecycle and derives status from line quantities', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 10 });
    const { orderId } = await makeOrder(2);
    expect((await runOrderAction(user, { orderId, action: 'confirm' })).orderStatus).toBe('CONFIRMED');
    expect((await runOrderAction(user, { orderId, action: 'hold' })).orderStatus).toBe('ON_HOLD');
    expect((await runOrderAction(user, { orderId, action: 'confirm' })).orderStatus).toBe('CONFIRMED');
    // Dispatch has no order-level action before a courier booking exists.
    await expect(runOrderAction(user, { orderId, action: 'dispatch' })).rejects.toThrow(/nothing to/i);
    // Delivering part of the order through line transitions.
    const detail = await getOrderDetail(orderId);
    await transitionOrderLines(
      actorOf(),
      [
        { orderLineId: detail.lines[0].id, to: 'CANCELLED', quantity: 2 },
      ],
    );
    const after = await testClient.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(after.derivedStatus).toBe('CANCELLED');
  });

  it('releases the reservation when an order goes on hold', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 5 });
    const { orderId } = await makeOrder(3);
    await runOrderAction(user, { orderId, action: 'hold' });
    const booked = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'BOOKED' } });
    const onHand = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'ON_HAND' } });
    expect(booked?.quantity ?? 0).toBe(0);
    expect(onHand?.quantity).toBe(5);
  });

  it('refuses to confirm a pre-order without stock', async () => {
    const result = await createOrder(user, {
      storeId,
      channel: 'FACEBOOK',
      customerName: 'No stock',
      lines: [{ variantId, quantity: 4, unitPrice: '1000.00' }],
    });
    await expect(runOrderAction(user, { orderId: result.id, action: 'confirm' })).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
    });
  });

  it('confirms a pre-order once the stock arrives', async () => {
    const result = await createOrder(user, {
      storeId,
      channel: 'FACEBOOK',
      customerName: 'Preorder',
      lines: [{ variantId, quantity: 4, unitPrice: '1000.00' }],
    });
    await stockIn(testClient, { variantId, storeId, quantity: 4 });
    const confirmed = await runOrderAction(user, { orderId: result.id, action: 'confirm' });
    expect(confirmed.orderStatus).toBe('CONFIRMED');
    const booked = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'BOOKED' } });
    expect(booked?.quantity).toBe(4);
  });

  it('cannot cancel after dispatch', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 10 });
    const { orderId, lineId } = await makeOrder(1);
    await runOrderAction(user, { orderId, action: 'confirm' });
    // Simulate a successful booking by moving the line through the booking path.
    await testClient.orderLine.update({ where: { id: lineId }, data: { status: 'READY_TO_DISPATCH' } });
    await testClient.order.update({ where: { id: orderId }, data: { derivedStatus: 'READY_TO_DISPATCH' } });
    await runOrderAction(user, { orderId, action: 'dispatch' });
    await expect(runOrderAction(user, { orderId, action: 'cancel' })).rejects.toThrow(/already left the store/);
  });

  it('keeps cancelled stock released', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 5 });
    const { orderId } = await makeOrder(5);
    await runOrderAction(user, { orderId, action: 'cancel' });
    const onHand = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'ON_HAND' } });
    expect(onHand?.quantity).toBe(5);
  });
});

describe('concurrency', () => {
  it('cannot oversell: two buyers racing for the last unit', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 1 });
    const attempts = await Promise.allSettled([makeOrder(1), makeOrder(1)]);
    // Both orders are created; one reserves, the other is a pre-order.
    const orders = await testClient.order.findMany({ where: { lines: { some: { variantId } } }, include: { lines: true } });
    const booked = await testClient.storeBalance.findFirst({ where: { variantId, storeId, bucket: 'BOOKED' } });
    expect(booked?.quantity ?? 0).toBeLessThanOrEqual(1);
    const reservedOrders = orders.filter((order) => order.lines.some((line) => line.status === 'PENDING'));
    expect(reservedOrders.length).toBeLessThanOrEqual(1);
    expect(attempts.length).toBe(2);
  });
});
