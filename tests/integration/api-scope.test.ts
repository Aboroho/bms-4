import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { serializeSignedCookie } from 'better-call';
import { createTestClient } from './setup';
import { createCategory, createPurchaseMovementReference, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { handleApiV1Request } from '@/lib/api/v1/router';

const testRequestContext = vi.hoisted(() => ({
  headers: undefined as Headers | undefined,
  selectedStoreId: null as string | null,
}));

vi.mock('next/headers', () => ({
  headers: async () => testRequestContext.headers ?? new Headers(),
  cookies: async () => ({
    get: (name: string) =>
      name === 'bms_store' && testRequestContext.selectedStoreId
        ? { name, value: testRequestContext.selectedStoreId }
        : undefined,
  }),
}));

let prisma: PrismaClient;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  testRequestContext.headers = undefined;
  testRequestContext.selectedStoreId = null;
});

async function bearerFor(actor: Awaited<ReturnType<typeof createUserContext>>): Promise<string> {
  const token = unique('api-scope-session');
  await prisma.session.create({
    data: { id: unique('session'), token, userId: actor.id, expiresAt: new Date(Date.now() + 60_000) },
  });
  const secret = process.env.BETTER_AUTH_SECRET;
  expect(secret).toBeTruthy();
  return (await serializeSignedCookie('', token, secret!)).replace('=', '');
}

async function queryApi(operation: string, bearer: string, search = '', selectedStoreId: string | null = null): Promise<Response> {
  const authorization = `Bearer ${bearer}`;
  testRequestContext.headers = new Headers({ authorization });
  testRequestContext.selectedStoreId = selectedStoreId;
  return handleApiV1Request(
    new Request(`http://localhost/api/v1/queries/${operation}${search}`, { headers: { authorization } }),
    ['queries', ...operation.split('/')],
  );
}

async function makeProduct(admin: Awaited<ReturnType<typeof createUserContext>>) {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('API product'),
    baseSku: unique('API-SKU').toUpperCase(),
    productType: 'VARIANT',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: '100.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [{ sku: unique('API-VARIANT').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '100.00', cost: '40.00', isActive: true }],
  });
  const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
  return { id, stockItem };
}

async function makeOrder(storeId: string, stockItemId: string, customerId?: string | null) {
  return prisma.order.create({
    data: {
      code: unique('API-ORDER').toUpperCase(),
      storeId,
      orderDate: new Date('2026-12-01T00:00:00.000Z'),
      customerId: customerId ?? null,
      customerName: 'API Test Customer',
      customerPhone: '01712345678',
      status: 'DELIVERED',
      courierStatus: 'DELIVERED',
      collectable: { create: { amount: '100.00', computedAt: new Date('2026-12-01T00:00:00.000Z') } },
      collections: { create: { amount: '80.00', source: 'ONLINE', paymentMethod: 'BKASH', collectedAt: new Date('2026-12-01T00:00:00.000Z') } },
      lines: {
        create: {
          stockItemId,
          productTitle: 'API Test Product',
          sku: unique('API-LINE-SKU').toUpperCase(),
          productType: 'REGULAR',
          listPrice: '100.00',
          quantity: 1,
          unitPrice: '100.00',
          lineTotal: '100.00',
          productCostSnapshot: '40.00',
          status: 'DELIVERED',
        },
      },
    },
    select: { id: true, code: true },
  });
}

