import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { isUniqueConstraintError, withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { dec, money, sum } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import { canAccessStore, type SessionUser } from '@/lib/auth/session';
import type { CourierPaymentInput } from '@/features/payments/schemas';
import { getProvider, providerCredentials, providerSupportsPayments } from '@/integrations/courier';
import { fetchCourierPayment as fetchPaymentFromAdapter, listCourierPaymentSummaries, normalizeCourierPaymentId } from '@/integrations/courier/service';
import type { CourierCredentials, CourierPaymentConsignment, CourierPaymentSnapshot, CourierPaymentSummary, CourierPaymentUnmatchedRow, CourierProvider } from '@/integrations/courier/types';
import { ORDER_FINANCIAL_SELECT, lockCourierPaymentRow, lockInStorePaymentRow, lockOrderRow, recalculateOrderFinancials, refreshCourierPaymentSummary } from '@/features/financials/recalculation';
import { computeOrderProfitSnapshot } from '@/features/orders/profit';
import { computeCourierPaymentProfitLoss, courierPaymentChargeTotal } from '@/features/payments/profit';

/**
 * Courier settlement.
 *
 * A courier pays in batches: one transfer covers many orders, and it never
 * matches the order totals exactly because the courier keeps its own delivery
 * and COD charges. Those courier deductions are separate from each order's
 * customer-facing delivery charge. A courier payment is associated only by exact
 * consignment ID; once matched, the system order is marked Settled. Courier API
 * status, order settlement, and payment Accounting Status remain independent.
 */

const PAYMENT_SELECT = {
  id: true,
  provider: true,
  paymentId: true,
  status: true,
  apiStatus: true,
  apiStatusLabel: true,
  apiCreatedAt: true,
  apiReadyAt: true,
  method: true,
  dueBills: true,
  paidBills: true,
  verificationError: true,
  paidAt: true,
  amount: true,
  apiTotalCollected: true,
  apiTotalReceived: true,
  apiCharges: true,
  totalOrderCount: true,
  matchedOrderCount: true,
  removedOrderCount: true,
  unmatchedOrderCount: true,
  deliveryCharge: true,
  codCharge: true,
  otherCharge: true,
  returnCharge: true,
  unallocatedAmount: true,
  isVerified: true,
  profitLossAmount: true,
  accountingStatus: true,
  accountingBatchId: true,
  accountingBatch: { select: { id: true, reference: true, accountingPeriod: true } },
  createdAt: true,
} satisfies Prisma.CourierPaymentSelect;

export type CourierPaymentRow = Prisma.CourierPaymentGetPayload<{ select: typeof PAYMENT_SELECT }>;

export async function recordCourierPayment(user: SessionUser, input: CourierPaymentInput): Promise<{ id: string }> {
  const providerId = input.provider.trim().toLowerCase();
  const paymentId = canonicalPaymentId(providerId, input.paymentId);
  const amount = money(dec(input.amount));
  if (!amount.greaterThan(0)) throw new ValidationError('Enter the amount the courier actually paid.', { amount: ['Must be greater than zero'] });
  const deductions = sum([input.deliveryCharge, input.codCharge, input.otherCharge, input.returnCharge]);
  if (deductions.greaterThan(amount)) {
    throw new ValidationError('Deductions cannot exceed the amount received.', { amount: ['Deductions are larger than the payment'] });
  }

  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'courier-payment.create');
    const existing = await findPaymentBySnapshotId(tx, providerId, paymentId);
    if (existing) throw new ConflictError('This courier payment has already been recorded.', { paymentId });

    const payment = await tx.courierPayment.create({
      data: {
        provider: providerId,
        paymentId,
        status: 'PAID',
        paidAt: input.paidAt ? parseBusinessDate(input.paidAt) : new Date(),
        amount,
        deliveryCharge: dec(input.deliveryCharge ?? 0),
        codCharge: dec(input.codCharge ?? 0),
        otherCharge: dec(input.otherCharge ?? 0),
        returnCharge: dec(input.returnCharge ?? 0),
        unallocatedAmount: amount,
      },
      select: { id: true },
    });
    if (input.idempotencyKey) await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey }, data: { resultRef: payment.id } });
    await recordActivity(tx, user, {
      module: 'payments',
      action: 'COURIER_PAYMENT_RECORDED',
      entityType: 'CourierPayment',
      entityId: payment.id,
      entityRef: `${providerId}/${paymentId}`,
      reason: input.note ?? null,
      afterData: { amount: amount.toString(), deductions: deductions.toString() },
    });
    return payment;
  });
}

/** Updates the order-owned courier delivery charge without changing payment matches or collection fields. */
export async function updateOrderCourierDeliveryCharge(
  user: SessionUser,
  input: { orderId: string; deliveryCharge: string; reason?: string | null },
): Promise<{ orderId: string; paymentId: string | null; changed: boolean }> {
  const nextCharge = money(dec(input.deliveryCharge));
  return withTransaction(async (tx) => {
    if (!(await lockOrderRow(tx, input.orderId))) throw new NotFoundError('Order');
    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { id: true, code: true, storeId: true, channel: true, courierDeductionDelivery: true },
    });
    if (!order) throw new NotFoundError('Order');
    if (!canAccessStore(user, order.storeId)) throw new ForbiddenError('You do not have access to that order.');
    if (order.channel === 'IN_STORE') throw new ValidationError('A courier delivery charge cannot be recorded for an in-store order.');

    const association = await tx.orderPaymentAssociation.findFirst({
      where: { orderId: order.id, isActive: true },
      select: { courierPaymentId: true, inStorePaymentId: true },
    });
    const paymentId: string | null = association?.courierPaymentId ?? null;
    if (association?.courierPaymentId) {
      const accountingStatus = await lockCourierPaymentRow(tx, association.courierPaymentId);
      if (!accountingStatus) throw new NotFoundError('Courier payment');
      if (accountingStatus === 'ACCOUNTED') {
        throw new DomainError('The linked courier payment is Accounted; reverse its accounting batch before editing the order charge.', 'ACCOUNTED_RECORD_LOCKED');
      }
    }
    if (association?.inStorePaymentId) {
      const accountingStatus = await lockInStorePaymentRow(tx, association.inStorePaymentId);
      if (!accountingStatus) throw new NotFoundError('In-store payment');
      if (accountingStatus === 'ACCOUNTED') {
        throw new DomainError('The linked in-store payment is Accounted; reverse its accounting batch before editing the order charge.', 'ACCOUNTED_RECORD_LOCKED');
      }
    }

    if (order.courierDeductionDelivery?.equals(nextCharge)) {
      return { orderId: order.id, paymentId, changed: false };
    }
    await tx.order.update({
      where: { id: order.id },
      data: { courierDeductionDelivery: nextCharge, version: { increment: 1 } },
    });
    await recalculateOrderFinancials(tx, order.id);
    await tx.orderDeliveryLog.create({
      data: {
        orderId: order.id,
        event: 'COURIER_DELIVERY_CHARGE_MANUALLY_UPDATED',
        detail: `${order.courierDeductionDelivery?.toFixed(2) ?? 'missing'} → ${nextCharge.toFixed(2)}${input.reason ? ` · ${input.reason}` : ''}`.slice(0, 1000),
        actorId: user.id,
        actorName: user.name,
        isSystem: false,
      },
    });
    await recordActivity(tx, user, {
      module: 'payments',
      action: 'ORDER_COURIER_DELIVERY_CHARGE_UPDATED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reason ?? null,
      beforeData: { courierDeductionDelivery: order.courierDeductionDelivery?.toString() ?? null },
      afterData: { courierDeductionDelivery: nextCharge.toFixed(2), source: 'manual' },
    });
    return { orderId: order.id, paymentId, changed: true };
  });
}

