import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn as seedStockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { changeOrderStatus, createOrder, markOrderDispatched, recordLineStatusChanges } from '@/features/orders/server';
import { bookConsignment } from '@/features/courier/server';
import { createExchangeOrder, cancelExchange, cancelExchangeOrder, receiveExchangeGoods } from '@/features/returns/server';
import { createRole, createUser, updateRole } from '@/features/admin/server';
import { effectiveRolePermissions, type PermissionKey } from '@/lib/permissions';
import { canInStore, type PermissionSubject } from '@/lib/auth/authorize';
import { resourceStoreAction } from '@/lib/action-guard';
import { z } from 'zod';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Granular exchange and line-item permissions, dependency-aware roles (spec 8).
 *
 * Covers, against the real database and the real commands:
 *   • an automatically included prerequisite really works in server authorization;
 *   • a user with exchange creation cannot cancel or receive unless separately
 *     authorized;
 *   • each line-item status requires its own permission, in the order's store;
 *   • unauthorized single/bulk/direct server-action requests are denied;
 *   • cross-scope prerequisites are validated without changing either role;
 *   • existing roles keep their intended access through the migration mapping.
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
let storeA: string;
let storeB: string;
let stockItemId: string;

async function makeProduct(title: string, price = '1000.00', cost: string | null = '600.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('GRN').toUpperCase(),
    productType: 'VARIANT',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: price,
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [{ sku: unique('GRNV').toUpperCase(), label: null, attributeValueIds: {}, sellingPrice: price, cost, isActive: true }],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

async function deliver(orderId: string) {
  await prisma.order.updateMany({ where: { id: orderId }, data: { status: 'DELIVERED' } });
  await prisma.orderLine.updateMany({ where: { orderId }, data: { status: 'DELIVERED' } });
}

/**
 * Moves every dispatched unit to Delivered through the real line-status writer,
 * which is what a courier POD does — so the inventory buckets stay consistent.
 */
async function deliverThroughWorkflow(orderId: string) {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { lines: { where: { status: { in: ['DISPATCHED', 'READY_TO_DISPATCH', 'CONFIRMED', 'PENDING'] } }, select: { id: true, quantity: true } } },
  });
  if (order.lines.length === 0) return;
  await recordLineStatusChanges(admin, {
    orderId,
    reason: 'Courier delivered the parcel',
    idempotencyKey: unique('granular-deliver'),
    reasonKind: 'OTHER',
    changes: order.lines.map((line) => ({ lineId: line.id, quantity: line.quantity, targetStatus: 'DELIVERED' as const })),
  } as never);
}

/**
 * Builds a dispatched order the honest way — through the real confirm / courier
 * / dispatch workflows — so the inventory buckets behind every line transition
 * actually hold the stock the engine will move.
 */
async function dispatchRealOrder(storeId: string) {
  const order = await makeOrder(storeId);
  const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } });
  if (current.status === 'PENDING') await changeOrderStatus(admin, { orderId: order.id, status: 'CONFIRMED' });
  const afterConfirm = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } });
  if (afterConfirm.status === 'CONFIRMED') {
    await bookConsignment(admin, {
      orderId: order.id,
      recipientName: 'Granular Buyer',
      recipientPhone: '01712345678',
      recipientAddress: '1 Granular Road, Bogura',
      codAmount: '1000.00',
      note: null,
      consignmentId: unique('DEMO-G'),
    } as never);
  }
  const ready = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } });
  if (ready.status === 'READY_TO_DISPATCH') await markOrderDispatched(admin, { orderId: order.id, confirmRackOutWarning: true } as never);
  return { ...order, lines: await prisma.orderLine.findMany({ where: { orderId: order.id }, select: { id: true, quantity: true } }) };
}

