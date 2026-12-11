import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/service';
import { applyStockMovements, getAvailability } from '@/features/inventory/service';
import { bookConsignment } from '@/features/courier/service';
import { withTransaction } from '@/lib/db-utils';
import { bulkChangeStatus, bulkBookCourier, commonTargets, overridePreview, previewBulkStatus } from '@/features/orders/bulk';
import { canTransitionLine, deriveOrderStatusFromLines, permissionForTransition } from '@/features/orders/status';
import {
  assertOrderEditable,
  changeInternalStatus,
  createOrder,
  deleteCancelledOrder,
  getOrderDetail,
  listOrders,
  recordCollectedAmount,
  recordLineStatusChanges,
  setCourierStatusFromProvider,
  stockShortagesFor,
  updateOrder,
} from '@/features/orders/service';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let clerk: Awaited<ReturnType<typeof createUserContext>>;
let storeId: string;
let stockItemId: string;
let secondStockItemId: string;
const originalNodeEnv = process.env.NODE_ENV;
const env = process.env as Record<string, string | undefined>;

function setNodeEnv(value: string | undefined) {
  env.NODE_ENV = value;
}

async function bookOrder(orderId: string) {
  await bookConsignment(admin, {
    orderId,
    recipientName: 'Test Receiver',
    recipientPhone: '01712345678',
    recipientAddress: '12 Test Road, Bogura',
    codAmount: '2060.00',
    note: null,
  });
}

async function makeProduct(title: string, price = '1000.00'): Promise<string> {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title,
    baseSku: unique('ORD').toUpperCase(),
    productType: 'REGULAR',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: price,
    discountPrice: null,
    purchaseCost: '600.00',
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
  });
  return (await prisma.stockItem.findFirstOrThrow({ where: { productId: id } })).id;
}

async function stockIn(quantity: number, itemId = stockItemId): Promise<void> {
  await withTransaction(async (tx) => {
    await applyStockMovements(tx, [{ stockItemId: itemId, storeId, bucket: 'SELLABLE', quantity, type: 'PURCHASE_RECEIPT' }], {
      actorId: admin.id,
      actorName: admin.name,
    });
  });
}

async function balanceOf(itemId = stockItemId) {
  const availability = await getAvailability(storeId, [itemId]);
  return availability.get(itemId)!;
}

const baseOrder = () => ({
  storeId,
  channel: 'FACEBOOK' as const,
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
  lines: [{ stockItemId, quantity: 2, unitPrice: '1000.00', discountType: null as null, discountValue: null as null }],
  deliveryCharge: '60.00',
  orderDiscountType: null as null,
  orderDiscountValue: null as null,
  amountPaid: null as null,
  idempotencyKey: unique('order-create'),
});

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

afterEach(() => {
  setNodeEnv(originalNodeEnv);
});

beforeEach(async () => {
  setNodeEnv('development');
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
  const store = await createStore(prisma);
  storeId = store.id;
  stockItemId = await makeProduct(unique('Order item'));
  secondStockItemId = await makeProduct(unique('Order item B'));
  clerk = await createUserContext(prisma, {
    permissions: ['orders.view', 'orders.create', 'orders.edit', 'orders.confirm', 'orders.cancel', 'orders.dispatch', 'orders.collect'],
    storeIds: [storeId],
  });
  await stockIn(10);
  await stockIn(10, secondStockItemId);
});

describe('createOrder', () => {
  it('prices the order, snapshots the customer and reserves stock without touching on-hand', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });

    expect(order.internalStatus).toBe('PENDING');
    expect(order.courierStatus).toBe('NOT_BOOKED');
    expect(order.settlementStatus).toBe('UNSETTLED');
    expect(order.grossAmount.toString()).toBe('2000');
    expect(order.deliveryCharge.toString()).toBe('60');
    expect(order.customerCollectable.toString()).toBe('2060');
    expect(order.code).toMatch(/^ORD-/);
    expect(order.lines).toHaveLength(1);
    expect(order.lines[0]).toMatchObject({ quantity: 2, sku: expect.any(String), productCostSnapshot: expect.anything() });

    const created = await prisma.customer.findFirst({ where: { id: order.customerId ?? '' } });
    expect(created?.primaryPhone).toBe('01712345678');

    expect(await balanceOf()).toMatchObject({ onHand: 10, reserved: 2, available: 8 });
  });

  it('rejects a duplicate line, a missing item and is idempotent per key', async () => {
    const input = baseOrder();
    input.lines = [input.lines[0], { ...input.lines[0], quantity: 1 }];
    await expect(createOrder(clerk, input)).rejects.toMatchObject({ code: 'VALIDATION' });

    const single = baseOrder();
    await expect(createOrder(clerk, { ...single, lines: [{ ...single.lines[0], stockItemId: 'missing' }] })).rejects.toMatchObject({
      code: 'VALIDATION',
    });

    const keyed = baseOrder();
    const first = await createOrder(clerk, keyed);
    await expect(createOrder(clerk, keyed)).rejects.toMatchObject({ name: expect.stringContaining('Error') });
    expect(await prisma.order.count()).toBe(1);
    expect(first.id).toBeTruthy();
  });

  it('marks an overridden unit price and applies line discounts before the order discount', async () => {
    const input = baseOrder();
    const { id } = await createOrder(clerk, {
      ...input,
      lines: [{ stockItemId, quantity: 2, unitPrice: '900.00', discountType: 'PERCENT', discountValue: '10.00' }],
      orderDiscountType: 'FIXED',
      orderDiscountValue: '50.00',
    });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });

    expect(order.lines[0].isPriceOverridden).toBe(true);
    expect(order.lines[0].lineDiscount.toString()).toBe('180');
    expect(order.lines[0].lineTotal.toString()).toBe('1620');
    expect(order.orderDiscountAmount.toString()).toBe('50');
    expect(order.customerCollectable.toString()).toBe('1630');
  });
});