/**
 * Include or exclude an exact-matched order from payment financial summaries.
 * The payment-order relationship, consignment match, and settled order state are
 * deliberately untouched; only the inclusion flag changes.
 */
export async function setPaymentOrderIncluded(
  user: SessionUser,
  input: { paymentId: string; associationId: string; isIncluded: boolean; reason: string; confirmed: true },
): Promise<{ paymentId: string; orderId: string; isIncluded: boolean }> {
  return withTransaction(async (tx) => {
    const observed = await tx.orderPaymentAssociation.findUnique({
      where: { id: input.associationId },
      select: { orderId: true, courierPaymentId: true },
    });
    if (!observed) throw new NotFoundError('Payment match');
    if (observed.courierPaymentId !== input.paymentId) throw new ConflictError('This order is not associated with the selected courier payment.');
    if (!(await lockOrderRow(tx, observed.orderId))) throw new NotFoundError('Order');
    const accountingStatus = await lockCourierPaymentRow(tx, input.paymentId);
    if (!accountingStatus) throw new NotFoundError('Courier payment');
    if (accountingStatus === 'ACCOUNTED') throw new DomainError('Accounted courier payments and their order inclusion are locked.', 'ACCOUNTED_RECORD_LOCKED');

    const association = await tx.orderPaymentAssociation.findUnique({
      where: { id: input.associationId },
      select: {
        id: true,
        amount: true,
        isActive: true,
        isIncluded: true,
        orderId: true,
        courierPaymentId: true,
        order: { select: { code: true, storeId: true } },
        courierPayment: { select: { paymentId: true } },
      },
    });
    if (!association) throw new NotFoundError('Payment match');
    if (association.courierPaymentId !== input.paymentId || association.orderId !== observed.orderId) {
      throw new ConflictError('This order association changed while inclusion was being updated.');
    }
    if (!association.isActive) throw new DomainError('This consignment is no longer an active exact match for the payment.', 'NOT_CURRENT_MATCH');
    if (association.isIncluded === input.isIncluded) {
      throw new DomainError(input.isIncluded ? 'This order is already included in the payment.' : 'This order was already removed from the payment.', 'INCLUSION_UNCHANGED');
    }
    if (input.confirmed !== true || input.reason.trim().length < 5) {
      throw new ValidationError('Confirm the inclusion change and provide a reason.');
    }

    const changedAt = new Date();
    await tx.orderPaymentAssociation.update({
      where: { id: association.id },
      data: {
        isIncluded: input.isIncluded,
        inclusionChangedAt: changedAt,
        inclusionReason: input.reason,
        inclusionActorId: user.id,
        inclusionActorName: user.name,
      },
    });
    await refreshCourierPaymentMatchCounts(tx, input.paymentId);
    await recomputePaymentTotals(tx, input.paymentId);
    await refreshCourierPaymentSummary(tx, input.paymentId);
    await recordActivity(tx, user, {
      module: 'payments',
      action: input.isIncluded ? 'PAYMENT_ORDER_INCLUDED' : 'PAYMENT_ORDER_EXCLUDED',
      entityType: 'OrderPaymentAssociation',
      entityId: association.id,
      entityRef: association.order.code,
      storeId: association.order.storeId,
      reason: input.reason,
      beforeData: {
        payment: association.courierPayment?.paymentId ?? input.paymentId,
        isIncluded: association.isIncluded,
        receivedAmount: association.amount.toString(),
      },
      afterData: { isIncluded: input.isIncluded, relationshipPreserved: true, orderSettlementChanged: false },
    });
    return { paymentId: input.paymentId, orderId: association.orderId, isIncluded: input.isIncluded };
  });
}

/** Backwards-compatible service wrapper; removal now changes inclusion only. */
export async function unallocatePayment(
  user: SessionUser,
  input: { paymentId: string; associationId: string; reason: string; confirmed: true },
): Promise<{ paymentId: string; orderId: string }> {
  const result = await setPaymentOrderIncluded(user, { ...input, isIncluded: false });
  return { paymentId: result.paymentId, orderId: result.orderId };
}

/**
 * Recomputes the derived totals on a batch after any match change.
 *
 * Verification is a separate fact: it means the courier confirmed the payment,
 * not that some order has been matched to it. Older code conflated the two, which
 * made every freshly synced batch look unverified and every matched one verified.
 */
async function activeAssociationTotals(tx: Tx, paymentId: string): Promise<{ matched: Prisma.Decimal }> {
  const active = await tx.orderPaymentAssociation.aggregate({
    where: { courierPaymentId: paymentId, isActive: true, isIncluded: true },
    _sum: { amount: true },
  });
  return { matched: money(dec(active._sum.amount ?? 0)) };
}

async function refreshCourierPaymentMatchCounts(
  tx: Tx,
  paymentId: string,
  unmatchedOrderCount?: number,
): Promise<{ matchedOrderCount: number; removedOrderCount: number }> {
  const associations = await tx.orderPaymentAssociation.findMany({
    where: { courierPaymentId: paymentId, isActive: true },
    select: { isIncluded: true },
  });
  const matchedOrderCount = associations.filter((association) => association.isIncluded).length;
  const removedOrderCount = associations.length - matchedOrderCount;
  await tx.courierPayment.update({
    where: { id: paymentId },
    data: {
      matchedOrderCount,
      removedOrderCount,
      ...(unmatchedOrderCount === undefined ? {} : { unmatchedOrderCount }),
    },
  });
  return { matchedOrderCount, removedOrderCount };
}

async function recomputePaymentTotals(tx: Tx, paymentId: string): Promise<void> {
  const payment = await tx.courierPayment.findUniqueOrThrow({ where: { id: paymentId }, select: { amount: true, apiTotalReceived: true, accountingStatus: true } });
  if (payment.accountingStatus === 'ACCOUNTED') throw new DomainError('Accounted courier payments are locked.', 'ACCOUNTED_RECORD_LOCKED');
  const active = await activeAssociationTotals(tx, paymentId);
  const effectiveReceived = payment.apiTotalReceived ?? payment.amount;
  const remaining = money(dec(effectiveReceived).minus(active.matched));
  await tx.courierPayment.update({
    where: { id: paymentId },
    data: { unallocatedAmount: remaining.lessThan(0) ? dec(0) : remaining },
  });
}

