import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { testClient } from './setup';
import { createStore, createUserContext, createVariant, resetDatabase, stockIn } from '../helpers/factories';
import { createOrder, getOrderDetail, runOrderAction } from '@/features/orders/order-service';
import { actorFromUser, transitionOrderLines } from '@/features/orders/transition-service';
import { cancelExchange, completeExchange, createExchange } from '@/features/returns/exchange-service';
import { balancesForVariants } from '@/features/inventory/movement-service';
import type { SessionUser } from '@/lib/auth/session';

let user: SessionUser;
let storeId = '';
let variantId = '';

const actorOf = () => actorFromUser(user);

async function deliveredOrder(quantity = 2) {
  await stockIn(testClient, { variantId, storeId, quantity });
  const created = await createOrder(user, {
    storeId,
    channel: 'FACEBOOK',
    customerName: 'Returning Customer',
    lines: [{ variantId, quantity, unitPrice: '1000.00' }],
  });
  const detail = await getOrderDetail(created.id);
  const lineId = detail.lines[0].id;
  await runOrderAction(user, { orderId: created.id, action: 'confirm' });
  await testClient.orderLine.update({ where: { id: lineId }, data: { status: 'READY_TO_DISPATCH' } });
  await testClient.order.update({ where: { id: created.id }, data: { derivedStatus: 'READY_TO_DISPATCH' } });
  await runOrderAction(user, { orderId: created.id, action: 'dispatch' });
  await transitionOrderLines(actorOf(), [{ orderLineId: lineId, to: 'DELIVERED', quantity }]);
  return { orderId: created.id, lineId };
}

beforeAll(async () => {
  await resetDatabase(testClient);
  const store = await createStore(testClient);
  storeId = store.id;
  const { variant } = await createVariant(testClient);
  variantId = variant.id;
  user = await createUserContext(testClient, {
    permissions: [
      'orders.view',
      'orders.create',
      'orders.status.confirm',
      'orders.status.dispatch',
      'orders.status.deliver',
      'orders.status.return_processing',
      'orders.status.return_received',
      'orders.status.damaged',
      'orders.status.lost',
      'orders.status.exchange_processing',
      'orders.status.exchanged',
      'exchanges.create',
      'exchanges.cancel',
      'exchanges.complete',
    ],
    storeIds: [storeId],
  });
});

beforeEach(async () => {
  await testClient.inventoryMovement.deleteMany({});
  await testClient.orderExchange.deleteMany({});
  await testClient.orderStatusHistory.deleteMany({});
  await testClient.orderLine.deleteMany({});
  await testClient.order.deleteMany({});
  await testClient.storeBalance.deleteMany({});
  await testClient.businessBalance.deleteMany({});
});

afterAll(async () => {
  await testClient.$disconnect();
});

describe('returns through the Return & Delivery tab', () => {
  it('moves COMPLETE -> INCOMING_TRANSIT -> ON_HAND for a returned item', async () => {
    const { orderId, lineId } = await deliveredOrder(2);
    let balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeId].COMPLETE).toBe(2);

    await transitionOrderLines(actorOf(), [{ orderLineId: lineId, to: 'RETURN_PROCESSING', quantity: 1 }]);
    balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeId].COMPLETE).toBe(1);
    expect(balances.get(variantId)?.stores[storeId].INCOMING_TRANSIT).toBe(1);

    const detail = await getOrderDetail(orderId);
    const processing = detail.lines.find((line) => line.status === 'RETURN_PROCESSING')!;
    await transitionOrderLines(actorOf(), [{ orderLineId: processing.id, to: 'RETURNED', quantity: 1 }]);
    balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeId].ON_HAND).toBe(1);
    expect(balances.get(variantId)?.stores[storeId].INCOMING_TRANSIT).toBe(0);
    // Derived order status: delivered 1 + returned 1.
    const order = await testClient.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.derivedStatus).toBe('PARTIALLY_DELIVERED');
  });

  it('supports returning only part of a delivered quantity (split)', async () => {
    const { orderId, lineId } = await deliveredOrder(3);
    await transitionOrderLines(actorOf(), [{ orderLineId: lineId, to: 'RETURN_PROCESSING', quantity: 2 }]);
    const detail = await getOrderDetail(orderId);
    expect(detail.lines.reduce((sum, line) => sum + line.quantity, 0)).toBe(3);
    expect(detail.lines.find((line) => line.status === 'DELIVERED')?.quantity).toBe(1);
    expect(detail.lines.find((line) => line.status === 'RETURN_PROCESSING')?.quantity).toBe(2);
    const order = await testClient.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.derivedStatus).toBe('PD_PROCESSING');
  });

  it('records a lost return with the INCOMING_TRANSIT -> LOST movement', async () => {
    const { orderId, lineId } = await deliveredOrder(1);
    await transitionOrderLines(actorOf(), [{ orderLineId: lineId, to: 'RETURN_PROCESSING', quantity: 1 }]);
    const detail = await getOrderDetail(orderId);
    const processing = detail.lines.find((line) => line.status === 'RETURN_PROCESSING')!;
    await transitionOrderLines(actorOf(), [{ orderLineId: processing.id, to: 'LOST', quantity: 1 }]);
    const balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeId].LOST).toBe(1);
    const movement = await testClient.inventoryMovement.findFirst({ where: { fromBucket: 'INCOMING_TRANSIT', toBucket: 'LOST' } });
    expect(movement).not.toBeNull();
  });

  it('never allows return processing on a non-delivered line', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 1 });
    const created = await createOrder(user, {
      storeId,
      channel: 'FACEBOOK',
      customerName: 'Pending',
      lines: [{ variantId, quantity: 1, unitPrice: '1000.00' }],
    });
    const detail = await getOrderDetail(created.id);
    await expect(
      transitionOrderLines(actorOf(), [{ orderLineId: detail.lines[0].id, to: 'RETURN_PROCESSING', quantity: 1 }]),
    ).rejects.toThrow(/not an allowed transition/);
  });
});

