import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from '../integration/setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { createOrder, listOrders, listOrdersForCards, orderStatusCountsFor } from '@/features/orders/server';
import { listCustomers } from '@/features/customers/server';
import { listCourierPayments } from '@/features/payments/server';
import { getAvailabilityForStores } from '@/features/inventory/server';
import { getRequestProfileSnapshot, profileOperation } from '@/lib/db-query-profiler';

/**
 * Stage 11 performance budgets.
 *
 * These are not unit tests for behaviour (the integration suite covers that):
 * they assert that hot read paths keep their database round-trip count bounded
 * and finish inside a deliberately generous wall-clock budget, so an N+1 or an
 * unbounded read cannot land silently. Budgets are query counts first, time
 * second, and never tight millisecond thresholds.
 */

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let secondStoreId: string;
let stockItemId: string;

const ORDER_COUNT = 120;

async function latestProfile() {
  const [profile] = getRequestProfileSnapshot(1);
  if (!profile) throw new Error('No request profile was recorded');
  // Visible in CI logs: query count and elapsed time per measured operation.
  console.info(`[perf-budget] ${profile.label} queries=${profile.queryCount} dbMs=${profile.queryMs} totalMs=${profile.durationMs}`);
  return profile;
}

beforeAll(async () => {
  prisma = createTestClient();
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma)).id;
  secondStoreId = (await createStore(prisma)).id;
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('Perf shoe'),
    baseSku: unique('PERF').toUpperCase(),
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
    variants: [{ sku: unique('PERFV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
  });
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
  await stockIn(prisma, { storeId, stockItemId, quantity: 2000, actorName: admin.name });
  await stockIn(prisma, { storeId: secondStoreId, stockItemId, quantity: 2000, actorName: admin.name });

  // Customers for the list budget (orders created without saveCustomer do not
  // create customer records).
  for (let index = 0; index < 40; index += 1) {
    await prisma.customer.create({
      data: { code: unique('PERF-CUST'), name: unique('Perf Customer'), primaryPhone: `018${String(index).padStart(8, '0')}` },
    });
  }

  for (let index = 0; index < ORDER_COUNT; index += 1) {
    await createOrder(admin, {
      storeId: index % 3 === 0 ? secondStoreId : storeId,
      channel: 'FACEBOOK',
      orderDate: '',
      customerId: null,
      customerName: unique('Perf Buyer'),
      customerPhone: `017${String(index).padStart(8, '0')}`,
      customerAltPhone: null,
      saveCustomer: false,
      deliveryAddress: '1 Perf Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      internalNote: null,
      courierNote: null,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid: null,
      idempotencyKey: unique('perf-order'),
    });
  }

  // Courier payments in the shape the list aggregates: several associations per
  // payment, some excluded from the matched total.
  for (let index = 0; index < 40; index += 1) {
    const payment = await prisma.courierPayment.create({
      data: {
        storeId,
        provider: 'steadfast',
        paymentId: unique('PERF-PAY'),
        status: index % 4 === 0 ? 'UNPAID' : 'PAID',
        amount: '1500.00',
        apiTotalReceived: '1500.00',
        isVerified: index % 5 !== 0,
        paidAt: new Date(),
      },
    });
    const orders = await prisma.order.findMany({ take: 2, select: { id: true } });
    for (const order of orders) {
      await prisma.orderPaymentAssociation.create({
        data: { courierPaymentId: payment.id, orderId: order.id, amount: '700.00', isActive: true, isIncluded: true },
      });
    }
  }
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('read-path query budgets', () => {
  it('order list page stays within its query budget', async () => {
    const result = await profileOperation('perf/orders-list', () =>
      listOrders({ storeId, page: 1, pageSize: 25 }),
    );
    const profile = await latestProfile();
    expect(result.rows.length).toBeGreaterThan(0);
    // Page + total + one query per selected relation (Prisma's query strategy)
    // + one batched availability read. Constant in the number of rows: the
    // budget fails if a per-row query appears.
    expect(profile.queryCount).toBeLessThanOrEqual(18);
    expect(profile.durationMs).toBeLessThan(3000);
  });

  it('order card list (dashboard projection) stays within its tighter budget', async () => {
    // §5I: the dashboard page reads through ORDER_LIST_CARD_SELECT, which
    // drops the status-history, deliveries and refunds relations the full
    // (API) projection still loads. Prisma runs one query per selected
    // relation, so the card read is the full read minus three round trips
    // (benchmark-measured 15 -> 12 queries); the budget keeps it that way.
    const result = await profileOperation('perf/orders-card-list', () =>
      listOrdersForCards({ storeId, page: 1, pageSize: 25 }),
    );
    const profile = await latestProfile();
    expect(result.rows.length).toBeGreaterThan(0);
    expect(profile.queryCount).toBeLessThanOrEqual(15);
    expect(profile.durationMs).toBeLessThan(3000);
  });

  it('status counts reuse the prepared scope instead of recomputing filters', async () => {
    await profileOperation('perf/order-status-counts', () => orderStatusCountsFor({ storeId }));
    const profile = await latestProfile();
    expect(profile.queryCount).toBeLessThanOrEqual(2);
  });

  it('courier payment list aggregates without loading every payment', async () => {
    const result = await profileOperation('perf/courier-payment-list', () =>
      listCourierPayments({ page: 1, pageSize: 25 }),
    );
    const profile = await latestProfile();
    expect(result.total).toBeGreaterThan(0);
    expect(result.totals._sum.amount).toBeDefined();
    // Count + summary aggregate + page + the association/order relations.
    expect(profile.queryCount).toBeLessThanOrEqual(10);
    expect(profile.durationMs).toBeLessThan(3000);
  });

  it('customer list keeps a bounded number of round trips for a page', async () => {
    const result = await profileOperation('perf/customer-list', () =>
      listCustomers({ page: 1, pageSize: 25 }),
    );
    const profile = await latestProfile();
    expect(result.rows.length).toBeGreaterThan(0);
    expect(profile.queryCount).toBeLessThanOrEqual(8);
  });

  it('batched availability reads every store in a single query', async () => {
    const lookup = await profileOperation('perf/availability', () =>
      getAvailabilityForStores([storeId, secondStoreId], [stockItemId]),
    );
    const profile = await latestProfile();
    expect(profile.queryCount).toBe(1);
    expect(lookup.get(storeId, stockItemId).available).toBeGreaterThan(0);
    expect(lookup.get(secondStoreId, stockItemId).available).toBeGreaterThan(0);
  });
});