function amountDueToCourier(
  collectable: Prisma.Decimal | string | number,
  amountPaid: Prisma.Decimal | string | number | null | undefined,
): Prisma.Decimal {
  const due = money(dec(collectable).minus(dec(amountPaid ?? 0)));
  return due.lessThan(0) ? money(0) : due;
}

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
    return {
      ...association,
      receivedFromCourier: hasCourierReportedComponents
        ? money(association.courierCollectedAmount!.minus(association.allocatedDelivery!).minus(association.allocatedCod!))
        : null,
      financials,
    };
  });
  const includedAssociations = associations.filter((association) => association.isIncluded);
  const ordersCollected = money(sum(includedAssociations.map((association) => association.financials.totalCollected)));
  const ordersReceived = money(sum(includedAssociations.map((association) => association.amount)));
  const ordersProfitLoss = money(sum(includedAssociations.map((association) => association.financials.profitLossAmount)));
  const paymentCharges = courierPaymentChargeTotal(payment);
  const calculatedProfitLoss = computeCourierPaymentProfitLoss(
    includedAssociations.map((association) => association.financials.profitLossAmount),
    payment,
  );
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
    financialSummary: { ordersCollected, ordersReceived, ordersProfitLoss, paymentCharges, profitLossAmount },
    replaced,
  };
}

export async function paymentProviders(): Promise<string[]> {
  const rows = await prisma.courierPayment.groupBy({ by: ['provider'], _count: { _all: true } });
  return rows.map((row) => row.provider).sort();
}

export async function unsettledSummary() {
  const [matched, paid] = await Promise.all([
    prisma.orderPaymentAssociation.aggregate({ where: { isActive: true, isIncluded: true, courierPaymentId: { not: null } }, _sum: { amount: true } }),
    prisma.courierPayment.findMany({ where: { status: 'PAID' }, select: { amount: true, apiTotalReceived: true } }),
  ]);
  return {
    matched: money(dec(matched._sum.amount ?? 0)),
    received: money(paid.reduce((total, payment) => total.plus(payment.apiTotalReceived ?? payment.amount), dec(0))),
  };
}

/**
 * Provider plumbing for the settlement sync (spec 12.2–12.3).
 *
 * The service never talks to a courier directly: it resolves the configured
 * account, asks the adapter for a payment snapshot, and stores the result. A
 * provider without a payment API is reported as such instead of silently
 * importing nothing.
 */
async function paymentProviderFor(providerId: string): Promise<{
  provider: CourierProvider;
  credentials: CourierCredentials;
  supportsPayments: boolean;
}> {
  const normalizedProviderId = providerId.trim().toLowerCase();
  const account = await prisma.courierAccount.findUnique({ where: { provider: normalizedProviderId } });
  const provider = getProvider(normalizedProviderId);
  return {
    provider,
    credentials: providerCredentials(account, normalizedProviderId),
    supportsPayments: providerSupportsPayments(provider),
  };
}

/** Provider statuses normalised onto our payment statuses (spec 12.1). */
function toPaymentStatus(status: string): 'UNPAID' | 'UNVERIFIED' | 'PAID' | 'PARTIAL' | 'CANCELLED_PAYMENT' {
  const value = status.trim().toLowerCase();
  if (['paid', 'completed', 'complete', 'settled', 'success'].includes(value)) return 'PAID';
  if (['partial', 'partially_paid'].includes(value)) return 'PARTIAL';
  if (['cancelled', 'canceled', 'rejected'].includes(value)) return 'CANCELLED_PAYMENT';
  if (['processing', 'pending', 'unpaid', 'hold'].includes(value)) return 'UNPAID';
  return 'UNVERIFIED';
}

type UnmatchedConsignment = { consignment: CourierPaymentConsignment; reason: string };
type MatchOutcome = { matched: string[]; unmatched: UnmatchedConsignment[] };

const CONSIGNMENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/;
const INVALID_CONSIGNMENT_IDS = new Set(['0', '00', 'null', 'undefined', 'none', 'n/a', 'na', '-']);

/** Only stable, non-placeholder courier consignment IDs are eligible for auto-match. */
export function isValidCourierConsignmentId(value: string | null | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim();
  return CONSIGNMENT_ID_PATTERN.test(normalized) && !INVALID_CONSIGNMENT_IDS.has(normalized.toLowerCase());
}

function canonicalPaymentId(providerId: string, value: string): string {
  return normalizeCourierPaymentId(getProvider(providerId), value);
}

/** Keep old numeric Steadfast rows interoperable without truncating new IDs. */
function paymentIdIdentityKey(providerId: string, value: string): string {
  const canonical = canonicalPaymentId(providerId, value);
  if (providerId === 'steadfast') {
    const match = /^(?:SFC[-_ ]?)(\d+)$/i.exec(canonical) ?? /^(\d+)$/.exec(canonical);
    if (match) return `steadfast:numeric:${match[1]}`;
  }
  // Other providers' IDs are opaque; preserve exact case after normalization.
  return `${providerId}:${canonical}`;
}

function preferredPaymentId(providerId: string, left: string, right: string): string {
  const candidates = [canonicalPaymentId(providerId, left), canonicalPaymentId(providerId, right)];
  if (providerId === 'steadfast') {
    return candidates.find((candidate) => /^SFC[-_ ]?[A-Za-z0-9][A-Za-z0-9._/-]*$/i.test(candidate)) ?? candidates[0]!;
  }
  return candidates[0]!;
}

function steadfastPaymentIdAlias(providerId: string, value: string): string | null {
  if (providerId !== 'steadfast') return null;
  const canonical = canonicalPaymentId(providerId, value);
  const display = /^SFC[-_ ]?(\d+)$/i.exec(canonical);
  if (display) return display[1]!;
  const numeric = /^(\d+)$/.exec(canonical);
  return numeric ? `SFC-${numeric[1]}` : null;
}

async function findPaymentBySnapshotId(tx: Tx, providerId: string, paymentId: string) {
  const canonical = canonicalPaymentId(providerId, paymentId);
  const exact = await tx.courierPayment.findUnique({
    where: { provider_paymentId: { provider: providerId, paymentId: canonical } },
    select: { id: true, paymentId: true },
  });
  if (exact) return exact;
  const alias = steadfastPaymentIdAlias(providerId, canonical);
  return alias
    ? tx.courierPayment.findUnique({
        where: { provider_paymentId: { provider: providerId, paymentId: alias } },
        select: { id: true, paymentId: true },
      })
    : null;
}

