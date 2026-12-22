import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec } from '@/lib/money';
import { reportBySlug } from '@/features/reports/domain/report-catalogue';
import type { ReportFilters, ReportRange, ReportResult } from '../../report-engine';
import { toStr } from './sales';
import { pct } from './inventory';
import { orderScope } from './report-scopes';
import { can } from '@/lib/auth/authorize';

export async function ordersByCourier(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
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

export async function deliveryPerformance(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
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

export async function courierCharges(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  /*
   * Courier charges are OrderCharge records with source COURIER, attributed to a
   * provider through the order's consignment. That is the same data the courier
   * synchronization writes, so the report can never drift from the ledger.
   */
  const orders = await prisma.order.findMany({
    where: orderScope(filters, range, {
      ...(filters.courier ? { consignment: { provider: filters.courier } } : {}),
      charges: { some: { source: 'COURIER' } },
    }),
    select: {
      consignment: { select: { provider: true } },
      charges: { where: { source: 'COURIER' }, select: { amount: true, chargeType: true } },
    },
  });
  const map = new Map<string, { delivery: Prisma.Decimal; cod: Prisma.Decimal; other: Prisma.Decimal; returns: Prisma.Decimal; orders: number }>();
  for (const order of orders) {
    const provider = order.consignment?.provider ?? 'Unknown';
    const entry = map.get(provider) ?? { delivery: dec(0), cod: dec(0), other: dec(0), returns: dec(0), orders: 0 };
    for (const charge of order.charges) {
      if (charge.chargeType === 'COURIER_DELIVERY') entry.delivery = entry.delivery.plus(charge.amount);
      else if (charge.chargeType === 'COURIER_COD') entry.cod = entry.cod.plus(charge.amount);
      else if (charge.chargeType === 'COURIER_RETURN') entry.returns = entry.returns.plus(charge.amount);
      else entry.other = entry.other.plus(charge.amount);
    }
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
