import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec, money } from '@/lib/money';
import { businessDateKey, businessDayRange } from '@/lib/dates';
import type { SessionUser } from '@/lib/auth/session';
import { reportBySlug, type ReportDefinition, type ReportFrequency } from '@/features/reports/catalogue';

/**
 * The report engine (spec 3).
 *
 * Every report is computed from stored money columns, never re-derived from
 * editable inputs, so a number can always be explained by the documents behind
 * it. Sales revenue and courier settlement are separate columns on purpose:
 * "Net sales (realised)" is what the business actually earned, "Customer
 * collectable" is what the order book said it would.
 *
 * Realised means the goods reached the customer (Appendix C): a line counts
 * once it is Delivered or Exchanged, at its delivered share of the value. A
 * completely returned line earns nothing, a damaged one earns nothing but keeps
 * its cost, and a restocked one releases its cost. Orders still in transit are
 * order book, not revenue.
 */

export type ReportRange = { from: string; to: string };

/** Filters offered by the report bar; all are optional and combine with AND. */
export type ReportFilters = {
  storeIds?: string[] | null;
  channel?: string | null;
  categoryId?: string | null;
  brandId?: string | null;
  status?: string | null;
  stockStatus?: string | null;
  movementType?: string | null;
  supplierId?: string | null;
  courier?: string | null;
  paymentStatus?: string | null;
  reason?: string | null;
  groupBy?: ReportFrequency | null;
};

export type ReportColumn = {
  key: string;
  label: string;
  /** Rows link this column to `/reports/orders/<id>`, keyed by the row's `__id`. */
  href?: { prefix: string; idKey: string } | null;
  /** right-aligned and tabular — money or counts. */
  numeric?: boolean;
  /** money columns are formatted with the currency. */
  money?: boolean;
  /** percentage columns get a % suffix. */
  percent?: boolean;
};

export type ReportTable = {
  columns: ReportColumn[];
  rows: Array<Record<string, string | number | null>>;
  /** Rendered as a totals row; money values may repeat or differ per report. */
  totals?: Record<string, string | number | null>;
  /** Rows that cannot be meaningfully totalled omit the footer. */
  showTotals?: boolean;
  note?: string | null;
};

export type ReportResult = {
  definition: ReportDefinition;
  table: ReportTable;
  /** Totals shown as stat cards above the table. */
  headline: Array<{ label: string; value: string; hint?: string; tone?: 'default' | 'success' | 'warning' | 'destructive' }>;
  /** A simple bar series the page can render when set. */
  chart?: { label: string; points: Array<{ label: string; value: number }> } | null;
  /** Direct drill-down link for the whole report. */
  drilldown?: string | null;
};

const toStr = (value: Prisma.Decimal | number | null | undefined) => (value === null || value === undefined ? null : dec(value).toFixed(2));
const pct = (part: Prisma.Decimal | number, whole: Prisma.Decimal | number) => {
  const w = dec(whole);
  return w.isZero() ? 0 : Number(dec(part).div(w).times(100).toFixed(1));
};

/**
 * A line row holds one status and its own quantity (policy §7): a partial
 * transition splits the row, so there are no per-line disposition counters to
 * reconcile here. The units a customer kept are simply the units of a line
 * whose status is Delivered or Exchanged.
 */
function isSoldStatus(status: string): boolean {
  return status === 'DELIVERED' || status === 'EXCHANGED';
}

/**
 * Money earned by a line for the realised sales figure.
 *
 * Realised means the goods reached the customer (Appendix C): only delivered and
 * exchanged lines count. Anything still in transit, returned, damaged or
 * awaiting dispatch is order book, not revenue.
 */
function realisedValue(line: { quantity: number; lineTotal: Prisma.Decimal; status: string }): Prisma.Decimal {
  if (line.quantity === 0) return dec(0);
  return isSoldStatus(line.status) ? money(dec(line.lineTotal)) : dec(0);
}

/**
 * Cost still carried by a line. The snapshot is a per-unit cost and survives a
 * split unchanged. Restocked returns released their cost when they landed back
 * in Available; damaged, lost and in-flight units still carry it.
 */
function carriedCost(
  line: { productCostSnapshot: Prisma.Decimal | null; quantity: number; status: string },
  orderStatus: string,
): Prisma.Decimal {
  const perUnit = dec(line.productCostSnapshot);
  if (perUnit.isZero()) return perUnit;
  const costBearing = ['DISPATCHED', 'DELIVERED', 'EXCHANGE_PROCESSING', 'EXCHANGED', 'RETURN_PROCESSING', 'DAMAGED', 'LOST'];
  // A Ready Parcel package has left its rack but remains Booked in the ledger
  // until courier handoff. Keep its cost in aggregate exposure while it awaits
  // dispatch; READY_TO_DISPATCH also covers legacy pre-backfill rows.
  const packagedAwaitingHandoff = orderStatus === 'PACKAGED' && ['PACKAGED', 'READY_TO_DISPATCH'].includes(line.status);
  return costBearing.includes(line.status) || packagedAwaitingHandoff ? perUnit.times(line.quantity) : dec(0);
}

function orderScope(filters: ReportFilters, range: ReportRange, extra: Prisma.OrderWhereInput = {}): Prisma.OrderWhereInput {
  const { start, end } = businessDayRange(range.from, range.to);
  return {
    orderDate: { gte: start, lte: end },
    ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
    ...(filters.channel ? { channel: filters.channel as never } : {}),
    ...extra,
  };
}

function lineScope(filters: ReportFilters, range: ReportRange, extra: Prisma.OrderLineWhereInput = {}): Prisma.OrderLineWhereInput {
  return {
    order: orderScope(filters, range),
    ...(filters.categoryId ? { stockItem: { product: { categoryId: filters.categoryId } } } : {}),
    ...(filters.brandId ? { stockItem: { product: { brandId: filters.brandId } } } : {}),
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Sales
// ---------------------------------------------------------------------------

async function salesLines(filters: ReportFilters, range: ReportRange) {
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
      order: { select: { id: true, code: true, orderDate: true, channel: true, status: true, deliveryCharge: true, storeId: true, customerCollectable: true } },
    },
  });
}

async function salesByDate(filters: ReportFilters, range: ReportRange, groupBy: ReportFrequency): Promise<ReportResult> {
  const lines = await salesLines(filters, range);
  const map = new Map<string, { period: string; orders: Set<string>; units: number; gross: Prisma.Decimal; discounts: Prisma.Decimal; net: Prisma.Decimal; delivery: Prisma.Decimal }>();
  for (const line of lines) {
    const key = groupKey(line.order.orderDate, groupBy);
    const bucket =
      map.get(key) ??
      { period: key, orders: new Set<string>(), units: 0, gross: dec(0), discounts: dec(0), net: dec(0), delivery: dec(0) };
    bucket.orders.add(line.order.id);
    bucket.units += line.quantity;
    bucket.gross = bucket.gross.plus(dec(line.lineTotal).plus(dec(line.lineDiscount)));
    bucket.discounts = bucket.discounts.plus(dec(line.lineDiscount));
    bucket.net = bucket.net.plus(realisedValue(line));
    map.set(key, bucket);
  }
  const rows = [...map.values()]
    .sort((a, b) => a.period.localeCompare(b.period))
    .map((bucket) => ({
      period: bucket.period,
      orders: bucket.orders.size,
      units: bucket.units,
      gross: toStr(bucket.gross),
      discounts: toStr(bucket.discounts),
      netSales: toStr(bucket.net),
      deliveryCharges: null,
    }));
  const netTotal = [...map.values()].reduce((sum, bucket) => sum.plus(bucket.net), dec(0));
  const grossTotal = [...map.values()].reduce((sum, bucket) => sum.plus(bucket.gross), dec(0));
  const discountTotal = [...map.values()].reduce((sum, bucket) => sum.plus(bucket.discounts), dec(0));
  const units = [...map.values()].reduce((sum, bucket) => sum + bucket.units, 0);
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

function groupKey(date: Date, groupBy: ReportFrequency | null | undefined): string {
  const day = businessDateKey(date);
  if (groupBy === 'month') return day.slice(0, 7);
  if (groupBy === 'channel') return day;
  return day;
}

async function salesByChannel(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const lines = await salesLines(filters, range);
  const orders = await prisma.order.findMany({
    where: orderScope(filters, range, { status: { not: 'CANCELLED' } }),
    select: { id: true, channel: true },
  });
  const channelOfOrder = new Map(orders.map((order) => [order.id, order.channel]));
  const orderCount = new Map<string, Set<string>>();
  const map = new Map<string, { channel: string; units: number; net: Prisma.Decimal; orders: Set<string> }>();
  for (const order of orders) {
    const set = orderCount.get(order.channel) ?? new Set<string>();
    set.add(order.id);
    orderCount.set(order.channel, set);
  }
  for (const line of lines) {
    const channel = channelOfOrder.get(line.order.id) ?? line.order.channel;
    const bucket = map.get(channel) ?? { channel, units: 0, net: dec(0), orders: new Set<string>() };
    bucket.units += line.quantity;
    bucket.net = bucket.net.plus(realisedValue(line));
    map.set(channel, bucket);
  }
  const rows = [...map.values()]
    .sort((a, b) => Number(b.net) - Number(a.net))
    .map((bucket) => {
      const count = orderCount.get(bucket.channel)?.size ?? 0;
      return {
        channel: bucket.channel.replaceAll('_', ' '),
        orders: count,
        units: bucket.units,
        netSales: toStr(bucket.net),
        averageOrderValue: toStr(count === 0 ? dec(0) : bucket.net.div(count)),
      };
    });
  const net = [...map.values()].reduce((sum, bucket) => sum.plus(bucket.net), dec(0));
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

async function salesByProduct(filters: ReportFilters, range: ReportRange, variant: boolean): Promise<ReportResult> {
  const lines = await salesLines(filters, range);
  const keyOf = (line: (typeof lines)[number]) => (variant ? `sku:${line.sku}` : `item:${line.stockItemId}`);
  const map = new Map<string, { label: string; sku: string; variantLabel: string | null; units: number; net: Prisma.Decimal; discounts: Prisma.Decimal; image: string | null }>();
  for (const line of lines) {
    const key = keyOf(line);
    const bucket =
      map.get(key) ??
      {
        label: line.productTitle,
        sku: line.sku,
        variantLabel: line.variantLabel,
        units: 0,
        net: dec(0),
        discounts: dec(0),
        image: line.imageUrl,
      };
    bucket.units += line.quantity;
    bucket.net = bucket.net.plus(realisedValue(line));
    bucket.discounts = bucket.discounts.plus(dec(line.lineDiscount));
    map.set(key, bucket);
  }
  const rows = [...map.values()]
    .sort((a, b) => Number(b.net) - Number(a.net))
    .map((bucket) => ({
      product: bucket.label,
      sku: bucket.sku,
      variant: bucket.variantLabel,
      units: bucket.units,
      discounts: toStr(bucket.discounts),
      netSales: toStr(bucket.net),
    }));
  const net = [...map.values()].reduce((sum, bucket) => sum.plus(bucket.net), dec(0));
  const units = [...map.values()].reduce((sum, bucket) => sum + bucket.units, 0);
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
      rows,
      totals: { product: 'Total', sku: '', variant: null, units, discounts: toStr([...map.values()].reduce((sum, bucket) => sum.plus(bucket.discounts), dec(0))), netSales: toStr(net) },
    },
    headline: [
      { label: 'Net sales (realised)', value: net.toFixed(2) },
      { label: 'Units sold', value: String(units) },
      { label: 'Best seller', value: rows[0]?.product ?? '—', hint: rows[0] ? `${rows[0].units} units` : undefined },
    ],
    chart: { label: 'Net sales', points: rows.slice(0, 10).map((row) => ({ label: row.product, value: Number(row.netSales ?? 0) })) },
  };
}

