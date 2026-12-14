import 'server-only';

import { Prisma } from '@prisma/client';
import type { Order, OrderLineStatus, Store } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { recordActivity } from '@/lib/activity';
import { dec, money, type Decimal } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { availableInStore, lockBalancesFor, postMovements, type MovementActor } from '@/features/inventory/movement-service';
import { priceOrder } from '@/features/orders/pricing';
import {
  actorFromUser,
  applyLineTransition,
  recalculateOrderStatus,
  type TransitionActor,
} from '@/features/orders/transition-service';
import { orderActionByKey } from '@/features/orders/line-policy';
import type { CreateOrderInput, UpdateOrderInput } from '@/features/orders/schemas';
import type { SessionUser } from '@/lib/auth/session';
import { assertPermission, assertStoreAccess } from '@/lib/authz';

/**
 * Order service.
 *
 * Stock contract for a new order:
 *   - every line's quantity is checked against sellable stock (ON_HAND minus
 *     BOOKED) in the order's store, from a locked snapshot;
 *   - if ANY line is short, nothing is reserved and every line starts as
 *     PRE_ORDER (the whole order becomes a pre-order, with a stock alert);
 *   - otherwise every line starts as PENDING and its quantity moves
 *     ON_HAND -> BOOKED in the same transaction.
 *
 * With an empty warehouse the standard path is therefore a pre-order; stock
 * arrives through purchases, adjustments and transfers, and confirming the
 * pre-order then reserves the real stock (the ON_HAND -> BOOKED movement fails
 * if it is not there).
 */

const ORDER_LIST_SELECT = {
  id: true,
  code: true,
  channel: true,
  derivedStatus: true,
  courierStatus: true,
  customerName: true,
  customerPhone: true,
  deliveryAddress: true,
  deliveryDistrict: true,
  deliveryUpazila: true,
  customerCollectable: true,
  amountPaid: true,
  orderDate: true,
  createdAt: true,
  isExchange: true,
  store: { select: { id: true, name: true } },
  lines: {
    select: {
      id: true,
      variantId: true,
      sku: true,
      productTitle: true,
      variantLabel: true,
      quantity: true,
      unitPrice: true,
      lineTotal: true,
      status: true,
    },
  },
  courierBookings: {
    where: { cancelledAt: null },
    orderBy: { submittedAt: 'desc' as const },
    take: 1,
    select: { id: true, consignmentId: true, trackingCode: true, status: true, provider: true },
  },
  statusHistory: {
    orderBy: { createdAt: 'desc' as const },
    take: 2,
    select: { id: true, fromStatus: true, toStatus: true, scope: true, createdAt: true, actorName: true },
  },
} satisfies Prisma.OrderSelect;

export type OrderListRow = Prisma.OrderGetPayload<{ select: typeof ORDER_LIST_SELECT }>;

export type OrderListFilters = {
  storeId?: string | null;
  storeIds?: string[];
  statuses?: string[];
  lineStatus?: string;
  courierStatus?: string;
  q?: string;
  channel?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
};

export async function listOrders(filters: OrderListFilters): Promise<{ rows: OrderListRow[]; total: number; page: number; pageSize: number }> {
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 25));
  const where: Prisma.OrderWhereInput = {};
  if (filters.storeId) where.storeId = filters.storeId;
  else if (filters.storeIds && filters.storeIds.length) where.storeId = { in: filters.storeIds };
  if (filters.statuses && filters.statuses.length) where.derivedStatus = { in: filters.statuses as never[] };
  if (filters.courierStatus) where.courierStatus = filters.courierStatus as never;
  if (filters.channel) where.channel = filters.channel as never;
  if (filters.lineStatus) where.lines = { some: { status: filters.lineStatus as OrderLineStatus } };
  if (filters.q) {
    const q = filters.q.trim();
    where.OR = [
      { code: { contains: q } },
      { customerName: { contains: q } },
      { customerPhone: { contains: q } },
      { customerAltPhone: { contains: q } },
    ];
  }
  if (filters.from || filters.to) {
    const range: Prisma.DateTimeFilter = {};
    if (filters.from) range.gte = parseBusinessDate(filters.from);
    if (filters.to) {
      const start = parseBusinessDate(filters.to);
      range.lt = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    }
    where.orderDate = range;
  }

  const [rows, total] = await Promise.all([
    prisma.order.findMany({ where, select: ORDER_LIST_SELECT, orderBy: [{ createdAt: 'desc' }], skip: (page - 1) * pageSize, take: pageSize }),
    prisma.order.count({ where }),
  ]);
  return { rows, total, page, pageSize };
}