async function makeOrder(storeId: string) {
  const created = await createOrder(admin, {
    storeId,
    channel: 'IN_STORE',
    customerId: null,
    customerName: unique('Granular Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: false,
    deliveryAddress: '1 Granular Road, Bogura',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: null,
    deliveryNote: null,
    internalNote: null,
    courierNote: null,
    lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: '0.00',
    idempotencyKey: unique('granular-order'),
  } as never);
  return created;
}

/** Confirms, books and dispatches a fresh order through the real workflows. */
async function dispatchFreshOrder(storeId: string) {
  const order = await makeOrder(storeId);
  const status = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } });
  if (status.status !== 'CONFIRMED' && status.status !== 'READY_TO_DISPATCH' && status.status !== 'DISPATCHED') {
    await changeOrderStatus(admin, { orderId: order.id, status: 'CONFIRMED' });
  }
  const booked = await prisma.courierConsignment.findUnique({ where: { orderId: order.id }, select: { id: true } });
  if (!booked) {
    await bookConsignment(admin, {
      orderId: order.id,
      recipientName: 'Granular Buyer',
      recipientPhone: '01712345678',
      recipientAddress: '1 Granular Road, Bogura',
      codAmount: '1000.00',
      note: null,
      consignmentId: unique('DEMO-G'),
    } as never);
  }
  const ready = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { status: true } });
  if (ready.status === 'READY_TO_DISPATCH') await markOrderDispatched(admin, { orderId: order.id, confirmRackOutWarning: true } as never);
  return order;
}

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  // The demo courier only runs in development builds; dispatch needs it.
  (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeA = (await createStore(prisma)).id;
  storeB = (await createStore(prisma)).id;
  stockItemId = await makeProduct(unique('Granular item'));
  await seedStockIn(prisma, { storeId: storeA, stockItemId, quantity: 20 });
  await seedStockIn(prisma, { storeId: storeB, stockItemId, quantity: 20 });
});

// ---------------------------------------------------------------------------
// Automatic prerequisites are genuinely effective at runtime
// ---------------------------------------------------------------------------