async function discountsReport(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const orders = await prisma.order.findMany({
    where: orderScope(filters, range, { status: { not: 'CANCELLED' }, OR: [{ lineDiscountTotal: { gt: 0 } }, { orderDiscountAmount: { gt: 0 } }] }),
    select: {
      id: true,
      code: true,
      orderDate: true,
      customerName: true,
      lineDiscountTotal: true,
      orderDiscountAmount: true,
      customerCollectable: true,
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
    collectable: toStr(order.customerCollectable),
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
        collectable: toStr(orders.reduce((sum, order) => sum.plus(dec(order.customerCollectable)), dec(0))),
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

async function orderTotals(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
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
      customerCollectable: true,
      collectedAmount: true,
      refundedAmount: true,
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
    collectable: toStr(order.customerCollectable),
    collected: toStr(order.collectedAmount ?? dec(0)),
    refunded: toStr(order.refundedAmount),
    settlement: order.settlementStatus,
  }));
  const collectable = rows.reduce((sum, order) => sum.plus(dec(order.customerCollectable)), dec(0));
  const collected = rows.reduce((sum, order) => sum.plus(dec(order.collectedAmount)), dec(0));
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
      totals: { order: 'Total', date: null, status: null, channel: null, customer: null, collectable: toStr(collectable), collected: toStr(collected), refunded: toStr(rows.reduce((sum, o) => sum.plus(dec(o.refundedAmount)), dec(0))), settlement: null },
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

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

async function currentStock(filters: ReportFilters): Promise<ReportResult> {
  // Availability is per bucket per store now (policy §9). A report row sums each
  // bucket across the stores the filter allows, so it reads like one ledger.
  const balances = await prisma.inventoryBalance.findMany({
    where: {
      ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      ...(filters.categoryId ? { stockItem: { product: { categoryId: filters.categoryId } } } : {}),
      stockItem: { isActive: true },
      bucket: { in: ['IN_AIR', 'LOST_IN_AIR', 'AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST'] },
    },
    select: {
      bucket: true,
      quantity: true,
      stockItem: {
        select: {
          id: true,
          sku: true,
          title: true,
          variantLabel: true,
          imageUrl: true,
          lowStockThreshold: true,
          product: { select: { category: { select: { name: true } } } },
        },
      },
    },
  });
  const map = new Map<string, { sku: string; title: string; variantLabel: string | null; category: string; available: number; booked: number; inAir: number; lostInAir: number; incoming: number; outgoing: number; damaged: number; complete: number; lost: number; threshold: number | null }>();
  for (const balance of balances) {
    const item = balance.stockItem;
    const entry =
      map.get(item.id) ??
      {
        sku: item.sku,
        title: item.title,
        variantLabel: item.variantLabel,
        category: item.product.category.name,
        available: 0,
        booked: 0,
        inAir: 0,
        lostInAir: 0,
        incoming: 0,
        outgoing: 0,
        damaged: 0,
        complete: 0,
        lost: 0,
        threshold: item.lowStockThreshold,
      };
    if (balance.bucket === 'AVAILABLE') entry.available += balance.quantity;
    if (balance.bucket === 'BOOKED') entry.booked += balance.quantity;
    if (balance.bucket === 'IN_AIR') entry.inAir += balance.quantity;
    if (balance.bucket === 'LOST_IN_AIR') entry.lostInAir += balance.quantity;
    if (balance.bucket === 'INCOMING_TRANSIT') entry.incoming += balance.quantity;
    if (balance.bucket === 'OUTGOING_TRANSIT') entry.outgoing += balance.quantity;
    if (balance.bucket === 'DAMAGED') entry.damaged += balance.quantity;
    if (balance.bucket === 'COMPLETE') entry.complete += balance.quantity;
    if (balance.bucket === 'LOST') entry.lost += balance.quantity;
    map.set(item.id, entry);
  }
  const all = [...map.values()].map((entry) => ({
    ...entry,
    onHand: entry.available + entry.booked,
  }));
  const filtered =
    filters.stockStatus === 'LOW'
      ? all.filter((entry) => entry.threshold !== null && entry.available <= entry.threshold)
      : filters.stockStatus === 'OUT'
        ? all.filter((entry) => entry.available <= 0)
        : filters.stockStatus === 'BOOKED'
          ? all.filter((entry) => entry.booked > 0)
          : filters.stockStatus === 'IN_TRANSIT'
            ? all.filter((entry) => entry.incoming > 0 || entry.outgoing > 0)
            : filters.stockStatus === 'DAMAGED'
              ? all.filter((entry) => entry.damaged > 0)
              : all;
  const rows = filtered
    .sort((a, b) => a.available - b.available)
    .map((entry) => ({
      sku: entry.sku,
      product: entry.title,
      variant: entry.variantLabel,
      category: entry.category,
      onHand: entry.onHand,
      booked: entry.booked,
      available: entry.available,
      inAir: entry.inAir,
      lostInAir: entry.lostInAir,
      incoming: entry.incoming,
      outgoing: entry.outgoing,
      damaged: entry.damaged,
      complete: entry.complete,
      lost: entry.lost,
    }));
  const totals = rows.reduce(
    (acc, row) => ({
      onHand: acc.onHand + Number(row.onHand),
      booked: acc.booked + Number(row.booked),
      available: acc.available + Number(row.available),
      inAir: acc.inAir + Number(row.inAir),
      lostInAir: acc.lostInAir + Number(row.lostInAir),
      incoming: acc.incoming + Number(row.incoming),
      outgoing: acc.outgoing + Number(row.outgoing),
      damaged: acc.damaged + Number(row.damaged),
      complete: acc.complete + Number(row.complete),
      lost: acc.lost + Number(row.lost),
    }),
    { onHand: 0, booked: 0, available: 0, inAir: 0, lostInAir: 0, incoming: 0, outgoing: 0, damaged: 0, complete: 0, lost: 0 },
  );
  return {
    definition: reportBySlug('current-stock')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'category', label: 'Category' },
        { key: 'onHand', label: 'On hand', numeric: true },
        { key: 'booked', label: 'Booked', numeric: true },
        { key: 'available', label: 'Available', numeric: true },
        { key: 'inAir', label: 'In air', numeric: true },
        { key: 'lostInAir', label: 'Lost in air', numeric: true },
        { key: 'incoming', label: 'Incoming transit', numeric: true },
        { key: 'outgoing', label: 'Outgoing transit', numeric: true },
        { key: 'damaged', label: 'Damaged', numeric: true },
        { key: 'complete', label: 'Complete', numeric: true },
        { key: 'lost', label: 'Lost', numeric: true },
      ],
      rows,
      totals: { sku: 'Total', product: null, variant: null, category: null, ...totals },
      note: 'Available is the stored sellable balance. On hand is derived as Available + Booked; booked units are promised to an order, while damaged and lost units are not sellable.',
    },
    headline: [
      { label: 'Variants', value: String(rows.length) },
      { label: 'On-hand units', value: String(totals.onHand) },
      { label: 'Available units', value: String(totals.available) },
      { label: 'Booked', value: String(totals.booked) },
      { label: 'Damaged', value: String(totals.damaged) },
    ],
    drilldown: '/inventory',
  };
}

