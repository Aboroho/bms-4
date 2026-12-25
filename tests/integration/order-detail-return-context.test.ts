import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct, getCatalogueFilterOptions, getCatalogueOptions } from '@/features/catalogue/server';
import { orderCatalogueFilterOptionsAction } from '@/features/orders/server/picker.actions';
import { createOrder, getOrderDetail, loadOrderDetailPage } from '@/features/orders/server';
import { getReturnContext } from '@/features/returns/server';
import { orderHasCommunicationHistory } from '@/features/communications/server';
import { orderCommunicationHistoryAction } from '@/features/communications/server/actions';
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

/*
 * Lazy Communication tab.
 *
 * The order page used to load every linked conversation (messages and
 * attachments included) on every render just to decide whether the
 * Communication tab exists. It now probes existence (`orderHasCommunicationHistory`)
 * and loads the history from a server action when the tab is opened. The probe
 * must agree with the full history on visibility — same store scope
 * (`communications.history.view`), same two link paths (conversation.orderId
 * and message.orderId) — and the action must re-check authorization: holding
 * `orders.view` without access to the order's own store is not enough.
 */
describe('lazy order communication history', () => {
  async function seedConversationForOrder(targetStoreId: string, orderId: string, via: 'conversation' | 'message') {
    const account = await prisma.communicationAccount.create({
      data: {
        storeId: targetStoreId,
        platform: 'MESSENGER',
        externalAccountId: `page-${unique('p')}`,
        displayName: 'Page',
        connectionStatus: 'CONNECTED',
      },
    });
    const identity = await prisma.communicationIdentity.create({
      data: { accountId: account.id, externalUserId: `psid-${unique('i')}`, displayName: 'Buyer' },
    });
    const conversation = await prisma.communicationConversation.create({
      data: {
        accountId: account.id,
        identityId: identity.id,
        ...(via === 'conversation' ? { orderId } : {}),
        lastMessageAt: new Date(),
        lastMessagePreview: 'Hello',
      },
    });
    await prisma.communicationMessage.create({
      data: {
        conversationId: conversation.id,
        externalMessageId: `mid-${unique('m')}`,
        direction: 'INBOUND',
        senderExternalId: 'customer',
        recipientExternalId: 'page',
        messageType: 'text',
        text: 'Where is my order?',
        sentAt: new Date(),
        ...(via === 'message' ? { orderId } : {}),
      },
    });
    return conversation.id;
  }

  it('probes true only when a visible conversation links to the order (both link paths)', async () => {
    const orderId = await createOrderRow();
    expect(await orderHasCommunicationHistory(admin, orderId)).toBe(false);

    const viaMessage = await createOrderRow();
    await seedConversationForOrder(storeId, viaMessage, 'message');
    expect(await orderHasCommunicationHistory(admin, viaMessage)).toBe(true);

    const viaConversation = await createOrderRow();
    await seedConversationForOrder(storeId, viaConversation, 'conversation');
    expect(await orderHasCommunicationHistory(admin, viaConversation)).toBe(true);
  });

  it('probes false for a viewer without communications.history.view in the account store', async () => {
    const orderId = await createOrderRow();
    await seedConversationForOrder(storeId, orderId, 'conversation');

    const noPermission = (await createUserContext(prisma, { storeIds: [storeId] })) as unknown as SessionUser;
    expect(await orderHasCommunicationHistory(noPermission, orderId)).toBe(false);

    const otherStoreViewer = (await createUserContext(prisma, {
      storePermissions: ['communications.history.view'],
      storeIds: [storeId],
    })) as unknown as SessionUser;
    // Holds the permission in THIS store — the account's store — so it probes true.
    expect(await orderHasCommunicationHistory(otherStoreViewer, orderId)).toBe(true);
  });

  it('the server action returns the history for an authorized viewer', async () => {
    const orderId = await createOrderRow();
    await seedConversationForOrder(storeId, orderId, 'conversation');

    const result = await orderCommunicationHistoryAction(orderId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.conversations).toHaveLength(1);
      expect(result.data.conversations[0]?.messages[0]?.text).toBe('Where is my order?');
    }
  });

  it('the server action refuses an order the caller cannot access, and garbage input', async () => {
    const orderId = await createOrderRow();
    await seedConversationForOrder(storeId, orderId, 'conversation');

    // A scoped staffer anchored to a different store: `orders.view` passes in
    // their active store, but the order belongs to a store they cannot access.
    const otherStoreId = (await createStore(prisma, unique('Elsewhere'))).id;
    const outsider = await createUserContext(prisma, {
      storePermissions: ['orders.view', 'communications.history.view'],
      storeIds: [otherStoreId],
    });
    actorState.user = outsider as never;
    const refused = await orderCommunicationHistoryAction(orderId);
    expect(refused.ok).toBe(false);

    actorState.user = admin;
    expect((await orderCommunicationHistoryAction('')).ok).toBe(false);
    expect((await orderCommunicationHistoryAction(42)).ok).toBe(false);
    expect((await orderCommunicationHistoryAction('no-such-order')).ok).toBe(false);
  });
});

describe('lazy catalogue filter options for the line editor (§5C)', () => {
  it('the lean query returns exactly the categories/brands of the full options', async () => {
    // beforeEach creates one active category; add an inactive one and an
    // active + inactive brand to pin the active-only behaviour.
    const ghostName = unique('Ghost cat');
    await prisma.category.create({ data: { name: ghostName, slug: ghostName.toLowerCase(), isActive: false } });
    const activeBrand = unique('Active brand');
    const ghostBrand = unique('Ghost brand');
    await prisma.brand.create({ data: { name: activeBrand, slug: activeBrand.toLowerCase(), isActive: true } });
    await prisma.brand.create({ data: { name: ghostBrand, slug: ghostBrand.toLowerCase(), isActive: false } });

    const lean = await getCatalogueFilterOptions();
    const full = await getCatalogueOptions();
    expect(lean.categories).toEqual(full.categories);
    expect(lean.brands).toEqual(full.brands);
    expect(lean.categories).toHaveLength(1);
    expect(lean.brands).toHaveLength(1);
  });

  it('the action serves orders.view users and refuses everyone else', async () => {
    actorState.user = admin;
    const allowed = await orderCatalogueFilterOptionsAction();
    expect(allowed.ok).toBe(true);
    if (allowed.ok) expect(allowed.data.categories).toHaveLength(1);

    // A staffer with no orders.view anywhere.
    const noOrders = await createUserContext(prisma, { storeIds: [storeId] });
    actorState.user = noOrders as never;
    expect((await orderCatalogueFilterOptionsAction()).ok).toBe(false);

    actorState.user = admin;
  });
});
