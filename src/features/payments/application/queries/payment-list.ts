import 'server-only';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { dec, money, sum } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { ORDER_FINANCIAL_SELECT } from '@/features/financials/application/workflows/recalculation';
import { computeOrderProfitSnapshot } from '@/features/orders/domain/profit';
import { PAYMENT_SELECT } from '../commands/payment-allocation';

export type PaymentListFilters = {
  q?: string;
  provider?: string;
  status?: string;
  method?: string;
  createdFrom?: string;
  createdTo?: string;
  paidFrom?: string;
  paidTo?: string;
  /** 'unmatched' = has unmatched courier references; 'matched' = all references resolved. */
  matching?: string;
  /** 'any' = has a discrepancy. */
  discrepancy?: string;
  quick?: string;
  page: number;
  pageSize: number;
};

/**
 * Spec 12.1 list. The search covers what staff actually have in hand: the
 * payment id, an order number, or a consignment id from the courier's statement.
 */
export async function listCourierPayments(params: PaymentListFilters) {
  const conditions: Prisma.CourierPaymentWhereInput[] = [];
  if (params.provider) conditions.push({ provider: params.provider });
  if (params.status) conditions.push({ status: params.status as never });
  if (params.method) conditions.push({ method: params.method });
  if (params.quick === 'UNVERIFIED') conditions.push({ OR: [{ status: 'UNVERIFIED' }, { isVerified: false }] });
  if (params.quick === 'UNPAID') conditions.push({ status: 'UNPAID' });
  if (params.quick === 'PAID') conditions.push({ status: 'PAID' });
  if (params.quick === 'WARNINGS') {
    conditions.push({
      OR: [
        { unmatchedOrderCount: { gt: 0 } },
        { isVerified: false },
        { verificationError: { not: null } },
        { associations: { some: { isActive: true, order: { settlementStatus: 'UNSETTLED' } } } },
      ],
    });
  }
  if (params.createdFrom) conditions.push({ createdAt: { gte: parseBusinessDate(params.createdFrom) } });
  if (params.createdTo) conditions.push({ createdAt: { lte: parseBusinessDate(params.createdTo) } });
  if (params.paidFrom) conditions.push({ paidAt: { gte: parseBusinessDate(params.paidFrom) } });
  if (params.paidTo) conditions.push({ paidAt: { lte: parseBusinessDate(params.paidTo) } });
  // Matching is about references the courier named but we could not place; money
  // still sitting unmatched in the batch is reported separately by the filters.
  const matching = params.matching?.toLowerCase();
  if (matching === 'unmatched') {
    conditions.push({ OR: [{ unmatchedOrderCount: { gt: 0 } }, { unallocatedAmount: { gt: 0 } }] });
  } else if (matching === 'matched') {
    conditions.push({
      associations: { some: { isActive: true } },
      OR: [{ unmatchedOrderCount: 0 }, { unmatchedOrderCount: null }],
    });
  }
  // A discrepancy is a money fact, so it is checked in memory rather than in SQL:
  // the courier collected one figure per order and paid another in the batch.
  const discrepancyOnly = params.discrepancy?.toLowerCase() === 'any';
  if (params.q) {
    conditions.push({
      OR: [
        { paymentId: { contains: params.q, mode: 'insensitive' } },
        { provider: { contains: params.q, mode: 'insensitive' } },
        { associations: { some: { order: { code: { contains: params.q, mode: 'insensitive' } } } } },
        { associations: { some: { order: { consignment: { is: { consignmentId: { contains: params.q, mode: 'insensitive' } } } } } } },
      ],
    });
  }
  const where: Prisma.CourierPaymentWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const hasDiscrepancy = (row: { associations: Array<{ isIncluded: boolean; amount: Prisma.Decimal; order: { customerCollectable: Prisma.Decimal; amountPaid: Prisma.Decimal | null } }> }) =>
    row.associations.some((entry) => entry.isIncluded && !entry.amount.equals(amountDueToCourier(entry.order.customerCollectable, entry.order.amountPaid)));
  const [rows, dbTotal, summaryRows] = await Promise.all([
    prisma.courierPayment.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        ...PAYMENT_SELECT,
        _count: { select: { associations: { where: { isActive: true, isIncluded: true } } } },
        associations: {
          where: { isActive: true },
          select: { isIncluded: true, amount: true, order: { select: { code: true, customerCollectable: true, amountPaid: true, settlementStatus: true, courierStatus: true } } },
        },
      },
    }).then((rows) => (discrepancyOnly ? rows.filter(hasDiscrepancy) : rows)),
    prisma.courierPayment.count({ where }),
    prisma.courierPayment.findMany({
      where,
      select: {
        amount: true,
        apiTotalReceived: true,
        returnCharge: true,
        associations: { where: { isActive: true, isIncluded: true }, select: { amount: true } },
      },
    }),
  ]);
  const totals = {
    _sum: {
      amount: money(summaryRows.reduce((total, payment) => total.plus(payment.apiTotalReceived ?? payment.amount), dec(0))),
      unallocatedAmount: money(summaryRows.reduce((total, payment) => {
        const received = dec(payment.apiTotalReceived ?? payment.amount);
        const matched = sum(payment.associations.map((association) => association.amount));
        const remaining = received.minus(matched);
        return total.plus(remaining.lessThan(0) ? dec(0) : remaining);
      }, dec(0))),
      returnCharge: money(summaryRows.reduce((total, payment) => total.plus(payment.returnCharge ?? 0), dec(0))),
    },
  };
  return { rows, total: discrepancyOnly ? rows.length : dbTotal, totals };
}