describe('v1 query store and financial visibility', () => {
  it('narrows product balances and movements to the selected store and redacts catalogue costs', async () => {
    const storeA = await createStore(prisma, 'API Store A');
    const storeB = await createStore(prisma, 'API Store B');
    const admin = await createUserContext(prisma, { isSuperAdmin: true });
    const product = await makeProduct(admin);
    const purchaseA = await createPurchaseMovementReference(prisma, {
      storeId: storeA.id,
      stockItemId: product.stockItem.id,
      quantity: 2,
    });
    const purchaseB = await createPurchaseMovementReference(prisma, {
      storeId: storeB.id,
      stockItemId: product.stockItem.id,
      quantity: 7,
    });

    // Ledger rows are per (item, bucket, store) now; stock-in writes the pair so
    // the movement history and the balance agree, exactly as production does.
    await prisma.inventoryBalance.createMany({
      data: [
        { stockItemId: product.stockItem.id, storeId: storeA.id, bucket: 'AVAILABLE', quantity: 2 },
        { stockItemId: product.stockItem.id, storeId: storeB.id, bucket: 'AVAILABLE', quantity: 7 },
      ],
    });
    await prisma.inventoryMovement.createMany({
      data: [
        {
          stockItemId: product.stockItem.id,
          sourceBucket: 'NULL',
          destinationBucket: 'AVAILABLE',
          destinationStoreId: storeA.id,
          quantity: 2,
          destinationAfter: 2,
          movementType: 'INVENTORY_ADJUSTMENT',
          referenceType: 'PURCHASE',
          referenceId: purchaseA.purchaseId,
          purchaseLineId: purchaseA.purchaseLineId,
          operationId: unique('op'),
          reason: 'A movement',
        },
        {
          stockItemId: product.stockItem.id,
          sourceBucket: 'NULL',
          destinationBucket: 'AVAILABLE',
          destinationStoreId: storeB.id,
          quantity: 7,
          destinationAfter: 7,
          movementType: 'INVENTORY_ADJUSTMENT',
          referenceType: 'PURCHASE',
          referenceId: purchaseB.purchaseId,
          purchaseLineId: purchaseB.purchaseLineId,
          operationId: unique('op'),
          reason: 'B movement',
        },
      ],
    });

    const actor = await createUserContext(prisma, {
      permissions: ['products.view', 'inventory.movements.view'],
      storeIds: [storeA.id, storeB.id],
    });
    const bearer = await bearerFor(actor);
    const params = new URLSearchParams({ id: product.id, store: storeA.id });
    const response = await queryApi('products', bearer, `?${params}`, storeA.id);
    expect(response.status).toBe(200);
    const body = await response.json();
    const data = body.data as {
      product: { variants: Array<{ stockItem: { currentCost: string | null } | null }> };
      balances: Array<{ storeId: string; onHand: number }>;
      scopedBalances: Array<{ storeId: string }>;
      totalStock: number;
      movements: Array<{ reason: string | null }>;
    };

    // Cost lives on the sellable stock item and is hidden from callers without
    // costs.view — the variant projection carries the same redacted value.
    expect(data.product.variants.map((variant) => variant.stockItem?.currentCost)).toEqual([null]);
    expect(data.balances.some((row) => row.storeId === storeA.id)).toBe(true);
    expect(data.balances.some((row) => row.storeId === storeB.id)).toBe(false);
    expect(data.scopedBalances.map((row) => row.storeId)).toEqual([storeA.id]);
    expect(data.totalStock).toBe(2);
    expect(data.movements.map((movement) => movement.reason)).toEqual(['A movement']);

    const catalogueOnly = await createUserContext(prisma, {
      permissions: ['products.view'],
      storeIds: [storeA.id],
    });
    const catalogueOnlyBearer = await bearerFor(catalogueOnly);
    const redactedResponse = await queryApi('products', catalogueOnlyBearer, `?id=${product.id}&store=${storeA.id}`, storeA.id);
    expect(redactedResponse.status).toBe(200);
    expect((await redactedResponse.json()).data.movements).toEqual([]);

    const movementDenied = await queryApi(
      'inventory/movements',
      catalogueOnlyBearer,
      `?storeId=${storeA.id}&stockItemId=${product.stockItem.id}`,
      storeA.id,
    );
    expect(movementDenied.status).toBe(403);

    const movementAllowed = await queryApi(
      'inventory/movements',
      bearer,
      `?storeId=${storeA.id}&stockItemId=${product.stockItem.id}`,
      storeA.id,
    );
    expect(movementAllowed.status).toBe(200);

    const adminBearer = await bearerFor(admin);
    const allStoresResponse = await queryApi('products', adminBearer, `?id=${product.id}&store=all`);
    expect(allStoresResponse.status).toBe(200);
    const allStoresData = (await allStoresResponse.json()).data as typeof data;
    expect(allStoresData.balances.some((row) => row.storeId === storeA.id)).toBe(true);
    expect(allStoresData.balances.some((row) => row.storeId === storeB.id)).toBe(true);
    expect(allStoresData.totalStock).toBe(9);
    expect(allStoresData.movements).toHaveLength(2);
  });

  it('scopes customer order history and hides order-history summaries without orders.view', async () => {
    const storeA = await createStore(prisma, 'Customer Store A');
    const storeB = await createStore(prisma, 'Customer Store B');
    const admin = await createUserContext(prisma, { isSuperAdmin: true });
    const product = await makeProduct(admin);
    const customer = await prisma.customer.create({ data: { code: unique('CUST').toUpperCase(), name: 'History Customer' } });
    const orderA = await makeOrder(storeA.id, product.stockItem.id, customer.id);
    await makeOrder(storeB.id, product.stockItem.id, customer.id);

    const scopedActor = await createUserContext(prisma, {
      permissions: ['customers.view', 'orders.view'],
      storeIds: [storeA.id, storeB.id],
    });
    const scopedBearer = await bearerFor(scopedActor);
    const params = new URLSearchParams({ id: customer.id, store: storeA.id });
    const scopedResponse = await queryApi('customers', scopedBearer, `?${params}`, storeA.id);
    expect(scopedResponse.status).toBe(200);
    const scopedBody = await scopedResponse.json();
    expect(scopedBody.data.orders.map((order: { id: string }) => order.id)).toEqual([orderA.id]);
    expect(scopedBody.data.customer.orderCount).toBe(1);

    const customerOnlyActor = await createUserContext(prisma, {
      permissions: ['customers.view'],
      storeIds: [storeA.id],
    });
    const customerOnlyBearer = await bearerFor(customerOnlyActor);
    const privateResponse = await queryApi('customers', customerOnlyBearer, `?id=${customer.id}`, storeA.id);
    expect(privateResponse.status).toBe(200);
    const privateBody = await privateResponse.json();
    expect(privateBody.data.orders).toEqual([]);
    expect(privateBody.data.customer.orderCount).toBeNull();
    expect(privateBody.data.customer.lastOrderAt).toBeNull();
  });

  it('checks store access for return and per-order profit detail, with costs gated by the appropriate permission', async () => {
    const storeA = await createStore(prisma, 'Detail Store A');
    const storeB = await createStore(prisma, 'Detail Store B');
    const admin = await createUserContext(prisma, { isSuperAdmin: true });
    const product = await makeProduct(admin);
    const order = await makeOrder(storeB.id, product.stockItem.id);

    const storeAActor = await createUserContext(prisma, {
      permissions: ['orders.view', 'reports.profit'],
      storeIds: [storeA.id],
    });
    const storeABearer = await bearerFor(storeAActor);
    const deniedReturn = await queryApi('orders/returns-context', storeABearer, `?orderId=${order.id}`);
    const deniedProfit = await queryApi('reports/order-profit', storeABearer, `?id=${order.id}`);
    expect(deniedReturn.status).toBe(403);
    expect(deniedProfit.status).toBe(403);

    // `reports.profit` declares an anyOf dependency: it must be paired with
    // exactly one report family, which the administrator (or here, the factory)
    // chooses explicitly. The chosen family is derived into the effective set,
    // while every other family stays denied.
    const storeBActor = await createUserContext(prisma, {
      permissions: ['orders.view', 'reports.profit'],
      dependencyChoices: { 'reports.profit': 'reports.financials.view' },
      storeIds: [storeB.id],
    });
    const storeBBearer = await bearerFor(storeBActor);
    const returnResponse = await queryApi('orders/returns-context', storeBBearer, `?orderId=${order.id}`);
    expect(returnResponse.status).toBe(200);
    const returnData = (await returnResponse.json()).data;
    // The order payload carries the authoritative collectable record, not a
    // denormalised money column.
    expect(returnData.order.collectable.amount).toBe('100');
    expect(returnData.paid).toBe('80');
    expect(returnData.order.lines[0].productCostSnapshot).toBeUndefined();
    expect(returnData.lines[0].lineTotal).toBe('100');

    // reports.profit is the explicit financial permission for this view; the
    // unrelated catalogue costs.view permission is not required by the app.
    const profitResponse = await queryApi('reports/order-profit', storeBBearer, `?id=${order.id}`);
    expect(profitResponse.status).toBe(200);
    const profitData = (await profitResponse.json()).data;
    expect(Number(profitData.totals.productCost)).toBe(40);
    expect(Number(profitData.lines[0].productCostSnapshot)).toBe(40);
  });

  it('accepts every advertised order-line and internal status and exposes current purchase/report filters', async () => {
    const store = await createStore(prisma, 'Filter Contract Store');
    const actor = await createUserContext(prisma, {
      permissions: ['orders.view', 'purchases.view', 'reports.sales.view', 'reports.purchases.view'],
      storeIds: [store.id],
    });
    const bearer = await bearerFor(actor);

    const derivedStatuses = await queryApi('orders', bearer, '?status=PD_PROCESSING,PX_PROCESSING', store.id);
    expect(derivedStatuses.status).toBe(200);
    for (const status of ['DISPATCHED', 'LOST']) {
      const lineStatus = await queryApi('orders', bearer, `?lineStatus=${status}`, store.id);
      expect(lineStatus.status).toBe(200);
    }

    const cancelledPurchase = await prisma.purchase.create({
      data: {
        code: unique('FILTER-PURCHASE').toUpperCase(),
        status: 'CANCELLED',
        storeId: store.id,
        purchaseDate: new Date(),
        cancelledAt: new Date(),
        cancelledByName: 'Test User',
        cancelReason: 'Cancelled fixture',
      },
      select: { id: true },
    });
    const purchases = await queryApi('purchases', bearer, '?status=CANCELLED', store.id);
    expect(purchases.status).toBe(200);
    expect((await purchases.json()).data.rows.map((row: { id: string }) => row.id)).toContain(cancelledPurchase.id);

    const reportOptions = await queryApi('reports/options', bearer, '', store.id);
    expect(reportOptions.status).toBe(200);
    expect((await reportOptions.json()).data.stockStatuses).toEqual(['LOW', 'OUT', 'BOOKED', 'IN_TRANSIT', 'DAMAGED']);
  });

  it('redacts purchase and receipt costs from detail queries without cost visibility', async () => {
    const store = await createStore(prisma, 'Purchase Cost Visibility Store');
    const admin = await createUserContext(prisma, { isSuperAdmin: true });
    const product = await makeProduct(admin);
    const stockItem = await prisma.stockItem.findUniqueOrThrow({
      where: { id: product.stockItem.id },
      select: { id: true, title: true, sku: true, variantLabel: true },
    });
    const purchase = await prisma.purchase.create({
      data: {
        code: unique('CVP').toUpperCase(),
        status: 'PARTIALLY_RECEIVED',
        storeId: store.id,
        purchaseDate: new Date(),
        declaredTotal: '100.00',
        extraCharge: '5.00',
        lines: {
          create: {
            stockItemId: stockItem.id,
            orderedQuantity: 3,
            receivedQuantity: 2,
            unitCost: '20.00',
            snapshotTitle: stockItem.title,
            snapshotSku: stockItem.sku,
            snapshotVariantLabel: stockItem.variantLabel,
          },
        },
      },
      select: { id: true },
    });
    const purchaseLine = await prisma.purchaseLine.findFirstOrThrow({ where: { purchaseId: purchase.id }, select: { id: true } });
    await prisma.purchaseReceipt.create({
      data: {
        code: unique('CVR').toUpperCase(),
        purchaseId: purchase.id,
        storeId: store.id,
        receivedAt: new Date(),
        lines: {
          create: {
            purchaseLineId: purchaseLine.id,
            stockItemId: stockItem.id,
            quantity: 2,
            unitCost: '22.00',
            lineTotal: '44.00',
            snapshotTitle: stockItem.title,
            snapshotSku: stockItem.sku,
          },
        },
      },
    });

    const viewer = await createUserContext(prisma, { permissions: ['purchases.view'], storeIds: [store.id] });
    const response = await queryApi('purchases', await bearerFor(viewer), `?id=${purchase.id}`);
    expect(response.status).toBe(200);
    const detail = (await response.json()).data;
    expect(detail.declaredTotal).toBeUndefined();
    expect(detail.extraCharge).toBeUndefined();
    expect(detail.lines[0].unitCost).toBeUndefined();
    // The current cost of the sellable item is redacted on the nested stock item.
    expect(detail.lines[0].stockItem.currentCost).toBeUndefined();
    // The variant row has no cost column any more; the item's cost is the one to
    // hide, and it must not reappear under any other name.
    expect(Object.keys(detail.lines[0].stockItem.variant)).not.toContain('cost');
    expect(detail.receipts[0].lines[0].unitCost).toBeUndefined();
    expect(detail.receipts[0].lines[0].lineTotal).toBeUndefined();
  });

  it('requires payments.view before returning courier settlement amounts', async () => {
    const store = await createStore(prisma, 'Payment Store');
    const payment = await prisma.courierPayment.create({
      data: {
        storeId: store.id,
        provider: 'API-test',
        paymentId: unique('PAYMENT').toUpperCase(),
        status: 'PAID',
        amount: '123.45',
        unallocatedAmount: '123.45',
        isVerified: true,
      },
    });

    const restrictedActor = await createUserContext(prisma, { storeIds: [store.id] });
    const restrictedBearer = await bearerFor(restrictedActor);
    const denied = await queryApi('payments', restrictedBearer, `?id=${payment.id}`, store.id);
    expect(denied.status).toBe(403);

    const financeActor = await createUserContext(prisma, { permissions: ['payments.view'], storeIds: [store.id] });
    const financeBearer = await bearerFor(financeActor);
    const allowed = await queryApi('payments', financeBearer, `?id=${payment.id}`, store.id);
    expect(allowed.status).toBe(200);
    expect(Number((await allowed.json()).data.amount)).toBe(123.45);
  });
});
