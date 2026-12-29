import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderLineStatus, PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { createTestClient } from './setup';
import {
  createCategory,
  createStore,
  createUserContext,
  resetDatabase,
  stockIn as seedStockIn,
  unique,
} from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import {
  changeOrderStatus,
  createOrder,
  markOrderDispatched,
  recordLineStatusChanges,
} from '@/features/orders/server';
import { loadOrderDetailPage } from '@/features/orders/server';
import { bookConsignment } from '@/features/courier/server';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Order Detail line history regressions.
 *
 * Order status must never be used as a substitute for line status: a line's
 * Dispatched event only exists when it was genuinely recorded (or genuinely
 * inherited by a split child), never because the order header was dispatched.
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
  // The detail page resolves through `requirePermission`, which needs an
  // active store with a store role exactly like the real session supplies.
  admin = await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeId] });
  actorState.user = admin;
  const category = await createCategory(prisma);
  const { id: productId } = await createProduct(admin, {
    title: unique('Line history item'),
    baseSku: unique('LNH').toUpperCase(),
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
  stockItemId = (await prisma.stockItem.findFirstOrThrow({ where: { productId } })).id;
  await seedStockIn(prisma, { storeId, stockItemId, quantity: 50, actorName: admin.name });
  // A second distinct item, so orders can carry two lines.
  const second = await createProduct(admin, {
    title: unique('Line history item two'),
    baseSku: unique('LNH').toUpperCase(),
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
  stockItemId2 = (await prisma.stockItem.findFirstOrThrow({ where: { productId: second.id } })).id;
  await seedStockIn(prisma, { storeId, stockItemId: stockItemId2, quantity: 50, actorName: admin.name });
});

/** Creates an order with `lineCount` lines and walks the ordinary journey to physical dispatch. */
async function makeDispatchedOrder(lineCount = 2): Promise<{ orderId: string; lineIds: string[]; reason: string }> {
  const reason = 'Handed to the courier';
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
    idempotencyKey: unique('line-history-order'),
  });
  await changeOrderStatus(admin, { orderId, status: 'CONFIRMED', reason: 'Confirmed for dispatch' });
  await bookConsignment(admin, {
    orderId,
    recipientName: 'Test Receiver',
    recipientPhone: '01712345678',
    recipientAddress: '12 Test Road, Bogura',
    codAmount: '2060.00',
    note: null,
    consignmentId: unique('DEMO-C'),
  });
  await markOrderDispatched(admin, { orderId, confirmRackOutWarning: true, note: reason });
  const lines = await prisma.orderLine.findMany({ where: { orderId }, orderBy: { position: 'asc' } });
  return { orderId, lineIds: lines.map((line) => line.id), reason };
}

/**
 * Adds a line that genuinely exists in this state: copied shape from the
 * parent, its own status, and only the history the caller passes — exactly the
 * data shapes (post-dispatch additions, pre-split-snapshot children) the
 * projection must read honestly.
 */
async function addLineRaw(
  orderId: string,
  templateLineId: string,
  data: {
    status: OrderLineStatus;
    quantity?: number;
    createdAt?: Date;
    sourceOrderLineId?: string | null;
    history?: Array<{ fromStatus: string | null; toStatus: string; quantity: number; createdAt: Date }>;
  },
): Promise<string> {
  const template = await prisma.orderLine.findUniqueOrThrow({ where: { id: templateLineId } });
  const { id: _templateId, updatedAt: _updatedAt, attributesSnapshot, metadata, ...templateData } = template;
  void _templateId;
  void _updatedAt;
  const created = await prisma.orderLine.create({
    data: {
      ...templateData,
      attributesSnapshot: (attributesSnapshot ?? undefined) as Prisma.InputJsonValue | undefined,
      metadata: (metadata ?? undefined) as Prisma.InputJsonValue | undefined,
      position: template.position + 100,
      status: data.status,
      quantity: data.quantity ?? template.quantity,
      lineTotal: template.unitPrice.mul(data.quantity ?? template.quantity),
      returnedQuantity: 0,
      exchangedQuantity: 0,
      sourceOrderLineId: data.sourceOrderLineId ?? null,
      splitFromPosition: data.sourceOrderLineId ? template.position : null,
      createdAt: data.createdAt ?? new Date(),
    },
    select: { id: true },
  });
  for (const event of data.history ?? []) {
    await prisma.orderStatusHistory.create({
      data: {
        orderId,
        orderLineId: created.id,
        scope: 'LINE',
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        quantity: event.quantity,
        actorName: admin.name,
        createdAt: event.createdAt,
      },
    });
  }
  return created.id;
}

