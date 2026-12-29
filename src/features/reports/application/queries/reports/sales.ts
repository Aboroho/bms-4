import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec, money } from '@/lib/money';
import { businessDateKey, businessDayRange } from '@/lib/dates';
import { reportBySlug, type ReportFrequency } from '@/features/reports/domain/report-catalogue';
import type { ReportColumn, ReportFilters, ReportRange, ReportResult } from '../../report-engine';
import { lineScope, orderScope } from './report-scopes';

export async function salesLines(filters: ReportFilters, range: ReportRange) {
  return prisma.orderLine.findMany({
    where: lineScope(filters, range, { order: orderScope(filters, range, { status: { not: 'CANCELLED' } }) }),
    select: {
      stockItemId: true,
      sku: true,
      productTitle: true,
      variantLabel: true,
      imageUrl: true,
      quantity: true,
      lineTotal: true,
      lineDiscount: true,
      status: true,
      productCostSnapshot: true,
      stockItem: { select: { product: { select: { categoryId: true, brandId: true } } } },
      order: { select: { id: true, code: true, orderDate: true, channel: true, status: true, deliveryCharge: true, storeId: true, collectable: { select: { amount: true } } } },
    },
  });
}

/**
 * SQL predicate equivalent to `lineScope(filters, range, { order: non-cancelled })`.
 *
 * Sales reports group thousands of order lines. Aggregating them in PostgreSQL
 * keeps memory flat and returns one row per period/channel/product instead of
 * every line; the formulas are unchanged (gross = lineTotal + lineDiscount,
 * discounts = lineDiscount, realised = lineTotal for delivered/exchanged lines
 * with a positive quantity).
 */
function salesLinesSql(filters: ReportFilters, range: ReportRange): Prisma.Sql {
  const { start, end } = businessDayRange(range.from, range.to);
  const parts: Prisma.Sql[] = [
    Prisma.sql`o."orderDate" >= ${start}`,
    Prisma.sql`o."orderDate" <= ${end}`,
    Prisma.sql`o."status" <> ${'CANCELLED'}::"OrderStatus"`,
  ];
  if (filters.storeIds) parts.push(Prisma.sql`o."storeId" IN (${Prisma.join(filters.storeIds)})`);
  if (filters.channel) parts.push(Prisma.sql`o."channel" = ${filters.channel}::"OrderChannel"`);
  if (filters.categoryId) parts.push(Prisma.sql`p."categoryId" = ${filters.categoryId}`);
  if (filters.brandId) parts.push(Prisma.sql`p."brandId" = ${filters.brandId}`);
  return Prisma.join(parts, ' AND ');
}

function salesLineSelects(): Prisma.Sql {
  return Prisma.sql`
    COUNT(DISTINCT o."id") AS orders,
    COALESCE(SUM(l."quantity"), 0) AS units,
    COALESCE(SUM(l."lineTotal" + l."lineDiscount"), 0) AS gross,
    COALESCE(SUM(l."lineDiscount"), 0) AS discounts,
    COALESCE(SUM(CASE WHEN l."status" IN (${'DELIVERED'}::"OrderLineStatus", ${'EXCHANGED'}::"OrderLineStatus") AND l."quantity" > 0 THEN l."lineTotal" ELSE 0 END), 0) AS net
  `;
}

type SalesAggregateRow = {
  orders: bigint | number;
  units: bigint | number;
  gross: Prisma.Decimal | string | number;
  discounts: Prisma.Decimal | string | number;
  net: Prisma.Decimal | string | number;
};

