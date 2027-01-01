import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { dec } from '@/lib/money';
import { businessDateKey, businessDayRange } from '@/lib/dates';
import { reportBySlug } from '@/features/reports/domain/report-catalogue';
import type { ReportFilters, ReportRange, ReportResult } from '../../report-engine';
import { toStr } from './sales';

export async function purchasesBySupplier(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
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

export async function purchaseQuantities(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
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

export async function purchaseCosts(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const { start, end } = businessDayRange(range.from, range.to);
  const receipts = await prisma.purchaseReceipt.findMany({
    where: {
      receivedAt: { gte: start, lte: end },
      deletedAt: null,
      // Draft receipts have not received anything yet — only confirmed
      // receipts are received cost history.
      confirmedAt: { not: null },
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