async function stockByStore(filters: ReportFilters): Promise<ReportResult> {
  const stores = await prisma.store.findMany({
    where: { ...(filters.storeIds ? { id: { in: filters.storeIds } } : {}), isActive: true },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  const balances = await prisma.inventoryBalance.findMany({
    where: { storeId: { in: stores.map((store) => store.id) }, bucket: { in: ['AVAILABLE', 'BOOKED'] }, stockItem: { isActive: true } },
    select: {
      storeId: true,
      quantity: true,
      stockItem: { select: { id: true, sku: true, title: true, variantLabel: true } },
    },
  });
  const map = new Map<string, { sku: string; product: string; variant: string | null; byStore: Record<string, number> }>();
  for (const balance of balances) {
    const key = balance.stockItem.id;
    const entry = map.get(key) ?? { sku: balance.stockItem.sku, product: balance.stockItem.title, variant: balance.stockItem.variantLabel, byStore: {} };
    if (balance.storeId) entry.byStore[balance.storeId] = (entry.byStore[balance.storeId] ?? 0) + balance.quantity;
    map.set(key, entry);
  }
  const rows = [...map.values()]
    .map((entry) => {
      const row: Record<string, string | number | null> = { sku: entry.sku, product: entry.product, variant: entry.variant };
      for (const store of stores) row[`store_${store.id}`] = entry.byStore[store.id] ?? 0;
      row.total = stores.reduce((sum, store) => sum + (entry.byStore[store.id] ?? 0), 0);
      return row;
    })
    .sort((a, b) => Number(b.total) - Number(a.total));
  return {
    definition: reportBySlug('stock-by-store')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        ...stores.map((store) => ({ key: `store_${store.id}`, label: store.name, numeric: true })),
        { key: 'total', label: 'Total on hand', numeric: true },
      ],
      rows,
      totals: {
        sku: 'Total',
        product: null,
        variant: null,
        ...Object.fromEntries(stores.map((store) => [`store_${store.id}`, rows.reduce((sum, row) => sum + Number(row[`store_${store.id}`] ?? 0), 0)])),
        total: rows.reduce((sum, row) => sum + Number(row.total), 0),
      },
    },
    headline: [
      { label: 'Stores', value: String(stores.length) },
      { label: 'Variants', value: String(rows.length) },
      { label: 'Units on hand', value: String(rows.reduce((sum, row) => sum + Number(row.total), 0)) },
    ],
    chart: {
      label: 'On hand',
      points: stores.map((store) => ({
        label: store.name,
        value: rows.reduce((sum, row) => sum + Number(row[`store_${store.id}`] ?? 0), 0),
      })),
    },
  };
}

async function stockMovement(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const { start, end } = businessDayRange(range.from, range.to);
  const storeFilter = filters.storeIds
    ? { OR: [{ sourceStoreId: { in: filters.storeIds } }, { destinationStoreId: { in: filters.storeIds } }] }
    : {};
  const [inRows, outRows, openingIn, openingOut] = await Promise.all([
    prisma.inventoryMovement.groupBy({
      by: ['stockItemId'],
      where: { createdAt: { gte: start, lte: end }, destinationBucket: 'AVAILABLE', ...storeFilter, ...(filters.movementType ? { movementType: filters.movementType as never } : {}) },
      _sum: { quantity: true },
    }),
    prisma.inventoryMovement.groupBy({
      by: ['stockItemId'],
      where: { createdAt: { gte: start, lte: end }, sourceBucket: 'AVAILABLE', ...storeFilter, ...(filters.movementType ? { movementType: filters.movementType as never } : {}) },
      _sum: { quantity: true },
    }),
    prisma.inventoryMovement.groupBy({ by: ['stockItemId'], where: { createdAt: { lt: start }, destinationBucket: 'AVAILABLE', ...storeFilter }, _sum: { quantity: true } }),
    prisma.inventoryMovement.groupBy({ by: ['stockItemId'], where: { createdAt: { lt: start }, sourceBucket: 'AVAILABLE', ...storeFilter }, _sum: { quantity: true } }),
  ]);
  const openingMap = new Map<string, number>();
  for (const row of openingIn) openingMap.set(row.stockItemId, row._sum.quantity ?? 0);
  for (const row of openingOut) openingMap.set(row.stockItemId, (openingMap.get(row.stockItemId) ?? 0) - (row._sum.quantity ?? 0));
  const inMap = new Map(inRows.map((row) => [row.stockItemId, row._sum.quantity ?? 0]));
  const outMap = new Map(outRows.map((row) => [row.stockItemId, row._sum.quantity ?? 0]));
  const ids = new Set<string>([...inMap.keys(), ...outMap.keys()]);
  const items = await prisma.stockItem.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, sku: true, title: true, variantLabel: true },
  });
  const itemMap = new Map(items.map((item) => [item.id, item]));
  const rows = [...ids]
    .map((id) => {
      const item = itemMap.get(id);
      const opening = openingMap.get(id) ?? 0;
      const unitsIn = inMap.get(id) ?? 0;
      const unitsOut = outMap.get(id) ?? 0;
      return {
        sku: item?.sku ?? id,
        product: item?.title ?? '',
        variant: item?.variantLabel ?? null,
        opening,
        in: unitsIn,
        out: unitsOut,
        closing: opening + unitsIn - unitsOut,
      };
    })
    .sort((a, b) => Math.abs(b.in - b.out) - Math.abs(a.in - a.out));
  return {
    definition: reportBySlug('stock-movement')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'opening', label: 'Opening', numeric: true },
        { key: 'in', label: 'In', numeric: true },
        { key: 'out', label: 'Out', numeric: true },
        { key: 'closing', label: 'Closing', numeric: true },
      ],
      rows,
      totals: {
        sku: 'Total',
        product: null,
        variant: null,
        opening: rows.reduce((sum, row) => sum + row.opening, 0),
        in: rows.reduce((sum, row) => sum + row.in, 0),
        out: rows.reduce((sum, row) => sum + row.out, 0),
        closing: rows.reduce((sum, row) => sum + row.closing, 0),
      },
      note: 'Available bucket only: In is every movement landing in Available, Out is every movement leaving it. Booked, transit and damaged quantities live in their own buckets; physical on-hand is Available + Booked.',
    },
    headline: [
      { label: 'Units in', value: String(rows.reduce((sum, row) => sum + row.in, 0)) },
      { label: 'Units out', value: String(rows.reduce((sum, row) => sum + row.out, 0)) },
      { label: 'Closing units', value: String(rows.reduce((sum, row) => sum + row.closing, 0)) },
    ],
  };
}

async function lowStock(filters: ReportFilters): Promise<ReportResult> {
  const balances = await prisma.inventoryBalance.findMany({
    where: {
      ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      bucket: 'AVAILABLE',
      stockItem: { isActive: true, lowStockThreshold: { not: null } },
    },
    select: {
      bucket: true,
      quantity: true,
      stockItem: { select: { id: true, sku: true, title: true, variantLabel: true, lowStockThreshold: true, imageUrl: true } },
    },
  });
  const map = new Map<string, { sku: string; product: string; variant: string | null; available: number; threshold: number }>();
  for (const balance of balances) {
    if (balance.stockItem.lowStockThreshold === null) continue;
    const entry =
      map.get(balance.stockItem.id) ??
      { sku: balance.stockItem.sku, product: balance.stockItem.title, variant: balance.stockItem.variantLabel, available: 0, threshold: balance.stockItem.lowStockThreshold };
    entry.available += balance.quantity;
    map.set(balance.stockItem.id, entry);
  }
  const rows = [...map.values()]
    .map((entry) => ({
      sku: entry.sku,
      product: entry.product,
      variant: entry.variant,
      available: entry.available,
      threshold: entry.threshold,
      shortfall: Math.max(0, entry.threshold - entry.available),
    }))
    .filter((row) => row.available <= row.threshold)
    .sort((a, b) => b.shortfall - a.shortfall);
  return {
    definition: reportBySlug('low-stock')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'available', label: 'Available', numeric: true },
        { key: 'threshold', label: 'Threshold', numeric: true },
        { key: 'shortfall', label: 'Shortfall', numeric: true },
      ],
      rows,
      totals: { sku: 'Total', product: null, variant: null, available: rows.reduce((sum, row) => sum + row.available, 0), threshold: null, shortfall: rows.reduce((sum, row) => sum + row.shortfall, 0) },
      note: 'Only variants with a low-stock threshold set appear here. Available is the stored sellable balance; Booked is excluded.'
    },
    headline: [
      { label: 'Variants low', value: String(rows.length) },
      { label: 'Units needed', value: String(rows.reduce((sum, row) => sum + row.shortfall, 0)) },
    ],
    drilldown: '/inventory?stock=LOW',
  };
}

