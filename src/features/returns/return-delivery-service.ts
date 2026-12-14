import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assertPermission } from '@/lib/authz';
import type { SessionUser } from '@/lib/auth/session';
import { LINE_STATUS_LABELS, type LineStatus } from '@/features/orders/line-policy';

/**
 * The Return & Delivery queue.
 *
 * Policy §9: there is no separate return-request document. Returns and
 * exchanges are line-item statuses on the order, so this is a *view* over order
 * lines that are physically in transit back to the store, or whose delivery
 * decision is still open. Every action here is a normal line transition handled
 * by the transition service — this module only reads.
 */
export type ReturnDeliveryRow = {
  lineId: string;
  orderId: string;
  orderCode: string;
  customerName: string;
  storeName: string;
  productTitle: string;
  sku: string;
  quantity: number;
  lineStatus: LineStatus;
  statusLabel: string;
  updatedAt: Date;
};

/** Line statuses that mean "a physical parcel is on its way back", plus dispatch. */
export const RETURN_DELIVERY_STATUSES: readonly LineStatus[] = [
  'RETURN_PROCESSING',
  'EXCHANGE_PROCESSING',
  'DISPATCHED',
] as const;

export async function listReturnsInFlight(
  user: SessionUser,
  filters: { storeIds: string[]; lineStatus?: string; q?: string; page?: number; pageSize?: number },
): Promise<{ rows: ReturnDeliveryRow[]; total: number; page: number; pageSize: number }> {
  assertPermission(user, 'orders.view');
  const page = Math.max(1, filters.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, filters.pageSize ?? 25));
  const lineStatus = (filters.lineStatus && RETURN_DELIVERY_STATUSES.includes(filters.lineStatus as LineStatus)
    ? filters.lineStatus
    : 'RETURN_PROCESSING') as LineStatus;
  const query = filters.q?.trim() ?? '';

  const where: Prisma.OrderLineWhereInput = {
    status: lineStatus,
    quantity: { gt: 0 },
    order: {
      storeId: { in: filters.storeIds },
      ...(query
        ? { OR: [{ code: { contains: query } }, { customerName: { contains: query } }, { customerPhone: { contains: query } }] }
        : {}),
    },
  };

  const [lines, total] = await Promise.all([
    prisma.orderLine.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        quantity: true,
        status: true,
        updatedAt: true,
        sku: true,
        productTitle: true,
        order: {
          select: {
            id: true,
            code: true,
            customerName: true,
            store: { select: { name: true } },
          },
        },
      },
    }),
    prisma.orderLine.count({ where }),
  ]);

  return {
    rows: lines.map((line) => ({
      lineId: line.id,
      orderId: line.order.id,
      orderCode: line.order.code,
      customerName: line.order.customerName,
      storeName: line.order.store.name,
      productTitle: line.productTitle,
      sku: line.sku,
      quantity: line.quantity,
      lineStatus: line.status as LineStatus,
      statusLabel: LINE_STATUS_LABELS[line.status as LineStatus],
      updatedAt: line.updatedAt,
    })),
    total,
    page,
    pageSize,
  };
}

/** Counts per queue tab, so the tabs can show badges without loading rows. */
export async function returnDeliveryCounts(storeIds: string[]): Promise<Record<string, number>> {
  const rows = await prisma.orderLine.groupBy({
    by: ['status'],
    where: { status: { in: RETURN_DELIVERY_STATUSES as never }, quantity: { gt: 0 }, order: { storeId: { in: storeIds } } },
    _count: { _all: true },
  });
  const counts: Record<string, number> = {};
  for (const status of RETURN_DELIVERY_STATUSES) counts[status] = 0;
  for (const row of rows) counts[row.status] = row._count._all;
  return counts;
}