export async function orderStatusCounts(scope: { storeId?: string | null; storeIds?: string[]; q?: string }): Promise<Record<string, number>> {
  const where: Prisma.OrderWhereInput = {};
  if (scope.storeId) where.storeId = scope.storeId;
  else if (scope.storeIds && scope.storeIds.length) where.storeId = { in: scope.storeIds };
  if (scope.q) {
    const q = scope.q.trim();
    where.OR = [{ code: { contains: q } }, { customerName: { contains: q } }, { customerPhone: { contains: q } }];
  }
  const grouped = await prisma.order.groupBy({ by: ['derivedStatus'], where, _count: { _all: true } });
  const counts: Record<string, number> = {};
  for (const row of grouped) counts[row.derivedStatus] = row._count._all;
  return counts;
}

export type OrderDetail = Prisma.OrderGetPayload<{
  include: {
    store: true;
    customer: { select: { id: true; name: true; primaryPhone: true } };
    lines: { include: { variant: { select: { id: true; purchaseCost: true; sku: true; isActive: true } } } };
    statusHistory: true;
    courierBookings: true;
    courierEvents: true;
    exchanges: true;
    exchangeSource: true;
  };
}>;

export async function getOrderDetail(orderId: string, viewer?: SessionUser): Promise<OrderDetail> {
  if (viewer) {
    assertPermission(viewer, 'orders.view');
    // Authorization before existence: an unauthorized caller must not learn
    // whether the id exists at all.
    const owner = await prisma.order.findUnique({ where: { id: orderId }, select: { storeId: true } });
    if (owner) assertStoreAccess(viewer, owner.storeId);
  }
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      store: true,
      customer: { select: { id: true, name: true, primaryPhone: true } },
      lines: {
        orderBy: { position: 'asc' },
        include: { variant: { select: { id: true, purchaseCost: true, sku: true, isActive: true } } },
      },
      statusHistory: { orderBy: { createdAt: 'desc' }, take: 100 },
      courierBookings: { orderBy: { submittedAt: 'desc' } },
      courierEvents: { orderBy: { receivedAt: 'desc' }, take: 30 },
      exchanges: { orderBy: { createdAt: 'desc' } },
      exchangeSource: { orderBy: { createdAt: 'desc' } },
    },
  });
  if (!order) throw new NotFoundError('Order');
  return order;
}

type LineStockProblem = { variantId: string; sku: string; title: string; requested: number; available: number };

/** Checks every line against sellable stock in one store. */
async function stockShortages(
  storeId: string,
  lines: Array<{ variantId: string; quantity: number }>,
  ignoreOrderId?: string,
): Promise<LineStockProblem[]> {
  const variantIds = [...new Set(lines.map((line) => line.variantId))];
  if (variantIds.length === 0) return [];
  const available = await availableInStore(storeId, variantIds);
  const variants = await prisma.productVariant.findMany({
    where: { id: { in: variantIds } },
    select: { id: true, sku: true, label: true, product: { select: { title: true } } },
  });
  void ignoreOrderId;
  const problems: LineStockProblem[] = [];
  const totals = new Map<string, number>();
  for (const line of lines) totals.set(line.variantId, (totals.get(line.variantId) ?? 0) + line.quantity);
  for (const [variantId, requested] of totals) {
    const have = available.get(variantId) ?? 0;
    if (requested > have) {
      const variant = variants.find((candidate) => candidate.id === variantId);
      problems.push({
        variantId,
        sku: variant?.sku ?? variantId,
        title: `${variant?.product.title ?? 'Variant'}${variant?.label ? ` — ${variant.label}` : ''}`,
        requested,
        available: Math.max(0, have),
      });
    }
  }
  return problems;
}