export async function salesByDate(filters: ReportFilters, range: ReportRange, groupBy: ReportFrequency): Promise<ReportResult> {
  const period = groupBy === 'month'
    ? Prisma.sql`to_char(o."orderDate" AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM')`
    : Prisma.sql`to_char(o."orderDate" AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD')`;
  // One grouped aggregate: no order-line array ever reaches Node.
  const aggregates = await prisma.$queryRaw<Array<SalesAggregateRow & { period: string }>>(Prisma.sql`
    SELECT ${period} AS period, ${salesLineSelects()}
    FROM "OrderLine" l
    JOIN "Order" o ON o."id" = l."orderId"
    LEFT JOIN "StockItem" si ON si."id" = l."stockItemId"
    LEFT JOIN "Product" p ON p."id" = si."productId"
    WHERE ${salesLinesSql(filters, range)}
    GROUP BY 1
    ORDER BY 1 ASC
  `);
  const rows = aggregates.map((aggregate) => ({
    period: aggregate.period,
    orders: Number(aggregate.orders),
    units: Number(aggregate.units),
    gross: toStr(dec(aggregate.gross)),
    discounts: toStr(dec(aggregate.discounts)),
    netSales: toStr(dec(aggregate.net)),
    deliveryCharges: null,
  }));
  const netTotal = aggregates.reduce((total, aggregate) => total.plus(dec(aggregate.net)), dec(0));
  const grossTotal = aggregates.reduce((total, aggregate) => total.plus(dec(aggregate.gross)), dec(0));
  const discountTotal = aggregates.reduce((total, aggregate) => total.plus(dec(aggregate.discounts)), dec(0));
  const units = aggregates.reduce((total, aggregate) => total + Number(aggregate.units), 0);
  return {
    definition: reportBySlug('sales-by-date')!,
    table: {
      columns: [
        { key: 'period', label: groupBy === 'month' ? 'Month' : 'Date' },
        { key: 'orders', label: 'Orders', numeric: true },
        { key: 'units', label: 'Units', numeric: true },
        { key: 'gross', label: 'Gross', numeric: true, money: true },
        { key: 'discounts', label: 'Discounts', numeric: true, money: true },
        { key: 'netSales', label: 'Net sales (realised)', numeric: true, money: true },
      ],
      rows,
      totals: { period: 'Total', orders: rows.reduce((n, row) => n + Number(row.orders), 0), units, gross: toStr(grossTotal), discounts: toStr(discountTotal), netSales: toStr(netTotal) },
      note: 'Net sales count lines the customer kept: delivered and exchanged units. Returned, damaged and in-transit lines are excluded.',
    },
    headline: [
      { label: 'Net sales (realised)', value: netTotal.toFixed(2) },
      { label: 'Gross', value: grossTotal.toFixed(2) },
      { label: 'Discounts', value: discountTotal.toFixed(2) },
      { label: 'Units sold', value: String(units) },
    ],
    chart: { label: 'Net sales', points: rows.map((row) => ({ label: row.period, value: Number(row.netSales ?? 0) })) },
    drilldown: '/orders',
  };
}

export async function salesByChannel(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const [aggregates, orderCounts] = await Promise.all([
    prisma.$queryRaw<Array<SalesAggregateRow & { channel: string }>>(Prisma.sql`
      SELECT o."channel"::text AS channel, ${salesLineSelects()}
      FROM "OrderLine" l
      JOIN "Order" o ON o."id" = l."orderId"
      LEFT JOIN "StockItem" si ON si."id" = l."stockItemId"
      LEFT JOIN "Product" p ON p."id" = si."productId"
      WHERE ${salesLinesSql(filters, range)}
      GROUP BY 1
    `),
    // Orders are counted from the order table, exactly as before: an order with
    // no matching line still belongs to its channel.
    prisma.order.groupBy({
      by: ['channel'],
      where: orderScope(filters, range, { status: { not: 'CANCELLED' } }),
      _count: { _all: true },
    }),
  ]);
  const orderCountByChannel = new Map(orderCounts.map((entry) => [entry.channel as string, entry._count._all]));
  const rows = aggregates
    .map((aggregate) => {
      const net = dec(aggregate.net);
      const count = orderCountByChannel.get(aggregate.channel) ?? 0;
      return {
        channel: aggregate.channel.replaceAll('_', ' '),
        orders: count,
        units: Number(aggregate.units),
        netSales: toStr(net),
        averageOrderValue: toStr(count === 0 ? dec(0) : net.div(count)),
      };
    })
    .sort((a, b) => Number(b.netSales) - Number(a.netSales));
  const net = aggregates.reduce((total, aggregate) => total.plus(dec(aggregate.net)), dec(0));
  return {
    definition: reportBySlug('sales-by-channel')!,
    table: {
      columns: [
        { key: 'channel', label: 'Channel' },
        { key: 'orders', label: 'Orders', numeric: true },
        { key: 'units', label: 'Units', numeric: true },
        { key: 'netSales', label: 'Net sales (realised)', numeric: true, money: true },
        { key: 'averageOrderValue', label: 'Average order value', numeric: true, money: true },
      ],
      rows,
      totals: {
        channel: 'Total',
        orders: rows.reduce((n, row) => n + Number(row.orders), 0),
        units: rows.reduce((n, row) => n + Number(row.units), 0),
        netSales: toStr(net),
        averageOrderValue: toStr(rows.length === 0 ? dec(0) : dec(net).div(rows.reduce((n, row) => n + Number(row.orders), 0) || 1)),
      },
    },
    headline: [
      { label: 'Net sales (realised)', value: net.toFixed(2) },
      { label: 'Best channel', value: rows[0]?.channel ?? '—', hint: rows[0] ? `${rows[0].netSales} realised` : undefined },
    ],
    chart: { label: 'Net sales', points: rows.map((row) => ({ label: row.channel, value: Number(row.netSales ?? 0) })) },
  };
}

