import 'server-only';
import type { Prisma } from '@prisma/client';
import { dec, money } from '@/lib/money';
import { businessDayRange } from '@/lib/dates';
import type { ReportFilters, ReportRange } from '../../report-engine';

/**
 * A line row holds one status and its own quantity (policy §7): a partial
 * transition splits the row, so there are no per-line disposition counters to
 * reconcile here. The units a customer kept are simply the units of a line
 * whose status is Delivered or Exchanged.
 */
export function isSoldStatus(status: string): boolean {
  return status === 'DELIVERED' || status === 'EXCHANGED';
}

/**
 * Money earned by a line for the realised sales figure.
 *
 * Realised means the goods reached the customer (Appendix C): only delivered and
 * exchanged lines count. Anything still in transit, returned, damaged or
 * awaiting dispatch is order book, not revenue.
 */
export function realisedValue(line: { quantity: number; lineTotal: Prisma.Decimal; status: string }): Prisma.Decimal {
  if (line.quantity === 0) return dec(0);
  return isSoldStatus(line.status) ? money(dec(line.lineTotal)) : dec(0);
}

export function orderScope(filters: ReportFilters, range: ReportRange, extra: Prisma.OrderWhereInput = {}): Prisma.OrderWhereInput {
  const { start, end } = businessDayRange(range.from, range.to);
  return {
    orderDate: { gte: start, lte: end },
    ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
    ...(filters.channel ? { channel: filters.channel as never } : {}),
    ...extra,
  };
}

export function lineScope(filters: ReportFilters, range: ReportRange, extra: Prisma.OrderLineWhereInput = {}): Prisma.OrderLineWhereInput {
  return {
    order: orderScope(filters, range),
    ...(filters.categoryId ? { stockItem: { product: { categoryId: filters.categoryId } } } : {}),
    ...(filters.brandId ? { stockItem: { product: { brandId: filters.brandId } } } : {}),
    ...extra,
  };
}