/** Counts for the quick filters, so each chip can show how much work it holds. */
export async function paymentQuickCounts(): Promise<Record<string, number>> {
  const [all, unverified, unpaid, paid, warnings] = await Promise.all([
    prisma.courierPayment.count(),
    prisma.courierPayment.count({ where: { OR: [{ status: 'UNVERIFIED' }, { isVerified: false }] } }),
    prisma.courierPayment.count({ where: { status: 'UNPAID' } }),
    prisma.courierPayment.count({ where: { status: 'PAID' } }),
    prisma.courierPayment.count({
      where: {
        OR: [
          { unmatchedOrderCount: { gt: 0 } },
          { isVerified: false },
          { verificationError: { not: null } },
          { associations: { some: { isActive: true, order: { settlementStatus: 'UNSETTLED' } } } },
        ],
      },
    }),
  ]);
  return { ALL: all, UNVERIFIED: unverified, UNPAID: unpaid, PAID: paid, WARNINGS: warnings };
}

/**
 * Warning chips for one payment (spec 12.1/12.4). Kept next to the list because
 * the list, the detail page and the order page must never disagree about why a
 * payment needs attention.
 */
export function paymentWarnings(payment: {
  isVerified: boolean;
  status: string;
  verificationError?: string | null;
  unmatchedOrderCount?: number | null;
  associations?: Array<{ isIncluded?: boolean; amount: Prisma.Decimal | number | string; order: { customerCollectable: Prisma.Decimal | number | string; amountPaid?: Prisma.Decimal | number | string | null; settlementStatus: string } }>;
}): Array<'Unmatched' | 'Discrepancy' | 'Unverified'> {
  const warnings: Array<'Unmatched' | 'Discrepancy' | 'Unverified'> = [];
  if ((payment.unmatchedOrderCount ?? 0) > 0) warnings.push('Unmatched');
  if (!payment.isVerified || payment.status === 'UNVERIFIED' || payment.verificationError) warnings.push('Unverified');
  // A discrepancy is the courier paying something other than what the order owes.
  const differs = (payment.associations ?? []).some((entry) =>
    entry.isIncluded !== false && !dec(entry.amount).equals(amountDueToCourier(entry.order.customerCollectable, entry.order.amountPaid)),
  );
  if (differs) warnings.push('Discrepancy');
  return warnings;
}

