import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec, money, sum } from '@/lib/money';
import { businessDateKey, businessDayRange } from '@/lib/dates';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Reporting reads the ledger and the order book; it never writes. Every number
 * is computed from stored money columns (never re-derived from editable inputs)
 * so a report can always be explained by the documents behind it.
 *
 * Revenue is recognised when the courier says the parcel was delivered — not
 * when the order was placed — because that is when the sale becomes real for a
 * COD business. Cancelled orders are excluded.
 */

export type ReportRange = { from: string; to: string };

const NOT_CANCELLED = { internalStatus: { not: 'CANCELLED' } } as const;

export async function salesSummary(storeIds: string[] | null, range: ReportRange) {
  const { start, end } = businessDayRange(range.from, range.to);
  const scope = {
    orderDate: { gte: start, lte: end },
    ...NOT_CANCELLED,
    ...(storeIds ? { storeId: { in: storeIds } } : {}),
  };

  const [totals, byStatus, byChannel, rows] = await Promise.all([
    prisma.order.aggregate({
      where: scope,
      _count: { _all: true },
      _sum: { customerCollectable: true, collectedAmount: true, refundedAmount: true, deliveryCharge: true, lineDiscountTotal: true, orderDiscountAmount: true },
    }),
    prisma.order.groupBy({ by: ['internalStatus'], where: scope, _count: { _all: true }, _sum: { customerCollectable: true } }),
    prisma.order.groupBy({ by: ['channel'], where: scope, _count: { _all: true }, _sum: { customerCollectable: true } }),
    prisma.order.findMany({ where: scope, select: { orderDate: true, customerCollectable: true } }),
  ]);
  return {
    orders: totals._count._all,
    collectable: money(dec(totals._sum.customerCollectable ?? 0)),
    collected: money(dec(totals._sum.collectedAmount ?? 0)),
    refunded: money(dec(totals._sum.refundedAmount ?? 0)),
    delivery: money(dec(totals._sum.deliveryCharge ?? 0)),
    discounts: money(dec(totals._sum.lineDiscountTotal ?? 0).plus(dec(totals._sum.orderDiscountAmount ?? 0))),
    byStatus: byStatus.map((row) => ({ status: row.internalStatus, orders: row._count._all, value: money(dec(row._sum.customerCollectable ?? 0)) })),
    byChannel: byChannel.map((row) => ({ channel: row.channel, orders: row._count._all, value: money(dec(row._sum.customerCollectable ?? 0)) })),
    daily: groupByDay(rows).map((row) => ({ day: row.day, orders: row.orders, collectable: money(dec(row.collectable)) })),
  };
}

/** One decimal percentage without floating point drift from Decimal. */
function toPercent(part: Prisma.Decimal, whole: Prisma.Decimal): number {
  return Number(part.div(whole).times(100).toFixed(1));
}

/** Groups order rows into business days without a database-specific date function. */
function groupByDay(rows: Array<{ orderDate: Date; customerCollectable: Prisma.Decimal | null }>) {
  const map = new Map<string, { day: string; orders: number; collectable: Prisma.Decimal }>();
  for (const row of rows) {
    const key = businessDateKey(row.orderDate);
    const current = map.get(key) ?? { day: key, orders: 0, collectable: dec(0) };
    current.orders += 1;
    current.collectable = current.collectable.plus(dec(row.customerCollectable));
    map.set(key, current);
  }
  return [...map.values()].sort((a, b) => a.day.localeCompare(b.day));
}

export async function courierPerformance(storeIds: string[] | null, range: ReportRange) {
  const { start, end } = businessDayRange(range.from, range.to);
  const where = {
    orderDate: { gte: start, lte: end },
    ...(storeIds ? { storeId: { in: storeIds } } : {}),
  } as const;

  const [delivered, returned, inTransit, flagged] = await Promise.all([
    prisma.order.count({ where: { ...where, courierStatus: 'DELIVERED' } }),
    prisma.order.count({ where: { ...where, courierStatus: 'RETURNED' } }),
    prisma.order.count({ where: { ...where, courierStatus: { in: ['BOOKED', 'IN_TRANSIT'] } } }),
    prisma.order.count({ where: { ...where, courierSyncStatus: 'REQUIRED' } }),
  ]);
  const finished = delivered + returned;
  return {
    delivered,
    returned,
    inTransit,
    flagged,
    successRate: finished === 0 ? null : Math.round((delivered / finished) * 1000) / 10,
  };
}