async function inventoryValuation(filters: ReportFilters, showCosts: boolean): Promise<ReportResult> {
  const balances = await prisma.inventoryBalance.findMany({
    where: {
      ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      ...(filters.categoryId ? { stockItem: { product: { categoryId: filters.categoryId } } } : {}),
      bucket: { in: ['AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT'] },
    },
    select: {
      bucket: true,
      quantity: true,
      stockItem: {
        select: {
          id: true,
          sku: true,
          title: true,
          variantLabel: true,
          sellingPrice: true,
          variant: { select: { cost: true } },
        },
      },
    },
  });
  const map = new Map<string, { sku: string; product: string; variant: string | null; units: number; cost: Prisma.Decimal; retail: Prisma.Decimal }>();
  for (const balance of balances) {
    // Cost lives on the variant (§6); receipts keep their own historical cost and
    // there is no weighted-average column any more.
    const costPerUnit = dec(balance.stockItem.variant?.cost ?? 0);
    const key = balance.stockItem.sku;
    const entry = map.get(key) ?? { sku: key, product: balance.stockItem.title, variant: balance.stockItem.variantLabel, units: 0, cost: dec(0), retail: dec(0) };
    // Available + Booked make up on hand; in-transit units are stock the business owns.
    const units = balance.quantity;
    entry.units += units;
    entry.cost = entry.cost.plus(costPerUnit.times(units));
    entry.retail = entry.retail.plus(dec(balance.stockItem.sellingPrice).times(units));
    map.set(key, entry);
  }
  const rows = [...map.values()]
    .sort((a, b) =>
      showCosts
        ? Number(b.cost) - Number(a.cost)
        : Number(b.retail) - Number(a.retail),
    )
    .map((entry) => ({
      sku: entry.sku,
      product: entry.product,
      variant: entry.variant,
      units: entry.units,
      unitCost: showCosts ? toStr(entry.units === 0 ? dec(0) : entry.cost.div(entry.units)) : null,
      value: showCosts ? toStr(entry.cost) : null,
      retail: toStr(entry.retail),
    }));
  const cost = [...map.values()].reduce((sum, entry) => sum.plus(entry.cost), dec(0));
  const retail = [...map.values()].reduce((sum, entry) => sum.plus(entry.retail), dec(0));
  return {
    definition: reportBySlug('inventory-valuation')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'units', label: 'Units', numeric: true },
        { key: 'unitCost', label: 'Unit cost', numeric: true, money: true },
        { key: 'value', label: 'Value', numeric: true, money: true },
        { key: 'retail', label: 'Retail value', numeric: true, money: true },
      ],
      rows,
      totals: {
        sku: 'Total',
        product: null,
        variant: null,
        units: rows.reduce((sum, row) => sum + Number(row.units), 0),
        unitCost: null,
        value: showCosts ? toStr(cost) : null,
        retail: toStr(retail),
      },
      note: 'Valued at each variant\'s current unit cost × units held (on hand and incoming transit). Damaged and lost units are excluded — they have no saleable value.',
    },
    headline: [
      { label: 'Retail value', value: retail.toFixed(2) },
      ...(showCosts ? [{ label: 'Cost value', value: cost.toFixed(2) }, { label: 'Potential margin', value: `${pct(retail.minus(cost), retail)}%` }] : []),
    ],
  };
}

// ---------------------------------------------------------------------------
// Purchases
// ---------------------------------------------------------------------------

async function purchasesBySupplier(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const { start, end } = businessDayRange(range.from, range.to);
  const purchases = await prisma.purchase.findMany({
    where: {
      purchaseDate: { gte: start, lte: end },
      ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      ...(filters.supplierId ? { vendorId: filters.supplierId } : {}),
    },
    select: {
      id: true,
      code: true,
      vendorName: true,
      vendor: { select: { name: true } },
      purchaseDate: true,
      status: true,
      lines: { select: { orderedQuantity: true, receivedQuantity: true, lostQuantity: true, unitCost: true } },
      receipts: {
        where: { deletedAt: null },
        select: { lines: { where: { deletedAt: null }, select: { quantity: true, isExtraReceived: true, lineTotal: true } } },
      },
    },
    orderBy: { purchaseDate: 'desc' },
  });
  const map = new Map<string, { supplier: string; purchases: Set<string>; ordered: number; received: number; lost: number; value: Prisma.Decimal }>();
  for (const purchase of purchases) {
    // Purchases have no cancelled state (policy §10): a cancelled order must be
    // deleted before it is received; once received it can only be completed.
    const key = purchase.vendorName ?? purchase.vendor?.name ?? 'No vendor';
    const entry = map.get(key) ?? { supplier: key, purchases: new Set<string>(), ordered: 0, received: 0, lost: 0, value: dec(0) };
    entry.purchases.add(purchase.id);
    entry.ordered += purchase.lines.reduce((sum, line) => sum + line.orderedQuantity, 0);
    entry.received += purchase.receipts.reduce(
      (sum, receipt) => sum + receipt.lines
        .filter((line) => !line.isExtraReceived)
        .reduce((inner, line) => inner + line.quantity, 0),
      0,
    );
    entry.lost += purchase.lines.reduce((sum, line) => sum + line.lostQuantity, 0);
    entry.value = entry.value.plus(purchase.receipts.reduce((sum, receipt) => sum + receipt.lines.reduce((inner, line) => inner + dec(line.lineTotal).toNumber(), 0), 0));
    map.set(key, entry);
  }
  const rows = [...map.values()]
    .sort((a, b) => Number(b.value) - Number(a.value))
    .map((entry) => ({ supplier: entry.supplier, purchases: entry.purchases.size, ordered: entry.ordered, received: entry.received, lost: entry.lost, value: toStr(entry.value) }));
  const value = [...map.values()].reduce((sum, entry) => sum.plus(entry.value), dec(0));
  return {
    definition: reportBySlug('purchases-by-supplier')!,
    table: {
      columns: [
        { key: 'supplier', label: 'Vendor' },
        { key: 'purchases', label: 'Purchases', numeric: true },
        { key: 'ordered', label: 'Ordered', numeric: true },
        { key: 'received', label: 'Received', numeric: true },
        { key: 'lost', label: 'Lost', numeric: true },
        { key: 'value', label: 'Received value', numeric: true, money: true },
      ],
      rows,
      totals: {
        supplier: 'Total',
        purchases: rows.reduce((sum, row) => sum + Number(row.purchases), 0),
        ordered: rows.reduce((sum, row) => sum + Number(row.ordered), 0),
        received: rows.reduce((sum, row) => sum + Number(row.received), 0),
        lost: rows.reduce((sum, row) => sum + Number(row.lost), 0),
        value: toStr(value),
      },
      note: 'Received value is what the receipts actually cost. Lost units were written off when the purchase was completed.',
    },
    headline: [
      { label: 'Vendors', value: String(rows.length) },
      { label: 'Received value', value: value.toFixed(2) },
      { label: 'Units received', value: String(rows.reduce((sum, row) => sum + Number(row.received), 0)) },
    ],
    drilldown: '/purchases',
  };
}

async function purchaseQuantities(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const { start, end } = businessDayRange(range.from, range.to);
  const purchases = await prisma.purchase.findMany({
    where: {
      purchaseDate: { gte: start, lte: end },
      ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      ...(filters.status ? { status: filters.status as never } : {}),
    },
    select: {
      code: true,
      purchaseDate: true,
      status: true,
      vendorName: true,
      vendor: { select: { name: true } },
      lines: { select: { orderedQuantity: true, receivedQuantity: true, lostQuantity: true } },
    },
    orderBy: { purchaseDate: 'desc' },
  });
  const rows = purchases.map((purchase) => {
    const ordered = purchase.lines.reduce((sum, line) => sum + line.orderedQuantity, 0);
    const received = purchase.lines.reduce((sum, line) => sum + line.receivedQuantity, 0);
    const lost = purchase.lines.reduce((sum, line) => sum + line.lostQuantity, 0);
    return {
      purchase: purchase.code,
      date: businessDateKey(purchase.purchaseDate),
      vendor: purchase.vendorName ?? purchase.vendor?.name ?? '—',
      status: purchase.status,
      ordered,
      received,
      lost,
      remaining: Math.max(0, ordered - received - lost),
    };
  });
  return {
    definition: reportBySlug('purchase-quantities')!,
    table: {
      columns: [
        { key: 'purchase', label: 'Purchase' },
        { key: 'date', label: 'Date' },
        { key: 'vendor', label: 'Vendor' },
        { key: 'status', label: 'Status' },
        { key: 'ordered', label: 'Ordered', numeric: true },
        { key: 'received', label: 'Received', numeric: true },
        { key: 'lost', label: 'Lost', numeric: true },
        { key: 'remaining', label: 'Remaining', numeric: true },
      ],
      rows,
      totals: {
        purchase: 'Total',
        date: null,
        vendor: null,
        status: null,
        ordered: rows.reduce((sum, row) => sum + row.ordered, 0),
        received: rows.reduce((sum, row) => sum + row.received, 0),
        lost: rows.reduce((sum, row) => sum + row.lost, 0),
        remaining: rows.reduce((sum, row) => sum + row.remaining, 0),
      },
      note: 'Remaining = ordered − received − lost. Completing a purchase writes the unreceived quantity off as lost.',
    },
    headline: [
      { label: 'Purchases', value: String(rows.length) },
      { label: 'Units ordered', value: String(rows.reduce((sum, row) => sum + row.ordered, 0)) },
      { label: 'Still to arrive', value: String(rows.reduce((sum, row) => sum + row.remaining, 0)) },
    ],
    drilldown: '/purchases',
  };
}

async function purchaseCosts(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const { start, end } = businessDayRange(range.from, range.to);
  const receipts = await prisma.purchaseReceipt.findMany({
    where: {
      receivedAt: { gte: start, lte: end },
      deletedAt: null,
      ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      ...(filters.supplierId ? { purchase: { vendorId: filters.supplierId } } : {}),
    },
    select: {
      code: true,
      receivedAt: true,
      purchase: { select: { code: true, vendorName: true, vendor: { select: { name: true } } } },
      lines: {
        where: { deletedAt: null },
        select: { snapshotSku: true, snapshotTitle: true, quantity: true, unitCost: true, lineTotal: true },
      },
    },
    orderBy: { receivedAt: 'desc' },
  });
  const rows = receipts.flatMap((receipt) =>
    receipt.lines.map((line) => ({
      receipt: receipt.code,
      date: businessDateKey(receipt.receivedAt),
      purchase: receipt.purchase.code,
      supplier: receipt.purchase.vendorName ?? receipt.purchase.vendor?.name ?? '—',
      sku: line.snapshotSku,
      product: line.snapshotTitle,
      quantity: line.quantity,
      unitCost: toStr(line.unitCost),
      value: toStr(line.lineTotal),
    })),
  );
  const value = receipts.reduce((sum, receipt) => sum.plus(receipt.lines.reduce((inner, line) => inner.plus(dec(line.lineTotal)), dec(0))), dec(0));
  return {
    definition: reportBySlug('purchase-costs')!,
    table: {
      columns: [
        { key: 'receipt', label: 'Receipt' },
        { key: 'date', label: 'Date' },
        { key: 'supplier', label: 'Vendor' },
        { key: 'sku', label: 'SKU' },
        { key: 'quantity', label: 'Quantity', numeric: true },
        { key: 'unitCost', label: 'Receipt unit cost', numeric: true, money: true },
        { key: 'value', label: 'Value', numeric: true, money: true },
      ],
      rows,
      totals: { receipt: 'Total', date: null, supplier: null, sku: null, quantity: rows.reduce((sum, row) => sum + Number(row.quantity), 0), unitCost: null, value: toStr(value) },
      note: 'Each row is the batch actually received at the cost recorded on its receipt. That cost is historical: it never rewrites the variant\'s current unit cost.',
    },
    headline: [
      { label: 'Receipts', value: String(receipts.length) },
      { label: 'Units received', value: String(rows.reduce((sum, row) => sum + Number(row.quantity), 0)) },
      { label: 'Purchase value', value: value.toFixed(2) },
    ],
    drilldown: '/purchases',
  };
}