describe('exchanges', () => {
  it('creates a linked exchange order, moves the original to EXCHANGE_PROCESSING and completes it', async () => {
    const { orderId, lineId } = await deliveredOrder(2);
    const replacement = await createVariant(testClient, { sellingPrice: '1200.00' });
    await stockIn(testClient, { variantId: replacement.variant.id, storeId, quantity: 5 });
    const exchange = await createExchange(user, {
      originalOrderId: orderId,
      originalLineId: lineId,
      quantity: 1,
      reason: 'Wrong size',
      replacementLines: [{ variantId: replacement.variant.id, quantity: 1, unitPrice: '1200.00' }],
    });
    let detail = await getOrderDetail(orderId);
    expect(detail.lines.find((line) => line.status === 'EXCHANGE_PROCESSING')?.quantity).toBe(1);
    expect(detail.lines.find((line) => line.status === 'DELIVERED')?.quantity).toBe(1);
    let balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeId].COMPLETE).toBe(1);
    expect(balances.get(variantId)?.stores[storeId].INCOMING_TRANSIT).toBe(1);
    const replacementOrder = await testClient.order.findUniqueOrThrow({ where: { id: exchange.replacementOrderId } });
    expect(replacementOrder.isExchange).toBe(true);
    expect(replacementOrder.code).not.toBe('');

    await completeExchange(user, { exchangeId: exchange.exchangeId });
    balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeId].ON_HAND).toBe(1);
    expect(balances.get(variantId)?.stores[storeId].INCOMING_TRANSIT).toBe(0);
    detail = await getOrderDetail(orderId);
    expect(detail.lines.find((line) => line.status === 'EXCHANGED')?.quantity).toBe(1);
    const record = await testClient.orderExchange.findUniqueOrThrow({ where: { id: exchange.exchangeId } });
    expect(record.status).toBe('COMPLETED');
  });

  it('restores the original line to DELIVERED when the exchange is cancelled before completion', async () => {
    const { orderId, lineId } = await deliveredOrder(1);
    const replacement = await createVariant(testClient);
    // Enough on hand for the replacement order to be created, booked and then
    // released again when the exchange is cancelled.
    await stockIn(testClient, { variantId: replacement.variant.id, storeId, quantity: 2 });
    const exchange = await createExchange(user, {
      originalOrderId: orderId,
      originalLineId: lineId,
      quantity: 1,
      replacementLines: [{ variantId: replacement.variant.id, quantity: 1, unitPrice: '1000.00' }],
    });
    await cancelExchange(user, { exchangeId: exchange.exchangeId, reason: 'Customer changed their mind' });
    const detail = await getOrderDetail(orderId);
    expect(detail.lines.find((line) => line.status === 'EXCHANGE_PROCESSING')).toBeUndefined();
    expect(detail.lines.find((line) => line.status === 'DELIVERED')?.quantity).toBe(1);
    const balances = await balancesForVariants([variantId]);
    expect(balances.get(variantId)?.stores[storeId].COMPLETE).toBe(1);
    expect(balances.get(variantId)?.stores[storeId].INCOMING_TRANSIT).toBe(0);
    const replacementOrder = await testClient.order.findUniqueOrThrow({ where: { id: exchange.replacementOrderId }, include: { lines: true } });
    expect(replacementOrder.lines.every((line) => line.status === 'CANCELLED')).toBe(true);
  });

  it('refuses exchanges on undelivered lines', async () => {
    await stockIn(testClient, { variantId, storeId, quantity: 1 });
    const created = await createOrder(user, {
      storeId,
      channel: 'FACEBOOK',
      customerName: 'Undelivered',
      lines: [{ variantId, quantity: 1, unitPrice: '1000.00' }],
    });
    const detail = await getOrderDetail(created.id);
    await expect(
      createExchange(user, {
        originalOrderId: created.id,
        originalLineId: detail.lines[0].id,
        quantity: 1,
        replacementLines: [{ variantId, quantity: 1, unitPrice: '1000.00' }],
      }),
    ).rejects.toMatchObject({ code: 'LINE_NOT_DELIVERED' });
  });

  it('cannot cancel a completed exchange', async () => {
    const { orderId, lineId } = await deliveredOrder(1);
    const replacement = await createVariant(testClient);
    await stockIn(testClient, { variantId: replacement.variant.id, storeId, quantity: 2 });
    const exchange = await createExchange(user, {
      originalOrderId: orderId,
      originalLineId: lineId,
      quantity: 1,
      replacementLines: [{ variantId: replacement.variant.id, quantity: 1, unitPrice: '1000.00' }],
    });
    await completeExchange(user, { exchangeId: exchange.exchangeId });
    await expect(cancelExchange(user, { exchangeId: exchange.exchangeId, reason: 'too late now' })).rejects.toMatchObject({
      code: 'EXCHANGE_COMPLETED',
    });
  });
});