describe('status chosen at creation', () => {
  it('opens a shipping order On hold when asked', async () => {
    const created = await createOrder(admin, { ...baseOrder(), initialStatus: 'ON_HOLD' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: created.id }, select: { internalStatus: true, lines: { select: { status: true } } } });
    expect(order.internalStatus).toBe('ON_HOLD');
    // The lines say the same thing, so nothing reads as pending underneath.
    expect(order.lines.every((line) => line.status === 'ON_HOLD')).toBe(true);
    // On hold still holds the reservation: the stock is kept for this order.
    expect(await balanceOf()).toMatchObject({ reserved: 2 });
  });

  it('opens a shipping order as a Pre-order when asked', async () => {
    const created = await createOrder(admin, { ...baseOrder(), initialStatus: 'PRE_ORDER' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: created.id }, select: { internalStatus: true } });
    expect(order.internalStatus).toBe('PRE_ORDER');
  });

  it('refuses On hold and Pre-order on a counter sale', async () => {
    await expect(createOrder(admin, { ...baseOrder(), channel: 'IN_STORE', initialStatus: 'ON_HOLD' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    await expect(createOrder(admin, { ...baseOrder(), channel: 'IN_STORE', initialStatus: 'PRE_ORDER' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
  });

  it('records a counter sale as handed over, never as pending', async () => {
    const created = await createOrder(admin, { ...baseOrder(), channel: 'IN_STORE' });
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: created.id },
      select: { internalStatus: true, statusHistory: { select: { toStatus: true } }, lines: { select: { status: true } } },
    });
    expect(order.internalStatus).toBe('DELIVERED');
    expect(order.lines.every((line) => line.status === 'DELIVERED')).toBe(true);
    // The history must not contain a step the sale never took.
    expect(order.statusHistory.map((row) => row.toStatus)).not.toContain('PENDING');
  });

  it('still opens Pending by default when there is enough stock', async () => {
    const created = await createOrder(admin, baseOrder());
    const order = await prisma.order.findUniqueOrThrow({ where: { id: created.id }, select: { internalStatus: true } });
    expect(order.internalStatus).toBe('PENDING');
  });

  /*
   * The automatic rule that predates the choice: an order asking for more than
   * the store holds becomes a pre-order of its own accord, and the history says
   * why. It must keep working now that a status can also be chosen.
   */
  it('makes an under-stocked order a Pre-order automatically, with a reason', async () => {
    const created = await createOrder(admin, {
      ...baseOrder(),
      lines: [{ stockItemId, quantity: 50, unitPrice: '1000.00', discountType: null, discountValue: null }],
    });
    const order = await prisma.order.findUniqueOrThrow({
      where: { id: created.id },
      select: { internalStatus: true, statusHistory: { select: { toStatus: true, reason: true } } },
    });
    expect(order.internalStatus).toBe('PRE_ORDER');
    const entry = order.statusHistory.find((row) => row.toStatus === 'PRE_ORDER');
    expect(entry?.reason ?? '').toMatch(/pre-order/i);
  });

  it('opens a short order as a pre-order even when On hold was requested', async () => {
    // A hold still reserves stock; a shortage has to remain an unreserved pre-order.
    const created = await createOrder(admin, {
      ...baseOrder(),
      initialStatus: 'ON_HOLD',
      lines: [{ stockItemId, quantity: 50, unitPrice: '1000.00', discountType: null, discountValue: null }],
    });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: created.id }, select: { internalStatus: true } });
    expect(order.internalStatus).toBe('PRE_ORDER');
    expect(await balanceOf()).toMatchObject({ onHand: 10, reserved: 0 });
  });
});

describe('changeInternalStatus', () => {
  it('dispatches a confirmed order exactly once even when two requests race', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await bookOrder(id);

    const results = await Promise.allSettled([
      changeInternalStatus(clerk, { orderId: id, status: 'DISPATCHED' }),
      changeInternalStatus(clerk, { orderId: id, status: 'DISPATCHED' }),
    ]);
    // Either the second call loses the transition check or it succeeds as a
    // no-op ("already dispatched"); what must never happen is consuming the
    // reservation twice.
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    const balance = await balanceOf();
    expect(balance).toMatchObject({ onHand: 8, reserved: 0 });
    expect(await prisma.inventoryMovement.count({ where: { movementType: 'SALE' } })).toBe(1);
  });

  it('moves PENDING → CONFIRMED → DISPATCHED and consumes the reservation on dispatch', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).internalStatus).toBe('CONFIRMED');
    expect(await balanceOf()).toMatchObject({ onHand: 10, reserved: 2 });

    await bookOrder(id);
    await changeInternalStatus(clerk, { orderId: id, status: 'DISPATCHED' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(order.internalStatus).toBe('DISPATCHED');
    expect(order.courierStatus).toBe('BOOKED');
    expect(order.lines[0].status).toBe('DISPATCHED');
    expect(await balanceOf()).toMatchObject({ onHand: 8, reserved: 0, available: 8 });

    const movements = await prisma.inventoryMovement.findMany({ where: { stockItemId }, orderBy: { createdAt: 'asc' } });
    expect(movements.map((movement) => movement.movementType)).toEqual(['PURCHASE_RECEIPT', 'RESERVATION', 'RESERVATION_RELEASE', 'SALE']);
  });

  it('releases the reservation on cancel and re-reserves if the order is revived', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CANCELLED', reason: 'Customer changed mind' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).cancelReason).toBe('Customer changed mind');
    expect(await balanceOf()).toMatchObject({ onHand: 10, reserved: 0, available: 10 });

    await changeInternalStatus(clerk, { orderId: id, status: 'PENDING', reason: 'Customer came back' });
    expect(await balanceOf()).toMatchObject({ onHand: 10, reserved: 2, available: 8 });
  });

  it('refuses a transition outside the matrix without an override, and audits a status-only override', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await expect(changeInternalStatus(clerk, { orderId: id, status: 'PENDING' })).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    await expect(changeInternalStatus(admin, { orderId: id, status: 'PENDING', override: true, reason: 'x' })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    await changeInternalStatus(admin, { orderId: id, status: 'PENDING', override: true, reason: 'Legacy status correction' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true, statusHistory: true } });
    expect(order.internalStatus).toBe('PENDING');
    // An override changes only the header; physical line state and stock history stay intact.
    expect(order.lines[0]?.status).toBe('CONFIRMED');
    expect(order.statusHistory.some((entry) => entry.reason === 'Legacy status correction')).toBe(true);
  });

  it('refuses to dispatch when reserved stock was consumed elsewhere unless the override is allowed', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await bookOrder(id);
    // An exceptional sale consumes stock that had been reserved for this order.
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: -9, type: 'SALE', allowNegative: true }], {
        actorId: admin.id,
        actorName: admin.name,
      });
    });
    await expect(changeInternalStatus(clerk, { orderId: id, status: 'DISPATCHED' })).rejects.toMatchObject({ name: expect.stringContaining('Error') });
    await changeInternalStatus(clerk, { orderId: id, status: 'DISPATCHED', allowStockOverride: true });
    expect(await balanceOf()).toMatchObject({ onHand: -1, reserved: 0 });
  });

  it('keeps courier and settlement dimensions untouched and records history + activity', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    const history = await prisma.orderStatusHistory.findMany({ where: { orderId: id }, orderBy: { createdAt: 'asc' } });
    expect(history.map((entry) => [entry.scope, entry.toStatus])).toEqual([
      ['ORDER', 'PENDING'],
      ['ORDER', 'CONFIRMED'],
    ]);
    const actions = await prisma.activityLog.findMany({ where: { entityId: id }, orderBy: { createdAt: 'asc' } });
    expect(actions.map((entry) => entry.action)).toContain('ORDER_CREATED');
    expect(actions.map((entry) => entry.action)).toContain('ORDER_STATUS_CHANGED');
    const order = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(order.courierStatus).toBe('NOT_BOOKED');
    expect(order.settlementStatus).toBe('UNSETTLED');
  });
});

