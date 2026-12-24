import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { changeOrderStatus, createOrder, loadOrderDetailPage, markOrderDispatched, recordLineStatusChanges } from '@/features/orders/server';
import { rederiveOrderStatus } from '@/features/orders/application/commands/order-lines';
import { bookConsignment } from '@/features/courier/server';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Duplicate activity history regressions.
 *
 * One logical status event must be persisted once, attributed to whoever drove
 * it: a user-driven transition writes a single ORDER row with that user as
 * actor (no "· System" twin), a same-transaction re-derive never writes the
 * same ORDER transition twice, and the detail read model collapses a provable
 * duplicate pair while keeping genuine system events, courier history,
 * repeated transitions and distinct line-level records.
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
let stockItemId2: string;

const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

afterEach(() => {
  env.NODE_ENV = originalNodeEnv;
});

beforeEach(async () => {
  // The demo courier only runs in development builds; booking relies on it.
  env.NODE_ENV = 'development';
  await resetDatabase(prisma);
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  admin = await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeId] });
  actorState.user = admin;
  const category = await createCategory(prisma);
  const makeItem = async () => {
    const { id: productId } = await createProduct(admin, {
      title: unique('Activity item'),
      baseSku: unique('ACT').toUpperCase(),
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
      variants: [{ sku: unique('VAR').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: '1000.00', cost: '600.00', isActive: true }],
    });
    const itemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId } })).id;
    await seedStockIn(prisma, { storeId, stockItemId: itemId, quantity: 50, actorName: admin.name });
    return itemId;
  };
  stockItemId = await makeItem();
  stockItemId2 = await makeItem();
});

async function createPendingOrder(lineCount = 2): Promise<{ orderId: string; lineIds: string[] }> {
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
    lines: Array.from({ length: lineCount }, (_unused, index) => ({
      stockItemId: index === 0 ? stockItemId : stockItemId2,
      quantity: 1,
      unitPrice: '1000.00',
      discountType: null as null,
      discountValue: null as null,
    })),
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('activity-order'),
  });
  const lines = await prisma.orderLine.findMany({ where: { orderId }, orderBy: { position: 'asc' } });
  return { orderId, lineIds: lines.map((line) => line.id) };
}

async function historyRows(orderId: string) {
  return prisma.orderStatusHistory.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } });
}

describe('user-driven status activity is recorded once, attributed to the user', () => {
  it('writes a single ORDER row for a user confirm — no System twin beside it', async () => {
    const { orderId } = await createPendingOrder(2);
    await changeOrderStatus(admin, { orderId, status: 'CONFIRMED', reason: 'Confirmed by phone' });

    const rows = await historyRows(orderId);
    const orderRows = rows.filter((row) => row.scope === 'ORDER' && row.fromStatus === 'PENDING' && row.toStatus === 'CONFIRMED');
    const lineRows = rows.filter((row) => row.scope === 'LINE');

    // Exactly one ORDER row for the transition, attributed to the user who
    // made it — the reported "Status history · System" twin is gone.
    expect(orderRows).toHaveLength(1);
    expect(orderRows[0]).toMatchObject({
      fromStatus: 'PENDING',
      toStatus: 'CONFIRMED',
      orderLineId: null,
      isSystem: false,
      actorId: admin.id,
      actorName: admin.name,
      reason: 'Confirmed by phone',
    });
    expect(orderRows.some((row) => row.isSystem)).toBe(false);

    // Each line still carries its own user-attributed record — line-level
    // events are distinct from the order-level one and stay.
    expect(lineRows).toHaveLength(2);
    for (const row of lineRows) {
      expect(row.fromStatus).toBe('PENDING');
      expect(row.toStatus).toBe('CONFIRMED');
      expect(row.isSystem).toBe(false);
      expect(row.actorId).toBe(admin.id);
      expect(row.orderLineId).toBeTruthy();
      expect(row.quantity).toBe(1);
    }
  });

  it('keeps every user-driven ORDER record user-attributed through booking, dispatch and partial delivery', async () => {
    const { orderId, lineIds } = await createPendingOrder(2);
    await changeOrderStatus(admin, { orderId, status: 'CONFIRMED', reason: 'Confirmed for dispatch' });
    await bookConsignment(admin, {
      orderId,
      recipientName: 'Test Receiver',
      recipientPhone: '01712345678',
      recipientAddress: '12 Test Road, Bogura',
      codAmount: '2060.00',
      note: null,
      consignmentId: unique('DEMO-ACT'),
    });
    await markOrderDispatched(admin, { orderId, confirmRackOutWarning: true, note: 'Handed to the courier' });
    const outcome = await recordLineStatusChanges(admin, {
      orderId,
      reason: 'First unit delivered by hand',
      changes: [{ lineId: lineIds[0]!, quantity: 1, targetStatus: 'DELIVERED' }],
    });

    const rows = await historyRows(orderId);
    const orderRows = rows.filter((row) => row.scope === 'ORDER');
    // Every ORDER row this user's journey wrote is theirs — never system-stamped.
    expect(orderRows.length).toBeGreaterThanOrEqual(4);
    for (const row of orderRows) {
      expect(row.isSystem).toBe(false);
      expect(row.actorId).toBe(admin.id);
    }
    // One row per transition: confirm, ready-to-dispatch (booking), dispatch,
    // and the derived partial-delivery status — each exactly once.
    const transitions = orderRows.map((row) => `${row.fromStatus}→${row.toStatus}`);
    expect(transitions.filter((t) => t === 'PENDING→CONFIRMED')).toHaveLength(1);
    expect(transitions.filter((t) => t === 'CONFIRMED→READY_TO_DISPATCH')).toHaveLength(1);
    expect(transitions.filter((t) => t === 'READY_TO_DISPATCH→DISPATCHED')).toHaveLength(1);
    expect(transitions.filter((t) => t === `DISPATCHED→${outcome.orderStatus}`)).toHaveLength(1);
    // The courier's own booking record survives beside the order records.
    const courierRows = rows.filter((row) => row.scope === 'COURIER');
    expect(courierRows.length).toBeGreaterThanOrEqual(1);
    expect(courierRows.every((row) => row.isSystem === false)).toBe(true);
  });
});