export async function salesByProduct(filters: ReportFilters, range: ReportRange, variant: boolean): Promise<ReportResult> {
  // Grouping key matches the previous behaviour: one row per variant (sku) or
  // per stock item, with the label/image of the lines that produced it.
  const groupColumn = variant ? Prisma.sql`l."sku"` : Prisma.sql`l."stockItemId"`;
  const rows = await prisma.$queryRaw<Array<{
    label: string;
    sku: string;
    variantLabel: string | null;
    units: bigint | number;
    realisedUnits: bigint | number;
    discounts: Prisma.Decimal | string | number;
    net: Prisma.Decimal | string | number;
  }>>(Prisma.sql`
    SELECT MIN(l."productTitle") AS label,
           MIN(l."sku") AS sku,
           MIN(l."variantLabel") AS "variantLabel",
           COALESCE(SUM(l."quantity"), 0) AS units,
           COALESCE(SUM(CASE WHEN l."status" IN (${'DELIVERED'}::"OrderLineStatus", ${'EXCHANGED'}::"OrderLineStatus") AND l."quantity" > 0 THEN l."quantity" ELSE 0 END), 0) AS "realisedUnits",
           COALESCE(SUM(l."lineDiscount"), 0) AS discounts,
           COALESCE(SUM(CASE WHEN l."status" IN (${'DELIVERED'}::"OrderLineStatus", ${'EXCHANGED'}::"OrderLineStatus") AND l."quantity" > 0 THEN l."lineTotal" ELSE 0 END), 0) AS net
    FROM "OrderLine" l
    JOIN "Order" o ON o."id" = l."orderId"
    LEFT JOIN "StockItem" si ON si."id" = l."stockItemId"
    LEFT JOIN "Product" p ON p."id" = si."productId"
    WHERE ${salesLinesSql(filters, range)}
    GROUP BY ${groupColumn}
    ORDER BY net DESC, label ASC
  `);
  const tableRows = rows.map((row) => ({
    product: row.label,
    sku: row.sku,
    variant: row.variantLabel,
    units: Number(row.units),
    realisedUnits: Number(row.realisedUnits ?? 0),
    discounts: toStr(dec(row.discounts)),
    netSales: toStr(dec(row.net)),
  }));
  const net = rows.reduce((total, row) => total.plus(dec(row.net)), dec(0));
  const units = rows.reduce((total, row) => total + Number(row.units), 0);
  const realisedUnits = rows.reduce((total, row) => total + Number(row.realisedUnits ?? 0), 0);
  const discountTotal = rows.reduce((total, row) => total.plus(dec(row.discounts)), dec(0));
  return {
    definition: reportBySlug(variant ? 'sales-by-variant' : 'sales-by-product')!,
    table: {
      columns: [
        { key: 'product', label: 'Product' },
        ...(variant ? [{ key: 'variant', label: 'Variant' } satisfies ReportColumn] : []),
        { key: 'sku', label: 'SKU' },
        { key: 'units', label: 'Units', numeric: true },
        { key: 'discounts', label: 'Discounts', numeric: true, money: true },
        { key: 'netSales', label: 'Net sales (realised)', numeric: true, money: true },
      ],
      rows: tableRows,
      totals: { product: 'Total', sku: '', variant: null, units, realisedUnits, discounts: toStr(discountTotal), netSales: toStr(net) },
    },
    headline: [
      { label: 'Net sales (realised)', value: net.toFixed(2) },
      { label: 'Units sold', value: String(units) },
      { label: 'Best seller', value: tableRows[0]?.product ?? '—', hint: tableRows[0] ? `${tableRows[0].units} units` : undefined },
    ],
    chart: { label: 'Net sales', points: tableRows.slice(0, 10).map((row) => ({ label: row.product, value: Number(row.netSales ?? 0) })) },
  };
}