export type CreateOrderResult = {
  id: string;
  code: string;
  derivedStatus: string;
  isPreOrder: boolean;
  shortages: LineStockProblem[];
};

export async function createOrder(user: SessionUser, input: CreateOrderInput): Promise<CreateOrderResult> {
  assertPermission(user, 'orders.create');
  assertStoreAccess(user, input.storeId);
  const actor = actorFromUser(user);
  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'order.create');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true, name: true } });
    if (!store || !store.isActive) throw new ValidationError('Choose an active store.', { storeId: ['Choose an active store'] });

    const lineVariantIds = input.lines.map((line) => line.variantId);
    if (new Set(lineVariantIds).size !== lineVariantIds.length) {
      throw new ValidationError('The same variant appears twice. Combine the quantities into one line.', { lines: ['Duplicate variant'] });
    }
    const variants = await tx.productVariant.findMany({
      where: { id: { in: lineVariantIds } },
      select: {
        id: true,
        sku: true,
        label: true,
        imageUrl: true,
        isActive: true,
        product: { select: { title: true, primaryImage: true, status: true } },
        attributes: { select: { attributeValue: { select: { value: true } } } },
      },
    });
    if (variants.length !== lineVariantIds.length) throw new ValidationError('One or more variants no longer exist.');
    const inactive = variants.find((variant) => !variant.isActive || variant.product.status !== 'ACTIVE');
    if (inactive) throw new ValidationError(`Variant ${inactive.sku} is not available for sale.`);

    const priced = priceOrder({
      lines: input.lines.map((line) => ({
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discountType: line.discountType ?? null,
        discountValue: line.discountValue || null,
      })),
      deliveryCharge: input.deliveryCharge || '0',
      orderDiscountType: input.orderDiscountType ?? null,
      orderDiscountValue: input.orderDiscountValue || null,
    });

    // Decide "reserve vs pre-order" from a locked snapshot, so two orders
    // created at the same moment cannot both reserve the same units.
    const locked = await lockBalancesFor(tx, lineVariantIds, input.storeId, ['ON_HAND', 'BOOKED']);
    const shortages: LineStockProblem[] = [];
    for (const line of input.lines) {
      const onHand = locked.get(`${line.variantId}|ON_HAND`) ?? 0;
      const booked = locked.get(`${line.variantId}|BOOKED`) ?? 0;
      const availableNow = onHand - booked;
      if (line.quantity > availableNow) {
        const variant = variants.find((candidate) => candidate.id === line.variantId)!;
        shortages.push({
          variantId: line.variantId,
          sku: variant.sku,
          title: `${variant.product.title} — ${variant.label}`,
          requested: line.quantity,
          available: Math.max(0, availableNow),
        });
      }
    }
    const initialStatus: OrderLineStatus = shortages.length > 0 ? 'PRE_ORDER' : 'PENDING';

    const code = await nextDocumentNumber(tx, 'ORDER');
    const order = await tx.order.create({
      data: {
        code,
        channel: input.channel,
        storeId: input.storeId,
        orderDate: input.orderDate ? parseBusinessDate(input.orderDate) : new Date(),
        derivedStatus: initialStatus,
        customerId: input.customerId || null,
        customerName: input.customerName,
        customerPhone: input.customerPhone || null,
        customerAltPhone: input.customerAltPhone || null,
        deliveryAddress: input.deliveryAddress || null,
        deliveryDistrict: input.deliveryDistrict || null,
        deliveryUpazila: input.deliveryUpazila || null,
        deliveryNote: input.deliveryNote || null,
        internalNote: input.internalNote || null,
        courierNote: input.courierNote || null,
        grossAmount: priced.grossAmount,
        lineDiscountTotal: priced.lineDiscountTotal,
        orderDiscountType: input.orderDiscountType ?? null,
        orderDiscountValue: input.orderDiscountValue ? dec(input.orderDiscountValue) : null,
        orderDiscountAmount: priced.orderDiscountAmount,
        deliveryCharge: priced.deliveryCharge,
        customerCollectable: priced.customerCollectable,
        amountPaid: input.amountPaid ? dec(input.amountPaid) : null,
        createdById: user.id,
        createdByName: user.name,
        idempotencyKey: input.idempotencyKey ?? null,
        lines: {
          create: input.lines.map((line, index) => {
            const variant = variants.find((candidate) => candidate.id === line.variantId)!;
            const linePricing = priced.lines[index];
            return {
              variantId: line.variantId,
              position: index,
              productTitle: variant.product.title,
              variantLabel: variant.label,
              sku: variant.sku,
              imageUrl: variant.imageUrl ?? variant.product.primaryImage,
              listPrice: linePricing.unitPrice,
              attributesSnapshot: variant.attributes.map((attribute) => attribute.attributeValue.value) as never,
              quantity: line.quantity,
              unitPrice: linePricing.unitPrice,
              discountType: line.discountType ?? null,
              discountValue: line.discountValue ? dec(line.discountValue) : null,
              lineDiscount: linePricing.discount,
              lineTotal: linePricing.total,
              status: initialStatus,
            };
          }),
        },
      },
      select: { id: true, code: true, derivedStatus: true },
    });

    if (initialStatus === 'PENDING') {
      await postMovements(
        tx,
        input.lines.map((line) => ({
          variantId: line.variantId,
          from: { bucket: 'ON_HAND' as const, storeId: input.storeId },
          to: { bucket: 'BOOKED' as const, storeId: input.storeId },
          quantity: line.quantity,
          referenceType: 'ORDER' as const,
          referenceId: order.id,
          referenceNumber: order.code,
          reason: 'Order created: stock reserved',
        })),
        actor,
      );
    }

    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        scope: 'ORDER',
        fromStatus: null,
        toStatus: initialStatus,
        reason: shortages.length > 0 ? 'Created as a pre-order: stock unavailable' : 'Order created',
        actorId: actor.id,
        actorName: actor.name,
        isSystem: false,
      },
    });

    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: order.id } });
    }
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_CREATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: input.storeId,
      afterData: { lines: input.lines.length, total: priced.customerCollectable.toFixed(2), preOrder: shortages.length > 0 },
      metadata: shortages.length > 0 ? { shortages } : undefined,
    });

    return { id: order.id, code: order.code, derivedStatus: initialStatus, isPreOrder: shortages.length > 0, shortages };
  });
}

