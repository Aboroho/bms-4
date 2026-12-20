import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec, money } from '@/lib/money';
import { businessDateKey } from '@/lib/dates';
import { reportBySlug, type ReportFrequency } from '@/features/reports/domain/report-catalogue';
import type { ReportColumn, ReportFilters, ReportRange, ReportResult } from '../../report-engine';
import { lineScope, orderScope, realisedValue } from './report-scopes';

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

export async function salesByDate(filters: ReportFilters, range: ReportRange, groupBy: ReportFrequency): Promise<ReportResult> {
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

export async function salesByChannel(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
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

export async function salesByProduct(filters: ReportFilters, range: ReportRange, variant: boolean): Promise<ReportResult> {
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

function groupKey(date: Date, groupBy: ReportFrequency | null | undefined): string {
  const day = businessDateKey(date);
  if (groupBy === 'month') return day.slice(0, 7);
  if (groupBy === 'channel') return day;
  return day;
}