describe('same-transaction duplicate guard in rederiveOrderStatus', () => {
  async function craftDerivableOrder(): Promise<string> {
    const { orderId, lineIds } = await createPendingOrder(1);
    // Craft the inconsistency a second writer path creates mid-workflow: the
    // line already reached CONFIRMED while the header still reads PENDING.
    await prisma.orderLine.update({ where: { id: lineIds[0]! }, data: { status: 'CONFIRMED' } });
    return orderId;
  }

  it('skips the derive row when this same transaction already recorded the ORDER transition', async () => {
    const orderId = await craftDerivableOrder();
    await prisma.$transaction(async (tx) => {
      // First writer path: an explicit, user-attributed ORDER record.
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: 'PENDING',
          toStatus: 'CONFIRMED',
          scope: 'ORDER',
          reason: 'Confirmed by phone',
          actorId: admin.id,
          actorName: admin.name,
          isSystem: false,
        },
      });
      // Second writer path in the same transaction: the header re-derivation.
      const derived = await rederiveOrderStatus(tx, orderId, { user: { id: admin.id, name: admin.name }, reason: 'Order moved to Confirmed' });
      expect(derived).toEqual({ from: 'PENDING', to: 'CONFIRMED' });
    });

    const orderRows = (await historyRows(orderId)).filter((row) => row.scope === 'ORDER' && row.fromStatus === 'PENDING' && row.toStatus === 'CONFIRMED');
    expect(orderRows).toHaveLength(1);
    expect(orderRows[0]).toMatchObject({ fromStatus: 'PENDING', toStatus: 'CONFIRMED', isSystem: false, actorName: admin.name });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true } })).status).toBe('CONFIRMED');
  });

  it('still records a genuinely repeated transition in a later transaction', async () => {
    const orderId = await craftDerivableOrder();
    await prisma.$transaction(async (tx) => {
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: 'PENDING',
          toStatus: 'CONFIRMED',
          scope: 'ORDER',
          reason: 'Confirmed by phone',
          actorId: admin.id,
          actorName: admin.name,
          isSystem: false,
        },
      });
      await rederiveOrderStatus(tx, orderId, { user: { id: admin.id, name: admin.name }, reason: 'Order moved to Confirmed' });
    });
    // The header goes back and the same transition genuinely happens again in
    // a later transaction — it keeps its own record, never merged.
    await prisma.order.update({ where: { id: orderId }, data: { status: 'PENDING', version: { increment: 1 } } });
    await prisma.$transaction(async (tx) => {
      const derived = await rederiveOrderStatus(tx, orderId, { user: { id: admin.id, name: admin.name }, reason: 'Order moved to Confirmed again' });
      expect(derived).toEqual({ from: 'PENDING', to: 'CONFIRMED' });
    });

    const orderRows = (await historyRows(orderId)).filter((row) => row.scope === 'ORDER' && row.fromStatus === 'PENDING' && row.toStatus === 'CONFIRMED');
    expect(orderRows).toHaveLength(2);
    expect(orderRows[0]!.createdAt.getTime()).not.toBe(orderRows[1]!.createdAt.getTime());
  });
});