/**
 * Replaces the lines of an order that has not left the store yet.
 *
 * The simple and safe route: every existing line is cancelled (releasing its
 * reservation), the new lines are created, and the derived status is
 * recomputed. Line history is preserved because cancelled lines stay.
 */
export async function updateOrder(user: SessionUser, input: UpdateOrderInput): Promise<void> {
  assertPermission(user, 'orders.edit');
  const actor = actorFromUser(user);
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { id: true, code: true, storeId: true, derivedStatus: true, version: true, courierBookings: { where: { cancelledAt: null }, select: { id: true } } },
    });
    if (!order) throw new NotFoundError('Order');
    if (input.expectedVersion !== undefined && order.version !== input.expectedVersion) throw new VersionConflictError('order');
    if (!['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH'].includes(order.derivedStatus)) {
      throw new DomainError('This order can no longer be edited because stock has already left the store.', 'INVALID_STATUS');
    }
    if (input.storeId !== order.storeId) throw new ValidationError('The store cannot be changed after the order is created.');
    await tx.$queryRaw`SELECT id FROM \`Order\` WHERE id = ${order.id} FOR UPDATE`;

    const currentLines = await tx.orderLine.findMany({ where: { orderId: order.id }, select: { id: true, status: true, quantity: true } });
    for (const line of currentLines) {
      if (line.status !== 'CANCELLED') {
        await applyLineTransition(tx, actor, {
          orderLineId: line.id,
          to: 'CANCELLED',
          quantity: line.quantity,
          reason: 'Order edited: line replaced',
        });
      }
    }

    const variants = await tx.productVariant.findMany({
      where: { id: { in: input.lines.map((line) => line.variantId) } },
      select: {
        id: true,
        sku: true,
        label: true,
        imageUrl: true,
        isActive: true,
        product: { select: { title: true, primaryImage: true, status: true } },
        attributes: { select: { attributeValue: { select: { value: true } } } },
      },
    });
    if (variants.length !== input.lines.length) throw new ValidationError('One or more variants no longer exist.');
    const priced = priceOrder({
      lines: input.lines.map((line) => ({
        quantity: line.quantity,
        unitPrice: line.unitPrice,
        discountType: line.discountType ?? null,
        discountValue: line.discountValue || null,
      })),
      deliveryCharge: input.deliveryCharge || '0',
      orderDiscountType: input.orderDiscountType ?? null,
      orderDiscountValue: input.orderDiscountValue || null,
    });
    const locked = await lockBalancesFor(tx, [...new Set(input.lines.map((line) => line.variantId))], order.storeId, ['ON_HAND', 'BOOKED']);
    const shortages: LineStockProblem[] = [];
    for (const line of input.lines) {
      const availableNow = (locked.get(`${line.variantId}|ON_HAND`) ?? 0) - (locked.get(`${line.variantId}|BOOKED`) ?? 0);
      if (line.quantity > availableNow) {
        const variant = variants.find((candidate) => candidate.id === line.variantId)!;
        shortages.push({
          variantId: line.variantId,
          sku: variant.sku,
          title: `${variant.product.title} — ${variant.label}`,
          requested: line.quantity,
          available: Math.max(0, availableNow),
        });
      }
    }
    const initialStatus: OrderLineStatus = shortages.length > 0 ? 'PRE_ORDER' : 'PENDING';

    const maxPosition = await tx.orderLine.aggregate({ where: { orderId: order.id }, _max: { position: true } });
    let position = (maxPosition._max.position ?? 0) + 1;
    for (const [index, line] of input.lines.entries()) {
      const variant = variants.find((candidate) => candidate.id === line.variantId)!;
      const linePricing = priced.lines[index];
      const created = await tx.orderLine.create({
        data: {
          orderId: order.id,
          variantId: line.variantId,
          position: position++,
          productTitle: variant.product.title,
          variantLabel: variant.label,
          sku: variant.sku,
          imageUrl: variant.imageUrl ?? variant.product.primaryImage,
          listPrice: linePricing.unitPrice,
          attributesSnapshot: variant.attributes.map((attribute) => attribute.attributeValue.value) as never,
          quantity: line.quantity,
          unitPrice: linePricing.unitPrice,
          discountType: line.discountType ?? null,
          discountValue: line.discountValue ? dec(line.discountValue) : null,
          lineDiscount: linePricing.discount,
          lineTotal: linePricing.total,
          status: 'PENDING',
        },
        select: { id: true },
      });
      if (initialStatus === 'PENDING') {
        await tx.orderLine.update({ where: { id: created.id }, data: { status: 'PENDING' } });
      } else {
        // Pre-order lines hold no reservation; set the status without movement.
        await tx.orderLine.update({ where: { id: created.id }, data: { status: 'PRE_ORDER' } });
      }
    }
    if (initialStatus === 'PENDING') {
      await postMovements(
        tx,
        input.lines.map((line) => ({
          variantId: line.variantId,
          from: { bucket: 'ON_HAND' as const, storeId: order.storeId },
          to: { bucket: 'BOOKED' as const, storeId: order.storeId },
          quantity: line.quantity,
          referenceType: 'ORDER' as const,
          referenceId: order.id,
          referenceNumber: order.code,
          reason: 'Order edited: stock reserved',
        })),
        actor,
      );
    }

    await tx.order.update({
      where: { id: order.id },
      data: {
        channel: input.channel,
        orderDate: input.orderDate ? parseBusinessDate(input.orderDate) : undefined,
        customerId: input.customerId || null,
        customerName: input.customerName,
        customerPhone: input.customerPhone || null,
        customerAltPhone: input.customerAltPhone || null,
        deliveryAddress: input.deliveryAddress || null,
        deliveryDistrict: input.deliveryDistrict || null,
        deliveryUpazila: input.deliveryUpazila || null,
        deliveryNote: input.deliveryNote || null,
        internalNote: input.internalNote || null,
        courierNote: input.courierNote || null,
        grossAmount: priced.grossAmount,
        lineDiscountTotal: priced.lineDiscountTotal,
        orderDiscountType: input.orderDiscountType ?? null,
        orderDiscountValue: input.orderDiscountValue ? dec(input.orderDiscountValue) : null,
        orderDiscountAmount: priced.orderDiscountAmount,
        deliveryCharge: priced.deliveryCharge,
        customerCollectable: priced.customerCollectable,
        amountPaid: input.amountPaid ? dec(input.amountPaid) : null,
        version: { increment: 1 },
      },
    });
    await recalculateOrderStatus(tx, order.id);
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_UPDATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      afterData: { lines: input.lines.length, total: priced.customerCollectable.toFixed(2) },
    });
  });
}

