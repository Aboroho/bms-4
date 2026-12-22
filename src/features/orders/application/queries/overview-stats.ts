import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { can } from '@/lib/auth/authorize';

/**
 * Headline counts and recent orders for the overview dashboard, scoped to the
 * stores the caller can see (null = all stores).
 */
export async function getOverviewOrderStats(storeIds: string[] | null) {
  // All three headline counts share one base scope, so a single aggregate pass
  // with FILTER replaces three separate count queries. Store scoping, status
  // sets and the settlement exclusion are unchanged.
  const storeFilter = storeIds ? Prisma.sql`AND o."storeId" IN (${Prisma.join(storeIds)})` : Prisma.sql``;
  const scope = storeIds ? { storeId: { in: storeIds } } : {};
  const [counts, recentOrders] = await Promise.all([
    prisma.$queryRaw<Array<{ newOrders: bigint | number; toDispatch: bigint | number; awaitingSettlement: bigint | number }>>(Prisma.sql`
      SELECT
        COUNT(*) FILTER (WHERE o."status" IN ('PENDING', 'ON_HOLD', 'PRE_ORDER', 'CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED')) AS "newOrders",
        COUNT(*) FILTER (WHERE o."status" IN ('CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED')) AS "toDispatch",
        COUNT(*) FILTER (
          WHERE o."courierStatus" IN ('BOOKED', 'IN_TRANSIT', 'DELIVERED')
            AND o."settlementStatus" NOT IN ('SETTLED', 'NOT_APPLICABLE')
        ) AS "awaitingSettlement"
      FROM "Order" o
      WHERE TRUE ${storeFilter}
    `),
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
  const row = counts[0] ?? { newOrders: 0, toDispatch: 0, awaitingSettlement: 0 };
  return {
    newOrders: Number(row.newOrders),
    toDispatch: Number(row.toDispatch),
    awaitingSettlement: Number(row.awaitingSettlement),
    recentOrders,
  };
}
