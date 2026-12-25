import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { bulkSetCustomerStatus, createCustomer, findCustomersByPhone, listCustomers } from '@/features/customers/server';
import { getRequestProfileSnapshot, profileOperation } from '@/lib/db-query-profiler';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;

const baseCustomer = () => ({
  id: undefined,
  name: unique('Buyer'),
  primaryPhone: '01712345678',
  altPhone: null,
  email: null,
  notes: null,
  addresses: [],
});

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  await createStore(prisma);
});

describe('customer list (spec 6.1)', () => {
  it('reports shared phone numbers instead of merging profiles', async () => {
    const shared = '01712345678';
    await createCustomer(admin, { ...baseCustomer(), name: 'Sadia Afrin', primaryPhone: shared });
    await createCustomer(admin, { ...baseCustomer(), name: 'Sadia A.', primaryPhone: shared });
    await createCustomer(admin, { ...baseCustomer(), name: 'Rafiqul Islam', primaryPhone: '01898765432' });

    const { rows, total } = await listCustomers({ page: 1, pageSize: 25 });
    expect(total).toBe(3);
    const sadia = rows.find((row) => row.name === 'Sadia Afrin')!;
    const rafiq = rows.find((row) => row.name === 'Rafiqul Islam')!;
    expect(sadia.sharedPhoneCount).toBe(1);
    expect(rafiq.sharedPhoneCount).toBe(0);
  });

  it('totals only real sales and keeps the latest order date', async () => {
    const customer = await createCustomer(admin, { ...baseCustomer(), name: 'Value Buyer' });
    const store = await prisma.store.findFirstOrThrow();
    // Revenue now comes from the authoritative collectable record, not an order column.
    await prisma.order.create({
      data: {
        code: unique('ORD').toUpperCase(),
        storeId: store.id,
        customerId: customer.id,
        customerName: 'Value Buyer',
        customerPhone: '01712345678',
        deliveryAddress: '1 Road',
        deliveryDistrict: 'Bogura',
        status: 'DELIVERED',
        orderDate: new Date('2026-01-10T00:00:00.000Z'),
        createdById: admin.id,
        collectable: { create: { amount: '1500.00', computedAt: new Date('2026-01-10T00:00:00.000Z') } },
      },
    });
    await prisma.order.create({
      data: {
        code: unique('ORD').toUpperCase(),
        storeId: store.id,
        customerId: customer.id,
        customerName: 'Value Buyer',
        customerPhone: '01712345678',
        deliveryAddress: '1 Road',
        deliveryDistrict: 'Bogura',
        status: 'CANCELLED',
        orderDate: new Date('2026-02-01T00:00:00.000Z'),
        createdById: admin.id,
        collectable: { create: { amount: '900.00', computedAt: new Date('2026-02-01T00:00:00.000Z') } },
      },
    });

    const { rows } = await listCustomers({ page: 1, pageSize: 25 });
    const row = rows.find((candidate) => candidate.id === customer.id)!;
    // The cancelled order does not inflate the money column but does count.
    // Revenue is aggregated in SQL and stays a Decimal end to end (no float drift).
    expect(row.totalPurchaseValue.toFixed(2)).toBe('1500.00');
    expect(row._count.orders).toBe(2);
    expect(row.lastOrderDate?.toISOString().slice(0, 10)).toBe('2026-02-01');
  });

  it('matches a phone filter against the alternative number too', async () => {
    await createCustomer(admin, { ...baseCustomer(), name: 'Alt Phone', primaryPhone: '01711111111', altPhone: '01722222222' });
    await createCustomer(admin, { ...baseCustomer(), name: 'Other', primaryPhone: '01733333333' });

    const { rows, total } = await listCustomers({ page: 1, pageSize: 25, filterPhone: '01722222222' });
    expect(total).toBe(1);
    expect(rows[0]?.name).toBe('Alt Phone');
  });
});

describe('phone lookup (spec 6.2)', () => {
  it('returns every profile on the number, newest order first', async () => {
    const phone = '01911111111';
    await createCustomer(admin, { ...baseCustomer(), name: 'Shared One', primaryPhone: phone });
    await createCustomer(admin, { ...baseCustomer(), name: 'Shared Two', primaryPhone: phone });

    const matches = await findCustomersByPhone(phone);
    expect(matches.map((match) => match.name).sort()).toEqual(['Shared One', 'Shared Two']);
  });

  it('never matches an archived profile', async () => {
    const customer = await createCustomer(admin, { ...baseCustomer(), name: 'Gone', primaryPhone: '01955555555' });
    await bulkSetCustomerStatus(admin, { ids: [customer.id], status: 'ARCHIVED', reason: 'duplicate record' });

    expect(await findCustomersByPhone('01955555555')).toHaveLength(0);
  });
});