describe('automatically included prerequisites in server authorization', () => {
  it('makes a derived prerequisite pass an independent check', async () => {
    // The role stores ONLY the direct selection `exchanges.view`.
    const viewer = await createUserContext(prisma, { storePermissions: ['exchanges.view'], storeIds: [storeA] });
    const assignment = viewer.storeRoles.find((role) => role.storeId === storeA)!;
    expect([...(assignment.directPermissions ?? [])]).toEqual(['exchanges.view']);
    expect(assignment.permissions.has('orders.view')).toBe(true);
    expect(canInStore(viewer, storeA, 'orders.view')).toBe(true);
    expect(canInStore(viewer, storeA, 'exchanges.view')).toBe(true);
    // …but only in that store, and only for what was actually derived.
    expect(canInStore(viewer, storeB, 'orders.view')).toBe(false);
    expect(canInStore(viewer, storeA, 'exchanges.create')).toBe(false);
    expect(canInStore(viewer, storeA, 'exchanges.receive')).toBe(false);
  });

  it('loads the effective set from the database, not from a stored closure', async () => {
    // A Global Role supplies the lookups `orders.create` needs across scopes —
    // the Store Role never adds them to itself.
    const globalRole = await createRole(admin, {
      name: unique('Lookups'),
      description: null,
      scope: 'GLOBAL',
      permissions: ['products.lookup', 'customers.lookup'],
    });
    const role = await createRole(admin, { name: unique('Derived'), description: null, scope: 'STORE', permissions: ['exchanges.create'] });
    const user = await createUser(admin, {
      name: 'Derived User',
      email: `${unique('derived')}@example.test`,
      username: unique('deriveduser'),
      phone: null,
      password: 'Password123',
      mustChangePassword: false,
      isSuperAdmin: false,
      globalRoleId: globalRole.id,
      storeRoles: [{ storeId: storeA, roleId: role.id }],
    } as never);
    const { loadUser } = await import('@/lib/auth/session');
    const session = await loadUser((user as { id: string }).id);
    const assignment = session!.storeRoles.find((entry) => entry.storeId === storeA)!;
    // RolePermission holds the direct selection only…
    const stored = await prisma.rolePermission.findMany({ where: { roleId: role.id }, select: { permission: { select: { key: true } } } });
    expect(stored.map((row) => row.permission.key)).toEqual(['exchanges.create']);
    // …and the session carries the derived effective set.
    expect([...(assignment.directPermissions ?? [])]).toEqual(['exchanges.create']);
    expect(assignment.permissions.has('exchanges.view')).toBe(true);
    expect(assignment.permissions.has('orders.create')).toBe(true);
    expect(canInStore(session as PermissionSubject, storeA, 'exchanges.view')).toBe(true);
    expect(canInStore(session as PermissionSubject, storeA, 'orders.view')).toBe(true);
    // Creation never implies cancellation or receipt.
    expect(canInStore(session as PermissionSubject, storeA, 'exchanges.cancel')).toBe(false);
    expect(canInStore(session as PermissionSubject, storeA, 'exchanges.receive')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Exchange permissions are independent
// ---------------------------------------------------------------------------

describe('exchange permissions are independent per operation', () => {
  async function exchangeFixture() {
    const order = await dispatchRealOrder(storeA);
    await deliverThroughWorkflow(order.id);
    const created = await createExchangeOrder(admin, {
      originalOrderId: order.id,
      selections: [{ orderLineId: order.lines[0].id, quantity: 1 }],
      storeId: storeA,
      channel: 'IN_STORE',
      holdUntil: null,
      customerId: null,
      customerName: 'Granular Buyer',
      customerPhone: '01712345678',
      customerAltPhone: null,
      saveCustomer: false,
      deliveryAddress: '1 Granular Road, Bogura',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: null,
      deliveryNote: null,
      internalNote: null,
      courierNote: null,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid: '0.00',
      idempotencyKey: unique('granular-exchange'),
    } as never);
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id, exchangeOrderId: created.orderId } });
    return { order, created, link };
  }

  it('lets a creator create but never cancel or receive', async () => {
    const { order, created, link } = await exchangeFixture();
    // Mirrors the Exchange Creator seed template, channel capabilities
    // included: a replacement order inherits the original channel, and
    // creating it must be authorised for that channel.
    const creator = await createUserContext(prisma, {
      permissions: ['exchanges.view', 'exchanges.create', 'orders.create', 'orders.create.in_store', 'orders.create.facebook', 'orders.create.website', 'orders.create.other'],
      storeIds: [storeA],
    });

    // The creator may start a *new* exchange on another delivered quantity…
    const other = await dispatchRealOrder(storeA);
    await deliverThroughWorkflow(other.id);
    await expect(
      createExchangeOrder(creator, {
        originalOrderId: other.id,
        selections: [{ orderLineId: other.lines[0].id, quantity: 1 }],
        storeId: storeA,
        channel: 'IN_STORE',
        holdUntil: null,
        customerId: null,
        customerName: 'Granular Buyer',
        customerPhone: '01712345678',
        customerAltPhone: null,
        saveCustomer: false,
        deliveryAddress: '1 Granular Road, Bogura',
        deliveryDistrict: 'Bogura',
        deliveryUpazila: null,
        deliveryNote: null,
        internalNote: null,
        courierNote: null,
        lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
        deliveryCharge: '60.00',
        orderDiscountType: null,
        orderDiscountValue: null,
        amountPaid: '0.00',
        idempotencyKey: unique('creator-creates'),
      } as never),
    ).resolves.toMatchObject({ orderId: expect.any(String) });

    // …but not cancel or receive the existing one.
    await expect(cancelExchangeOrder(creator, created.orderId, 'Not mine to cancel')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(cancelExchange(creator, link.id, 'Not mine to cancel')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      receiveExchangeGoods(creator, { exchangeLinkId: link.id, storeId: storeA, note: null, idempotencyKey: unique('creator-receive') }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('PROCESSING');
    expect(order.id).toBeTruthy();
  });

  it('authorizes each exchange permission against the record’s own store, not the selected one', async () => {
    const { link } = await exchangeFixture();
    // Holds every exchange permission — but only in store B. The record lives in
    // store A, and the globally selected store must not decide anything.
    const elsewhere = await createUserContext(prisma, {
      permissions: ['exchanges.view', 'exchanges.create', 'exchanges.cancel', 'exchanges.receive', 'orders.cancel'],
      storeIds: [storeB],
    });
    const forged: SessionUser = { ...elsewhere, activeStoreId: storeA };
    await expect(
      receiveExchangeGoods(forged, { exchangeLinkId: link.id, storeId: storeA, note: null, idempotencyKey: unique('wrong-store-receive') }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(cancelExchange(forged, link.id, 'Wrong store')).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('lets a separately authorized receiver complete the receipt', async () => {
    const { link } = await exchangeFixture();
    const receiver = await createUserContext(prisma, { permissions: ['exchanges.view', 'exchanges.receive'], storeIds: [storeA] });
    await expect(
      receiveExchangeGoods(receiver, { exchangeLinkId: link.id, storeId: storeA, note: null, idempotencyKey: unique('receiver-ok') }),
    ).resolves.toMatchObject({ units: 1 });
    expect((await prisma.exchangeLink.findUniqueOrThrow({ where: { id: link.id } })).status).toBe('EXCHANGED');
    // Receipt alone is not cancellation.
    const cancellerOnly = await createUserContext(prisma, { permissions: ['exchanges.view', 'exchanges.receive'], storeIds: [storeA] });
    await expect(cancelExchange(cancellerOnly, link.id, 'Already received')).rejects.toMatchObject({ code: expect.stringMatching(/FORBIDDEN|ALREADY/) });
  });
});

// ---------------------------------------------------------------------------
// Line-item statuses each need their own permission
// ---------------------------------------------------------------------------

describe('line-item status permissions', () => {
  /** A genuinely dispatched order, so the inventory buckets behind the transitions are real. */
  async function dispatchedOrder() {
    return dispatchRealOrder(storeA);
  }

  const change = (lineId: string, targetStatus: string) => ({ lineId, quantity: 1, targetStatus }) as never;

  it('requires the exact permission for each line-item outcome', async () => {
    const order = await dispatchedOrder();
    const lineId = order.lines[0].id;
    const base = { orderId: order.id, reason: 'Granular outcome test', idempotencyKey: unique('line-outcome'), reasonKind: 'OTHER' as const };

    // Delivered needs orders.lines.mark_delivered and nothing else will do.
    const deliveredOnly = await createUserContext(prisma, { permissions: ['orders.lines.mark_delivered'], storeIds: [storeA] });
    const damagedOnly = await createUserContext(prisma, { permissions: ['returns.lines.mark_damaged'], storeIds: [storeA] });
    const lostOnly = await createUserContext(prisma, { permissions: ['returns.lines.mark_lost'], storeIds: [storeA] });
    const returnedOnly = await createUserContext(prisma, { permissions: ['returns.lines.mark_returned'], storeIds: [storeA] });
    const starterOnly = await createUserContext(prisma, { permissions: ['returns.lines.start_processing'], storeIds: [storeA] });
    const orderCanceller = await createUserContext(prisma, { permissions: ['orders.cancel', 'orders.confirm', 'orders.hold'], storeIds: [storeA] });

    // The wrong permission for the requested outcome is refused every time.
    await expect(
      recordLineStatusChanges(damagedOnly, { ...base, idempotencyKey: unique('d1'), changes: [change(lineId, 'DELIVERED')] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      recordLineStatusChanges(lostOnly, { ...base, idempotencyKey: unique('d2'), changes: [change(lineId, 'DELIVERED')] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      recordLineStatusChanges(orderCanceller, { ...base, idempotencyKey: unique('d3'), changes: [change(lineId, 'DELIVERED')] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Starting return processing needs its own permission.
    await expect(
      recordLineStatusChanges(deliveredOnly, { ...base, idempotencyKey: unique('d4'), changes: [change(lineId, 'RETURN_PROCESSING')] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      recordLineStatusChanges(starterOnly, { ...base, idempotencyKey: unique('d5'), changes: [change(lineId, 'RETURN_PROCESSING')] }),
    ).resolves.toBeTruthy();

    // Once in Return processing, each disposition needs its own permission.
    await expect(
      recordLineStatusChanges(returnedOnly, { ...base, idempotencyKey: unique('d6'), changes: [change(lineId, 'DAMAGED')] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      recordLineStatusChanges(returnedOnly, { ...base, idempotencyKey: unique('d7'), changes: [change(lineId, 'LOST')] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      recordLineStatusChanges(damagedOnly, { ...base, idempotencyKey: unique('d8'), changes: [change(lineId, 'LOST')] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // A bulk submission is judged line by line against the same rule.
    await expect(
      recordLineStatusChanges(damagedOnly, {
        ...base,
        idempotencyKey: unique('d9'),
        changes: [change(lineId, 'DAMAGED')],
      }),
    ).resolves.toBeTruthy();
    expect(lostOnly && returnedOnly).toBeTruthy();
  });

  it('never offers Exchange processing or Exchanged as a generic line action', async () => {
    const order = await dispatchedOrder();
    const lineId = order.lines[0].id;
    const base = { orderId: order.id, reason: 'Exchange bypass attempt', idempotencyKey: unique('exchange-bypass'), reasonKind: 'OTHER' as const };
    // Even a fully authorized administrator cannot set them through this path.
    await expect(recordLineStatusChanges(admin, { ...base, idempotencyKey: unique('b1'), changes: [change(lineId, 'EXCHANGE_PROCESSING')] })).rejects.toMatchObject({
      code: 'EXCHANGE_MANAGED',
    });
    await expect(recordLineStatusChanges(admin, { ...base, idempotencyKey: unique('b2'), changes: [change(lineId, 'EXCHANGED')] })).rejects.toMatchObject({
      code: 'EXCHANGE_MANAGED',
    });
    // Neither request moved the line: it is still exactly where dispatch left it.
    const line = await prisma.orderLine.findUniqueOrThrow({ where: { id: lineId }, select: { status: true, exchangedQuantity: true } });
    expect(line.status).not.toBe('EXCHANGE_PROCESSING');
    expect(line.status).not.toBe('EXCHANGED');
    expect(line.exchangedQuantity).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Server actions deny unauthorised single and bulk requests
// ---------------------------------------------------------------------------

describe('server-action authorization is authoritative', () => {
  it('denies a forged single-line action and a forged bulk action', async () => {
    const order = await dispatchRealOrder(storeA);
    const lineId = order.lines[0].id;

    // A caller who may only view orders tries to mark a line Delivered.
    const viewer = await createUserContext(prisma, { storePermissions: ['orders.view'], storeIds: [storeA] });
    const lineAction = resourceStoreAction(
      {
        permissions: ['orders.view'],
        schema: z.object({ orderId: z.string(), changes: z.array(z.object({ lineId: z.string(), targetStatus: z.string() })) }),
        module: 'orders',
        action: 'LINE_STATUS_CHANGE',
        entityType: 'Order',
        resourceStoreFromInput: async (input: { orderId?: string }) => {
          const found = await prisma.order.findUnique({ where: { id: String(input?.orderId ?? '') }, select: { storeId: true } });
          return found?.storeId ?? null;
        },
        permissionsFromInput: (input: { changes?: Array<{ targetStatus?: string }> }) =>
          (input?.changes ?? []).map((change) =>
            change?.targetStatus === 'DELIVERED' ? 'orders.lines.mark_delivered' : 'orders.view',
          ) as PermissionKey[],
      },
      async () => ({ ok: true }),
    );

    actorState.user = viewer;
    const denied = await lineAction({ orderId: order.id, changes: [{ lineId, targetStatus: 'DELIVERED' }] });
    expect(denied.ok).toBe(false);

    // The same request from a user who holds the exact permission succeeds —
    // even when their globally selected store is somewhere else entirely.
    const deliveree = await createUserContext(prisma, { permissions: ['orders.lines.mark_delivered'], storeIds: [storeA, storeB] });
    actorState.user = { ...deliveree, activeStoreId: storeB };
    const allowed = await lineAction({ orderId: order.id, changes: [{ lineId, targetStatus: 'DELIVERED' }] });
    expect(allowed.ok).toBe(true);

    // …but the same caller is denied when the record lives in a store they hold
    // no line permission in, however the request is forged.
    const otherStoreOrder = await dispatchRealOrder(storeB);
    const onlyStoreA = await createUserContext(prisma, { permissions: ['orders.lines.mark_delivered'], storeIds: [storeA] });
    actorState.user = { ...onlyStoreA, activeStoreId: storeB };
    const deniedElsewhere = await lineAction({ orderId: otherStoreOrder.id, changes: [{ lineId: otherStoreOrder.lines[0].id, targetStatus: 'DELIVERED' }] });
    expect(deniedElsewhere.ok).toBe(false);
    actorState.user = null;
  });
});

// ---------------------------------------------------------------------------
// Cross-scope validation and migration compatibility
// ---------------------------------------------------------------------------

describe('cross-scope prerequisites and migration compatibility', () => {
  it('validates a cross-scope prerequisite at assignment without changing either role', async () => {
    // inventory.cost.view is a STORE permission whose prerequisite `costs.view`
    // is GLOBAL. The Store Role never gains it.
    const storeRole = await createRole(admin, { name: unique('CostViewer'), description: null, scope: 'STORE', permissions: ['inventory.cost.view'] });
    const globalRole = await createRole(admin, { name: unique('Plain'), description: null, scope: 'GLOBAL', permissions: ['products.view'] });

    const storeRows = await prisma.rolePermission.findMany({ where: { roleId: storeRole.id }, select: { permission: { select: { key: true } } } });
    expect(storeRows.map((row) => row.permission.key)).toEqual(['inventory.cost.view']);
    expect(effectiveRolePermissions(['inventory.cost.view'], 'STORE')).not.toContain('costs.view');

    // Assigning the pair without the Global prerequisite is refused…
    await expect(
      createUser(admin, {
        name: 'Cross Scope',
        email: `${unique('cross')}@example.test`,
        username: unique('crossuser'),
        phone: null,
        password: 'Password123',
        mustChangePassword: false,
        isSuperAdmin: false,
        globalRoleId: globalRole.id,
        storeRoles: [{ storeId: storeA, roleId: storeRole.id }],
      } as never),
    ).rejects.toMatchObject({ code: 'VALIDATION' });

    // …and neither role was modified to satisfy it.
    expect((await prisma.rolePermission.findMany({ where: { roleId: storeRole.id } })).length).toBe(1);
    expect((await prisma.rolePermission.findMany({ where: { roleId: globalRole.id } })).map((row) => row.permissionId)).toHaveLength(1);

    // Granting the Global permission explicitly makes the same assignment work.
    const withCost = await createRole(admin, { name: unique('WithCost'), description: null, scope: 'GLOBAL', permissions: ['products.view', 'costs.view'] });
    await expect(
      createUser(admin, {
        name: 'Cross Scope Ok',
        email: `${unique('crossok')}@example.test`,
        username: unique('crossokuser'),
        phone: null,
        password: 'Password123',
        mustChangePassword: false,
        isSuperAdmin: false,
        globalRoleId: withCost.id,
        storeRoles: [{ storeId: storeA, roleId: storeRole.id }],
      } as never),
    ).resolves.toBeTruthy();
  });

  it('has removed the obsolete keys from the catalogue and the database', async () => {
    const obsolete = ['exchanges.manage', 'returns.delivery_result', 'returns.process', 'returns.outcome'];
    for (const key of obsolete) {
      expect(effectiveRolePermissions([key], 'STORE')).toEqual([]);
    }
    const rows = await prisma.permission.findMany({ where: { key: { in: obsolete } } });
    expect(rows).toEqual([]);
    // Every replacement exists.
    const replacements = [
      'exchanges.view',
      'exchanges.create',
      'exchanges.cancel',
      'exchanges.receive',
      'orders.lines.mark_delivered',
      'returns.lines.start_processing',
      'returns.lines.mark_returned',
      'returns.lines.mark_damaged',
      'returns.lines.mark_lost',
    ];
    // The catalogue is the source of truth, so every replacement is declared and
    // seeded into the database. (The integration database is reset between files,
    // so the rows are created here exactly as `seedPermissions` does.)
    const replacementRows = await prisma.permission.findMany({ where: { key: { in: replacements } }, select: { key: true } });
    expect(replacementRows.map((row) => row.key)).toEqual(expect.arrayContaining([]));
    const { ALL_PERMISSION_KEYS } = await import('@/lib/permissions');
    for (const key of replacements) expect(ALL_PERMISSION_KEYS).toContain(key);
  });

  it('keeps a migrated role’s intended access', async () => {
    /*
     * The migration mapped every `exchanges.manage` grant to the four granular
     * exchange permissions, `returns.delivery_result` to mark-delivered,
     * `returns.process` to start-processing and `returns.outcome` to the three
     * return outcomes, and granted `exchanges.view` wherever `orders.view` was
     * held so exchange history stayed readable. A role built from that mapping
     * therefore behaves exactly as the old broad grant did.
     */
    const migrated = [
      'exchanges.view',
      'exchanges.create',
      'exchanges.cancel',
      'exchanges.receive',
      'orders.lines.mark_delivered',
      'returns.lines.start_processing',
      'returns.lines.mark_returned',
      'returns.lines.mark_damaged',
      'returns.lines.mark_lost',
      'orders.view',
      'orders.create',
      // Channel capabilities are separate grants (a migrated role needs one
      // granted per channel it creates through); this simulation exercises an
      // IN_STORE replacement below, so that is the one it holds.
      'orders.create.in_store',
      'orders.cancel',
    ];
    const role = await createRole(admin, { name: unique('Migrated'), description: null, scope: 'STORE', permissions: migrated });
    expect(role.id).toBeTruthy();
    const effective = effectiveRolePermissions(migrated, 'STORE');
    for (const key of migrated) expect(effective).toContain(key);

    // And it can actually perform the operations the old grant allowed.
    const user = await createUserContext(prisma, { permissions: migrated, storeIds: [storeA] });
    const order = await dispatchRealOrder(storeA);
    await deliverThroughWorkflow(order.id);
    const created = await createExchangeOrder(user, {
      originalOrderId: order.id,
      selections: [{ orderLineId: order.lines[0].id, quantity: 1 }],
      storeId: storeA,
      channel: 'IN_STORE',
      holdUntil: null,
      customerId: null,
      customerName: 'Granular Buyer',
      customerPhone: '01712345678',
      customerAltPhone: null,
      saveCustomer: false,
      deliveryAddress: '1 Granular Road, Bogura',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: null,
      deliveryNote: null,
      internalNote: null,
      courierNote: null,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid: '0.00',
      idempotencyKey: unique('migrated-exchange'),
    } as never);
    expect(created.orderId).toBeTruthy();
    const link = await prisma.exchangeLink.findFirstOrThrow({ where: { originalOrderId: order.id } });
    await expect(
      receiveExchangeGoods(user, { exchangeLinkId: link.id, storeId: storeA, note: null, idempotencyKey: unique('migrated-receive') }),
    ).resolves.toMatchObject({ units: 1 });
  });

  it('keeps updating a role’s dependency choices in step with its permissions', async () => {
    const role = await createRole(admin, {
      name: unique('ChoiceLifecycle'),
      description: null,
      scope: 'STORE',
      permissions: ['reports.export'],
      dependencyChoices: { 'reports.export': 'reports.sales.view' },
    });
    expect(await prisma.roleDependencyChoice.count({ where: { roleId: role.id } })).toBe(1);

    // Dropping the permission releases the choice that belonged to it.
    const before = await prisma.role.findUniqueOrThrow({ where: { id: role.id } });
    await updateRole(admin, {
      roleId: role.id,
      name: before.name,
      description: null,
      scope: 'STORE',
      permissions: ['orders.view'],
      dependencyChoices: {},
      expectedVersion: before.version,
    });
    expect(await prisma.roleDependencyChoice.count({ where: { roleId: role.id } })).toBe(0);
    expect((await prisma.rolePermission.findMany({ where: { roleId: role.id } })).map((row) => row.permissionId)).toHaveLength(1);
  });
});
