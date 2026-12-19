import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec, money } from '@/lib/money';
import { businessDateKey } from '@/lib/dates';
import type { SessionUser } from '@/lib/auth/session';
import { reportBySlug } from '@/features/reports/domain/report-catalogue';
import { computeOrderProfitSnapshot } from '@/features/orders/domain/profit';
import type { ReportFilters, ReportRange, ReportResult } from '../../report-engine';
import { toStr } from './sales';
import { pct } from './inventory';
import { orderScope } from './report-scopes';

/** The profit report uses the same order snapshot calculator as payments and order detail. */
export async function profitAndLoss(filters: ReportFilters, range: ReportRange, user: SessionUser): Promise<ReportResult> {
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
      isExchange: true,
      originalOrderId: true,
      amountPaid: true,
      collectedAmount: true,
      courierDeductionDelivery: true,
      courierDeductionCod: true,
      refundedAmount: true,
      exchangeItemCost: true,
      lines: { select: { quantity: true, status: true, productCostSnapshot: true } },
    },
  });

  const rows: Array<{
    id: string;
    order: string;
    date: string;
    mode: 'In store' | 'Online';
    status: string;
    collected: Prisma.Decimal;
    exchangeItemCost: Prisma.Decimal;
    productCost: Prisma.Decimal;
    courierDeliveryCharge: Prisma.Decimal;
    codCharge: Prisma.Decimal;
    refunds: Prisma.Decimal;
    profit: Prisma.Decimal;
  }> = [];
  const totals = {
    collected: dec(0),
    exchangeItemCost: dec(0),
    productCost: dec(0),
    courierDeliveryCharge: dec(0),
    codCharge: dec(0),
    refunds: dec(0),
    profit: dec(0),
  };

  for (const order of orders) {
    const snapshot = computeOrderProfitSnapshot(order);
    const row = {
      id: order.id,
      order: order.code,
      date: businessDateKey(order.orderDate),
      mode: order.channel === 'IN_STORE' ? ('In store' as const) : ('Online' as const),
      status: order.status,
      collected: snapshot.totalCollected,
      exchangeItemCost: snapshot.exchangeItemCost,
      productCost: snapshot.resolvedLineItemCost,
      courierDeliveryCharge: snapshot.courierDeliveryCharge,
      codCharge: snapshot.codCharge,
      refunds: snapshot.refundedAmount,
      profit: snapshot.profitLossAmount,
    };
    rows.push(row);
    totals.collected = totals.collected.plus(row.collected);
    totals.exchangeItemCost = totals.exchangeItemCost.plus(row.exchangeItemCost);
    totals.productCost = totals.productCost.plus(row.productCost);
    totals.courierDeliveryCharge = totals.courierDeliveryCharge.plus(row.courierDeliveryCharge);
    totals.codCharge = totals.codCharge.plus(row.codCharge);
    totals.refunds = totals.refunds.plus(row.refunds);
    totals.profit = totals.profit.plus(row.profit);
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
      exchangeItemCost: toStr(row.exchangeItemCost),
      productCost: toStr(row.productCost),
      courierDeliveryCharge: toStr(row.courierDeliveryCharge),
      codCharge: toStr(row.codCharge),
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
        { key: 'collected', label: 'Total collected', numeric: true, money: true },
        { key: 'exchangeItemCost', label: 'Exchange item cost', numeric: true, money: true },
        { key: 'productCost', label: 'Qualifying historical item cost', numeric: true, money: true },
        { key: 'courierDeliveryCharge', label: 'Courier delivery charge', numeric: true, money: true },
        { key: 'codCharge', label: 'COD charge', numeric: true, money: true },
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
        exchangeItemCost: toStr(totals.exchangeItemCost),
        productCost: toStr(totals.productCost),
        courierDeliveryCharge: toStr(totals.courierDeliveryCharge),
        codCharge: toStr(totals.codCharge),
        refunds: toStr(totals.refunds),
        profit: toStr(totals.profit),
      },
      note: 'Shared order P/L: total collected (pre-collected funds counted once) + captured exchange item cost − COD charge − courier delivery charge − recorded refunds − historical cost of Delivered, Exchanged, and Exchange Processing quantities. Partial quantities use their recorded line quantities; Cancelled, Returned, Damaged, and Lost quantities are excluded.',
    },
    headline: [
      { label: totals.profit.greaterThanOrEqualTo(0) ? 'Profit' : 'Loss', value: money(totals.profit.abs()).toFixed(2), tone: totals.profit.greaterThanOrEqualTo(0) ? 'success' : 'destructive' },
      { label: 'Collected', value: money(totals.collected).toFixed(2) },
      { label: 'Qualifying item cost', value: money(totals.productCost).toFixed(2) },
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
