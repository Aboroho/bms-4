import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createStore, resetDatabase, unique } from '../helpers/factories';
import { createTestClient } from './setup';

let prisma: PrismaClient;
let storeId: string;
let customerId: string;
let stockItemId: string;
let siteId: string | null = null;

async function makeOrder(overrides: { customerId?: string; storeId?: string; phone?: string; originalOrderId?: string } = {}) {
  return prisma.order.create({
    data: {
      code: unique('CACHE-ORDER').toUpperCase(),
      storeId: overrides.storeId ?? storeId,
      orderDate: new Date(),
      customerId: overrides.customerId ?? customerId,
      originalOrderId: overrides.originalOrderId,
      customerName: 'Cache Test Buyer',
      customerPhone: overrides.phone ?? '01712345678',
    },
    select: { id: true, code: true },
  });
}

async function generation(orderId: string) {
  return prisma.orderCacheOutbox.findUniqueOrThrow({
    where: { orderId },
    select: { generation: true, processedGeneration: true, isPending: true, isDeleted: true },
  });
}

async function expectGenerationAdvanced(orderId: string, previous: bigint) {
  const current = await generation(orderId);
  expect(current.generation).toBeGreaterThan(previous);
  expect(current.isPending).toBe(true);
  return current.generation;
}

beforeAll(async () => { prisma = createTestClient(); });
beforeEach(async () => {
  await resetDatabase(prisma);
  const store = await createStore(prisma);
  storeId = store.id;
  const customer = await prisma.customer.create({
    data: { code: unique('CUST').toUpperCase(), name: 'Cache Test Buyer', primaryPhone: '01712345678' },
  });
  customerId = customer.id;
  const category = await prisma.category.create({ data: { name: unique('Cache Category'), slug: unique('cache-cat') } });
  const product = await prisma.product.create({
    data: {
      title: 'Cache Test Item',
      slug: unique('cache-product'),
      baseSku: unique('CACHE-SKU').toUpperCase(),
      productType: 'REGULAR',
      categoryId: category.id,
      sellingPrice: '100.00',
    },
  });
  const stockItem = await prisma.stockItem.create({
    data: {
      sku: unique('CACHE-STOCK').toUpperCase(),
      productId: product.id,
      title: product.title,
      listPrice: '100.00',
      sellingPrice: '100.00',
    },
  });
  stockItemId = stockItem.id;
  const site = await prisma.ecommerceSite.create({ data: { name: unique('Cache Site'), slug: unique('cache-site') } });
  siteId = site.id;
});
afterEach(async () => {
  if (siteId) {
    await prisma.ecommerceOrder.deleteMany({ where: { siteId } });
    await prisma.ecommerceTrackingLog.deleteMany({ where: { siteId } });
    await prisma.ecommerceTrackingEvent.deleteMany({ where: { siteId } });
    await prisma.ecommerceSite.delete({ where: { id: siteId } });
    siteId = null;
  }
});
afterAll(async () => { await prisma.$disconnect(); });