describe('assertOrderEditable (spec 7.7)', () => {
  it('allows preparation edits but requires after-dispatch permission once a courier parcel is booked', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await expect(assertOrderEditable(clerk, id)).resolves.toBeUndefined();
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await expect(assertOrderEditable(clerk, id)).resolves.toBeUndefined();
    await bookOrder(id);
    await expect(assertOrderEditable(clerk, id)).rejects.toMatchObject({ code: 'EDIT_REQUIRES_ADMIN' });
    const courierEditor = await createUserContext(prisma, {
      permissions: ['orders.edit', 'orders.edit_after_dispatch'],
      storeIds: [storeId],
    });
    await expect(assertOrderEditable(courierEditor, id)).resolves.toBeUndefined();
  });

  it('treats on hold and pre-order as ordinary editable work', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'ON_HOLD' });
    await expect(assertOrderEditable(clerk, id)).resolves.toBeUndefined();
  });

  it('locks dispatched orders to the after-dispatch permission', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await bookOrder(id);
    await changeInternalStatus(clerk, { orderId: id, status: 'DISPATCHED' });
    await expect(assertOrderEditable(clerk, id)).rejects.toMatchObject({ code: 'EDIT_REQUIRES_ADMIN' });
    const afterDispatchEditor = await createUserContext(prisma, {
      permissions: ['orders.edit', 'orders.edit_after_dispatch'],
      storeIds: [storeId],
    });
    await expect(assertOrderEditable(afterDispatchEditor, id)).resolves.toBeUndefined();
  });

  it('rejects a user without orders.edit even on an editable order', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const viewer = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [storeId] });
    await expect(assertOrderEditable(viewer, id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('updateOrder', () => {
  it('applies a reservation delta and enforces the expected version', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const before = await prisma.order.findUniqueOrThrow({ where: { id } });
await updateOrder(clerk, {
      orderId: id,
      expectedVersion: before.version,
      customerName: before.customerName,
      customerPhone: before.customerPhone ?? '01712345678',
      customerAltPhone: null,
      deliveryAddress: '12 Test Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      internalNote: 'changed address',
      lines: [{ stockItemId, quantity: 5, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      reason: 'Customer increased the quantity',
      idempotencyKey: unique('order-update'),
    });
    expect(await balanceOf()).toMatchObject({ onHand: 10, reserved: 5, available: 5 });

    const stale = await updateOrder(clerk, {
      orderId: id,
      expectedVersion: before.version,
      customerName: before.customerName,
      customerPhone: before.customerPhone ?? '01712345678',
      customerAltPhone: null,
      deliveryAddress: '12 Test Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      internalNote: null,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      reason: null,
      idempotencyKey: unique('order-update'),
    }).catch((error) => error);
    expect(stale.code).toBe('VERSION_CONFLICT');
  });

  it('allows an authorized details-only edit after dispatch when line items are unchanged', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await bookOrder(id);
    await changeInternalStatus(clerk, { orderId: id, status: 'DISPATCHED' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id } });
    const edit = (editor: typeof clerk, reason: string | null = 'Correcting a typo') =>
      updateOrder(editor, {
        orderId: id,
        expectedVersion: order.version,
        customerName: order.customerName,
        customerPhone: order.customerPhone ?? '01712345678',
        customerAltPhone: null,
        deliveryAddress: '12 Test Road',
        deliveryDistrict: 'Bogura',
        deliveryUpazila: 'Sadar',
        deliveryNote: null,
        internalNote: 'post dispatch edit',
        lines: [{ stockItemId, quantity: 2, unitPrice: '1000.00', discountType: null, discountValue: null }],
        deliveryCharge: '60.00',
        orderDiscountType: null,
        orderDiscountValue: null,
        reason,
        idempotencyKey: unique('order-update'),
      });
    await expect(edit(admin, null)).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(edit(clerk)).rejects.toMatchObject({ code: 'EDIT_AFTER_DISPATCH' });
    await expect(edit(admin)).resolves.toBeUndefined();
  });

  it('requires an administrator to change line items after courier booking', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await bookOrder(id);
    await changeInternalStatus(clerk, { orderId: id, status: 'DISPATCHED' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id } });

    const courierLineEditor = await createUserContext(prisma, {
      permissions: ['orders.edit', 'orders.edit_after_dispatch'],
      storeIds: [storeId],
    });
    await expect(updateOrder(courierLineEditor, {
      orderId: id,
      expectedVersion: order.version,
      customerName: order.customerName,
      customerPhone: order.customerPhone ?? '01712345678',
      customerAltPhone: null,
      deliveryAddress: '12 Test Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      internalNote: order.internalNote,
      lines: [{ stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      reason: 'Correcting the shipped quantity',
      idempotencyKey: unique('order-update'),
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('settlement and courier fields', () => {
  it('caps collected amounts at the customer collectable total', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await expect(recordCollectedAmount(clerk, id, '5000.00')).rejects.toMatchObject({ code: 'OVER_COLLECTION' });
    await recordCollectedAmount(clerk, id, '2060.00', 'Cash on delivery');
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).collectedAmount?.toString()).toBe('2060');
    await expect(recordCollectedAmount(clerk, id, '-1')).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('accepts a courier status without completing the internal dimension, and flags a sync', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    const applied = await withTransaction((tx) => setCourierStatusFromProvider(tx, id, 'DELIVERED', { note: 'POD received' }));
    expect(applied.changed).toBe(true);

    const order = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(order.courierStatus).toBe('DELIVERED');
    expect(order.internalStatus).toBe('PENDING');
    expect(order.settlementStatus).toBe('UNSETTLED');
    expect(order.courierSyncStatus).toBe('REQUIRED');

    const history = await prisma.orderStatusHistory.findFirstOrThrow({ where: { orderId: id, scope: 'COURIER' } });
    expect(history.toStatus).toBe('DELIVERED');
    expect(await prisma.orderDeliveryLog.count({ where: { orderId: id } })).toBe(1);
  });
});

describe('listOrders', () => {
  it('filters by stage, search text and workflow flags', async () => {
    const first = await createOrder(clerk, baseOrder());
    const secondInput = baseOrder();
    secondInput.lines = [{ ...secondInput.lines[0], quantity: 1 }];
    const second = await createOrder(clerk, secondInput);
    await changeInternalStatus(clerk, { orderId: second.id, status: 'CONFIRMED' });
    await withTransaction((tx) => setCourierStatusFromProvider(tx, second.id, 'DELIVERED', {}));

    const all = await listOrders({ page: 1, pageSize: 10, storeId });
    expect(all.total).toBe(2);

    const confirmed = await listOrders({ page: 1, pageSize: 10, storeId, status: 'CONFIRMED' });
    expect(confirmed.rows.map((row) => row.id)).toEqual([second.id]);

    const byCode = await listOrders({ page: 1, pageSize: 10, storeId, q: (await prisma.order.findUniqueOrThrow({ where: { id: first.id } })).code });
    expect(byCode.total).toBe(1);

    const flagged = await listOrders({ page: 1, pageSize: 10, storeId, flag: 'courier_sync' });
    expect(flagged.rows.map((row) => row.id)).toEqual([second.id]);

    const courierFiltered = await listOrders({ page: 1, pageSize: 10, storeId, courierStatus: 'NOT_BOOKED' });
    expect(courierFiltered.rows.map((row) => row.id)).toEqual([first.id]);

    const detail = await getOrderDetail(first.id);
    expect(detail.lines).toHaveLength(1);
    expect(detail.statusHistory.length).toBeGreaterThan(0);
  });
});

describe('cancelOrder', () => {
  it('cancels with a reason and releases reservations', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CANCELLED', reason: 'Out of stock' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(order.internalStatus).toBe('CANCELLED');
    expect(await balanceOf()).toMatchObject({ onHand: 10, reserved: 0 });
  });
});

describe('bulk order actions (spec 7.2)', () => {
  it('offers only statuses every selected order can reach', () => {
    // Pending can go to Confirmed; Return processing cannot.
    expect(commonTargets(['PENDING', 'PENDING'])).toContain('CONFIRMED');
    expect(commonTargets(['PENDING', 'RETURN_PROCESSING'])).toHaveLength(0);
    expect(commonTargets([])).toHaveLength(0);
  });

  it('previews eligible and blocked orders separately, with reasons', async () => {
    const pending = await createOrder(clerk, baseOrder());
    const second = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: second.id, status: 'CONFIRMED' });
    await bookOrder(second.id);
    await changeInternalStatus(clerk, { orderId: second.id, status: 'DISPATCHED' });

    const preview = await previewBulkStatus(clerk, { orderIds: [pending.id, second.id], target: 'CANCELLED' });
    expect(preview.eligible.map((entry) => entry.orderId)).toEqual([pending.id]);
    expect(preview.blocked).toHaveLength(1);
    // Dispatched goods are physically out, so cancellation is refused with a reason.
    expect(preview.blocked[0]?.reason).toContain('cancellation is not allowed after dispatch');
  });

  it('updates eligible orders and reports the rest without rolling back', async () => {
    const a = await createOrder(clerk, baseOrder());
    const b = await createOrder(clerk, baseOrder());
    const tooLate = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: tooLate.id, status: 'CONFIRMED' });
    await bookOrder(tooLate.id);
    await changeInternalStatus(clerk, { orderId: tooLate.id, status: 'DISPATCHED' });

    const result = await bulkChangeStatus(clerk, { orderIds: [a.id, b.id, tooLate.id], target: 'CANCELLED', reason: 'customer changed mind' });
    expect(result.updated.map((entry) => entry.orderId).sort()).toEqual([a.id, b.id].sort());
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.orderId).toBe(tooLate.id);

    // The reason is recorded on every updated order (BP-45).
    const cancelled = await prisma.order.findMany({ where: { id: { in: [a.id, b.id] } }, select: { internalStatus: true, cancelReason: true } });
    expect(cancelled.every((order) => order.internalStatus === 'CANCELLED')).toBe(true);
    expect(cancelled.every((order) => order.cancelReason === 'customer changed mind')).toBe(true);
    // The blocked order is untouched.
    const blocked = await prisma.order.findUniqueOrThrow({ where: { id: tooLate.id }, select: { internalStatus: true } });
    expect(blocked.internalStatus).toBe('DISPATCHED');
  });

  it('requires a reason before a cancellation reaches the service', async () => {
    const order = await createOrder(clerk, baseOrder());
    const preview = await previewBulkStatus(clerk, { orderIds: [order.id], target: 'CANCELLED' });
    expect(preview.eligible).toHaveLength(1);
    const result = await bulkChangeStatus(clerk, { orderIds: [order.id], target: 'CANCELLED' });
    expect(result.updated).toHaveLength(0);
    expect(result.failed[0]?.reason).toMatch(/cancellation requires a reason/i);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('PENDING');
  });

  it('refuses courier booking for orders that are not confirmed', async () => {
    const order = await createOrder(clerk, baseOrder());
    const courierClerk = await createUserContext(prisma, { permissions: ['orders.courier'], storeIds: [storeId] });
    const result = await bulkBookCourier(courierClerk, { orderIds: [order.id] });
    expect(result.updated).toHaveLength(0);
    expect(result.failed[0]?.reason).toContain('Must be Confirmed before courier booking');
  });
});

