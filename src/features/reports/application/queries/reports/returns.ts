import 'server-only';
import { prisma } from '@/lib/db';
import { businessDateKey, businessDayRange } from '@/lib/dates';
import { reportBySlug } from '@/features/reports/domain/report-catalogue';
import type { ReportFilters, ReportRange, ReportResult } from '../../report-engine';

export async function returnedQuantities(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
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

export async function exchanges(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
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