// ---------------------------------------------------------------------------
// Courier
// ---------------------------------------------------------------------------

async function ordersByCourier(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const orders = await prisma.order.findMany({
    where: orderScope(filters, range, { ...(filters.courier ? { consignment: { provider: filters.courier } } : {}) }),
    select: { courierStatus: true, consignment: { select: { provider: true } } },
  });
  const providers = new Map<string, Record<string, number>>();
  for (const order of orders) {
    const provider = order.consignment?.provider ?? 'Not booked';
    const bucket = providers.get(provider) ?? {};
    bucket[order.courierStatus] = (bucket[order.courierStatus] ?? 0) + 1;
    providers.set(provider, bucket);
  }
  const statuses = ['BOOKED', 'IN_TRANSIT', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED', 'NOT_BOOKED', 'UNKNOWN'];
  const rows = [...providers.entries()]
    .map(([provider, bucket]) => {
      const row: Record<string, string | number | null> = { courier: provider };
      let total = 0;
      for (const status of statuses) {
        row[status] = bucket[status] ?? 0;
        total += bucket[status] ?? 0;
      }
      row.total = total;
      return row;
    })
    .sort((a, b) => Number(b.total) - Number(a.total));
  return {
    definition: reportBySlug('orders-by-courier')!,
    table: {
      columns: [
        { key: 'courier', label: 'Courier' },
        ...statuses.map((status) => ({ key: status, label: status.replaceAll('_', ' ').toLowerCase(), numeric: true })),
        { key: 'total', label: 'Orders', numeric: true },
      ],
      rows,
      totals: {
        courier: 'Total',
        ...Object.fromEntries(statuses.map((status) => [status, rows.reduce((sum, row) => sum + Number(row[status] ?? 0), 0)])),
        total: rows.reduce((sum, row) => sum + Number(row.total), 0),
      },
      note: 'Courier status is its own dimension: it never rewrites the internal workflow status.',
    },
    headline: [{ label: 'Orders', value: String(rows.reduce((sum, row) => sum + Number(row.total), 0)) }],
  };
}

async function deliveryPerformance(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const orders = await prisma.order.findMany({
    where: orderScope(filters, range, { consignment: { isNot: null } }),
    select: { courierStatus: true, dispatchedAt: true, deliveredAt: true, consignment: { select: { provider: true } } },
  });
  const map = new Map<string, { delivered: number; partial: number; returned: number; total: number; days: number[] }>();
  for (const order of orders) {
    const provider = order.consignment?.provider ?? 'Unknown';
    const entry = map.get(provider) ?? { delivered: 0, partial: 0, returned: 0, total: 0, days: [] };
    entry.total += 1;
    if (order.courierStatus === 'DELIVERED') entry.delivered += 1;
    if (order.courierStatus === 'PARTIAL_DELIVERED') entry.partial += 1;
    if (order.courierStatus === 'RETURNED') entry.returned += 1;
    if (order.dispatchedAt && order.deliveredAt) entry.days.push((order.deliveredAt.getTime() - order.dispatchedAt.getTime()) / 86_400_000);
    map.set(provider, entry);
  }
  const rows = [...map.entries()].map(([provider, entry]) => ({
    courier: provider,
    orders: entry.total,
    delivered: entry.delivered,
    partial: entry.partial,
    returned: entry.returned,
    deliveredRate: pct(entry.delivered, entry.total),
    returnedRate: pct(entry.returned, entry.total),
    averageDays: entry.days.length === 0 ? null : Math.round((entry.days.reduce((sum, day) => sum + day, 0) / entry.days.length) * 10) / 10,
  }));
  return {
    definition: reportBySlug('delivery-performance')!,
    table: {
      columns: [
        { key: 'courier', label: 'Courier' },
        { key: 'orders', label: 'Orders', numeric: true },
        { key: 'delivered', label: 'Delivered', numeric: true },
        { key: 'partial', label: 'Partially delivered', numeric: true },
        { key: 'returned', label: 'Returned', numeric: true },
        { key: 'deliveredRate', label: 'Delivered %', numeric: true, percent: true },
        { key: 'returnedRate', label: 'Returned %', numeric: true, percent: true },
        { key: 'averageDays', label: 'Avg days to deliver', numeric: true },
      ],
      rows,
      totals: {
        courier: 'All couriers',
        orders: rows.reduce((sum, row) => sum + row.orders, 0),
        delivered: rows.reduce((sum, row) => sum + row.delivered, 0),
        partial: rows.reduce((sum, row) => sum + row.partial, 0),
        returned: rows.reduce((sum, row) => sum + row.returned, 0),
        deliveredRate: pct(rows.reduce((sum, row) => sum + row.delivered, 0), rows.reduce((sum, row) => sum + row.orders, 0)),
        returnedRate: pct(rows.reduce((sum, row) => sum + row.returned, 0), rows.reduce((sum, row) => sum + row.orders, 0)),
        averageDays: null,
      },
      note: 'Average days counts dispatch to delivery only for orders that carry both timestamps.',
    },
    headline: [
      { label: 'Delivered', value: String(rows.reduce((sum, row) => sum + row.delivered, 0)) },
      { label: 'Returned', value: String(rows.reduce((sum, row) => sum + row.returned, 0)) },
      { label: 'Delivered rate', value: `${pct(rows.reduce((sum, row) => sum + row.delivered, 0), rows.reduce((sum, row) => sum + row.orders, 0))}%` },
    ],
  };
}

async function courierCharges(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const orders = await prisma.order.findMany({
    where: orderScope(filters, range, {
      ...(filters.courier ? { consignment: { provider: filters.courier } } : {}),
      OR: [{ courierDeductionDelivery: { not: null } }, { courierDeductionCod: { not: null } }, { courierDeductionOther: { not: null } }, { courierDeductionReturn: { not: null } }],
    }),
    select: { courierDeductionDelivery: true, courierDeductionCod: true, courierDeductionOther: true, courierDeductionReturn: true, consignment: { select: { provider: true } } },
  });
  const map = new Map<string, { delivery: Prisma.Decimal; cod: Prisma.Decimal; other: Prisma.Decimal; returns: Prisma.Decimal; orders: number }>();
  for (const order of orders) {
    const provider = order.consignment?.provider ?? 'Unknown';
    const entry = map.get(provider) ?? { delivery: dec(0), cod: dec(0), other: dec(0), returns: dec(0), orders: 0 };
    entry.delivery = entry.delivery.plus(dec(order.courierDeductionDelivery));
    entry.cod = entry.cod.plus(dec(order.courierDeductionCod));
    entry.other = entry.other.plus(dec(order.courierDeductionOther));
    entry.returns = entry.returns.plus(dec(order.courierDeductionReturn));
    entry.orders += 1;
    map.set(provider, entry);
  }
  const rows = [...map.entries()].map(([provider, entry]) => ({
    courier: provider,
    orders: entry.orders,
    delivery: toStr(entry.delivery),
    cod: toStr(entry.cod),
    other: toStr(entry.other),
    returns: toStr(entry.returns),
    total: toStr(entry.delivery.plus(entry.cod).plus(entry.other).plus(entry.returns)),
  }));
  const total = [...map.values()].reduce((sum, entry) => sum.plus(entry.delivery).plus(entry.cod).plus(entry.other).plus(entry.returns), dec(0));
  return {
    definition: reportBySlug('courier-charges')!,
    table: {
      columns: [
        { key: 'courier', label: 'Courier' },
        { key: 'orders', label: 'Orders', numeric: true },
        { key: 'delivery', label: 'Courier delivery charge', numeric: true, money: true },
        { key: 'cod', label: 'COD', numeric: true, money: true },
        { key: 'other', label: 'Other deductions', numeric: true, money: true },
        { key: 'returns', label: 'Return charges', numeric: true, money: true },
        { key: 'total', label: 'Total', numeric: true, money: true },
      ],
      rows,
      totals: {
        courier: 'Total',
        orders: rows.reduce((sum, row) => sum + row.orders, 0),
        delivery: toStr([...map.values()].reduce((sum, entry) => sum.plus(entry.delivery), dec(0))),
        cod: toStr([...map.values()].reduce((sum, entry) => sum.plus(entry.cod), dec(0))),
        other: toStr([...map.values()].reduce((sum, entry) => sum.plus(entry.other), dec(0))),
        returns: toStr([...map.values()].reduce((sum, entry) => sum.plus(entry.returns), dec(0))),
        total: toStr(total),
      },
      note: 'Deductions are filled in when a courier payment is matched to the order (spec 12). Orders without a matched payment show nothing here.',
    },
    headline: [{ label: 'Courier charges', value: total.toFixed(2) }, { label: 'Orders charged', value: String(rows.reduce((sum, row) => sum + row.orders, 0)) }],
  };
}

async function paymentReconciliation(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const { start, end } = businessDayRange(range.from, range.to);
  const associations = await prisma.orderPaymentAssociation.findMany({
    where: {
      isActive: true,
      createdAt: { gte: start, lte: end },
      ...(filters.storeIds ? { order: { storeId: { in: filters.storeIds } } } : {}),
      ...(filters.paymentStatus === 'DIFFERENT' ? { order: { settlementStatus: { not: 'SETTLED' } } } : {}),
    },
    select: {
      amount: true,
      allocatedDeduction: true,
      matchedBy: true,
      createdAt: true,
      order: { select: { code: true, customerCollectable: true, settlementStatus: true } },
      courierPayment: { select: { provider: true, paymentId: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 2000,
  });
  const unmatchedPayments = await prisma.courierPayment.findMany({
    where: { unmatchedOrderCount: { gt: 0 }, createdAt: { gte: start, lte: end } },
    select: { provider: true, paymentId: true, unmatchedOrderCount: true },
  });
  const unmatchedCount = unmatchedPayments.reduce((count, payment) => count + (payment.unmatchedOrderCount ?? 0), 0);
  const unmatchedReferences = unmatchedPayments.slice(0, 5).map((payment) => `${payment.provider}/${payment.paymentId} (${payment.unmatchedOrderCount ?? 0})`);
  const rows = associations.map((entry) => {
    const difference = dec(entry.order.customerCollectable).minus(dec(entry.amount));
    return {
      payment: `${entry.courierPayment.provider}/${entry.courierPayment.paymentId}`,
      order: entry.order.code,
      expected: toStr(entry.order.customerCollectable),
      collected: toStr(entry.amount),
      deduction: toStr(entry.allocatedDeduction),
      difference: toStr(difference),
      matchedBy: entry.matchedBy.toLowerCase(),
      settlement: entry.order.settlementStatus,
    };
  });
  const totalCollected = associations.reduce((sum, entry) => sum.plus(dec(entry.amount)), dec(0));
  const totalExpected = associations.reduce((sum, entry) => sum.plus(dec(entry.order.customerCollectable)), dec(0));
  return {
    definition: reportBySlug('payment-reconciliation')!,
    table: {
      columns: [
        { key: 'payment', label: 'Payment' },
        { key: 'order', label: 'Order' },
        { key: 'expected', label: 'Expected', numeric: true, money: true },
        { key: 'collected', label: 'Collected', numeric: true, money: true },
        { key: 'deduction', label: 'Deduction', numeric: true, money: true },
        { key: 'difference', label: 'Difference', numeric: true, money: true },
        { key: 'matchedBy', label: 'Matched by' },
        { key: 'settlement', label: 'Settlement' },
      ],
      rows,
      totals: {
        payment: 'Total',
        order: null,
        expected: toStr(totalExpected),
        collected: toStr(totalCollected),
        deduction: toStr(associations.reduce((sum, entry) => sum.plus(dec(entry.allocatedDeduction)), dec(0))),
        difference: toStr(totalExpected.minus(totalCollected)),
        matchedBy: null,
        settlement: null,
      },
      note: unmatchedCount > 0 ? `${unmatchedCount} unmatched courier order(s) across ${unmatchedPayments.length} payment(s) in this window: ${unmatchedReferences.join(', ')}${unmatchedPayments.length > 5 ? '…' : ''}` : null,
    },
    headline: [
      { label: 'Matched', value: totalCollected.toFixed(2) },
      { label: 'Expected', value: totalExpected.toFixed(2) },
      { label: 'Differences', value: money(totalExpected.minus(totalCollected)).toFixed(2), tone: totalExpected.minus(totalCollected).greaterThan(0) ? 'warning' : 'default' },
      { label: 'Unmatched orders', value: String(unmatchedCount), tone: unmatchedCount > 0 ? 'destructive' : 'default' },
    ],
  };
}

// ---------------------------------------------------------------------------
// Returns and exchanges
// ---------------------------------------------------------------------------

async function returnedQuantities(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const { start, end } = businessDayRange(range.from, range.to);
  const entries = await prisma.returnEntry.findMany({
    where: {
      createdAt: { gte: start, lte: end },
      ...(filters.storeIds ? { order: { storeId: { in: filters.storeIds } } } : {}),
      ...(filters.reason ? { reasonKind: filters.reason as never } : {}),
    },
    select: {
      quantity: true,
      reasonKind: true,
      status: true,
      createdAt: true,
      orderLine: { select: { productTitle: true, sku: true, variantLabel: true } },
    },
  });
  /* A return is a line-status quantity (§8–§12): the returned quantity either
   * sits in transit (RETURN_PROCESSING) or has landed. There is no disposition
   * counter on the entry — the line status it mirrors is the truth. */
  const map = new Map<string, { product: string; sku: string; variant: string | null; returned: number; restocked: number; damaged: number; lost: number; pending: number; reasons: Set<string> }>();
  for (const entry of entries) {
    const key = entry.orderLine.sku;
    const bucket =
      map.get(key) ??
      { product: entry.orderLine.productTitle, sku: key, variant: entry.orderLine.variantLabel, returned: 0, restocked: 0, damaged: 0, lost: 0, pending: 0, reasons: new Set<string>() };
    bucket.returned += entry.quantity;
    if (entry.status === 'RETURNED') bucket.restocked += entry.quantity;
    else if (entry.status === 'DAMAGED') bucket.damaged += entry.quantity;
    else if (entry.status === 'LOST') bucket.lost += entry.quantity;
    else if (entry.status === 'RETURN_PROCESSING') bucket.pending += entry.quantity;
    bucket.reasons.add(entry.reasonKind.replaceAll('_', ' ').toLowerCase());
    map.set(key, bucket);
  }
  const rows = [...map.values()]
    .sort((a, b) => b.returned - a.returned)
    .map((bucket) => ({
      product: bucket.product,
      sku: bucket.sku,
      variant: bucket.variant,
      returned: bucket.returned,
      restocked: bucket.restocked,
      damaged: bucket.damaged,
      lost: bucket.lost,
      pending: bucket.pending,
      reason: [...bucket.reasons].join(', '),
    }));
  const total = (key: 'returned' | 'restocked' | 'damaged' | 'lost' | 'pending') => rows.reduce((sum, row) => sum + Number(row[key]), 0);
  return {
    definition: reportBySlug('returned-quantities')!,
    table: {
      columns: [
        { key: 'product', label: 'Product' },
        { key: 'sku', label: 'SKU' },
        { key: 'variant', label: 'Variant' },
        { key: 'returned', label: 'Returned', numeric: true },
        { key: 'restocked', label: 'Restocked', numeric: true },
        { key: 'damaged', label: 'Damaged', numeric: true },
        { key: 'lost', label: 'Lost', numeric: true },
        { key: 'pending', label: 'In transit', numeric: true },
        { key: 'reason', label: 'Reason' },
      ],
      rows,
      totals: { product: 'Total', sku: null, variant: null, returned: total('returned'), restocked: total('restocked'), damaged: total('damaged'), lost: total('lost'), pending: total('pending'), reason: null },
      note: 'Restocked units recovered their cost; damaged and lost units keep theirs as a loss (Appendix C).',
    },
    headline: [
      { label: 'Units returned', value: String(total('returned')) },
      { label: 'Restocked', value: String(total('restocked')) },
      { label: 'Written off', value: String(total('damaged') + total('lost')), tone: total('damaged') + total('lost') > 0 ? 'warning' : 'default' },
      { label: 'In transit', value: String(total('pending')) },
    ],
  };
}

async function exchanges(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const { start, end } = businessDayRange(range.from, range.to);
  const links = await prisma.exchangeLink.findMany({
    where: {
      createdAt: { gte: start, lte: end },
      ...(filters.storeIds ? { originalOrder: { storeId: { in: filters.storeIds } } } : {}),
      ...(filters.status ? { status: filters.status as never } : {}),
    },
    select: {
      quantity: true,
      status: true,
      acceptedAt: true,
      createdAt: true,
      originalOrder: { select: { code: true } },
      originalLine: { select: { productTitle: true, sku: true } },
      exchangeOrder: { select: { code: true, status: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  const rows = links.map((link) => ({
    exchangeOrder: link.exchangeOrder?.code ?? 'Not created',
    originalOrder: link.originalOrder.code,
    product: link.originalLine.productTitle,
    sku: link.originalLine.sku,
    quantity: link.quantity,
    status: link.status.replaceAll('_', ' ').toLowerCase(),
    orderStatus: link.exchangeOrder?.status ?? null,
    goodsReceived: link.acceptedAt ? businessDateKey(link.acceptedAt) : 'Not received',
    completion: link.exchangeOrder ? (link.status === 'EXCHANGED' ? 'Complete' : link.status === 'CANCELLED' ? 'Cancelled' : 'In progress') : 'Awaiting order',
  }));
  return {
    definition: reportBySlug('exchanges')!,
    table: {
      columns: [
        { key: 'exchangeOrder', label: 'Exchange order' },
        { key: 'originalOrder', label: 'Original order' },
        { key: 'product', label: 'Product' },
        { key: 'sku', label: 'SKU' },
        { key: 'quantity', label: 'Qty', numeric: true },
        { key: 'status', label: 'Exchange status' },
        { key: 'orderStatus', label: 'Order status' },
        { key: 'goodsReceived', label: 'Goods received' },
        { key: 'completion', label: 'Completion' },
      ],
      rows,
      showTotals: false,
    },
    headline: [
      { label: 'Exchanges started', value: String(links.length) },
      { label: 'Completed', value: String(links.filter((link) => link.status === 'EXCHANGED').length) },
      { label: 'Goods not received', value: String(links.filter((link) => !link.acceptedAt && link.status === 'PROCESSING' && link.exchangeOrder).length), tone: 'warning' },
    ],
  };
}

// ---------------------------------------------------------------------------
// Profit and loss
// ---------------------------------------------------------------------------

/**
 * Aggregate operating profit/loss uses carried inventory cost, not only the
 * outcome-based cost shown in order-profit detail. It includes dispatched stock
 * and physically rack-out Packaged stock awaiting courier handoff; a restocked
 * return releases its cost. This is an operational exposure view, not a financial statement.
 *
 * Online (courier) orders:
 *   collected (courier collected + any up-front payment)
 *   − carried product cost
 *   − customer delivery charge (what we billed for delivery)
 *   − courier deductions (what the courier actually took)
 *
 * In-store orders:
 *   collected − carried product cost
 *
 * Lost orders earn nothing but still carry their product and courier costs,
 * which is why they show up as a loss rather than disappearing.
 */
async function profitAndLoss(filters: ReportFilters, range: ReportRange, user: SessionUser): Promise<ReportResult> {
  const allowed = user.isAdministrator || user.permissions.has('reports.profit');
  if (!allowed) {
    return {
      definition: reportBySlug('profit-and-loss')!,
      table: { columns: [], rows: [], showTotals: false, note: 'Profit and loss needs the reports.profit permission.' },
      headline: [],
    };
  }
  const orders = await prisma.order.findMany({
    where: orderScope(filters, range),
    select: {
      id: true,
      code: true,
      orderDate: true,
      channel: true,
      status: true,
      courierStatus: true,
      customerCollectable: true,
      amountPaid: true,
      collectedAmount: true,
      deliveryCharge: true,
      courierDeductionDelivery: true,
      courierDeductionCod: true,
      courierDeductionOther: true,
      courierDeductionReturn: true,
      refundedAmount: true,
      lines: {
        select: {
          quantity: true,
          lineTotal: true,
          productCostSnapshot: true,
          status: true,
        },
      },
    },
  });

  const rows: Array<{
    id: string;
    order: string;
    date: string;
    mode: 'In store' | 'Online';
    status: string;
    collected: Prisma.Decimal;
    productCost: Prisma.Decimal;
    courierCharge: Prisma.Decimal;
    deliveryCharge: Prisma.Decimal;
    refunds: Prisma.Decimal;
    profit: Prisma.Decimal;
  }> = [];

  const totals = { collected: dec(0), productCost: dec(0), courierCharge: dec(0), deliveryCharge: dec(0), refunds: dec(0), profit: dec(0) };

  for (const order of orders) {
    const inStore = order.channel === 'IN_STORE';
    // Cancelled orders never happened: nothing collected, nothing spent.
    if (order.status === 'CANCELLED') continue;
    const deliveredLines = order.lines.filter((line) => line.status === 'DELIVERED' || line.status === 'EXCHANGED');
    // Dispatched units and physically rack-out Packaged units carry cost until
    // they are delivered or returned; sellable returns release cost.
    const productCost = order.lines.reduce((sum, line) => sum.plus(carriedCost(line, order.status)), dec(0));

    // Collected: the till for in-store, the courier's remittance plus any
    // up-front payment for online. A wholly returned parcel collected nothing.
    const collected = inStore
      ? dec(order.collectedAmount ?? order.amountPaid ?? 0)
      : deliveredLines.length === 0
        ? dec(0)
        : dec(order.collectedAmount ?? order.amountPaid ?? 0);

    const courierCharge = inStore
      ? dec(0)
      : dec(order.courierDeductionDelivery).plus(dec(order.courierDeductionCod)).plus(dec(order.courierDeductionOther)).plus(dec(order.courierDeductionReturn));
    // The customer-facing delivery fee is recognized only when the parcel
    // reached the customer. A returned or undelivered parcel was never charged it,
    // so it must not invent a loss either. Courier delivery deductions stay separate.
    const deliveryCharge = inStore || deliveredLines.length === 0 ? dec(0) : dec(order.deliveryCharge);
    const refunds = dec(order.refundedAmount);

    // Online: collected − delivered cost − courier charges − delivery charge.
    // In store: collected − delivered cost.
    const profit = inStore
      ? collected.minus(productCost).minus(refunds)
      : collected.minus(productCost).minus(courierCharge).minus(deliveryCharge).minus(refunds);

    rows.push({
      id: order.id,
      order: order.code,
      date: businessDateKey(order.orderDate),
      mode: inStore ? 'In store' : 'Online',
      status: order.status,
      collected,
      productCost,
      courierCharge,
      deliveryCharge,
      refunds,
      profit,
    });
    totals.collected = totals.collected.plus(collected);
    totals.productCost = totals.productCost.plus(productCost);
    totals.courierCharge = totals.courierCharge.plus(courierCharge);
    totals.deliveryCharge = totals.deliveryCharge.plus(deliveryCharge);
    totals.refunds = totals.refunds.plus(refunds);
    totals.profit = totals.profit.plus(profit);
  }

  const tableRows = rows
    .sort((a, b) => Number(b.profit) - Number(a.profit))
    .map((row) => ({
      __id: row.id,
      order: row.order,
      date: row.date,
      mode: row.mode,
      status: row.status,
      collected: toStr(row.collected),
      productCost: toStr(row.productCost),
      courierCharge: toStr(row.courierCharge),
      deliveryCharge: toStr(row.deliveryCharge),
      refunds: toStr(row.refunds),
      profit: toStr(row.profit),
    }));

  return {
    definition: reportBySlug('profit-and-loss')!,
    table: {
      columns: [
        { key: 'order', label: 'Order', href: { prefix: '/reports/orders/', idKey: '__id' } },
        { key: 'date', label: 'Date' },
        { key: 'mode', label: 'Mode' },
        { key: 'status', label: 'Status' },
        { key: 'collected', label: 'Collected', numeric: true, money: true },
        { key: 'productCost', label: 'Carried product cost', numeric: true, money: true },
        { key: 'courierCharge', label: 'Courier charges', numeric: true, money: true },
        { key: 'deliveryCharge', label: 'Delivery charge', numeric: true, money: true },
        { key: 'refunds', label: 'Refunds', numeric: true, money: true },
        { key: 'profit', label: 'Profit / loss', numeric: true, money: true },
      ],
      rows: tableRows,
      totals: {
        order: 'Total',
        date: null,
        mode: null,
        status: null,
        collected: toStr(totals.collected),
        productCost: toStr(totals.productCost),
        courierCharge: toStr(totals.courierCharge),
        deliveryCharge: toStr(totals.deliveryCharge),
        refunds: toStr(totals.refunds),
        profit: toStr(totals.profit),
      },
      note: 'Online: collected − carried product cost (including dispatched units and Packaged units physically out of racks but still awaiting handoff; restocked returns release cost) − courier deductions − customer delivery charge − refunds. In store: collected − carried product cost − refunds. Cancelled orders are excluded.',
    },
    headline: [
      { label: totals.profit.greaterThanOrEqualTo(0) ? 'Profit' : 'Loss', value: money(totals.profit.abs()).toFixed(2), tone: totals.profit.greaterThanOrEqualTo(0) ? 'success' : 'destructive' },
      { label: 'Collected', value: money(totals.collected).toFixed(2) },
      { label: 'Carried product cost', value: money(totals.productCost).toFixed(2) },
      { label: 'Margin', value: `${pct(totals.profit, totals.collected)}%`, hint: 'Profit as a share of collected' },
    ],
    chart: {
      label: 'Profit by mode',
      points: [
        { label: 'In store', value: Number(rows.filter((row) => row.mode === 'In store').reduce((sum, row) => sum.plus(row.profit), dec(0)).toFixed(2)) },
        { label: 'Online', value: Number(rows.filter((row) => row.mode === 'Online').reduce((sum, row) => sum.plus(row.profit), dec(0)).toFixed(2)) },
      ],
    },
  };
}

// ---------------------------------------------------------------------------
// Operational sheets
// ---------------------------------------------------------------------------

async function dispatchToday(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const todayStart = businessDayRange(businessDateKey(new Date()), businessDateKey(new Date()));
  void range;
  const storeFilter = filters.storeIds ? { storeId: { in: filters.storeIds } } : {};
  const [dispatchedToday, returnsToday, balances] = await Promise.all([
    prisma.orderLine.groupBy({
      by: ['stockItemId'],
      where: {
        order: { dispatchedAt: { gte: todayStart.start, lte: todayStart.end }, ...storeFilter },
        status: { in: ['DISPATCHED', 'DELIVERED', 'EXCHANGED'] },
      },
      _sum: { quantity: true },
    }),
    prisma.orderStatusHistory.findMany({
      where: {
        scope: 'LINE',
        toStatus: 'RETURNED',
        createdAt: { gte: todayStart.start, lte: todayStart.end },
        order: storeFilter,
      },
      select: { quantity: true, orderLineId: true },
    }),
    prisma.inventoryBalance.groupBy({
      by: ['stockItemId', 'bucket'],
      where: { ...storeFilter, bucket: { in: ['AVAILABLE', 'BOOKED'] } },
      _sum: { quantity: true },
    }),
  ]);
  const returnedByItem = new Map<string, number>();
  if (returnsToday.length > 0) {
    const lineIds = [...new Set(returnsToday.map((row) => row.orderLineId).filter((id): id is string => Boolean(id)))];
    const lines = await prisma.orderLine.findMany({ where: { id: { in: lineIds } }, select: { id: true, stockItemId: true } });
    const itemOfLine = new Map(lines.map((line) => [line.id, line.stockItemId]));
    for (const row of returnsToday) {
      const itemId = row.orderLineId ? itemOfLine.get(row.orderLineId) : undefined;
      if (!itemId) continue;
      returnedByItem.set(itemId, (returnedByItem.get(itemId) ?? 0) + (row.quantity ?? 0));
    }
  }
  const itemIds = new Set<string>([
    ...dispatchedToday.map((row) => row.stockItemId),
    ...balances.map((row) => row.stockItemId),
  ]);
  const items = await prisma.stockItem.findMany({
    where: { id: { in: [...itemIds] } },
    select: { id: true, sku: true, title: true, variantLabel: true, imageUrl: true },
  });
  const itemMap = new Map(items.map((item) => [item.id, item]));
  const dispatchMap = new Map(dispatchedToday.map((row) => [row.stockItemId, row._sum.quantity ?? 0]));
  const bookedMap = new Map<string, number>();
  const balanceOnHandMap = new Map<string, number>();
  // InventoryBalance is the source of truth: newly Packaged units remain BOOKED,
  // while legacy packages already moved to OUTGOING_TRANSIT are not counted here.
  for (const row of balances) {
    const quantity = row._sum.quantity ?? 0;
    if (row.bucket === 'BOOKED') {
      bookedMap.set(row.stockItemId, (bookedMap.get(row.stockItemId) ?? 0) + quantity);
    }
    balanceOnHandMap.set(
      row.stockItemId,
      (balanceOnHandMap.get(row.stockItemId) ?? 0) + quantity,
    );
  }
  const rows = [...new Set([...dispatchMap.keys(), ...bookedMap.keys(), ...balanceOnHandMap.keys()])]
    .map((id) => {
      const item = itemMap.get(id);
      return {
        image: item?.imageUrl ?? '',
        sku: item?.sku ?? id,
        product: item?.title ?? '',
        variant: item?.variantLabel ?? '',
        dispatchedToday: dispatchMap.get(id) ?? 0,
        reserved: bookedMap.get(id) ?? 0,
        returnedToday: returnedByItem.get(id) ?? 0,
        onHand: balanceOnHandMap.get(id) ?? 0,
      };
    })
    .filter((row) => row.dispatchedToday > 0 || row.reserved > 0)
    .sort((a, b) => b.dispatchedToday - a.dispatchedToday);
  return {
    definition: reportBySlug('dispatch-today')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'dispatchedToday', label: 'Dispatched today', numeric: true },
        { key: 'reserved', label: 'Booked (ledger)', numeric: true },
        { key: 'returnedToday', label: 'Returned today', numeric: true },
        { key: 'onHand', label: 'On hand', numeric: true },
      ],
      rows,
      totals: {
        sku: 'Total',
        product: null,
        variant: null,
        dispatchedToday: rows.reduce((sum, row) => sum + row.dispatchedToday, 0),
        reserved: rows.reduce((sum, row) => sum + row.reserved, 0),
        returnedToday: rows.reduce((sum, row) => sum + row.returnedToday, 0),
        onHand: rows.reduce((sum, row) => sum + row.onHand, 0),
      },
      note: 'Dispatched today is always today, whatever the date range says — it is a handoff sheet, not a historical report. Booked units include Ready Parcel packages that are physically out of racks but remain in the ledger until dispatch. Export it as CSV or PDF for dispatch coordination.',
    },
    headline: [
      { label: 'Dispatched today', value: String(rows.reduce((sum, row) => sum + row.dispatchedToday, 0)) },
      { label: 'Still Booked', value: String(rows.reduce((sum, row) => sum + row.reserved, 0)) },
      { label: 'Returned today', value: String(rows.reduce((sum, row) => sum + row.returnedToday, 0)) },
      { label: 'Variants', value: String(rows.length) },
    ],
  };
}

async function readyToDispatch(filters: ReportFilters): Promise<ReportResult> {
  // This is a rack pick list: Packaged orders have left the rack and must not be picked again. Their ledger stays Booked until courier handoff.
  const lines = await prisma.orderLine.findMany({
    where: {
      order: {
        status: { in: ['CONFIRMED', 'READY_TO_DISPATCH'] },
        ...(filters.storeIds ? { storeId: { in: filters.storeIds } } : {}),
      },
      status: { in: ['CONFIRMED', 'READY_TO_DISPATCH'] },
    },
    select: { stockItemId: true, quantity: true, productTitle: true, variantLabel: true, sku: true, imageUrl: true },
  });
  const map = new Map<string, { sku: string; product: string; variant: string | null; image: string | null; count: number; orders: number }>();
  for (const line of lines) {
    const entry = map.get(line.stockItemId) ?? { sku: line.sku, product: line.productTitle, variant: line.variantLabel, image: line.imageUrl, count: 0, orders: 0 };
    entry.count += line.quantity;
    entry.orders += 1;
    map.set(line.stockItemId, entry);
  }
  const rows = [...map.values()]
    .sort((a, b) => b.count - a.count)
    .map((entry) => ({ image: entry.image ?? '', sku: entry.sku, product: entry.product, variant: entry.variant, count: entry.count, orders: entry.orders }));
  return {
    definition: reportBySlug('ready-to-dispatch')!,
    table: {
      columns: [
        { key: 'sku', label: 'SKU' },
        { key: 'product', label: 'Product' },
        { key: 'variant', label: 'Variant' },
        { key: 'count', label: 'Total count', numeric: true },
        { key: 'orders', label: 'Orders', numeric: true },
      ],
      rows,
      totals: { sku: 'Total', product: null, variant: null, count: rows.reduce((sum, row) => sum + row.count, 0), orders: rows.reduce((sum, row) => sum + row.orders, 0) },
      note: 'Confirmed or ready orders not yet packaged and waiting for the courier. The Total count column is what the packers pick.',
    },
    headline: [
      { label: 'Units to pack', value: String(rows.reduce((sum, row) => sum + row.count, 0)) },
      { label: 'Variants', value: String(rows.length) },
    ],
  };
}

// ---------------------------------------------------------------------------
// Dispatch table
// ---------------------------------------------------------------------------

type ReportRunner = (user: SessionUser, filters: ReportFilters, range: ReportRange, showCosts: boolean) => Promise<ReportResult>;

const RUNNERS: Record<string, ReportRunner> = {
  'sales-by-date': (user, filters, range) => salesByDate(filters, range, filters.groupBy ?? 'day'),
  'sales-by-channel': (user, filters, range) => salesByChannel(filters, range),
  'sales-by-product': (user, filters, range) => salesByProduct(filters, range, false),
  'sales-by-variant': (user, filters, range) => salesByProduct(filters, range, true),
  discounts: (user, filters, range) => discountsReport(filters, range),
  'order-totals': (user, filters, range) => orderTotals(filters, range),
  'current-stock': (user, filters) => currentStock(filters),
  'stock-by-store': (user, filters) => stockByStore(filters),
  'stock-movement': (user, filters, range) => stockMovement(filters, range),
  'low-stock': (user, filters) => lowStock(filters),
  'inventory-valuation': (user, filters, range, showCosts) => inventoryValuation(filters, showCosts),
  'purchases-by-supplier': (user, filters, range) => purchasesBySupplier(filters, range),
  'purchase-quantities': (user, filters, range) => purchaseQuantities(filters, range),
  'purchase-costs': (user, filters, range) => purchaseCosts(filters, range),
  'orders-by-courier': (user, filters, range) => ordersByCourier(filters, range),
  'delivery-performance': (user, filters, range) => deliveryPerformance(filters, range),
  'courier-charges': (user, filters, range) => courierCharges(filters, range),
  'payment-reconciliation': (user, filters, range) => paymentReconciliation(filters, range),
  'returned-quantities': (user, filters, range) => returnedQuantities(filters, range),
  exchanges: (user, filters, range) => exchanges(filters, range),
  'profit-and-loss': (user, filters, range) => profitAndLoss(filters, range, user),
  'dispatch-today': (user, filters, range) => dispatchToday(filters, range),
  'ready-to-dispatch': (user, filters) => readyToDispatch(filters),
};

export function canSeeProfit(user: SessionUser): boolean {
  return user.isAdministrator || user.permissions.has('reports.profit');
}

export function canSeeCosts(user: SessionUser): boolean {
  return user.isAdministrator || user.permissions.has('costs.view');
}

/** Central report gate: callers cannot accidentally bypass report-level data permissions. */
export function canRunReport(user: SessionUser, definition: ReportDefinition): boolean {
  return (
    user.isAdministrator ||
    (user.permissions.has('reports.view') &&
      (!definition.needsProfit || canSeeProfit(user)) &&
      (!definition.needsCosts || canSeeCosts(user)) &&
      (!definition.needsMovements || user.permissions.has('inventory.movements.view')))
  );
}

/** Pin report queries to stores the current user is allowed to see. */
export function scopeReportFilters(user: SessionUser, filters: ReportFilters): ReportFilters {
  if (user.isAdministrator) return filters;
  const allowed = new Set(user.storeIds);
  const requested = filters.storeIds ?? user.storeIds;
  return { ...filters, storeIds: requested.filter((storeId) => allowed.has(storeId)) };
}

export async function runReport(user: SessionUser, slug: string, filters: ReportFilters, range: ReportRange): Promise<ReportResult | null> {
  const definition = reportBySlug(slug);
  if (!definition || !canRunReport(user, definition)) return null;
  const runner = RUNNERS[slug];
  if (!runner) return null;
  return runner(user, scopeReportFilters(user, filters), range, canSeeCosts(user));
}