describe('status transition permissions (spec 7.2/7.6)', () => {
  it('authorises each target against its own permission', () => {
    // A bulk action must not demand every status permission at once, or a clerk
    // allowed to cancel would be unable to cancel anything.
    expect(permissionForTransition('CONFIRMED')).toBe('orders.confirm');
    expect(permissionForTransition('DISPATCHED')).toBe('orders.dispatch');
    expect(permissionForTransition('ON_HOLD')).toBe('orders.hold');
    expect(permissionForTransition('CANCELLED')).toBe('orders.cancel');
    // An override is an administrator power, whatever the target.
    expect(permissionForTransition('CANCELLED', true)).toBe('orders.status.override');
    expect(permissionForTransition('DELIVERED', true)).toBe('orders.status.override');
  });
});

describe('per-line status rules (spec 7.5, BP-47/48)', () => {
  it('only allows the physical outcomes a line can reach', () => {
    expect(canTransitionLine('DISPATCHED', 'DELIVERED')).toBe(true);
    expect(canTransitionLine('DELIVERED', 'RETURN_PROCESSING')).toBe(true);
    expect(canTransitionLine('RETURN_PROCESSING', 'RETURNED')).toBe(true);
    // Goods cannot be returned before they were dispatched, or "delivered"
    // twice, so those moves are refused rather than silently written.
    expect(canTransitionLine('CONFIRMED', 'RETURNED')).toBe(false);
    expect(canTransitionLine('PENDING', 'DELIVERED')).toBe(false);
    expect(canTransitionLine('DELIVERED', 'DELIVERED')).toBe(false);
    expect(canTransitionLine('CANCELLED', 'DELIVERED')).toBe(false);
  });

  it('derives the order status from lines once goods are out', () => {
    expect(deriveOrderStatusFromLines(['DISPATCHED', 'DISPATCHED'])).toBe('DISPATCHED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'DELIVERED'])).toBe('DELIVERED');
    expect(deriveOrderStatusFromLines(['RETURNED', 'RETURNED'])).toBe('RETURNED');
    // One delivered, one still out: partially delivered.
    expect(deriveOrderStatusFromLines(['DELIVERED', 'DISPATCHED'])).toBe('PARTIALLY_DELIVERED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'RETURN_PROCESSING'])).toBe('MIXED');
    expect(deriveOrderStatusFromLines(['DELIVERED', 'EXCHANGED'])).toBe('PARTIALLY_EXCHANGED');
    expect(deriveOrderStatusFromLines(['CANCELLED', 'DELIVERED'])).toBe('DELIVERED');
    // Preparation-stage lines do not drive the header.
    expect(deriveOrderStatusFromLines(['PENDING', 'PENDING'])).toBeNull();
    expect(deriveOrderStatusFromLines([])).toBeNull();
  });

  it('refuses derived delivery, return, and exchange states through generic status changes, including overrides', async () => {
    const order = await createOrder(clerk, baseOrder());
    const derivedStatuses = [
      'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED',
      'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'EXCHANGED', 'MIXED',
    ] as const;
    for (const status of derivedStatuses) {
      await expect(changeInternalStatus(admin, {
        orderId: order.id,
        status,
        override: true,
        reason: 'Attempt generic derived status',
      })).rejects.toMatchObject({
        code: status === 'DELIVERED' || status === 'PARTIALLY_DELIVERED' ? 'DELIVERY_QUANTITY_REQUIRED' : 'WORKFLOW_ACTION_REQUIRED',
      });
    }
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { internalStatus: true } })).internalStatus).toBe('PENDING');
  });

  it('refuses delivered quantity changes before dispatch and leaves the line untouched', async () => {
    const order = await createOrder(clerk, baseOrder());
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: order.id }, select: { id: true } });
    const current = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { version: true } });
    await expect(recordLineStatusChanges(clerk, {
      orderId: order.id,
      expectedVersion: current.version,
      idempotencyKey: unique('premature-delivery'),
      reason: 'Not dispatched yet',
      reasonKind: 'OTHER',
      changes: [{ orderLineId: line.id, quantity: 1, status: 'DELIVERED' }],
    })).rejects.toMatchObject({ code: 'LINE_NOT_DISPATCHED' });
    const after = await prisma.orderLine.findUniqueOrThrow({ where: { id: line.id }, select: { status: true } });
    expect(after.status).toBe('PENDING');
  });

  it('derives Mixed for different physical outcomes and blocks an ambiguous bulk dispatch', async () => {
    const order = await createOrder(clerk, {
      ...baseOrder(),
      lines: [
        { stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null },
        { stockItemId: secondStockItemId, quantity: 1, unitPrice: '1500.00', discountType: null, discountValue: null },
      ],
    });
    await changeInternalStatus(clerk, { orderId: order.id, status: 'CONFIRMED' });
    await bookOrder(order.id);
    await changeInternalStatus(clerk, { orderId: order.id, status: 'DISPATCHED' });
    const dispatched = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { version: true, lines: { orderBy: { position: 'asc' }, select: { id: true } } },
    });

    await recordLineStatusChanges(admin, {
      orderId: order.id,
      expectedVersion: dispatched.version,
      idempotencyKey: unique('order-outcomes'),
      reason: 'One parcel item returned',
      reasonKind: 'COURIER_RETURN',
      changes: [
        { orderLineId: dispatched.lines[0]!.id, quantity: 1, status: 'DELIVERED' },
        { orderLineId: dispatched.lines[1]!.id, quantity: 1, status: 'RETURN_PROCESSING' },
      ],
    });
    const mixed = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { internalStatus: true, attentionNeeded: true } });
    expect(mixed).toEqual({ internalStatus: 'MIXED', attentionNeeded: false });

    // Simulate a stale legacy header that would otherwise make bulk dispatch
    // appear reachable. The line-level guard still blocks it with an explanation.
    await prisma.order.update({ where: { id: order.id }, data: { internalStatus: 'READY_TO_DISPATCH' } });
    const preview = await previewBulkStatus(admin, { orderIds: [order.id], target: 'DISPATCHED' });
    expect(preview.eligible).toHaveLength(0);
    expect(preview.blocked[0]?.reason).toContain('mixed line quantity states');
    const result = await bulkChangeStatus(admin, { orderIds: [order.id], target: 'DISPATCHED' });
    expect(result.updated).toHaveLength(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).internalStatus).toBe('READY_TO_DISPATCH');
  });

  it('derives partial and complete delivery from quantities without a competing resolution flag', async () => {
    const order = await createOrder(clerk, {
      ...baseOrder(),
      lines: [
        { stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null },
        { stockItemId: secondStockItemId, quantity: 1, unitPrice: '1500.00', discountType: null, discountValue: null },
      ],
    });
    await changeInternalStatus(clerk, { orderId: order.id, status: 'CONFIRMED' });
    await bookOrder(order.id);
    await changeInternalStatus(clerk, { orderId: order.id, status: 'DISPATCHED' });

    const firstSnapshot = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { version: true, lines: { orderBy: { position: 'asc' }, select: { id: true, quantity: true } } },
    });
    const dispatchHistory = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: order.id, orderLineId: firstSnapshot.lines[0]!.id, toStatus: 'DISPATCHED' },
      select: { scope: true, quantity: true, actorId: true, actorName: true, reason: true, createdAt: true },
    });
    expect(dispatchHistory).toMatchObject({ scope: 'LINE', quantity: 1, actorId: clerk.id, actorName: clerk.name, reason: 'Order dispatched' });
    expect(dispatchHistory.createdAt).toBeInstanceOf(Date);
    await recordLineStatusChanges(clerk, {
      orderId: order.id,
      expectedVersion: firstSnapshot.version,
      idempotencyKey: unique('partial-delivery'),
      reason: 'First item delivered',
      reasonKind: 'OTHER',
      changes: [{ orderLineId: firstSnapshot.lines[0]!.id, quantity: 1, status: 'DELIVERED' }],
    });
    const partial = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { internalStatus: true, lines: { orderBy: { position: 'asc' }, select: { status: true } } },
    });
    expect(partial.internalStatus).toBe('PARTIALLY_DELIVERED');
    expect(partial.lines.map((line) => line.status)).toEqual(['DELIVERED', 'DISPATCHED']);
    const deliveryHistory = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: order.id, orderLineId: firstSnapshot.lines[0]!.id, toStatus: 'DELIVERED' },
      select: { fromStatus: true, toStatus: true, scope: true, orderLineId: true, quantity: true, reason: true, actorId: true, actorName: true, createdAt: true },
    });
    expect(deliveryHistory).toMatchObject({
      fromStatus: 'DISPATCHED',
      toStatus: 'DELIVERED',
      scope: 'LINE',
      orderLineId: firstSnapshot.lines[0]!.id,
      quantity: 1,
      reason: 'First item delivered',
      actorId: clerk.id,
      actorName: clerk.name,
    });
    expect(deliveryHistory.createdAt).toBeInstanceOf(Date);

    const remaining = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { version: true, lines: { where: { status: 'DISPATCHED' }, select: { id: true, quantity: true } } },
    });
    await recordLineStatusChanges(clerk, {
      orderId: order.id,
      expectedVersion: remaining.version,
      idempotencyKey: unique('complete-delivery'),
      reason: 'Remaining item delivered',
      reasonKind: 'OTHER',
      changes: remaining.lines.map((line) => ({ orderLineId: line.id, quantity: line.quantity, status: 'DELIVERED' as const })),
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { internalStatus: true } })).internalStatus).toBe('DELIVERED');
  });
});

