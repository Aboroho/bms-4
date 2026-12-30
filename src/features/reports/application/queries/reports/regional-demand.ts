import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { businessDayRange } from '@/lib/dates';
import { money } from '@/lib/money';
import type { ReportFilters, ReportRange } from '../../report-engine';

/**
 * Regional demand from order delivery snapshots (district/upazila captured
 * on the order itself — no customer PII is selected or returned).
 *
 * Semantics mirror the sales report: cancelled orders are excluded;
 * "demand units" are positive-quantity lines that were not returned;
 * "realised units/revenue" are DELIVERED/EXCHANGED positive lines only.
 * Aggregation runs in PostgreSQL grouped by the snapshot region.
 *
 * The two grouping modes aggregate in SQL at their own grain and apply the
 * 200-row cap only AFTER aggregation and ordering: district mode groups by
 * district directly, so district totals stay complete no matter how many
 * upazilas a district contains. (Aggregating by upazila first and summing
 * a truncated result in JavaScript silently dropped districts' tail
 * upazilas — and forced revenue through binary floats.)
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
  upazila?: string | null;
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

  const byUpazila = input.groupBy === 'upazila';
  const rows = await prisma.$queryRaw<Array<RegionalAggregateRow>>(Prisma.sql`
    SELECT
      COALESCE(NULLIF(o."deliveryDistrict", ''), 'Unknown') AS district,
      ${byUpazila ? Prisma.sql`COALESCE(NULLIF(o."deliveryUpazila", ''), 'Unknown') AS upazila,` : Prisma.empty}
      COUNT(DISTINCT o."id") AS orders,
      COALESCE(SUM(CASE WHEN l."status" <> ${'RETURNED'}::"OrderLineStatus" AND l."quantity" > 0 THEN l."quantity" ELSE 0 END), 0) AS demand_units,
      COALESCE(SUM(CASE WHEN l."status" IN (${'DELIVERED'}::"OrderLineStatus", ${'EXCHANGED'}::"OrderLineStatus") AND l."quantity" > 0 THEN l."quantity" ELSE 0 END), 0) AS realised_units,
      COALESCE(SUM(CASE WHEN l."status" IN (${'DELIVERED'}::"OrderLineStatus", ${'EXCHANGED'}::"OrderLineStatus") AND l."quantity" > 0 THEN l."lineTotal" ELSE 0 END), 0) AS realised_revenue
    FROM "OrderLine" l
    JOIN "Order" o ON o."id" = l."orderId"
    LEFT JOIN "StockItem" si ON si."id" = l."stockItemId"
    WHERE ${Prisma.join(parts, ' AND ')}
    GROUP BY ${byUpazila ? Prisma.sql`district, upazila` : Prisma.sql`district`}
    ORDER BY demand_units DESC, district ASC${byUpazila ? Prisma.sql`, upazila ASC` : Prisma.empty}
    LIMIT 200
  `);

  return rows.map((row) => ({
    region: row.district,
    upazila: byUpazila ? (row.upazila ?? 'Unknown') : null,
    orders: toNumber(row.orders),
    demandUnits: toNumber(row.demand_units),
    realisedUnits: toNumber(row.realised_units),
    realisedRevenue: money(row.realised_revenue).toFixed(2),
  }));
}
