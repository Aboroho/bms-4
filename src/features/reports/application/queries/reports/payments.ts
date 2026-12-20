import 'server-only';
import { prisma } from '@/lib/db';
import { dec, money } from '@/lib/money';
import { businessDayRange } from '@/lib/dates';
import { reportBySlug } from '@/features/reports/domain/report-catalogue';
import type { ReportFilters, ReportRange, ReportResult } from '../../report-engine';
import { toStr } from './sales';

export async function paymentReconciliation(filters: ReportFilters, range: ReportRange): Promise<ReportResult> {
  const { start, end } = businessDayRange(range.from, range.to);
  const associations = await prisma.orderPaymentAssociation.findMany({
    where: {
      isActive: true,
      isIncluded: true,
      courierPaymentId: { not: null },
      createdAt: { gte: start, lte: end },
      ...(filters.storeIds ? { order: { storeId: { in: filters.storeIds } } } : {}),
      ...(filters.paymentStatus === 'DIFFERENT' ? { order: { settlementStatus: { not: 'SETTLED' } } } : {}),
    },
    select: {
      amount: true,
      matchedBy: true,
      createdAt: true,
      order: {
        select: {
          code: true,
          settlementStatus: true,
          collectable: { select: { amount: true } },
          collections: { select: { amount: true } },
        },
      },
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
  // Expected is the authoritative collectable amount minus everything already
  // received; the courier should only ever have collected what is outstanding.
  const expectedFor = (entry: (typeof associations)[number]) => {
    const collected = entry.order.collections.reduce((sum, collection) => sum.plus(collection.amount), dec(0));
    const outstanding = dec(entry.order.collectable?.amount ?? 0).minus(collected);
    return outstanding.lessThan(0) ? dec(0) : outstanding;
  };
  const rows = associations.map((entry) => {
    const expectedAmount = expectedFor(entry);
    const difference = expectedAmount.minus(dec(entry.amount));
    return {
      payment: entry.courierPayment ? `${entry.courierPayment.provider}/${entry.courierPayment.paymentId}` : '—',
      order: entry.order.code,
      expected: toStr(expectedAmount),
      collected: toStr(entry.amount),
      difference: toStr(difference),
      matchedBy: entry.matchedBy.toLowerCase(),
      settlement: entry.order.settlementStatus,
    };
  });
  const totalCollected = associations.reduce((sum, entry) => sum.plus(dec(entry.amount)), dec(0));
  const totalExpected = associations.reduce((sum, entry) => sum.plus(expectedFor(entry)), dec(0));
  return {
    definition: reportBySlug('payment-reconciliation')!,
    table: {
      columns: [
        { key: 'payment', label: 'Payment' },
        { key: 'order', label: 'Order' },
        { key: 'expected', label: 'Expected', numeric: true, money: true },
        { key: 'collected', label: 'Collected', numeric: true, money: true },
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