describe('stock shortage on confirm (spec 7.6)', () => {
  it('reports required, available and short-by per line after stock is consumed elsewhere', async () => {
    const order = await createOrder(clerk, baseOrder());
    // 10 on hand, 2 reserved for this order — then sell 9 elsewhere, leaving 1.
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: -9, type: 'SALE', allowNegative: true }], {
        actorId: admin.id,
        actorName: admin.name,
      });
    });
    const shortages = await stockShortagesFor(order.id);
    expect(shortages).toHaveLength(1);
    expect(shortages[0]).toMatchObject({ required: 2, available: 1, shortBy: 1 });
  });

  it('does not disclose another store’s shortage figures', async () => {
    const order = await createOrder(clerk, baseOrder());
    const otherStore = await createStore(prisma);
    const outsider = await createUserContext(prisma, { permissions: ['orders.view'], storeIds: [otherStore.id] });
    await expect(stockShortagesFor(order.id, outsider)).rejects.toThrow(/access to that order/i);
  });

  it('refuses to confirm a short order and allows it with a stock override', async () => {
    const order = await createOrder(clerk, baseOrder());
    await withTransaction(async (tx) => {
      await applyStockMovements(tx, [{ stockItemId, storeId, bucket: 'SELLABLE', quantity: -9, type: 'SALE', allowNegative: true }], {
        actorId: admin.id,
        actorName: admin.name,
      });
    });
    await expect(changeInternalStatus(clerk, { orderId: order.id, status: 'CONFIRMED' })).rejects.toThrow(/too short/i);

    // Nothing moved on the refusal.
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { internalStatus: true } });
    expect(after.internalStatus).toBe('PENDING');

    // With the override the order confirms even though stock is short.
    await changeInternalStatus(admin, { orderId: order.id, status: 'CONFIRMED', allowStockOverride: true, reason: 'customer is aware of the wait' });
    const confirmed = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { internalStatus: true } });
    expect(confirmed.internalStatus).toBe('CONFIRMED');
  });

  it('leaves a fully stocked order confirmable', async () => {
    const order = await createOrder(clerk, baseOrder());
    expect(await stockShortagesFor(order.id)).toHaveLength(0);
    await changeInternalStatus(clerk, { orderId: order.id, status: 'CONFIRMED' });
    const after = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { internalStatus: true } });
    expect(after.internalStatus).toBe('CONFIRMED');
  });
});