/**
 * Profit is a separate permission (`reports.profit`): staff who may see reports
 * do not automatically get to see margin. Costs come from the line snapshots, so
 * a later cost change never rewrites history.
 */
export async function profitSummary(user: SessionUser, storeIds: string[] | null, range: ReportRange) {
  const canSeeProfit = user.isAdministrator || user.permissions.has('reports.profit');
  if (!canSeeProfit) return null;
  const { start, end } = businessDayRange(range.from, range.to);
  const lines = await prisma.orderLine.findMany({
    where: {
      order: {
        orderDate: { gte: start, lte: end },
        internalStatus: { in: ['DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED'] },
        ...(storeIds ? { storeId: { in: storeIds } } : {}),
      },
    },
    select: {
      quantity: true,
      lineTotal: true,
      productCostSnapshot: true,
      returnedQuantity: true,
      refunds: { select: { amount: true } },
    },
  });
  const revenue = sum(lines.map((line) => dec(line.lineTotal)));
  const refunded = sum(lines.map((line) => sum(line.refunds.map((refund) => dec(refund.amount)))));
  const cost = sum(lines.map((line) => dec(line.productCostSnapshot).times(line.quantity - line.returnedQuantity)));
  const gross = money(revenue.minus(cost).minus(refunded));
  return {
    lines: lines.length,
    revenue: money(revenue),
    cost: money(cost),
    refunded: money(refunded),
    grossProfit: gross,
    margin: revenue.isZero() ? null : toPercent(gross, revenue),
  };
}

export async function inventoryValue(storeIds: string[] | null, showCosts: boolean) {
  const balances = await prisma.inventoryStockBalance.findMany({
    where: storeIds ? { storeId: { in: storeIds } } : {},
    select: {
      onHand: true,
      reserved: true,
      damaged: true,
      pendingInspection: true,
      stockItem: { select: { sellingPrice: true, product: { select: { purchaseCost: true } }, variant: { select: { purchaseCost: true } } } },
    },
  });
  let retail = dec(0);
  let cost = dec(0);
  let units = 0;
  for (const balance of balances) {
    const sellable = Math.max(0, balance.onHand - balance.reserved);
    const count = sellable + balance.damaged + balance.pendingInspection;
    units += count;
    retail = retail.plus(dec(balance.stockItem.sellingPrice).times(count));
    cost = cost.plus(dec(balance.stockItem.variant?.purchaseCost ?? balance.stockItem.product.purchaseCost ?? 0).times(count));
  }
  return {
    units,
    retail: money(retail),
    cost: showCosts ? money(cost) : null,
    potentialMargin: showCosts && !retail.isZero() ? toPercent(money(retail.minus(cost)), retail) : null,
  };
}

export async function topProducts(storeIds: string[] | null, range: ReportRange, limit = 8) {
  const { start, end } = businessDayRange(range.from, range.to);
  const grouped = await prisma.orderLine.groupBy({
    by: ['stockItemId', 'sku', 'productTitle'],
    where: {
      order: {
        orderDate: { gte: start, lte: end },
        internalStatus: { in: ['DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED'] },
        ...(storeIds ? { storeId: { in: storeIds } } : {}),
      },
    },
    _sum: { quantity: true, lineTotal: true },
    orderBy: { _sum: { quantity: 'desc' } },
    take: limit,
  });
  return grouped.map((row) => ({
    stockItemId: row.stockItemId,
    sku: row.sku,
    title: row.productTitle,
    units: row._sum.quantity ?? 0,
    value: money(dec(row._sum.lineTotal ?? 0)),
  }));
}

export async function receivables(storeIds: string[] | null) {
  const where: Prisma.OrderWhereInput = {
    courierStatus: { in: ['DELIVERED', 'PARTIAL_DELIVERED'] },
    settlementStatus: { in: ['UNSETTLED', 'IN_PAYMENT'] },
    internalStatus: { not: 'CANCELLED' },
    ...(storeIds ? { storeId: { in: storeIds } } : {}),
  };
  const [count, totals] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.aggregate({ where, _sum: { customerCollectable: true, collectedAmount: true } }),
  ]);
  return {
    orders: count,
    collectable: money(dec(totals._sum.customerCollectable ?? 0)),
    collected: money(dec(totals._sum.collectedAmount ?? 0)),
  };
}