/**
 * Runs an order-level action by moving every eligible line through the normal
 * transition service — never by writing the order status.
 */
export async function runOrderAction(
  user: SessionUser,
  input: { orderId: string; action: string; reason?: string | null; acknowledgeCourierBooking?: boolean },
): Promise<{ orderStatus: string; movedQuantity: number; courierBookingKept: boolean }> {
  const definition = orderActionByKey(input.action);
  if (!definition) throw new ValidationError('Unknown order action.');
  // The permission belongs to the action, and the transition service re-checks
  // each line it moves against its own target status.
  assertPermission(user, definition.permission as never);
  const actor = actorFromUser(user);

  return withTransaction(async (tx) => {
    const orderRows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM \`Order\` WHERE id = ${input.orderId} FOR UPDATE`;
    if (!orderRows[0]) throw new NotFoundError('Order');
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      include: {
        lines: { orderBy: { position: 'asc' } },
        courierBookings: { where: { cancelledAt: null }, orderBy: { submittedAt: 'desc' }, take: 1 },
      },
    });
    if (!order) throw new NotFoundError('Order');

    if (input.action === 'reopen' && order.derivedStatus !== 'CANCELLED') {
      throw new DomainError('Only a cancelled order can be reopened.', 'INVALID_STATUS');
    }
    if (input.action === 'cancel' && !['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH'].includes(order.derivedStatus)) {
      throw new DomainError(
        'This order has already left the store. Quantities can only be cancelled before dispatch.',
        'INVALID_STATUS',
      );
    }
    const activeBooking = order.courierBookings[0] ?? null;
    if (input.action === 'cancel' && activeBooking && !input.acknowledgeCourierBooking) {
      throw new ConflictError(
        'This order has an active courier booking. Cancelling does not cancel the booking with the courier — confirm that you want to keep the booking active.',
        { requiresCourierAcknowledgement: true, bookingId: activeBooking.id },
      );
    }

    const targets = order.lines.filter((line) => definition.from.includes(line.status as never));
    if (targets.length === 0) {
      throw new DomainError(`There is nothing to ${definition.label.toLowerCase()} on this order.`, 'INVALID_STATUS');
    }
    let movedQuantity = 0;
    for (const line of targets) {
      await applyLineTransition(tx, actor, {
        orderLineId: line.id,
        to: definition.target,
        quantity: line.quantity,
        reason: input.reason || `${definition.label} by ${user.name}`,
      });
      movedQuantity += line.quantity;
    }
    const refreshed = await tx.order.findUnique({ where: { id: order.id }, select: { derivedStatus: true, cancelledAt: true } });
    if (input.action === 'cancel') {
      await tx.order.update({
        where: { id: order.id },
        data: { cancelledAt: refreshed?.cancelledAt ?? new Date(), cancelReason: input.reason || null },
      });
    }
    await recordActivity(tx, user, {
      module: 'orders',
      action: `ORDER_${definition.key.toUpperCase()}`,
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      reason: input.reason || null,
      storeId: order.storeId,
      beforeData: { derivedStatus: order.derivedStatus },
      afterData: { derivedStatus: refreshed?.derivedStatus, movedQuantity },
      metadata: activeBooking ? { courierBookingId: activeBooking.id, courierBookingKept: true } : undefined,
    });
    return { orderStatus: refreshed?.derivedStatus ?? order.derivedStatus, movedQuantity, courierBookingKept: Boolean(activeBooking) };
  });
}

