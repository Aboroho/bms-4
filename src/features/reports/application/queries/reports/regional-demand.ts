import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { businessDayRange } from '@/lib/dates';
import type { ReportFilters, ReportRange } from '../../report-engine';

/**
 * Regional demand from order delivery snapshots (district/upazila captured
 * on the order itself — no customer PII is selected or returned).
 *
 * Semantics mirror the sales report: cancelled orders are excluded;
 * "demand units" are positive-quantity lines that were not returned;
 * "realised units/revenue" are DELIVERED/EXCHANGED positive lines only.
 * Aggregation runs in PostgreSQL grouped by the snapshot region.
 */
export type RegionalDemandRow = {
  region: string;
  upazila: string | null;
  orders: number;
  demandUnits: number;
  realisedUnits: number;
  realisedRevenue: string;
};

type RegionalAggregateRow = {
  district: string;
  upazila: string;
  orders: bigint | number;
  demand_units: bigint | number;
  realised_units: bigint | number;
  realised_revenue: Prisma.Decimal | string | number;
};

const toNumber = (value: bigint | number) => (typeof value === 'bigint' ? Number(value) : value);

export async function getRegionalProductDemand(
  filters: ReportFilters,
  range: ReportRange,
  input: { productId?: string | null; groupBy?: 'district' | 'upazila' } = {},
): Promise<RegionalDemandRow[]> {
  const { start, end } = businessDayRange(range.from, range.to);
  const parts: Prisma.Sql[] = [
    Prisma.sql`o."orderDate" >= ${start}`,
    Prisma.sql`o."orderDate" <= ${end}`,
    Prisma.sql`o."status" <> ${'CANCELLED'}::"OrderStatus"`,
  ];
  if (filters.storeIds) parts.push(Prisma.sql`o."storeId" IN (${Prisma.join(filters.storeIds)})`);
  if (filters.channel) parts.push(Prisma.sql`o."channel" = ${filters.channel}::"OrderChannel"`);
  if (input.productId) parts.push(Prisma.sql`si."productId" = ${input.productId}`);

  const rows = await prisma.$queryRaw<Array<RegionalAggregateRow>>(Prisma.sql`
    SELECT
      COALESCE(NULLIF(o."deliveryDistrict", ''), 'Unknown') AS district,
      COALESCE(NULLIF(o."deliveryUpazila", ''), 'Unknown') AS upazila,
      COUNT(DISTINCT o."id") AS orders,
      COALESCE(SUM(CASE WHEN l."status" <> ${'RETURNED'}::"OrderLineStatus" AND l."quantity" > 0 THEN l."quantity" ELSE 0 END), 0) AS demand_units,
      COALESCE(SUM(CASE WHEN l."status" IN (${'DELIVERED'}::"OrderLineStatus", ${'EXCHANGED'}::"OrderLineStatus") AND l."quantity" > 0 THEN l."quantity" ELSE 0 END), 0) AS realised_units,
      COALESCE(SUM(CASE WHEN l."status" IN (${'DELIVERED'}::"OrderLineStatus", ${'EXCHANGED'}::"OrderLineStatus") AND l."quantity" > 0 THEN l."lineTotal" ELSE 0 END), 0) AS realised_revenue
    FROM "OrderLine" l
    JOIN "Order" o ON o."id" = l."orderId"
    LEFT JOIN "StockItem" si ON si."id" = l."stockItemId"
    WHERE ${Prisma.join(parts, ' AND ')}
    GROUP BY district, upazila
    ORDER BY demand_units DESC
    LIMIT 200
  `);

  if (input.groupBy === 'upazila') {
    return rows.map((row) => ({
      region: row.district,
      upazila: row.upazila,
      orders: toNumber(row.orders),
      demandUnits: toNumber(row.demand_units),
      realisedUnits: toNumber(row.realised_units),
      realisedRevenue: String(row.realised_revenue),
    }));
  }
  const byDistrict = new Map<string, RegionalDemandRow>();
  for (const row of rows) {
    const existing = byDistrict.get(row.district);
    const realisedRevenue = Number(row.realised_revenue);
    if (!existing) {
      byDistrict.set(row.district, {
        region: row.district,
        upazila: null,
        orders: toNumber(row.orders),
        demandUnits: toNumber(row.demand_units),
        realisedUnits: toNumber(row.realised_units),
        realisedRevenue: realisedRevenue.toFixed(2),
      });
      continue;
    }
    existing.orders += toNumber(row.orders);
    existing.demandUnits += toNumber(row.demand_units);
    existing.realisedUnits += toNumber(row.realised_units);
    existing.realisedRevenue = (Number(existing.realisedRevenue) + realisedRevenue).toFixed(2);
  }
  return [...byDistrict.values()].sort((a, b) => b.demandUnits - a.demandUnits);
}