describe('pre-order status progression', () => {
  it('blocks advancement until every active line is stocked, then waits for staff', async () => {
    const line = baseOrder().lines[0];
    const order = await createOrder(admin, {
      ...baseOrder(),
      lines: [
        { ...line, quantity: 50 },
        { ...line, stockItemId: secondStockItemId, quantity: 20 },
      ],
    });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { internalStatus: true } })).internalStatus).toBe('PRE_ORDER');

    const shortages = await stockShortagesFor(order.id);
    expect(shortages).toHaveLength(2);
    expect(shortages.map(({ required, available, shortBy }) => ({ required, available, shortBy }))).toEqual([
      { required: 50, available: 10, shortBy: 40 },
      { required: 20, available: 10, shortBy: 10 },
    ]);

    await expect(changeInternalStatus(admin, { orderId: order.id, status: 'PENDING', allowStockOverride: true })).rejects.toThrow(/every active line/i);
    await expect(changeInternalStatus(admin, { orderId: order.id, status: 'CONFIRMED', allowStockOverride: true })).rejects.toThrow(/required 50.*short by 40/i);
    const preview = await previewBulkStatus(admin, { orderIds: [order.id], target: 'PENDING' });
    expect(preview.eligible).toHaveLength(0);
    expect(preview.blocked[0]?.reason).toMatch(/short by 40/);

    // Receiving the missing units only changes inventory; no status is promoted.
    await stockIn(40, stockItemId);
    await stockIn(10, secondStockItemId);
    expect(await stockShortagesFor(order.id)).toHaveLength(0);
    const afterReceipt = await prisma.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { internalStatus: true, lines: { select: { status: true } } },
    });
    expect(afterReceipt.internalStatus).toBe('PRE_ORDER');
    expect(afterReceipt.lines.every((entry) => entry.status === 'PRE_ORDER')).toBe(true);

    // Stock is now sufficient, but only the staff status action advances it.
    await changeInternalStatus(admin, { orderId: order.id, status: 'PENDING' });
    const pending = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { internalStatus: true, lines: { select: { status: true } } } });
    expect(pending.internalStatus).toBe('PENDING');
    expect(pending.lines.every((entry) => entry.status === 'PENDING')).toBe(true);
    await changeInternalStatus(admin, { orderId: order.id, status: 'CONFIRMED' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id }, select: { internalStatus: true } })).internalStatus).toBe('CONFIRMED');
  });
});