/**
 * Permanently deletes a cancelled order with no stock trail. Orders are
 * otherwise never deleted: their lines and history are the audit trail.
 */
export async function deleteCancelledOrder(user: SessionUser, orderId: string): Promise<void> {
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: {
        lines: { select: { id: true, quantity: true, status: true } },
        courierBookings: { select: { id: true } },
        exchanges: { select: { id: true } },
        exchangeSource: { select: { id: true } },
      },
    });
    if (!order) throw new NotFoundError('Order');
    if (order.derivedStatus !== 'CANCELLED') throw new DomainError('Only a cancelled order can be deleted.', 'INVALID_STATUS');
    if (order.lines.some((line) => line.status !== 'CANCELLED')) {
      throw new DomainError('Every line must be cancelled before the order can be deleted.', 'INVALID_STATUS');
    }
    if (order.courierBookings.length > 0) throw new DomainError('This order has courier booking history and cannot be deleted.', 'HAS_BOOKINGS');
    if (order.exchanges.length > 0 || order.exchangeSource.length > 0) {
      throw new DomainError('This order is linked to an exchange and cannot be deleted.', 'HAS_EXCHANGES');
    }
    const movementCount = await tx.inventoryMovement.count({ where: { referenceId: order.id } });
    if (movementCount > 0) {
      throw new DomainError('This order has inventory history and cannot be deleted. Keep it for the audit trail.', 'HAS_MOVEMENTS');
    }
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_DELETED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
    });
    await tx.order.delete({ where: { id: order.id } });
  });
}

