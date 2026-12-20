import 'server-only';

import { prisma } from '@/lib/db';

/**
 * Headline counts and recent orders for the overview dashboard, scoped to the
 * stores the caller can see (null = all stores).
 */
export async function getOverviewOrderStats(storeIds: string[] | null) {
  const scope = storeIds ? { storeId: { in: storeIds } } : {};
  const [newOrders, toDispatch, awaitingSettlement, recentOrders] = await Promise.all([
    prisma.order.count({ where: { ...scope, status: { in: ['PENDING', 'ON_HOLD', 'PRE_ORDER', 'CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED'] } } }),
    prisma.order.count({ where: { ...scope, status: { in: ['CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED'] } } }),
    prisma.order.count({ where: { ...scope, courierStatus: { in: ['BOOKED', 'IN_TRANSIT', 'DELIVERED'] }, settlementStatus: { notIn: ['SETTLED', 'NOT_APPLICABLE'] } } }),
    prisma.order.findMany({
      where: scope,
      orderBy: { createdAt: 'desc' },
      take: 8,
      select: {
        id: true,
        code: true,
        customerName: true,
        collectable: { select: { amount: true } },
        status: true,
        courierStatus: true,
        settlementStatus: true,
        createdAt: true,
        store: { select: { name: true } },
      },
    }),
  ]);
  return { newOrders, toDispatch, awaitingSettlement, recentOrders };
}