export type PaymentRow = Awaited<ReturnType<typeof listCourierPayments>>['rows'][number];

export async function getCourierPayment(id: string) {
  const payment = await prisma.courierPayment.findUnique({
    where: { id },
    select: {
      ...PAYMENT_SELECT,
      associations: {
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          amount: true,
          courierCollectedAmount: true,
          isIncluded: true,
          inclusionChangedAt: true,
          inclusionReason: true,
          inclusionActorName: true,
          allocatedDelivery: true,
          allocatedCod: true,
          allocatedOther: true,
          allocatedReturn: true,
          matchedBy: true,
          courierReference: true,
          actorName: true,
          createdAt: true,
          order: {
            select: {
              ...ORDER_FINANCIAL_SELECT,
              code: true,
              customerName: true,
              customerPhone: true,
              deliveryDistrict: true,
              customerCollectable: true,
              courierDeductionOther: true,
              courierDeductionReturn: true,
              status: true,
              courierStatus: true,
              settlementStatus: true,
              consignment: { select: { consignmentId: true } },
            },
          },
        },
      },
    },
  });
  if (!payment) throw new NotFoundError('Courier payment');

  const associations = payment.associations.map((association) => {
    const financials = computeOrderProfitSnapshot(association.order);
    const hasCourierReportedComponents = association.courierCollectedAmount !== null
      && association.allocatedDelivery !== null
      && association.allocatedCod !== null;
    const displayCollected = association.courierCollectedAmount ?? financials.courierCollected;
    const displayDelivery = association.allocatedDelivery ?? financials.courierDeliveryCharge;
    const displayCod = association.allocatedCod ?? financials.codCharge;
    return {
      ...association,
      receivedFromCourier: hasCourierReportedComponents
        ? money(association.courierCollectedAmount!.minus(association.allocatedDelivery!).minus(association.allocatedCod!))
        : null,
      reconciliationDisplay: {
        courierCollected: displayCollected,
        deliveryCharge: displayDelivery,
        codCharge: displayCod,
        receivedFromCourier: money(displayCollected.minus(displayDelivery).minus(displayCod)),
        collectionSource: association.courierCollectedAmount === null ? 'MATCHED_ORDER' as const : 'COURIER_API' as const,
        deliverySource: association.allocatedDelivery === null ? 'MATCHED_ORDER' as const : 'COURIER_API' as const,
        codSource: association.allocatedCod === null ? 'MATCHED_ORDER' as const : 'COURIER_API' as const,
        receivedSource: hasCourierReportedComponents ? 'COURIER_API' as const : 'MATCHED_ORDER' as const,
      },
      financials,
    };
  });
  const includedAssociations = associations.filter((association) => association.isIncluded);
  const ordersCollected = money(sum(includedAssociations.map((association) => association.financials.totalCollected)));
  const ordersReceived = money(sum(includedAssociations.map((association) => association.amount)));
  const calculatedProfitLoss = money(sum(includedAssociations.map((association) => association.financials.profitLossAmount)));
  const profitLossAmount = payment.accountingStatus === 'ACCOUNTED' ? payment.profitLossAmount : calculatedProfitLoss;
  const replaced = await prisma.orderPaymentAssociation.findMany({
    where: { courierPaymentId: id, isActive: false },
    orderBy: { replacedAt: 'desc' },
    select: { id: true, replacedAt: true, replacedReason: true, actorName: true, order: { select: { id: true, code: true } } },
  });
  return {
    ...payment,
    associations,
    matchedOrderCount: includedAssociations.length,
    removedOrderCount: associations.length - includedAssociations.length,
    profitLossAmount,
    financialSummary: { ordersCollected, ordersReceived, profitLossAmount },
    replaced,
  };
}

export function amountDueToCourier(
  collectable: Prisma.Decimal | string | number,
  amountPaid: Prisma.Decimal | string | number | null | undefined,
): Prisma.Decimal {
  const due = money(dec(collectable).minus(dec(amountPaid ?? 0)));
  return due.lessThan(0) ? money(0) : due;
}