export async function discountsReport(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const orders = await prisma.order.findMany({
    where: orderScope(filters, range, { status: { not: 'CANCELLED' }, OR: [{ lineDiscountTotal: { gt: 0 } }, { orderDiscountAmount: { gt: 0 } }] }),
    select: {
      id: true,
      code: true,
      orderDate: true,
      customerName: true,
      lineDiscountTotal: true,
      orderDiscountAmount: true,
      collectable: { select: { amount: true } },
      grossAmount: true,
      channel: true,
    },
    orderBy: { orderDate: 'desc' },
  });
  const rows = orders.map((order) => ({
    order: order.code,
    date: businessDateKey(order.orderDate),
    customer: order.customerName,
    channel: order.channel.replaceAll('_', ' '),
    lineDiscounts: toStr(order.lineDiscountTotal),
    orderDiscount: toStr(order.orderDiscountAmount),
    total: toStr(dec(order.lineDiscountTotal).plus(order.orderDiscountAmount)),
    collectable: toStr(order.collectable?.amount ?? 0),
  }));
  const total = orders.reduce((sum, order) => sum.plus(dec(order.lineDiscountTotal)).plus(dec(order.orderDiscountAmount)), dec(0));
  return {
    definition: reportBySlug('discounts')!,
    table: {
      columns: [
        { key: 'order', label: 'Order' },
        { key: 'date', label: 'Date' },
        { key: 'customer', label: 'Customer' },
        { key: 'channel', label: 'Channel' },
        { key: 'lineDiscounts', label: 'Line discounts', numeric: true, money: true },
        { key: 'orderDiscount', label: 'Order discount', numeric: true, money: true },
        { key: 'total', label: 'Total', numeric: true, money: true },
        { key: 'collectable', label: 'Customer collectable', numeric: true, money: true },
      ],
      rows,
      totals: {
        order: 'Total',
        date: null,
        customer: null,
        channel: null,
        lineDiscounts: toStr(orders.reduce((sum, order) => sum.plus(dec(order.lineDiscountTotal)), dec(0))),
        orderDiscount: toStr(orders.reduce((sum, order) => sum.plus(dec(order.orderDiscountAmount)), dec(0))),
        total: toStr(total),
        collectable: toStr(orders.reduce((sum, order) => sum.plus(dec(order.collectable?.amount ?? 0)), dec(0))),
      },
      note: 'Manual discounts only. Prices below list price that were entered as an overridden unit price are not counted here.',
    },
    headline: [
      { label: 'Total discounts', value: total.toFixed(2) },
      { label: 'Orders discounted', value: String(orders.length) },
    ],
    drilldown: '/orders',
  };
}

export async function orderTotals(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const rows = await prisma.order.findMany({
    where: orderScope(filters, range, {
      ...(filters.status ? { status: filters.status as never } : {}),
    }),
    select: {
      id: true,
      code: true,
      orderDate: true,
      status: true,
      channel: true,
      customerName: true,
      collectable: { select: { amount: true } },
      collections: { select: { amount: true } },
      refunds: { select: { amount: true } },
      settlementStatus: true,
    },
    orderBy: { orderDate: 'desc' },
    take: 2000,
  });
  const rowsOut = rows.map((order) => ({
    __id: order.id,
    order: order.code,
    date: businessDateKey(order.orderDate),
    status: order.status,
    channel: order.channel.replaceAll('_', ' '),
    customer: order.customerName,
    collectable: toStr(order.collectable?.amount ?? 0),
    collected: toStr(order.collections.reduce((total, collection) => total.plus(collection.amount), dec(0))),
    refunded: toStr(order.refunds.reduce((total, refund) => total.plus(refund.amount), dec(0))),
    settlement: order.settlementStatus,
  }));
  const collectable = rows.reduce((sum, order) => sum.plus(dec(order.collectable?.amount ?? 0)), dec(0));
  const collected = rows.reduce((sum, order) => sum.plus(order.collections.reduce((total, collection) => total.plus(collection.amount), dec(0))), dec(0));
  return {
    definition: reportBySlug('order-totals')!,
    table: {
      columns: [
        { key: 'order', label: 'Order number', href: { prefix: '/orders/', idKey: '__id' } },
        { key: 'date', label: 'Date' },
        { key: 'status', label: 'Status' },
        { key: 'channel', label: 'Channel' },
        { key: 'customer', label: 'Customer' },
        { key: 'collectable', label: 'Collectable', numeric: true, money: true },
        { key: 'collected', label: 'Collected', numeric: true, money: true },
        { key: 'refunded', label: 'Refunded', numeric: true, money: true },
        { key: 'settlement', label: 'Settlement' },
      ],
      rows: rowsOut,
      totals: { order: 'Total', date: null, status: null, channel: null, customer: null, collectable: toStr(collectable), collected: toStr(collected), refunded: toStr(rows.reduce((sum, o) => sum.plus(dec(o.refunds.reduce((total, refund) => total.plus(refund.amount), dec(0)))), dec(0))), settlement: null },
      note: 'Collectable is what the order book says; collected is what has actually been received. They are shown separately so revenue is never confused with settlement.',
    },
    headline: [
      { label: 'Orders', value: String(rows.length) },
      { label: 'Customer collectable', value: collectable.toFixed(2) },
      { label: 'Collected', value: collected.toFixed(2) },
      { label: 'Outstanding', value: money(collectable.minus(collected)).toFixed(2) },
    ],
    drilldown: '/orders',
  };
}

export const toStr = (value: Prisma.Decimal | number | null | undefined) => (value === null || value === undefined ? null : dec(value).toFixed(2));