describe('in-store sales (spec 7.4 F)', () => {
  it('creates a delivered, fully paid order and deducts stock immediately', async () => {
    const before = await getAvailability(storeId, [stockItemId]);
    const order = await createOrder(clerk, {
      ...baseOrder(),
      channel: 'IN_STORE',
      deliveryCharge: null,
      customerPhone: '01712345678',
    });

    const detail = await getOrderDetail(order.id);
    expect(detail.internalStatus).toBe('DELIVERED');
    expect(detail.settlementStatus).toBe('SETTLED');
    expect(detail.deliveryCharge.toFixed(2)).toBe('0.00');
    expect(detail.amountPaid?.toFixed(2)).toBe(detail.customerCollectable.toFixed(2));
    expect(detail.lines.every((line) => line.status === 'DELIVERED')).toBe(true);

    // Stock left the shelf now: on hand drops, and nothing stays reserved.
    const after = await getAvailability(storeId, [stockItemId]);
    expect(after.get(stockItemId)!.onHand).toBe(before.get(stockItemId)!.onHand - 2);
    expect(after.get(stockItemId)!.reserved).toBe(before.get(stockItemId)!.reserved);
  });

  it('keeps a courier note off an in-store sale', async () => {
    const order = await createOrder(clerk, {
      ...baseOrder(),
      channel: 'IN_STORE',
      courierNote: 'never printed, this is a counter sale',
    });
    const detail = await getOrderDetail(order.id);
    expect(detail.courierNote).toBeNull();
  });
});

describe('cancelling, reinstating and deleting', () => {
  it('brings every line back when a cancelled order is reinstated', async () => {
    const order = await createOrder(clerk, baseOrder());
    await changeInternalStatus(admin, { orderId: order.id, status: 'CANCELLED', reason: 'Customer changed their mind' });

    // Cancelling parks the lines too, so nothing is left promising stock.
    const cancelled = await getOrderDetail(order.id);
    expect(cancelled.lines.every((line) => line.status === 'CANCELLED')).toBe(true);

    await changeInternalStatus(admin, { orderId: order.id, status: 'PENDING', reason: 'Customer came back' });
    const restored = await getOrderDetail(order.id);
    expect(restored.internalStatus).toBe('PENDING');
    /*
     * The bug this covers: the line mirror skipped CANCELLED lines, so a restored
     * order read as pending while every line under it stayed cancelled — the
     * packing list showed nothing to send and the order could never progress.
     */
    expect(restored.lines.every((line) => line.status !== 'CANCELLED')).toBe(true);
  });

  it('deletes a cancelled order and leaves the customer record alone', async () => {
    const order = await createOrder(clerk, { ...baseOrder(), saveCustomer: true });
    const detail = await getOrderDetail(order.id);
    expect(detail.customerId).not.toBeNull();
    await changeInternalStatus(admin, { orderId: order.id, status: 'CANCELLED', reason: 'Entered twice' });

    await deleteCancelledOrder(admin, { orderId: order.id, reason: 'Duplicate entry' });
    expect(await prisma.order.findUnique({ where: { id: order.id } })).toBeNull();
    // The person still exists; only the paperwork is gone.
    expect(await prisma.customer.findUnique({ where: { id: detail.customerId! } })).not.toBeNull();
  });

  it('refuses to delete a live order or one that has taken money', async () => {
    const live = await createOrder(clerk, baseOrder());
    await expect(deleteCancelledOrder(admin, { orderId: live.id, reason: 'Mistake' })).rejects.toMatchObject({ code: 'NOT_CANCELLED' });

    const paid = await createOrder(clerk, { ...baseOrder(), amountPaid: '500.00' });
    await recordCollectedAmount(admin, paid.id, '100.00', 'Counter payment');
    await changeInternalStatus(admin, { orderId: paid.id, status: 'CANCELLED', reason: 'No longer wanted' });
    await expect(deleteCancelledOrder(admin, { orderId: paid.id, reason: 'Tidy up' })).rejects.toMatchObject({ code: 'HAS_MONEY' });
    expect(await prisma.order.findUnique({ where: { id: paid.id } })).not.toBeNull();
  });
});

