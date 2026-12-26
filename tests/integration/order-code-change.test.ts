import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { changeOrderCode } from '@/features/orders/server';
import { consignmentBookingInvoice } from '@/features/courier/application/commands/book-consignment';
import { nextDocumentNumber } from '@/lib/documents';

let prisma: PrismaClient;
let storeId: string;
let otherStoreId: string;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let clerk: Awaited<ReturnType<typeof createUserContext>>;
let foreignClerk: Awaited<ReturnType<typeof createUserContext>>;
let noPermUser: Awaited<ReturnType<typeof createUserContext>>;

async function makeOrder(code: string, store = storeId, extra: { status?: string; dispatchedAt?: Date | null } = {}) {
  return prisma.order.create({
    data: {
      code,
      storeId: store,
      orderDate: new Date(),
      customerName: unique('Buyer'),
      customerPhone: '01712345678',
      status: (extra.status ?? 'PENDING') as never,
      dispatchedAt: extra.dispatchedAt ?? null,
    },
    select: { id: true, code: true, version: true },
  });
}

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma)).id;
  otherStoreId = (await createStore(prisma)).id;
  clerk = await createUserContext(prisma, {
    permissions: ['orders.view', 'orders.change_code'],
    storeIds: [storeId],
  });
  foreignClerk = await createUserContext(prisma, {
    permissions: ['orders.view', 'orders.change_code'],
    storeIds: [otherStoreId],
  });
  noPermUser = await createUserContext(prisma, {
    permissions: ['orders.view'],
    storeIds: [storeId],
  });
});