describe('transactional order-cache invalidation outbox triggers', () => {
  it('covers order lines, status/delivery history, courier booking and webhooks, returns/refunds, and Ecommerce tracking', async () => {
    const order = await makeOrder();
    let before = (await generation(order.id)).generation;

    const line = await prisma.orderLine.create({
      data: {
        orderId: order.id,
        stockItemId,
        productTitle: 'Cache Test Item',
        sku: 'CACHE-TEST-ITEM',
        productType: 'REGULAR',
        listPrice: '100.00',
        quantity: 2,
        unitPrice: '100.00',
        lineTotal: '200.00',
      },
      select: { id: true },
    });
    before = await expectGenerationAdvanced(order.id, before);
    await prisma.orderLine.update({ where: { id: line.id }, data: { status: 'CONFIRMED', quantity: 1 } });
    before = await expectGenerationAdvanced(order.id, before);

    await prisma.orderStatusHistory.create({ data: { orderId: order.id, fromStatus: 'PENDING', toStatus: 'CONFIRMED', reason: 'test' } });
    before = await expectGenerationAdvanced(order.id, before);
    await prisma.orderDeliveryLog.create({ data: { orderId: order.id, event: 'COURIER_TRACKING_UPDATE', detail: 'test' } });
    before = await expectGenerationAdvanced(order.id, before);

    const consignment = await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'pathao',
        consignmentId: unique('CN'),
        recipientName: 'Test Buyer',
        recipientPhone: '01712345678',
        recipientAddress: 'Test Address',
        codAmount: '200.00',
      },
      select: { id: true },
    });
    before = await expectGenerationAdvanced(order.id, before);
    await prisma.courierConsignment.update({ where: { id: consignment.id }, data: { status: 'IN_TRANSIT' } });
    before = await expectGenerationAdvanced(order.id, before);
    const event = await prisma.courierEvent.create({
      data: {
        provider: 'pathao',
        providerEventId: unique('event'),
        orderId: order.id,
        eventType: 'status_update',
        normalizedStatus: 'IN_TRANSIT',
        payload: {},
      },
      select: { id: true },
    });
    before = await expectGenerationAdvanced(order.id, before);
    await prisma.courierEvent.update({ where: { id: event.id }, data: { processed: true, processedAt: new Date() } });
    before = await expectGenerationAdvanced(order.id, before);
    await prisma.courierStatusOverride.create({ data: { orderId: order.id, reason: 'test override' } });
    before = await expectGenerationAdvanced(order.id, before);

    const returnEntry = await prisma.returnEntry.create({
      data: {
        code: unique('RETURN').toUpperCase(),
        orderId: order.id,
        orderLineId: line.id,
        quantity: 1,
        reasonKind: 'OTHER',
      },
      select: { id: true },
    });
    before = await expectGenerationAdvanced(order.id, before);
    await prisma.returnEntry.update({ where: { id: returnEntry.id }, data: { status: 'RETURNED', note: 'received' } });
    before = await expectGenerationAdvanced(order.id, before);
    const refund = await prisma.refund.create({
      data: {
        code: unique('REFUND').toUpperCase(),
        orderId: order.id,
        orderLineId: line.id,
        amount: '25.00',
        refundDate: new Date(),
        method: 'CASH',
        reasonKind: 'OTHER',
      },
      select: { id: true },
    });
    before = await expectGenerationAdvanced(order.id, before);
    await prisma.refund.update({ where: { id: refund.id }, data: { amount: '30.00', note: 'adjusted' } });
    before = await expectGenerationAdvanced(order.id, before);

    const site = siteId!;
    await prisma.ecommerceOrder.create({ data: { siteId: site, orderId: order.id, externalOrderId: unique('external') } });
    before = await expectGenerationAdvanced(order.id, before);
    const trackingLog = await prisma.ecommerceTrackingLog.create({
      data: { siteId: site, orderId: order.id, sourceId: unique('track-log'), eventType: 'order.created', payload: {} },
      select: { id: true },
    });
    before = await expectGenerationAdvanced(order.id, before);
    await prisma.ecommerceTrackingLog.update({ where: { id: trackingLog.id }, data: { status: 'DELIVERED', deliveredAt: new Date() } });
    before = await expectGenerationAdvanced(order.id, before);
    const trackingEvent = await prisma.ecommerceTrackingEvent.create({
      data: {
        siteId: site,
        orderId: order.id,
        platform: 'meta',
        eventName: 'Purchase',
        eventId: unique('track-event'),
        payload: {},
      },
      select: { id: true },
    });
    before = await expectGenerationAdvanced(order.id, before);
    await prisma.ecommerceTrackingEvent.update({ where: { id: trackingEvent.id }, data: { status: 'DELIVERED', deliveredAt: new Date() } });
    before = await expectGenerationAdvanced(order.id, before);
    await prisma.ecommerceSite.update({ where: { id: site }, data: { name: 'Renamed Cache Site' } });
    await expectGenerationAdvanced(order.id, before);
  });

  it('invalidates both exchange orders, every payment-associated order, included customer/store changes, and deletion', async () => {
    const original = await makeOrder();
    const exchange = await makeOrder();
    const third = await makeOrder({ customerId: customerId });
    const line = await prisma.orderLine.create({
      data: {
        orderId: original.id,
        stockItemId,
        productTitle: 'Cache Test Item',
        sku: 'CACHE-TEST-ITEM',
        productType: 'REGULAR',
        listPrice: '100.00',
        quantity: 1,
        unitPrice: '100.00',
        lineTotal: '100.00',
      },
      select: { id: true },
    });
    const originalBeforeLink = (await generation(original.id)).generation;
    const exchangeBeforeLink = (await generation(exchange.id)).generation;
    const link = await prisma.exchangeLink.create({
      data: { originalOrderId: original.id, originalLineId: line.id, exchangeOrderId: exchange.id, quantity: 1 },
      select: { id: true },
    });
    const afterOriginalLink = await expectGenerationAdvanced(original.id, originalBeforeLink);
    const afterExchangeLink = await expectGenerationAdvanced(exchange.id, exchangeBeforeLink);
    await prisma.exchangeLink.update({ where: { id: link.id }, data: { status: 'EXCHANGED', acceptedAt: new Date() } });
    await expectGenerationAdvanced(original.id, afterOriginalLink);
    await expectGenerationAdvanced(exchange.id, afterExchangeLink);

    // The detail aggregate also embeds the linked replacement order and its
    // line summary, plus the original order's code in the replacement detail.
    const parentBeforeChild = (await generation(original.id)).generation;
    const nestedExchange = await makeOrder({ originalOrderId: original.id });
    let parentAfterChild = await expectGenerationAdvanced(original.id, parentBeforeChild);
    const replacementGeneration = (await generation(nestedExchange.id)).generation;
    await prisma.orderCollectable.upsert({
      where: { orderId: nestedExchange.id },
      create: { orderId: nestedExchange.id, amount: '125.00', computedAt: new Date() },
      update: { amount: '125.00', computedAt: new Date() },
    });
    await prisma.order.update({ where: { id: nestedExchange.id }, data: { updatedAt: new Date() } });
    await expectGenerationAdvanced(nestedExchange.id, replacementGeneration);
    parentAfterChild = await expectGenerationAdvanced(original.id, parentAfterChild);
    const nestedLine = await prisma.orderLine.create({
      data: {
        orderId: nestedExchange.id,
        stockItemId,
        productTitle: 'Cache Test Item',
        sku: 'CACHE-TEST-ITEM',
        productType: 'REGULAR',
        listPrice: '100.00',
        quantity: 1,
        unitPrice: '100.00',
        lineTotal: '100.00',
      },
      select: { id: true },
    });
    parentAfterChild = await expectGenerationAdvanced(original.id, parentAfterChild);
    await prisma.orderLine.update({ where: { id: nestedLine.id }, data: { status: 'CONFIRMED' } });
    await expectGenerationAdvanced(original.id, parentAfterChild);
    const childBeforeParentCode = (await generation(nestedExchange.id)).generation;
    await prisma.order.update({ where: { id: original.id }, data: { code: unique('CACHE-ORIGINAL').toUpperCase() } });
    await expectGenerationAdvanced(nestedExchange.id, childBeforeParentCode);

    const payment = await prisma.courierPayment.create({
      data: { storeId, provider: 'pathao', paymentId: unique('payment'), amount: '300.00' },
      select: { id: true },
    });
    let associationGeneration = (await generation(original.id)).generation;
    const originalAssociation = await prisma.orderPaymentAssociation.create({
      data: { orderId: original.id, courierPaymentId: payment.id, amount: '100.00' },
      select: { id: true },
    });
    associationGeneration = await expectGenerationAdvanced(original.id, associationGeneration);
    await prisma.orderPaymentAssociation.update({ where: { id: originalAssociation.id }, data: { amount: '90.00' } });
    await expectGenerationAdvanced(original.id, associationGeneration);

    const exchangeBeforeAssociation = (await generation(exchange.id)).generation;
    await prisma.orderPaymentAssociation.create({ data: { orderId: exchange.id, courierPaymentId: payment.id, amount: '100.00' } });
    await expectGenerationAdvanced(exchange.id, exchangeBeforeAssociation);
    const thirdBeforeAssociation = (await generation(third.id)).generation;
    await prisma.orderPaymentAssociation.create({ data: { orderId: third.id, courierPaymentId: payment.id, amount: '100.00' } });
    await expectGenerationAdvanced(third.id, thirdBeforeAssociation);
    const paymentGenerations = new Map([
      [original.id, (await generation(original.id)).generation],
      [exchange.id, (await generation(exchange.id)).generation],
      [third.id, (await generation(third.id)).generation],
    ]);
    await prisma.courierPayment.update({ where: { id: payment.id }, data: { status: 'CANCELLED_PAYMENT', amount: '0.00' } });
    for (const order of [original, exchange, third]) {
      await expectGenerationAdvanced(order.id, paymentGenerations.get(order.id)!);
    }

    const beforeCustomer = new Map<string, bigint>();
    for (const order of [original, exchange, third]) beforeCustomer.set(order.id, (await generation(order.id)).generation);
    await prisma.customer.update({ where: { id: customerId }, data: { name: 'Customer Renamed' } });
    for (const order of [original, exchange, third]) {
      await expectGenerationAdvanced(order.id, beforeCustomer.get(order.id)!);
    }

    const storeBefore = new Map<string, bigint>();
    for (const order of [original, exchange, third]) storeBefore.set(order.id, (await generation(order.id)).generation);
    await prisma.store.update({ where: { id: storeId }, data: { name: 'Store Renamed' } });
    for (const order of [original, exchange, third]) await expectGenerationAdvanced(order.id, storeBefore.get(order.id)!);

    // A separate, unlinked order exercises the tombstone path without unrelated
    // foreign-key restrictions on normal cancelled-order deletion workflows.
    const doomed = await makeOrder({ phone: '01812345678' });
    await prisma.order.delete({ where: { id: doomed.id } });
    const tombstone = await generation(doomed.id);
    expect(tombstone.isDeleted).toBe(true);
    expect(tombstone.isPending).toBe(true);
    expect(tombstone.generation).toBeGreaterThan(BigInt(0));

    expect(afterOriginalLink).toBeGreaterThan(originalBeforeLink);
  });
});
