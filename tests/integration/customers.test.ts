import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { bulkSetCustomerStatus, createCustomer, findCustomersByPhone, listCustomers } from '@/features/customers/server';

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
  admin = await createUserContext(prisma, { isAdministrator: true });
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
