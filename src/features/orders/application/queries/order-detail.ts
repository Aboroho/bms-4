import 'server-only';
import type { OrderLineStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { getAvailability, getAvailabilityForStores } from '@/features/inventory/server';

import { getCachedOrderIdByCode, getOrderDetailAggregate, loadOrderActivityLogs } from '@/features/orders/infrastructure/cache/order-cache';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';

export type StockShortage = {
  lineId: string;
  sku: string;
  productTitle: string;
  required: number;
  available: number;
  shortBy: number;
};

type ShortageLine = {
  id: string;
  stockItemId: string;
  sku: string;
  productTitle: string;
  quantity: number;
  status: string;
};

const SHORTAGE_LINE_STATUSES: OrderLineStatus[] = ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH'];
const SHORTAGE_LINE_STATUS_SET: ReadonlySet<string> = new Set(SHORTAGE_LINE_STATUSES);

/**
 * Pure shortage calculation shared by the standalone query and the order-detail
 * page (which already holds the order and one batched availability read).
 */
export function stockShortagesForLines(
  lines: ShortageLine[],
  availability: Map<string, { available: number }> | { get(storeId: string, stockItemId: string): { available: number } },
  storeId: string,
): StockShortage[] {
  const read = (stockItemId: string) => availability instanceof Map
    ? availability.get(stockItemId)?.available ?? 0
    : availability.get(storeId, stockItemId).available;
  const shortages: StockShortage[] = [];
  for (const line of lines) {
    // The order's own booking is not "available"; it is already promised to it.
    const available = read(line.stockItemId)
      + (line.status === 'PENDING' || line.status === 'CONFIRMED' || line.status === 'READY_TO_DISPATCH' ? line.quantity : 0);
    if (available < line.quantity) {
      shortages.push({
        lineId: line.id,
        sku: line.sku,
        productTitle: line.productTitle,
        required: line.quantity,
        available: Math.max(0, available),
        shortBy: line.quantity - Math.max(0, available),
      });
    }
  }
  return shortages;
}

/** What an order's pre-dispatch quantities still need from this store. */
export async function stockShortagesFor(orderId: string, user?: SessionUser): Promise<StockShortage[]> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      storeId: true,
      lines: {
        where: { status: { in: SHORTAGE_LINE_STATUSES } },
        select: { id: true, stockItemId: true, sku: true, productTitle: true, quantity: true, status: true },
      },
    },
  });
  if (!order) throw new NotFoundError('Order');
  if (user && !hasStoreAccess(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
  const availability = await getAvailability(order.storeId, order.lines.map((line) => line.stockItemId));
  return stockShortagesForLines(order.lines, availability, order.storeId);
}


/**
 * Batched shortages for many orders at once — one availability read for every
 * (store, stock item) pair instead of two queries per order (the bulk-status
 * preview used to pay that per selected order). Same line set and same pure
 * calculation as `stockShortagesFor`; the caller supplies each order's lines
 * (already loaded for its own reasons) and store.
 */
export async function stockShortagesForOrders(
  orders: Array<{ id: string; storeId: string; lines: ShortageLine[] }>,
): Promise<Map<string, StockShortage[]>> {
  const result = new Map<string, StockShortage[]>();
  if (orders.length === 0) return result;
  const storeIds = [...new Set(orders.map((order) => order.storeId))];
  const stockItemIds = [
    ...new Set(
      orders.flatMap((order) =>
        order.lines.filter((line) => SHORTAGE_LINE_STATUS_SET.has(line.status)).map((line) => line.stockItemId),
      ),
    ),
  ];
  const availability = await getAvailabilityForStores(storeIds, stockItemIds);
  for (const order of orders) {
    const lines = order.lines.filter((line) => SHORTAGE_LINE_STATUS_SET.has(line.status));
    result.set(order.id, stockShortagesForLines(lines, availability, order.storeId));
  }
  return result;
}

export async function getOrderDetail(id: string) {
  const order = await getOrderDetailAggregate(id);
  if (!order) throw new NotFoundError('Order');
  // Generic audit snapshots may contain sensitive before/after data, so they
  // stay a bounded, live PostgreSQL read rather than entering the Redis payload.
  const activityLogs = await loadOrderActivityLogs({ id: order.id, code: order.code, refunds: order.refunds });
  return { ...order, activityLogs };
}

/** Cache indexes are hints only; verify the order code from the PG-backed detail. */
export async function getOrderDetailByCode(code: string) {
  const normalizedCode = code.trim().toUpperCase();
  if (!normalizedCode) throw new NotFoundError('Order');
  const indexedId = await getCachedOrderIdByCode(normalizedCode);
  if (indexedId) {
    try {
      const indexedOrder = await getOrderDetail(indexedId);
      if (indexedOrder.code.toUpperCase() === normalizedCode) return indexedOrder;
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
    }
  }
  const match = await prisma.order.findFirst({
    where: { code: { equals: normalizedCode, mode: 'insensitive' } },
    select: { id: true },
  });
  if (!match) throw new NotFoundError('Order');
  return getOrderDetail(match.id);
}

/** Lightweight code lookup for route metadata. */
export async function getOrderTitle(id: string): Promise<string | null> {
  const order = await prisma.order.findUnique({ where: { id }, select: { code: true } });
  return order?.code ?? null;
}

/** Current optimistic-lock version so forms can detect conflicts. */
export async function getOrderVersion(id: string): Promise<number> {
  const order = await prisma.order.findUnique({ where: { id }, select: { version: true } });
  return order?.version ?? 0;
}