function normalizedIdentifier(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function normalizedOptionalDate(value: unknown): string | null {
  const date = normalizedIdentifier(value);
  return date && Number.isFinite(new Date(date).getTime()) ? date : null;
}

function normalizedMoney(value: unknown, field: string, allowNull = true): string | null {
  if (value === null || value === undefined || value === '') {
    if (allowNull) return null;
    throw new DomainError(`Courier payment detail is incomplete: ${field} is missing. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) {
    throw new DomainError(`Courier payment detail is incomplete: ${field} is not a valid amount. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const parsed = dec(text);
  if (parsed.lessThan(0)) {
    throw new DomainError(`Courier payment detail is incomplete: ${field} cannot be negative. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  return money(parsed).toFixed(2);
}

/** Invalid display-only COD amounts must not block an otherwise complete payment sync. */
function normalizedOptionalMoney(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  try {
    return normalizedMoney(value, 'consignment COD amount');
  } catch {
    return null;
  }
}

/** Validate the whole API response before opening a write transaction. */
function validatePaymentSnapshot(
  providerId: string,
  snapshot: CourierPaymentSnapshot,
  expectedPaymentId: string,
): CourierPaymentSnapshot {
  if (!snapshot || typeof snapshot !== 'object') {
    throw new DomainError('Courier payment detail is empty. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const paymentId = normalizedIdentifier(snapshot.paymentId);
  if (!paymentId || paymentIdIdentityKey(providerId, paymentId) !== paymentIdIdentityKey(providerId, expectedPaymentId)) {
    throw new DomainError('Courier returned a different payment ID than the one requested. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const canonicalId = preferredPaymentId(providerId, paymentId, expectedPaymentId);
  const status = normalizedIdentifier(snapshot.status);
  if (!status) throw new DomainError('Courier payment detail is missing its status. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  const statusLabel = normalizedIdentifier(snapshot.statusLabel);
  const createdAt = normalizedOptionalDate(snapshot.createdAt);
  const readyAt = normalizedOptionalDate(snapshot.readyAt);
  if (!Array.isArray(snapshot.consignments)) {
    throw new DomainError('Courier payment detail did not include its associated-order rows. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }

  const rows = snapshot.consignments.map((entry, index): CourierPaymentConsignment => {
    if (!entry || typeof entry !== 'object') {
      throw new DomainError(`Courier payment order row ${index + 1} is invalid. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    const consignmentId = normalizedIdentifier(entry.consignmentId);
    const invoice = normalizedIdentifier(entry.invoice);
    const trackingCode = normalizedIdentifier(entry.trackingCode);
    if ([consignmentId, invoice, trackingCode].some((identifier) => identifier !== null && identifier.length > 80)) {
      throw new DomainError(`Courier payment order row ${index + 1} contains an identifier longer than 80 characters. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    const reference = normalizedIdentifier(entry.reference) ?? invoice ?? consignmentId ?? trackingCode;
    if (!reference || reference.length > 80) {
      throw new DomainError(`Courier payment order row ${index + 1} has no usable reference. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    const rawTotalLot = normalizedIdentifier(entry.totalLot);
    const parsedTotalLot = rawTotalLot === null ? null : Number(rawTotalLot);
    const totalLot = parsedTotalLot !== null && Number.isInteger(parsedTotalLot) && parsedTotalLot > 0 ? parsedTotalLot : null;
    return {
      consignmentId,
      reference,
      invoice,
      trackingCode,
      trackingLink: normalizedIdentifier(entry.trackingLink),
      recipientName: normalizedIdentifier(entry.recipientName),
      recipientPhone: normalizedIdentifier(entry.recipientPhone),
      recipientAddress: normalizedIdentifier(entry.recipientAddress),
      totalLot,
      codAmount: normalizedOptionalMoney(entry.codAmount),
      exchange: normalizedIdentifier(entry.exchange),
      status: normalizedIdentifier(entry.status),
      note: normalizedIdentifier(entry.note),
      createdAt: normalizedOptionalDate(entry.createdAt),
      updatedAt: normalizedOptionalDate(entry.updatedAt),
      collectedAmount: normalizedMoney(entry.collectedAmount, `order row ${index + 1} collected amount`),
      deliveryCharge: normalizedMoney(entry.deliveryCharge, `order row ${index + 1} courier delivery charge`),
      codCharge: normalizedMoney(entry.codCharge, `order row ${index + 1} COD charge`),
      otherCharge: normalizedMoney(entry.otherCharge, `order row ${index + 1} other charge`),
      returnCharge: normalizedMoney(entry.returnCharge, `order row ${index + 1} return charge`),
    };
  });
  const refs = new Set<string>();
  const consignmentIds = new Set<string>();
  for (const row of rows) {
    if (refs.has(row.reference)) {
      throw new DomainError(`Courier payment detail contains duplicate reference ${row.reference}. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    refs.add(row.reference);
    if (isValidCourierConsignmentId(row.consignmentId)) {
      const key = row.consignmentId!.trim();
      if (consignmentIds.has(key)) {
        throw new DomainError(`Courier payment detail contains duplicate consignment ID ${row.consignmentId}. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
      }
      consignmentIds.add(key);
    }
  }

  const rawCount = snapshot.totalOrderCount;
  const totalOrderCount = rawCount === null || rawCount === undefined ? rows.length : Number(rawCount);
  if (!Number.isInteger(totalOrderCount) || totalOrderCount !== rows.length) {
    throw new DomainError('Courier payment detail order count does not match the associated-order rows. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const amount = normalizedMoney(snapshot.totalReceived ?? snapshot.amount, 'total received', false)!;
  const totalCollected = normalizedMoney(snapshot.totalCollected, 'total collected');
  const charges = normalizedMoney(snapshot.charges, 'payment-level charges');
  const total = normalizedMoney(snapshot.total, 'total');
  const paidAt = normalizedIdentifier(snapshot.paidAt);
  if (paidAt && !Number.isFinite(new Date(paidAt).getTime())) {
    throw new DomainError('Courier payment detail contains an invalid payment date. Nothing was changed.', 'PAYMENT_SNAPSHOT_INCOMPLETE');
  }
  const deliveryCharge = normalizedMoney(snapshot.deliveryCharge, 'batch courier delivery charge');
  const codCharge = normalizedMoney(snapshot.codCharge, 'COD charge');
  const otherCharge = normalizedMoney(snapshot.otherCharge, 'other courier charge');
  const returnCharge = normalizedMoney(snapshot.returnCharge, 'return charge');
  const validateCount = (value: number | null | undefined, field: string) => {
    if (value === null || value === undefined) return null;
    const count = Number(value);
    if (!Number.isInteger(count) || count < 0) {
      throw new DomainError(`Courier payment detail contains an invalid ${field}. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    return count;
  };
  const dueBills = validateCount(snapshot.dueBills, 'due-bill count');
  const paidBills = validateCount(snapshot.paidBills, 'paid-bill count');

  return {
    ...snapshot,
    paymentId: canonicalId,
    status,
    statusLabel,
    createdAt,
    readyAt,
    amount,
    totalReceived: amount,
    totalCollected,
    charges,
    total,
    totalOrderCount,
    dueBills,
    paidBills,
    deliveryCharge,
    codCharge,
    otherCharge,
    returnCharge,
    paidAt,
    consignments: rows,
  };
}

function apiPaymentLevelCollectedTotal(snapshot: CourierPaymentSnapshot): Prisma.Decimal | null {
  // Payment-level totals are owned by the Payment ID API. Never synthesize one
  // from consignment values when the batch total is absent.
  return snapshot.totalCollected === null || snapshot.totalCollected === undefined
    ? null
    : money(dec(snapshot.totalCollected));
}

function apiPaymentLevelChargeTotal(
  snapshot: CourierPaymentSnapshot,
  field: 'deliveryCharge' | 'codCharge' | 'otherCharge' | 'returnCharge',
): Prisma.Decimal | null {
  // These are batch-level fields only; per-consignment charges are projected
  // to the matched order independently and never backfill a missing batch total.
  return snapshot[field] === null || snapshot[field] === undefined
    ? null
    : money(dec(snapshot[field]));
}

/**
 * Reconciles one complete API row set. Invoice, order code, tracking code, equal
 * amounts and other identifiers are never used for automatic association.
 */
async function matchConsignments(
  tx: Tx,
  user: SessionUser,
  payment: { id: string; provider: string },
  consignments: CourierPaymentConsignment[],
): Promise<MatchOutcome> {
  const matched: string[] = [];
  const unmatched: UnmatchedConsignment[] = [];
  const seenOrderIds = new Set<string>();
  const expectedOrderIds = new Set<string>();
  const consignmentIds = [...new Set(consignments
    .map((consignment) => isValidCourierConsignmentId(consignment.consignmentId) ? consignment.consignmentId!.trim() : null)
    .filter((consignmentId): consignmentId is string => consignmentId !== null))];
  const matchingOrders = consignmentIds.length === 0 ? [] : await tx.order.findMany({
    where: { consignment: { is: { provider: payment.provider, consignmentId: { in: consignmentIds } } } },
    select: {
      id: true,
      code: true,
      storeId: true,
      customerCollectable: true,
      amountPaid: true,
      channel: true,
      settlementStatus: true,
      courierStatus: true,
      consignment: { select: { consignmentId: true } },
    },
  });
  const ordersByConsignmentId = new Map<string, typeof matchingOrders>();
  for (const order of matchingOrders) {
    const consignmentId = order.consignment?.consignmentId;
    if (!consignmentId) continue;
    ordersByConsignmentId.set(consignmentId, [...(ordersByConsignmentId.get(consignmentId) ?? []), order]);
  }

  for (const consignment of consignments) {
    const reference = consignment.reference.trim();
    const consignmentId = isValidCourierConsignmentId(consignment.consignmentId) ? consignment.consignmentId!.trim() : null;
    if (!consignmentId) {
      unmatched.push({ consignment, reason: 'No valid courier consignment ID was reported; automatic matching was skipped.' });
      continue;
    }

    const orders = ordersByConsignmentId.get(consignmentId) ?? [];
    if (orders.length > 1) {
      throw new DomainError(`Courier consignment ID ${consignmentId} belongs to more than one order. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    const order = orders[0];
    if (!order) {
      unmatched.push({ consignment, reason: 'No system order has this courier consignment ID.' });
      continue;
    }
    if (seenOrderIds.has(order.id)) {
      throw new DomainError(`The payment contains more than one consignment for order ${order.code}. Nothing was changed.`, 'PAYMENT_SNAPSHOT_INCOMPLETE');
    }
    seenOrderIds.add(order.id);

    if (order.channel === 'IN_STORE' || order.settlementStatus === 'NOT_APPLICABLE') {
      unmatched.push({ consignment, reason: 'Order is not eligible for courier settlement.' });
      continue;
    }

    const active = await tx.orderPaymentAssociation.findFirst({
      where: { orderId: order.id, isActive: true },
      select: {
        id: true,
        courierPaymentId: true,
        matchedBy: true,
        courierPayment: { select: { paymentId: true } },
        inStorePayment: { select: { reference: true } },
      },
    });
    if (active && active.courierPaymentId !== payment.id) {
      const owner = active.courierPayment?.paymentId ?? active.inStorePayment?.reference ?? 'another payment';
      unmatched.push({ consignment, reason: `Order is already associated with payment ${owner}.` });
      continue;
    }

    // If a previously matched consignment disappeared and later returns, revive
    // its original relationship and preserve its inclusion decision. Legacy
    // explicitly suppressed history remains suppressed unless migration revived it.
    const prior = active ? null : await tx.orderPaymentAssociation.findFirst({
      where: { orderId: order.id, courierPaymentId: payment.id, suppressAutomaticMatch: false },
      select: { id: true },
    });
    if (!active && !prior) {
      const suppressed = await tx.orderPaymentAssociation.findFirst({
        where: { orderId: order.id, courierPaymentId: payment.id, suppressAutomaticMatch: true },
        select: { id: true },
      });
      if (suppressed) {
        unmatched.push({ consignment, reason: 'This order was explicitly removed from the payment; automatic rematching remains suppressed.' });
        continue;
      }
    }

    // The reconciliation amount remains system-calculated. Store the provider's
    // normalized per-consignment collection separately from the order balance.
    const amount = amountDueToCourier(order.customerCollectable, order.amountPaid);
    const associationData = {
      activeOrderId: order.id,
      isActive: true,
      amount,
      courierCollectedAmount: consignment.collectedAmount === null ? null : dec(consignment.collectedAmount),
      matchedBy: 'AUTOMATIC',
      courierReference: reference,
      allocatedDelivery: consignment.deliveryCharge === null ? null : dec(consignment.deliveryCharge),
      allocatedCod: consignment.codCharge === null ? null : dec(consignment.codCharge),
      allocatedOther: consignment.otherCharge === null ? null : dec(consignment.otherCharge),
      allocatedReturn: consignment.returnCharge === null ? null : dec(consignment.returnCharge),
      suppressAutomaticMatch: false,
      actorId: user.id,
      actorName: user.name,
    };
    if (active) {
      await tx.orderPaymentAssociation.update({ where: { id: active.id }, data: associationData });
    } else if (prior) {
      await tx.orderPaymentAssociation.update({ where: { id: prior.id }, data: associationData });
    } else {
      await tx.orderPaymentAssociation.create({
        data: { ...associationData, orderId: order.id, courierPaymentId: payment.id },
      });
    }

    const orderProjection: Pick<Prisma.OrderUpdateInput, 'courierCollectedAmount' | 'courierDeductionDelivery'> = {};
    if (order.courierStatus === 'CANCELLED') {
      orderProjection.courierCollectedAmount = dec(0);
    } else if (consignment.collectedAmount !== null) {
      orderProjection.courierCollectedAmount = dec(consignment.collectedAmount);
    }
    if (consignment.deliveryCharge !== null) {
      orderProjection.courierDeductionDelivery = dec(consignment.deliveryCharge);
    }
    await syncOrderSettlement(tx, order.id, orderProjection);
    expectedOrderIds.add(order.id);
    matched.push(order.code);
  }

  // Every active association must still be backed by an exact current ID match.
  const activeAssociations = await tx.orderPaymentAssociation.findMany({
    where: { courierPaymentId: payment.id, isActive: true },
    select: { id: true, orderId: true },
  });
  for (const association of activeAssociations) {
    if (expectedOrderIds.has(association.orderId)) continue;
    await tx.orderPaymentAssociation.update({
      where: { id: association.id },
      data: {
        isActive: false,
        activeOrderId: null,
        replacedAt: new Date(),
        replacedReason: 'Removed by courier payment resync: no longer reported with an exact consignment ID.',
        actorId: null,
        actorName: 'System',
        suppressAutomaticMatch: false,
      },
    });
    await syncOrderSettlement(tx, association.orderId);
  }

  return { matched, unmatched };
}

/** Read the latest saved unmatched snapshot without refreshing provider data on page load. */
export async function getCourierPaymentReconciliationDetails(paymentId: string): Promise<{
  matchedCount: number;
  totalOrderCount: number | null;
  hasSavedSnapshot: boolean;
  unmatchedRows: UnmatchedPaymentReference[];
  error: string | null;
}> {
  const stored = await prisma.courierPayment.findUnique({
    where: { id: paymentId },
    select: {
      provider: true,
      matchedOrderCount: true,
      totalOrderCount: true,
      unmatchedOrderCount: true,
      unmatchedRows: true,
      accountingStatus: true,
    },
  });
  if (!stored) throw new NotFoundError('Courier payment');
  const unmatchedRows = parsePersistedUnmatchedRows(stored.unmatchedRows);
  let error: string | null = null;
  if (stored.accountingStatus === 'ACCOUNTED') {
    error = 'This payment is Accounted; only its saved unmatched details are shown and they cannot be refreshed.';
  } else if (stored.provider === 'manual') {
    error = 'This payment was entered manually and has no courier payment detail snapshot.';
  } else if ((stored.unmatchedOrderCount ?? 0) > 0 && unmatchedRows.length === 0) {
    error = 'Unmatched details were not saved for this older payment. Resync to fetch and save the current courier details.';
  } else if (stored.unmatchedRows === null && stored.totalOrderCount === null) {
    error = 'Courier detail has not been synchronized yet. Resync to fetch and save unmatched details.';
  }
  return {
    matchedCount: stored.matchedOrderCount ?? 0,
    totalOrderCount: stored.totalOrderCount,
    hasSavedSnapshot: stored.unmatchedRows !== null,
    unmatchedRows,
    error,
  };
}

/**
 * Projects only explicit per-consignment collection and delivery values, then
 * derives settlement from the exact active association. Batch totals and other
 * API fields stay on the payment/association; courier collection never populates
 * the order's separate collectedAmount field.
 */
async function syncOrderSettlement(
  tx: Tx,
  orderId: string,
  orderProjection: Pick<Prisma.OrderUpdateInput, 'courierCollectedAmount' | 'courierDeductionDelivery'> = {},
): Promise<void> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { customerCollectable: true, amountPaid: true, channel: true, settlementStatus: true, collectedAmount: true },
  });
  const association = await tx.orderPaymentAssociation.findFirst({
    where: { orderId, isActive: true },
    select: {
      amount: true,
      courierCollectedAmount: true,
      courierPaymentId: true,
      allocatedDelivery: true,
      allocatedCod: true,
      allocatedOther: true,
      allocatedReturn: true,
    },
  });

  if (order.channel === 'IN_STORE') {
    await tx.order.update({
      where: { id: orderId },
      data: {
        collectedAmount: order.amountPaid ?? order.collectedAmount ?? dec(0),
        courierDeductionDelivery: null,
        courierDeductionCod: null,
        courierDeductionOther: null,
        courierDeductionReturn: null,
        version: { increment: 1 },
      },
    });
    await recalculateOrderFinancials(tx, orderId);
    return;
  }

  const totalCollected = money(dec(order.collectedAmount ?? order.amountPaid ?? 0));
  const collectable = money(dec(order.customerCollectable));
  // Exact consignment matching is the system's settlement event. Only the
  // explicitly reported per-consignment collection and delivery fields supplied
  // above are projected; API batch totals are never distributed to this order.
  const settlement = association?.courierPaymentId
    ? 'SETTLED'
    : totalCollected.greaterThanOrEqualTo(collectable)
      ? 'SETTLED'
      : totalCollected.greaterThan(0)
        ? 'IN_PAYMENT'
        : 'UNSETTLED';

  await tx.order.update({
    where: { id: orderId },
    data: {
      ...orderProjection,
      settlementStatus: settlement,
      version: { increment: 1 },
    },
  });
  await recalculateOrderFinancials(tx, orderId);
}

export type SyncPaymentsResult = {
  newCount: number;
  updatedCount: number;
  unmatchedCount: number;
  failed: Array<{ reference: string; reason: string }>;
  provider: string;
  /** False means one detail was missing/invalid and the entire sync wrote nothing. */
  applied: boolean;
};

type UnmatchedPaymentReference = CourierPaymentUnmatchedRow;

function jsonString(value: Prisma.JsonValue | undefined): string | null {
  return typeof value === 'string' ? value : null;
}

function parsePersistedUnmatchedRows(value: Prisma.JsonValue | null): UnmatchedPaymentReference[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return [];
    return [{
      invoice: jsonString(entry.invoice),
      consignmentId: jsonString(entry.consignmentId),
      customerName: jsonString(entry.customerName),
      customerPhone: jsonString(entry.customerPhone),
      codAmount: jsonString(entry.codAmount),
      collectedAmount: jsonString(entry.collectedAmount),
      deliveryCharge: jsonString(entry.deliveryCharge),
      codCharge: jsonString(entry.codCharge),
      totalReceived: jsonString(entry.totalReceived),
      reason: jsonString(entry.reason) ?? 'No unmatched reason was saved.',
    }];
  });
}

function toUnmatchedPaymentReference(consignment: CourierPaymentConsignment, reason: string): UnmatchedPaymentReference {
  const totalReceived = consignment.collectedAmount === null
    || consignment.deliveryCharge === null
    || consignment.codCharge === null
    ? null
    : money(dec(consignment.collectedAmount).minus(consignment.deliveryCharge).minus(consignment.codCharge)).toFixed(2);
  return {
    invoice: consignment.invoice,
    consignmentId: consignment.consignmentId,
    customerName: consignment.recipientName ?? null,
    customerPhone: consignment.recipientPhone ?? null,
    codAmount: consignment.codAmount ?? null,
    collectedAmount: consignment.collectedAmount,
    deliveryCharge: consignment.deliveryCharge,
    codCharge: consignment.codCharge,
    totalReceived,
    reason,
  };
}

type SnapshotApplyResult = {
  id: string;
  created: boolean;
  unmatched: number;
  matched: number;
  matchedOrders: string[];
  unmatchedRows: UnmatchedPaymentReference[];
};

/** Lock exact-match system orders before the payment row to serialize association changes safely. */
async function lockOrdersForPaymentSnapshots(
  tx: Tx,
  providerId: string,
  snapshots: CourierPaymentSnapshot[],
): Promise<string[]> {
  const consignmentIds = [...new Set(snapshots.flatMap((snapshot) => snapshot.consignments)
    .map((consignment) => isValidCourierConsignmentId(consignment.consignmentId) ? consignment.consignmentId!.trim() : null)
    .filter((consignmentId): consignmentId is string => consignmentId !== null))];
  const [orders, existingPayments] = await Promise.all([
    consignmentIds.length === 0
      ? Promise.resolve([])
      : tx.order.findMany({
        where: { consignment: { is: { provider: providerId, consignmentId: { in: consignmentIds } } } },
        select: { id: true },
      }),
    Promise.all(snapshots.map((snapshot) => findPaymentBySnapshotId(tx, providerId, snapshot.paymentId))),
  ]);
  const paymentIds = [...new Set(existingPayments.filter((payment) => payment !== null).map((payment) => payment.id))].sort();
  const existingAssociations = paymentIds.length === 0
    ? []
    : await tx.orderPaymentAssociation.findMany({
      where: { courierPaymentId: { in: paymentIds }, isActive: true },
      select: { orderId: true },
    });
  const orderIds = [...new Set([
    ...orders.map((order) => order.id),
    ...existingAssociations.map((association) => association.orderId),
  ])].sort();
  // Matching a new snapshot may also remove associations that disappeared from
  // the provider response, so lock both exact-ID matches and currently-linked
  // orders in one stable order before taking any payment-row locks.
  for (const orderId of orderIds) await lockOrderRow(tx, orderId);
  return paymentIds;
}

async function lockExistingPaymentRowsForSnapshots(tx: Tx, paymentIds: string[]): Promise<void> {
  for (const paymentId of [...paymentIds].sort()) {
    if (!(await lockCourierPaymentRow(tx, paymentId))) throw new NotFoundError('Courier payment');
  }
}

/** Writes a validated provider snapshot and its order reconciliation in one transaction. */
async function applyProviderSnapshot(
  tx: Tx,
  user: SessionUser,
  providerId: string,
  snapshot: CourierPaymentSnapshot,
  ordersAlreadyLocked = false,
): Promise<SnapshotApplyResult> {
  if (!ordersAlreadyLocked) await lockOrdersForPaymentSnapshots(tx, providerId, [snapshot]);
  const existing = await findPaymentBySnapshotId(tx, providerId, snapshot.paymentId);
  if (existing) {
    const accountingStatus = await lockCourierPaymentRow(tx, existing.id);
    if (!accountingStatus) throw new NotFoundError('Courier payment');
    if (accountingStatus === 'ACCOUNTED') {
      throw new DomainError('This courier payment is Accounted and locked. Resync would change historical financial data.', 'ACCOUNTED_RECORD_LOCKED');
    }
  }
  const paymentId = existing
    ? preferredPaymentId(providerId, existing.paymentId, snapshot.paymentId)
    : snapshot.paymentId;
  const apiTotalCollected = apiPaymentLevelCollectedTotal(snapshot);
  const apiTotalReceived = money(dec(snapshot.totalReceived ?? snapshot.amount));
  const effectiveTotalReceived = apiTotalReceived;
  const data: Prisma.CourierPaymentUpdateInput = {
    paymentId,
    status: toPaymentStatus(snapshot.status),
    apiStatus: snapshot.status,
    apiStatusLabel: snapshot.statusLabel ?? null,
    apiCreatedAt: snapshot.createdAt ? new Date(snapshot.createdAt) : null,
    apiReadyAt: snapshot.readyAt ? new Date(snapshot.readyAt) : null,
    method: snapshot.method ?? null,
    paidAt: snapshot.paidAt ? new Date(snapshot.paidAt) : null,
    amount: effectiveTotalReceived,
    apiTotalCollected,
    apiTotalReceived,
    apiCharges: snapshot.charges === null || snapshot.charges === undefined ? null : dec(snapshot.charges),
    totalOrderCount: snapshot.totalOrderCount ?? snapshot.consignments.length,
    deliveryCharge: apiPaymentLevelChargeTotal(snapshot, 'deliveryCharge'),
    codCharge: apiPaymentLevelChargeTotal(snapshot, 'codCharge'),
    otherCharge: apiPaymentLevelChargeTotal(snapshot, 'otherCharge'),
    returnCharge: apiPaymentLevelChargeTotal(snapshot, 'returnCharge'),
    paidBills: snapshot.paidBills,
    dueBills: snapshot.dueBills ?? null,
    isVerified: true,
    verificationError: null,
  };
  const payment = existing
    ? await tx.courierPayment.update({ where: { id: existing.id }, data, select: { id: true } })
    : await tx.courierPayment.create({
        data: {
          ...(data as Prisma.CourierPaymentCreateInput),
          provider: providerId,
          paymentId,
          unallocatedAmount: effectiveTotalReceived,
        },
        select: { id: true },
      });

  const match = await matchConsignments(tx, user, { id: payment.id, provider: providerId }, snapshot.consignments);
  await refreshCourierPaymentMatchCounts(tx, payment.id, match.unmatched.length);
  await recomputePaymentTotals(tx, payment.id);
  await refreshCourierPaymentSummary(tx, payment.id);
  const unmatchedRows = match.unmatched.map(({ consignment, reason }) => toUnmatchedPaymentReference(consignment, reason));
  await tx.courierPayment.update({
    where: { id: payment.id },
    data: { unmatchedRows: unmatchedRows as Prisma.InputJsonValue },
  });
  return {
    id: payment.id,
    created: !existing,
    unmatched: match.unmatched.length,
    matched: match.matched.length,
    matchedOrders: match.matched,
    unmatchedRows,
  };
}

/** Persists one provider snapshot, creating or updating by provider + payment id. */
async function upsertPaymentFromProvider(
  user: SessionUser,
  providerId: string,
  snapshot: CourierPaymentSnapshot,
  expectedPaymentId: string,
): Promise<SnapshotApplyResult> {
  const validated = validatePaymentSnapshot(providerId, snapshot, expectedPaymentId);
  try {
    return await withTransaction((tx) => applyProviderSnapshot(tx, user, providerId, validated));
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ConflictError('The payment could not be resynced because this order is already linked to another courier payment. Nothing was changed.');
    }
    throw error;
  }
}

/**
 * Fetches and validates every detail first, then commits the whole provider sync
 * as one transaction. A single failed/incomplete detail leaves every payment and
 * order exactly as it was before the run.
 */
export async function syncCourierPayments(user: SessionUser, providerId: string): Promise<SyncPaymentsResult> {
  providerId = providerId.trim().toLowerCase();
  const { provider, credentials, supportsPayments } = await paymentProviderFor(providerId);
  if (!supportsPayments) {
    throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');
  }
  if (!provider.isConfigured(credentials)) {
    throw new ValidationError(`${provider.info.name} is not configured yet. Add its credentials in courier settings.`);
  }

  let summaries: CourierPaymentSummary[];
  try {
    summaries = await listCourierPaymentSummaries(provider, credentials);
    if (!Array.isArray(summaries)) throw new Error('The courier returned an invalid payment list.');
  } catch (error) {
    throw new DomainError(
      `Could not reach ${provider.info.name}: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was imported.`,
      'COURIER_UNAVAILABLE',
    );
  }

  const failed: SyncPaymentsResult['failed'] = [];
  const snapshots: CourierPaymentSnapshot[] = [];
  const seenIds = new Set<string>();
  for (const summary of summaries) {
    const requestedId = normalizedIdentifier(summary?.paymentId);
    if (!requestedId) {
      failed.push({ reference: '(missing payment ID)', reason: 'The courier payment list contains an item without a payment ID.' });
      continue;
    }
    const canonicalId = canonicalPaymentId(providerId, requestedId);
    const identityKey = paymentIdIdentityKey(providerId, canonicalId);
    if (seenIds.has(identityKey)) {
      failed.push({ reference: canonicalId, reason: 'The courier payment list contains a duplicate payment ID.' });
      continue;
    }
    seenIds.add(identityKey);
    try {
      const snapshot = await fetchPaymentFromAdapter(provider, credentials, requestedId);
      snapshots.push(validatePaymentSnapshot(providerId, snapshot, canonicalId));
    } catch (error) {
      failed.push({ reference: canonicalId, reason: error instanceof Error ? error.message : 'Unknown error' });
    }
  }

  if (failed.length > 0) {
    const result: SyncPaymentsResult = { newCount: 0, updatedCount: 0, unmatchedCount: 0, failed, provider: providerId, applied: false };
    await recordActivity(prisma, user, {
      module: 'payments',
      action: 'COURIER_PAYMENTS_SYNC_FAILED',
      entityType: 'CourierPayment',
      entityId: null,
      entityRef: providerId,
      afterData: { applied: false, failed: failed.length },
    });
    return result;
  }

  try {
    return await withTransaction(async (tx) => {
      // Lock every exact-match order in one globally sorted pass before locking
      // any payment row; this prevents cross-payment deadlocks during batch sync.
      const existingPaymentIds = await lockOrdersForPaymentSnapshots(tx, providerId, snapshots);
      await lockExistingPaymentRowsForSnapshots(tx, existingPaymentIds);
      let newCount = 0;
      let updatedCount = 0;
      let unmatchedCount = 0;
      for (const snapshot of snapshots) {
        const imported = await applyProviderSnapshot(tx, user, providerId, snapshot, true);
        if (imported.created) newCount += 1;
        else updatedCount += 1;
        unmatchedCount += imported.unmatched;
      }
      await recordActivity(tx, user, {
        module: 'payments',
        action: 'COURIER_PAYMENTS_SYNCED',
        entityType: 'CourierPayment',
        entityId: null,
        entityRef: providerId,
        afterData: { new: newCount, updated: updatedCount, unmatched: unmatchedCount, failed: 0, applied: true },
      });
      return { newCount, updatedCount, unmatchedCount, failed: [], provider: providerId, applied: true };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ConflictError('The courier payment sync conflicted with another active order association. Nothing was changed.');
    }
    throw error;
  }
}

/**
 * Add a payment by courier ID. Complete API details are applied atomically; if an
 * initial lookup fails, a new unverified shell is retained for later verification.
 */
export async function importCourierPayment(
  user: SessionUser,
  input: { provider: string; paymentId: string },
): Promise<{ id: string; verified: boolean; message: string }> {
  const providerId = input.provider.trim().toLowerCase();
  const { provider, credentials, supportsPayments } = await paymentProviderFor(providerId);
  const requestedId = canonicalPaymentId(provider.info.id, input.paymentId);
  let snapshot: CourierPaymentSnapshot | null = null;
  let failure: string | null = null;

  if (!supportsPayments) {
    failure = `${provider.info.name} does not expose a payment API.`;
  } else if (!provider.isConfigured(credentials)) {
    failure = `${provider.info.name} is not configured yet.`;
  } else {
    try {
      snapshot = validatePaymentSnapshot(provider.info.id, await fetchPaymentFromAdapter(provider, credentials, requestedId), requestedId);
    } catch (error) {
      failure = error instanceof Error ? error.message : 'The courier could not be reached.';
    }
  }

  if (snapshot) {
    const imported = await upsertPaymentFromProvider(user, provider.info.id, snapshot, requestedId);
    await recordActivity(prisma, user, {
      module: 'payments',
      action: 'COURIER_PAYMENT_IMPORTED',
      entityType: 'CourierPayment',
      entityId: imported.id,
      entityRef: `${provider.info.id}/${requestedId}`,
      afterData: { source: 'api', unmatched: imported.unmatched, matched: imported.matched },
    });
    return { id: imported.id, verified: true, message: 'Payment details and associated orders were fetched from the courier.' };
  }

  const existing = await findPaymentBySnapshotId(prisma, provider.info.id, requestedId);
  if (existing) {
    throw new ConflictError(`This payment already exists. The courier lookup failed, so its existing data was left unchanged${failure ? ` (${failure})` : ''}.`);
  }

  let payment: { id: string };
  try {
    payment = await withTransaction(async (tx) => {
      const duplicate = await findPaymentBySnapshotId(tx, provider.info.id, requestedId);
      if (duplicate) throw new ConflictError('This courier payment has already been recorded.');
      return tx.courierPayment.create({
        data: {
          provider: provider.info.id,
          paymentId: requestedId,
          status: 'UNVERIFIED',
          amount: dec(0),
          isVerified: false,
          verificationError: 'Could not fetch a complete payment detail. Verify it again when the courier API is available.',
        },
        select: { id: true },
      });
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ConflictError('This courier payment has already been recorded.');
    throw error;
  }
  await recordActivity(prisma, user, {
    module: 'payments',
    action: 'COURIER_PAYMENT_UNVERIFIED',
    entityType: 'CourierPayment',
    entityId: payment.id,
    entityRef: `${provider.info.id}/${requestedId}`,
    reason: failure,
    afterData: { source: 'manual', detailsFetched: false },
  });
  return { id: payment.id, verified: false, message: 'Could not fetch complete details. The payment reference was saved as unverified; no partial API data was applied.' };
}

/** Verify retries retrieval for an unverified payment (spec 12.3). */
export async function verifyCourierPayment(user: SessionUser, paymentId: string): Promise<{ verified: boolean; message: string }> {
  const payment = await prisma.courierPayment.findUnique({ where: { id: paymentId }, select: { id: true, provider: true, paymentId: true } });
  if (!payment) throw new NotFoundError('Courier payment');
  const { provider, credentials, supportsPayments } = await paymentProviderFor(payment.provider);
  if (!supportsPayments) throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');
  if (!provider.isConfigured(credentials)) throw new ValidationError(`${provider.info.name} is not configured yet.`);
  const requestedId = canonicalPaymentId(provider.info.id, payment.paymentId);
  let snapshot: CourierPaymentSnapshot;
  try {
    snapshot = await fetchPaymentFromAdapter(provider, credentials, requestedId);
  } catch (error) {
    throw new DomainError(`Could not verify with ${provider.info.name}: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was changed.`, 'COURIER_UNAVAILABLE');
  }
  const imported = await upsertPaymentFromProvider(user, provider.info.id, snapshot, requestedId);
  await recordActivity(prisma, user, {
    module: 'payments',
    action: 'COURIER_PAYMENT_VERIFIED',
    entityType: 'CourierPayment',
    entityId: imported.id,
    entityRef: `${payment.provider}/${payment.paymentId}`,
  });
  return { verified: true, message: 'Verified with the courier.' };
}

/** Manual, atomic refresh of a payment and its latest associated-order details. */
export async function resyncCourierPayment(
  user: SessionUser,
  paymentId: string,
): Promise<{
  id: string;
  matched: number;
  unmatched: number;
  totalOrderCount: number;
  matchedOrders: string[];
  unmatchedRows: UnmatchedPaymentReference[];
}> {
  const payment = await prisma.courierPayment.findUnique({ where: { id: paymentId }, select: { id: true, provider: true, paymentId: true } });
  if (!payment) throw new NotFoundError('Courier payment');
  const { provider, credentials, supportsPayments } = await paymentProviderFor(payment.provider);
  if (!supportsPayments) throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');
  if (!provider.isConfigured(credentials)) throw new ValidationError(`${provider.info.name} is not configured yet.`);
  const requestedId = canonicalPaymentId(provider.info.id, payment.paymentId);

  let snapshot: CourierPaymentSnapshot;
  try {
    snapshot = await fetchPaymentFromAdapter(provider, credentials, requestedId);
  } catch (error) {
    throw new DomainError(`Could not resync with ${provider.info.name}: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was changed.`, 'COURIER_UNAVAILABLE');
  }
  const imported = await upsertPaymentFromProvider(user, provider.info.id, snapshot, requestedId);
  await recordActivity(prisma, user, {
    module: 'payments',
    action: 'COURIER_PAYMENT_RESYNCED',
    entityType: 'CourierPayment',
    entityId: imported.id,
    entityRef: `${payment.provider}/${payment.paymentId}`,
    afterData: {
      matched: imported.matched,
      unmatched: imported.unmatched,
      totalOrderCount: snapshot.totalOrderCount ?? snapshot.consignments.length,
    },
  });
  return {
    id: imported.id,
    matched: imported.matched,
    unmatched: imported.unmatched,
    totalOrderCount: snapshot.totalOrderCount ?? snapshot.consignments.length,
    matchedOrders: imported.matchedOrders,
    unmatchedRows: imported.unmatchedRows,
  };
}
