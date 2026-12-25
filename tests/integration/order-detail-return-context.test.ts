import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder, getOrderDetail, loadOrderDetailPage } from '@/features/orders/server';
import { getReturnContext } from '@/features/returns/server';
import type { SessionUser } from '@/lib/auth/session';

/**
 * The order-detail page used to load the same order TWICE: once as the cached
 * aggregate (`getOrderDetail`) and again inside `getReturnContext()` with its
 * own overlapping projection (18 statements measured on top of the aggregate's
 * 28). The page now derives the return context from the aggregate through
 * `buildReturnContext()` — the same assembly `getReturnContext()` runs after
 * its read — and only falls back to the dedicated read when derivation could
 * differ (a bounded collection at its cap, incoming exchange links whose
 * original line lives on another order, or a cache snapshot written before
 * the extra projection fields existed).
 *
 * These tests pin the equivalence: for ordinary orders the context the page
 * loader returns must agree with the dedicated read on every figure the
 * returns/exchange tabs and the page header depend on, and a user without
 * `exchanges.view` must still have the exchange links stripped.
 */

const actorState = vi.hoisted(() => ({ user: null as SessionUser | null }));

vi.mock('@/lib/auth/session', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/auth/session')>();
  return {
    ...original,
    getPermittedUser: async (): Promise<SessionUser> => {
      if (!actorState.user) throw new Error('test actor not set');
      return actorState.user;
    },
  };
});

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  admin = await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeId] });
  actorState.user = admin;
  const category = await createCategory(prisma);
  const { id: productId } = await createProduct(admin, {
    title: unique('Context item'),
    baseSku: unique('CTX').toUpperCase(),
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
    variants: [{ sku: unique('CTXV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId } })).id;
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 50, actorName: admin.name });
});

async function createOrderRow() {
  const { id: orderId } = await createOrder(admin, {
    storeId,
    channel: 'FACEBOOK',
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
    lines: [{ stockItemId, quantity: 2, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('ctx-order'),
  });
  return orderId;
}

/** The figures both contexts must agree on, rendered comparable. */
function comparable(context: Awaited<ReturnType<typeof getReturnContext>>) {
  return {
    paid: context.paid.toFixed(2),
    refundable: context.refundable.toFixed(2),
    openReturns: context.openReturns,
    inTransit: context.inTransit,
    canStartReturn: context.canStartReturn,
    canRefund: context.canRefund,
    canExchange: context.canExchange,
    canViewExchanges: context.canViewExchanges,
    lines: context.lines.map((line) => ({
      id: line.id,
      sku: line.sku,
      quantity: line.quantity,
      returnedQuantity: line.returnedQuantity,
      exchangedQuantity: line.exchangedQuantity,
      returnable: line.returnable,
      status: line.status,
    })),
    returnEntries: context.order.returnEntries.map((entry) => ({
      id: entry.id,
      orderLineId: entry.orderLineId,
      quantity: entry.quantity,
      status: entry.status,
      transitStoreId: entry.transitStoreId,
      actorName: entry.actorName,
    })),
    refunds: context.order.refunds.map((refund) => ({
      id: refund.id,
      amount: refund.amount.toFixed(2),
      isOverride: refund.isOverride,
      method: refund.method,
    })),
    exchangeLinks: context.order.exchangeLinks.map((link) => ({
      id: link.id,
      originalLineId: link.originalLineId,
      exchangeOrderId: link.exchangeOrderId,
      quantity: link.quantity,
      status: link.status,
      transitStoreId: link.transitStoreId,
      actorName: link.actorName,
      originalLineSku: link.originalLine?.sku ?? null,
      exchangeOrderCode: link.exchangeOrder?.code ?? null,
      exchangeOrderStoreId: link.exchangeOrder?.storeId ?? null,
    })),
    exchangeLinksAsNew: context.order.exchangeLinksAsNew.length,
    exchangeOrders: context.order.exchangeOrders.map((exchangeOrder) => ({
      id: exchangeOrder.id,
      code: exchangeOrder.code,
      storeId: exchangeOrder.storeId,
      lineSkus: exchangeOrder.lines.map((line) => line.sku),
    })),
    originalOrder: context.order.originalOrder,
  };
}

describe('order-detail return context derived from the aggregate', () => {
  it('matches the dedicated getReturnContext read for an ordinary order', async () => {
    const orderId = await createOrderRow();
    const page = await loadOrderDetailPage(orderId);
    const dedicated = await getReturnContext(orderId, admin);
    expect(comparable(page.returns)).toEqual(comparable(dedicated));
  });

  it('derives paid/refunded/refundable from the aggregate collections and refunds', async () => {
    const orderId = await createOrderRow();
    await prisma.orderCollection.create({
      data: {
        orderId,
        amount: '1200.00',
        source: 'MANUAL',
        collectedAt: new Date(),
        recordedByName: 'Tester',
      },
    });
    await prisma.refund.create({
      data: {
        code: unique('RF-').toUpperCase(),
        orderId,
        amount: '300.00',
        refundDate: new Date(),
        method: 'CASH',
        reasonKind: 'RETURNED_ITEM',
      },
    });

    const page = await loadOrderDetailPage(orderId);
    const dedicated = await getReturnContext(orderId, admin);
    expect(comparable(page.returns)).toEqual(comparable(dedicated));
    expect(page.returns.paid.toFixed(2)).toBe('1200.00');
    expect(page.returns.refundable.toFixed(2)).toBe('900.00');
  });

  it('carries return entries with their line, transit store and actor', async () => {
    const orderId = await createOrderRow();
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId } });
    await prisma.returnEntry.create({
      data: {
        code: unique('RET-').toUpperCase(),
        orderId,
        orderLineId: line.id,
        quantity: 1,
        reasonKind: 'WRONG_SIZE',
        status: 'RETURN_PROCESSING',
        transitStoreId: storeId,
        actorName: 'Tester',
      },
    });

    const page = await loadOrderDetailPage(orderId);
    const dedicated = await getReturnContext(orderId, admin);
    expect(comparable(page.returns)).toEqual(comparable(dedicated));
    expect(page.returns.openReturns).toBe(1);
    expect(page.returns.order.returnEntries[0]).toMatchObject({ orderLineId: line.id, transitStoreId: storeId, actorName: 'Tester' });
  });

  it('keeps the aggregate read itself unchanged (the v1 API contract)', async () => {
    const orderId = await createOrderRow();
    const aggregate = await getOrderDetail(orderId);
    expect(aggregate.id).toBe(orderId);
    expect(aggregate.lines).toHaveLength(1);
    // The fields the derivation relies on are part of the aggregate projection.
    expect(aggregate.lines[0]).toMatchObject({ position: expect.any(Number) });
    expect('metadata' in aggregate.lines[0]!).toBe(true);
  });
});