describe('bulk status change (spec 6.1)', () => {
  it('updates only the profiles that actually change', async () => {
    const first = await createCustomer(admin, { ...baseCustomer(), name: 'Bulk One', primaryPhone: '01611111111' });
    const second = await createCustomer(admin, { ...baseCustomer(), name: 'Bulk Two', primaryPhone: '01622222222' });

    const result = await bulkSetCustomerStatus(admin, { ids: [first.id, second.id], status: 'INACTIVE' });
    expect(result.updated).toBe(2);

    // Running it again is a no-op rather than a second audit entry.
    expect(await bulkSetCustomerStatus(admin, { ids: [first.id, second.id], status: 'INACTIVE' })).toEqual({ updated: 0 });

    const rows = await prisma.customer.findMany({ where: { id: { in: [first.id, second.id] } }, select: { status: true } });
    expect(rows.every((row) => row.status === 'INACTIVE')).toBe(true);
  });

  it('stamps archivedAt on archive and clears it on restore', async () => {
    const customer = await createCustomer(admin, { ...baseCustomer(), name: 'Cycle', primaryPhone: '01633333333' });

    await bulkSetCustomerStatus(admin, { ids: [customer.id], status: 'ARCHIVED', reason: 'customer asked to be removed' });
    let row = await prisma.customer.findUniqueOrThrow({ where: { id: customer.id } });
    expect(row.status).toBe('ARCHIVED');
    expect(row.archivedAt).not.toBeNull();

    await bulkSetCustomerStatus(admin, { ids: [customer.id], status: 'ACTIVE' });
    row = await prisma.customer.findUniqueOrThrow({ where: { id: customer.id } });
    expect(row.status).toBe('ACTIVE');
    expect(row.archivedAt).toBeNull();
  });

  it('rejects an empty selection', async () => {
    await expect(bulkSetCustomerStatus(admin, { ids: [], status: 'ACTIVE' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

/*
 * The revenue / recency consolidation.
 *
 * `listCustomers()` now folds revenue and last-order-date into ONE grouped
 * query over the page's customer ids, where it used to run a raw SUM over
 * OrderCollectable joined to Order AND a separate Prisma groupBy over Order.
 * The two figures obey DIFFERENT rules, so these tests pin the edges where a
 * careless consolidation would change an answer.
 */
describe('customer order aggregation edges', () => {
  const makeOrder = async (options: {
    customerId: string;
    storeId: string;
    status: 'DELIVERED' | 'CANCELLED' | 'RETURNED' | 'DAMAGED' | 'PENDING';
    orderDate: string;
    collectable: string | null;
  }) =>
    prisma.order.create({
      data: {
        code: unique('ORD').toUpperCase(),
        storeId: options.storeId,
        customerId: options.customerId,
        customerName: 'Edge Buyer',
        customerPhone: '01712345678',
        deliveryAddress: '1 Road',
        deliveryDistrict: 'Bogura',
        status: options.status,
        orderDate: new Date(options.orderDate),
        createdById: admin.id,
        ...(options.collectable
          ? { collectable: { create: { amount: options.collectable, computedAt: new Date(options.orderDate) } } }
          : {}),
      },
    });

  it('treats an order with no collectable record as zero revenue but still a recent order', async () => {
    const store = await prisma.store.findFirstOrThrow();
    const customer = await createCustomer(admin, { ...baseCustomer(), name: 'No Collectable' });
    await makeOrder({ customerId: customer.id, storeId: store.id, status: 'PENDING', orderDate: '2026-03-05T00:00:00.000Z', collectable: null });

    const { rows } = await listCustomers({ page: 1, pageSize: 25 });
    const row = rows.find((candidate) => candidate.id === customer.id)!;
    expect(row.totalPurchaseValue.toFixed(2)).toBe('0.00');
    expect(row.lastOrderDate?.toISOString().slice(0, 10)).toBe('2026-03-05');
  });

  it('reports zero revenue but a real last order date when every order is an excluded status', async () => {
    const store = await prisma.store.findFirstOrThrow();
    const customer = await createCustomer(admin, { ...baseCustomer(), name: 'All Cancelled' });
    await makeOrder({ customerId: customer.id, storeId: store.id, status: 'CANCELLED', orderDate: '2026-01-01T00:00:00.000Z', collectable: '500.00' });
    await makeOrder({ customerId: customer.id, storeId: store.id, status: 'RETURNED', orderDate: '2026-02-02T00:00:00.000Z', collectable: '700.00' });
    await makeOrder({ customerId: customer.id, storeId: store.id, status: 'DAMAGED', orderDate: '2026-03-03T00:00:00.000Z', collectable: '300.00' });

    const { rows } = await listCustomers({ page: 1, pageSize: 25 });
    const row = rows.find((candidate) => candidate.id === customer.id)!;
    expect(row.totalPurchaseValue.toFixed(2)).toBe('0.00');
    // Recency ignores status entirely, so the newest of the three still shows.
    expect(row.lastOrderDate?.toISOString().slice(0, 10)).toBe('2026-03-03');
    expect(row._count.orders).toBe(3);
  });

  it('counts only eligible statuses in revenue while recency sees the newest of all', async () => {
    const store = await prisma.store.findFirstOrThrow();
    const customer = await createCustomer(admin, { ...baseCustomer(), name: 'Mixed Buyer' });
    await makeOrder({ customerId: customer.id, storeId: store.id, status: 'DELIVERED', orderDate: '2026-01-15T00:00:00.000Z', collectable: '250.50' });
    await makeOrder({ customerId: customer.id, storeId: store.id, status: 'PENDING', orderDate: '2026-02-20T00:00:00.000Z', collectable: '100.25' });
    await makeOrder({ customerId: customer.id, storeId: store.id, status: 'CANCELLED', orderDate: '2026-04-01T00:00:00.000Z', collectable: '999.99' });

    const { rows } = await listCustomers({ page: 1, pageSize: 25 });
    const row = rows.find((candidate) => candidate.id === customer.id)!;
    expect(row.totalPurchaseValue.toFixed(2)).toBe('350.75');
    expect(row.lastOrderDate?.toISOString().slice(0, 10)).toBe('2026-04-01');
  });

  it('reports zero and null for a customer who has never ordered', async () => {
    await createCustomer(admin, { ...baseCustomer(), name: 'Never Ordered' });
    const { rows } = await listCustomers({ page: 1, pageSize: 25 });
    const row = rows.find((candidate) => candidate.name === 'Never Ordered')!;
    expect(row.totalPurchaseValue.toFixed(2)).toBe('0.00');
    expect(row.lastOrderDate).toBeNull();
    expect(row.sharedPhoneCount).toBe(0);
  });

  it('does not merge customers who share a phone number', async () => {
    const store = await prisma.store.findFirstOrThrow();
    const phone = '01911111111';
    const first = await createCustomer(admin, { ...baseCustomer(), name: 'Twin One', primaryPhone: phone });
    const second = await createCustomer(admin, { ...baseCustomer(), name: 'Twin Two', primaryPhone: phone });
    await makeOrder({ customerId: first.id, storeId: store.id, status: 'DELIVERED', orderDate: '2026-01-05T00:00:00.000Z', collectable: '400.00' });

    const { rows } = await listCustomers({ page: 1, pageSize: 25 });
    const one = rows.find((candidate) => candidate.id === first.id)!;
    const two = rows.find((candidate) => candidate.id === second.id)!;
    // Two distinct rows, each keeping its own figures — never merged.
    expect(rows.filter((candidate) => candidate.primaryPhone === phone)).toHaveLength(2);
    expect(one.totalPurchaseValue.toFixed(2)).toBe('400.00');
    expect(two.totalPurchaseValue.toFixed(2)).toBe('0.00');
    expect(one.lastOrderDate?.toISOString().slice(0, 10)).toBe('2026-01-05');
    expect(two.lastOrderDate).toBeNull();
    expect(one.sharedPhoneCount).toBe(1);
    expect(two.sharedPhoneCount).toBe(1);
  });

  it('aggregates a page of customers in a bounded number of round trips', async () => {
    const store = await prisma.store.findFirstOrThrow();
    for (let i = 0; i < 12; i += 1) {
      const customer = await createCustomer(admin, { ...baseCustomer(), name: `Bulk Buyer ${i}`, primaryPhone: `017700000${String(i).padStart(2, '0')}` });
      await makeOrder({ customerId: customer.id, storeId: store.id, status: 'DELIVERED', orderDate: '2026-01-05T00:00:00.000Z', collectable: '10.00' });
    }
    const result = await profileOperation('customers/list', () => listCustomers({ page: 1, pageSize: 25 }));
    const profile = getRequestProfileSnapshot(1)[0]!;
    expect(result.rows).toHaveLength(12);
    // Page rows, total, one consolidated order aggregate, shared phones: the
    // order aggregation must not cost one query per customer on the page.
    expect(profile.queryCount).toBeLessThanOrEqual(6);
  });
});