describe('customer details by channel', () => {
  it('saves an in-store sale with no customer details at all', async () => {
    const order = await createOrder(clerk, {
      ...baseOrder(),
      channel: 'IN_STORE',
      customerId: null,
      customerName: '',
      customerPhone: '',
      deliveryAddress: '',
      deliveryDistrict: '',
      deliveryUpazila: null,
      deliveryCharge: null,
    });
    const detail = await getOrderDetail(order.id);
    expect(detail.internalStatus).toBe('DELIVERED');
    // Nothing to call: a counter sale keeps an empty phone rather than inventing one.
    expect(detail.customerPhone ?? '').toBe('');
  });

  it('still demands them for an order that has to be shipped', async () => {
    await expect(
      createOrder(clerk, { ...baseOrder(), customerPhone: '', deliveryAddress: '' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('administrator override preview (spec 7.6)', () => {
  it('explains what forcing a dispatched order back will do to stock', async () => {
    const order = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: order.id, status: 'CONFIRMED' });
    await bookOrder(order.id);
    await changeInternalStatus(clerk, { orderId: order.id, status: 'DISPATCHED' });

    // Back to Pending is not in the matrix, so this is the override path.
    const preview = await overridePreview(order.id, 'PENDING');
    expect(preview.from).toBe('DISPATCHED');
    expect(preview.to).toBe('PENDING');
    // Overrides change only the status; they never rewrite the inventory ledger.
    expect(preview.stock.every((line) => line.effect === 'none')).toBe(true);
    expect(preview.stock[0]?.note).toContain('No stock change');
  });

  it('shows that forcing a pending order straight to dispatched will not touch stock', async () => {
    const order = await createOrder(clerk, baseOrder());
    const preview = await overridePreview(order.id, 'DISPATCHED');
    expect(preview.stock.every((line) => line.effect === 'none')).toBe(true);
    expect(preview.stock[0]?.note).toContain('No stock change');
    expect(preview.courier).toContain('No courier action');
  });
});

describe('workflow boundary regressions', () => {
  it('keeps courier sync and conflict flags live when the internal order is terminal', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CANCELLED', reason: 'Customer changed mind' });
    await prisma.order.update({
      where: { id },
      data: { courierSyncStatus: 'REQUIRED', courierStatus: 'UNKNOWN' },
    });

    const syncRequired = await listOrders({ page: 1, pageSize: 10, storeId, flag: 'courier_sync' });
    const conflicts = await listOrders({ page: 1, pageSize: 10, storeId, flag: 'courier_conflict' });
    expect(syncRequired.rows.map((row) => row.id)).toContain(id);
    expect(conflicts.rows.map((row) => row.id)).toContain(id);
  });

  it('requires courier booking normally and audits a homogeneous Confirmed Ready override', async () => {
    const { id } = await createOrder(clerk, baseOrder());
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    await expect(changeInternalStatus(clerk, { orderId: id, status: 'READY_TO_DISPATCH' }))
      .rejects.toMatchObject({ code: 'COURIER_BOOKING_REQUIRED' });

    await changeInternalStatus(admin, {
      orderId: id,
      status: 'READY_TO_DISPATCH',
      override: true,
      reason: 'Courier booking temporarily unavailable',
    });
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { lines: true } });
    expect(order.internalStatus).toBe('READY_TO_DISPATCH');
    expect(order.lines.every((line) => line.status === 'READY_TO_DISPATCH')).toBe(true);
    expect(await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: id, scope: 'LINE', toStatus: 'READY_TO_DISPATCH' },
      select: { orderLineId: true, quantity: true, reason: true },
    })).toMatchObject({ orderLineId: order.lines[0]!.id, quantity: order.lines[0]!.quantity, reason: 'Courier booking temporarily unavailable' });
    expect(order.courierStatus).toBe('NOT_BOOKED');
    expect(await prisma.courierConsignment.count({ where: { orderId: id } })).toBe(0);
    expect(await prisma.activityLog.findFirst({ where: { entityId: id, action: 'ORDER_READY_STATUS_OVERRIDE' } })).toMatchObject({
      reason: 'Courier booking temporarily unavailable',
    });
  });

  it('rejects a manual Ready override for mixed Confirmed line quantities', async () => {
    const { id } = await createOrder(clerk, {
      ...baseOrder(),
      lines: [
        { stockItemId, quantity: 1, unitPrice: '1000.00', discountType: null, discountValue: null },
        { stockItemId: secondStockItemId, quantity: 1, unitPrice: '1500.00', discountType: null, discountValue: null },
      ],
    });
    await changeInternalStatus(clerk, { orderId: id, status: 'CONFIRMED' });
    const line = await prisma.orderLine.findFirstOrThrow({ where: { orderId: id, stockItemId: secondStockItemId } });
    await prisma.orderLine.update({ where: { id: line.id }, data: { status: 'PENDING' } });

    await expect(changeInternalStatus(admin, {
      orderId: id,
      status: 'READY_TO_DISPATCH',
      override: true,
      reason: 'Courier booking temporarily unavailable',
    })).rejects.toMatchObject({ code: 'MIXED_QUANTITY_STATUS' });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).internalStatus).toBe('CONFIRMED');
    expect((await prisma.orderLine.findUniqueOrThrow({ where: { id: line.id } })).status).toBe('PENDING');
  });
});