export async function recordAmountPaid(user: SessionUser, input: { orderId: string; amountPaid: string; note?: string | null }): Promise<void> {
  await withTransaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: input.orderId }, select: { id: true, code: true, storeId: true, customerCollectable: true, amountPaid: true } });
    if (!order) throw new NotFoundError('Order');
    const amount = money(dec(input.amountPaid));
    if (amount.greaterThan(order.customerCollectable)) {
      throw new ValidationError('The paid amount cannot exceed what the customer has to pay.', { amountPaid: ['Amount exceeds the order total'] });
    }
    await tx.order.update({ where: { id: order.id }, data: { amountPaid: amount } });
    await recordActivity(tx, user, {
      module: 'orders',
      action: 'ORDER_PAYMENT_RECORDED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      beforeData: { amountPaid: order.amountPaid?.toFixed(2) ?? null },
      afterData: { amountPaid: amount.toFixed(2) },
      reason: input.note || null,
    });
  });
}

/** Stock check used by the UI when confirming a pre-order. */
export async function stockProblemsForOrder(orderId: string): Promise<LineStockProblem[]> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { storeId: true, lines: { select: { variantId: true, quantity: true, status: true } } },
  });
  if (!order) throw new NotFoundError('Order');
  const relevant = order.lines.filter((line) => ['PRE_ORDER', 'ON_HOLD'].includes(line.status));
  return stockShortages(order.storeId, relevant.map((line) => ({ variantId: line.variantId, quantity: line.quantity })));
}

export async function orderStoreFor(orderId: string): Promise<Store & { id: string }> {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { store: true } });
  if (!order) throw new NotFoundError('Order');
  return order.store;
}

export type { Order, MovementActor, TransitionActor, Decimal };