describe('order detail read model collapses provable duplicates only', () => {
  it('collapses the exact reported pair: a staff record beside its system-stamped twin shows once, attributed to the staff member', async () => {
    const { orderId } = await createPendingOrder(2);
    await changeOrderStatus(admin, { orderId, status: 'CONFIRMED', reason: 'Confirmed by phone' });

    const userRow = (await historyRows(orderId)).find((row) => row.scope === 'ORDER' && row.fromStatus === 'PENDING' && row.toStatus === 'CONFIRMED')!;
    // The exact reported duplicate: same transition, same actor, same reason,
    // same instant — stamped isSystem. Inserted before the first cached read.
    await prisma.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: userRow.fromStatus,
        toStatus: userRow.toStatus,
        scope: 'ORDER',
        orderLineId: null,
        quantity: null,
        reason: userRow.reason,
        actorId: userRow.actorId,
        actorName: userRow.actorName,
        isSystem: true,
        createdAt: userRow.createdAt,
      },
    });
    // A genuine system courier update stays legitimate and separate.
    await prisma.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: 'NOT_BOOKED',
        toStatus: 'BOOKED',
        scope: 'COURIER',
        orderLineId: null,
        reason: null,
        actorId: null,
        actorName: 'Steadfast',
        isSystem: true,
        createdAt: new Date(userRow.createdAt.getTime() + 60_000),
      },
    });

    const page = await loadOrderDetailPage(orderId);
    const statusEntries = page.relatedActivity.filter((entry) => entry.sources.includes('Status history'));

    // The reported pair appears once — the staff member's own record.
    const confirmEntries = statusEntries.filter((entry) => entry.title === 'Order status: Pending → Confirmed');
    expect(confirmEntries).toHaveLength(1);
    expect(confirmEntries[0]!.isSystem).toBe(false);
    expect(confirmEntries[0]!.actorName).toBe(admin.name);
    expect(confirmEntries[0]!.reasons[0]).toEqual({ reason: 'Confirmed by phone', isSystem: false });
    // No "· System" twin of that transition anywhere.
    expect(statusEntries.filter((entry) => entry.title === 'Order status: Pending → Confirmed' && entry.isSystem)).toHaveLength(0);

    // The same logical confirm is ALSO recorded as the ORDER_STATUS_CHANGED
    // audit envelope in the same transaction: the unified layer merges the two
    // cross-source records into the ONE entry above — no separate
    // "Orders · Order Status Changed" row, and the merged entry carries both
    // sources plus the audit before/after values.
    expect(page.relatedActivity.filter((entry) => entry.title === 'Orders · Order Status Changed' && entry.createdAt.getTime() === confirmEntries[0]!.createdAt.getTime())).toHaveLength(0);
    expect(confirmEntries[0]!.sources).toEqual(['Status history', 'Activity log']);
    expect(confirmEntries[0]!.beforeData).toMatchObject({ status: 'PENDING' });
    expect(confirmEntries[0]!.afterData).toMatchObject({ status: 'CONFIRMED' });

    // The courier's genuine system event survives with its system stamp.
    const courierEntries = statusEntries.filter((entry) => entry.title === 'Courier status: Not Booked → Booked');
    expect(courierEntries).toHaveLength(1);
    expect(courierEntries[0]!.isSystem).toBe(true);

    // The distinct line-level records survive beside the order-level one.
    const lineEntries = statusEntries.filter((entry) => entry.title === 'Line status: Pending → Confirmed');
    expect(lineEntries).toHaveLength(2);
  });

  it('keeps legitimate system events and repeated transitions visible', async () => {
    const { orderId } = await createPendingOrder(1);
    await changeOrderStatus(admin, { orderId, status: 'CONFIRMED', reason: 'Confirmed by phone' });
    const base = (await historyRows(orderId)).find((row) => row.scope === 'ORDER' && row.fromStatus === 'PENDING' && row.toStatus === 'CONFIRMED')!;
    const hour = 3_600_000;

    // A standalone system event with no twin — legitimate, stays visible.
    await prisma.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: 'CONFIRMED',
        toStatus: 'ON_HOLD',
        scope: 'ORDER',
        reason: 'Stock check reminder',
        actorId: null,
        actorName: 'System',
        isSystem: true,
        createdAt: new Date(base.createdAt.getTime() + hour),
      },
    });
    // The same transition genuinely happening twice at different times — both stay.
    for (const offset of [2 * hour, 3 * hour]) {
      await prisma.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: 'ON_HOLD',
          toStatus: 'CONFIRMED',
          scope: 'ORDER',
          reason: 'Stock arrived, resumed',
          actorId: admin.id,
          actorName: admin.name,
          isSystem: false,
          createdAt: new Date(base.createdAt.getTime() + offset),
        },
      });
    }

    const page = await loadOrderDetailPage(orderId);
    const statusEntries = page.relatedActivity.filter((entry) => entry.sources.includes('Status history'));

    const systemEntries = statusEntries.filter((entry) => entry.title === 'Order status: Confirmed → On Hold');
    expect(systemEntries).toHaveLength(1);
    expect(systemEntries[0]!.isSystem).toBe(true);
    expect(systemEntries[0]!.actorName).toBe('System');

    const repeated = statusEntries.filter((entry) => entry.title === 'Order status: On Hold → Confirmed');
    expect(repeated).toHaveLength(2);
    expect(repeated.every((entry) => entry.isSystem === false && entry.actorName === admin.name)).toBe(true);
  });
});