type Allocation = Awaited<ReturnType<typeof loadOrderDetailPage>>['lineOutcomeAllocations'][number];

function allocationFor(allocations: Allocation[], lineId: string): Allocation {
  const found = allocations.find((allocation) => allocation.id === lineId);
  if (!found) throw new Error(`No allocation for line ${lineId}`);
  return found;
}

describe('order detail line history', () => {
  it('case 1: a dispatched order with a genuinely Pending line shows no Dispatched event for it', async () => {
    const { orderId, lineIds } = await makeDispatchedOrder(1);
    const pendingLineId = await addLineRaw(orderId, lineIds[0]!, { status: 'PENDING', quantity: 1 });

    const page = await loadOrderDetailPage(orderId);
    const pending = allocationFor(page.lineOutcomeAllocations, pendingLineId);
    const dispatched = allocationFor(page.lineOutcomeAllocations, lineIds[0]!);

    // The pending line keeps its own status and has no fabricated dispatch.
    expect(pending.status).toBe('PENDING');
    expect(pending.history.some((event) => event.toStatus === 'DISPATCHED')).toBe(false);
    expect(pending.history.some((event) => event.id.startsWith('dispatched:'))).toBe(false);
    // A pending line cannot take actions that require physical dispatch.
    expect(pending.availableByTarget.DELIVERED).toBeUndefined();
    expect(pending.availableByTarget.RETURN_PROCESSING).toBeUndefined();
    expect(pending.availableByTarget.RETURNED).toBeUndefined();
    expect(pending.availableQuantity).toBe(0);

    // The genuinely dispatched line still shows its real dispatch.
    expect(dispatched.status).toBe('DISPATCHED');
    expect(dispatched.history.some((event) => event.toStatus === 'DISPATCHED')).toBe(true);
  });

  it('case 2: a genuinely Dispatched line keeps its real Dispatched event intact', async () => {
    const { orderId, lineIds, reason } = await makeDispatchedOrder(1);
    const recorded = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderLineId: lineIds[0]!, scope: 'LINE', toStatus: 'DISPATCHED' },
    });

    const page = await loadOrderDetailPage(orderId);
    const allocation = allocationFor(page.lineOutcomeAllocations, lineIds[0]!);
    const event = allocation.history.find((entry) => entry.toStatus === 'DISPATCHED');

    expect(event).toBeDefined();
    // The real transition is preserved: status pair, quantity, actor, reason
    // and timestamp all match the recorded row — nothing is synthesised.
    expect(event!.fromStatus).toBe(recorded.fromStatus);
    expect(event!.quantity).toBe(recorded.quantity);
    expect(event!.actorName).toBe(recorded.actorName);
    expect(event!.reason).toBe(reason);
    expect(new Date(event!.createdAt).getTime()).toBe(recorded.createdAt.getTime());
  });

  it('case 3: a mixed multi-status order preserves each line\'s own status and history', async () => {
    const { orderId, lineIds } = await makeDispatchedOrder(2);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    await recordLineStatusChanges(admin, {
      orderId,
      expectedVersion: order.version,
      reason: 'Delivered to the customer',
      changes: [{ lineId: lineIds[0]!, quantity: 1, targetStatus: 'DELIVERED' }],
    });
    const pendingLineId = await addLineRaw(orderId, lineIds[1]!, { status: 'PENDING', quantity: 1 });

    const page = await loadOrderDetailPage(orderId);
    const delivered = allocationFor(page.lineOutcomeAllocations, lineIds[0]!);
    const stillDispatched = allocationFor(page.lineOutcomeAllocations, lineIds[1]!);
    const pending = allocationFor(page.lineOutcomeAllocations, pendingLineId);

    // Each line keeps its own status — Pending is never displayed as Dispatched.
    expect(delivered.status).toBe('DELIVERED');
    expect(stillDispatched.status).toBe('DISPATCHED');
    expect(pending.status).toBe('PENDING');

    expect(delivered.history.some((event) => event.toStatus === 'DELIVERED')).toBe(true);
    expect(stillDispatched.history.some((event) => event.toStatus === 'DISPATCHED')).toBe(true);
    expect(pending.history.some((event) => event.toStatus === 'DISPATCHED')).toBe(false);
  });

  it("case 4: a split child inherits its parent's real dispatch only when that history applies", async () => {
    const { orderId, lineIds } = await makeDispatchedOrder(1);
    const dispatchEvent = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderLineId: lineIds[0]!, scope: 'LINE', toStatus: 'DISPATCHED' },
    });
    const afterDispatch = new Date(dispatchEvent.createdAt.getTime() + 60_000);
    const beforeDispatch = new Date(dispatchEvent.createdAt.getTime() - 60_000);

    // Child created after the parent's dispatch: the parent history applies.
    const inheritingChild = await addLineRaw(orderId, lineIds[0]!, {
      status: 'DISPATCHED',
      quantity: 1,
      createdAt: afterDispatch,
      sourceOrderLineId: lineIds[0]!,
    });
    // Child created before the parent's dispatch: that event did not exist yet.
    const earlyChild = await addLineRaw(orderId, lineIds[0]!, {
      status: 'DISPATCHED',
      quantity: 1,
      createdAt: beforeDispatch,
      sourceOrderLineId: lineIds[0]!,
    });

    const page = await loadOrderDetailPage(orderId);
    const inheriting = allocationFor(page.lineOutcomeAllocations, inheritingChild);
    const early = allocationFor(page.lineOutcomeAllocations, earlyChild);

    const inheritedEvent = inheriting.history.find((event) => event.toStatus === 'DISPATCHED');
    expect(inheritedEvent).toBeDefined();
    expect(inheritedEvent!.id.startsWith(`inherited:${inheritingChild}:`)).toBe(true);
    expect(inheritedEvent!.quantity).toBe(1);
    expect(new Date(inheritedEvent!.createdAt).getTime()).toBe(dispatchEvent.createdAt.getTime());
    // No duplication: exactly one dispatch entry.
    expect(inheriting.history.filter((event) => event.toStatus === 'DISPATCHED')).toHaveLength(1);

    // The parent's later dispatch never applies backwards to the early child.
    expect(early.history.some((event) => event.toStatus === 'DISPATCHED')).toBe(false);
  });

  it('case 5: a line without dispatch history gets no synthetic event', async () => {
    const { orderId, lineIds } = await makeDispatchedOrder(1);
    // A line that *looks* dispatched (status stamped) but has no recorded
    // line-level history at all — the projection must not invent one.
    const legacyLineId = await addLineRaw(orderId, lineIds[0]!, { status: 'DISPATCHED', quantity: 1 });

    const page = await loadOrderDetailPage(orderId);
    const legacy = allocationFor(page.lineOutcomeAllocations, legacyLineId);

    expect(legacy.status).toBe('DISPATCHED');
    expect(legacy.history).toHaveLength(0);
    expect(legacy.history.some((event) => event.toStatus === 'DISPATCHED')).toBe(false);
  });
});