describe('changeOrderCode', () => {
  it('renames the code for an authorized user, bumps the version and writes an activity entry with both codes', async () => {
    const order = await makeOrder('ORD-000008');
    const result = await changeOrderCode(clerk, { orderId: order.id, newCode: 'ORD-000120', expectedVersion: order.version });
    expect(result).toMatchObject({ previousCode: 'ORD-000008', code: 'ORD-000120', version: order.version + 1 });

    const stored = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(stored.code).toBe('ORD-000120');
    // The primary key never changes: relationships keep pointing at the same row.
    expect(stored.id).toBe(order.id);

    const activity = await prisma.activityLog.findFirstOrThrow({ where: { entityId: order.id, action: 'ORDER_CODE_CHANGED' } });
    expect(activity.beforeData).toMatchObject({ code: 'ORD-000008' });
    expect(activity.afterData).toMatchObject({ code: 'ORD-000120' });
    expect(activity.storeId).toBe(storeId);
  });

  it('denies users without orders.change_code in the order\'s own store', async () => {
    const order = await makeOrder('ORD-000009');
    await expect(changeOrderCode(noPermUser, { orderId: order.id, newCode: 'ORD-000121', expectedVersion: order.version })).rejects.toThrow();
    // The permission exists, but only in a different store than the order's.
    await expect(changeOrderCode(foreignClerk, { orderId: order.id, newCode: 'ORD-000121', expectedVersion: order.version })).rejects.toThrow();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).code).toBe('ORD-000009');
  });

  it('super-admin follows the existing convention and may rename', async () => {
    const order = await makeOrder('ORD-000010');
    await expect(changeOrderCode(admin, { orderId: order.id, newCode: 'WEB-42', expectedVersion: order.version })).resolves.toMatchObject({ code: 'WEB-42' });
  });

  it('rejects duplicate, unchanged and malformed codes', async () => {
    const first = await makeOrder('ORD-000011');
    const second = await makeOrder('ORD-000012');
    await expect(changeOrderCode(clerk, { orderId: second.id, newCode: 'ORD-000011', expectedVersion: second.version })).rejects.toThrow(/already in use/);
    await expect(changeOrderCode(clerk, { orderId: first.id, newCode: 'ORD-000011', expectedVersion: first.version })).rejects.toThrow(/already this order/);
    for (const bad of ['ab', 'HAS SPACE', 'BAD!', '-LEAD', 'TRAIL-', 'A'.repeat(31)]) {
      await expect(changeOrderCode(clerk, { orderId: first.id, newCode: bad, expectedVersion: first.version })).rejects.toThrow();
    }
    expect((await prisma.order.findUniqueOrThrow({ where: { id: first.id } })).code).toBe('ORD-000011');
  });

  it('rejects renaming after dispatch via dispatchedAt AND via lifecycle history', async () => {
    const dispatched = await makeOrder('ORD-000013', storeId, { status: 'DISPATCHED', dispatchedAt: new Date() });
    await expect(changeOrderCode(clerk, { orderId: dispatched.id, newCode: 'ORD-000122', expectedVersion: dispatched.version })).rejects.toThrow(/before dispatch/);

    // Dispatched earlier, then moved elsewhere: dispatchedAt cleared by an
    // override must not reopen renaming — the DISPATCHED history row decides.
    const historic = await makeOrder('ORD-000014', storeId, { status: 'PENDING' });
    await prisma.orderStatusHistory.create({
      data: { orderId: historic.id, fromStatus: 'PACKAGED', toStatus: 'DISPATCHED', scope: 'ORDER', actorId: clerk.id, actorName: clerk.name },
    });
    await expect(changeOrderCode(clerk, { orderId: historic.id, newCode: 'ORD-000123', expectedVersion: historic.version })).rejects.toThrow(/before dispatch/);
  });

  it('enforces optimistic concurrency: a stale version conflicts instead of overwriting', async () => {
    const order = await makeOrder('ORD-000015');
    await changeOrderCode(clerk, { orderId: order.id, newCode: 'ORD-000124', expectedVersion: order.version });
    await expect(changeOrderCode(clerk, { orderId: order.id, newCode: 'ORD-000125', expectedVersion: order.version })).rejects.toThrow();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).code).toBe('ORD-000124');
  });

  it('raises the ORD sequence floor so the generator can never re-mint a manually assigned code', async () => {
    const order = await makeOrder('ORD-000016');
    await changeOrderCode(clerk, { orderId: order.id, newCode: 'ORD-000777', expectedVersion: order.version });
    const next = await prisma.$transaction((tx) => nextDocumentNumber(tx, 'ORDER'));
    expect(next).toBe('ORD-000778');
  });

  it('never rewrites an existing courier booking invoice: attempts keep the original, reconciliation pins it', async () => {
    const order = await makeOrder('ORD-000008', storeId, { status: 'CONFIRMED' });
    await prisma.courierBookingAttempt.create({
      data: {
        orderId: order.id,
        provider: 'steadfast',
        invoice: 'ORD-000008',
        state: 'SUCCEEDED',
        consignmentId: 'SF-1',
        completedAt: new Date(),
      },
    });
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'steadfast',
        consignmentId: 'SF-1',
        trackingCode: 'TRK-1',
        status: 'BOOKED',
        recipientName: 'Receiver',
        recipientPhone: '01712345678',
        recipientAddress: '12 Test Road',
        codAmount: '1000.00',
        requestPayload: { invoice: 'ORD-000008' },
      },
    });

    await changeOrderCode(clerk, { orderId: order.id, newCode: 'ORD-000120', expectedVersion: order.version });

    // History is verbatim: the attempt still carries the booked invoice.
    const attempts = await prisma.courierBookingAttempt.findMany({ where: { orderId: order.id } });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.invoice).toBe('ORD-000008');
    // ...and the consignment pins it for every future reader (status sync,
    // webhooks), so the parcel is reconciled by ORD-000008, never ORD-000120.
    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(consignmentBookingInvoice(consignment.metadata, 'ORD-000120')).toBe('ORD-000008');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).code).toBe('ORD-000120');
  });

  it('pins the booking-time code when a consignment exists without any attempt invoice', async () => {
    const order = await makeOrder('ORD-000020', storeId, { status: 'CONFIRMED' });
    await prisma.courierConsignment.create({
      data: {
        orderId: order.id,
        provider: 'steadfast',
        status: 'BOOKED',
        recipientName: 'Receiver',
        recipientPhone: '01712345678',
        recipientAddress: '12 Test Road',
        codAmount: '0.00',
        requestPayload: {},
      },
    });
    await changeOrderCode(clerk, { orderId: order.id, newCode: 'ORD-000021', expectedVersion: order.version });
    const consignment = await prisma.courierConsignment.findUniqueOrThrow({ where: { orderId: order.id } });
    expect(consignmentBookingInvoice(consignment.metadata, 'ORD-000021')).toBe('ORD-000020');
  });
});
