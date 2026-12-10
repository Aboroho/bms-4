import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { dec, money, sum } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import type { SessionUser } from '@/lib/auth/session';
import type { CourierPaymentInput } from '@/features/payments/schemas';
import { getProvider, providerCredentials } from '@/integrations/courier';
import type { CourierCredentials, CourierPaymentConsignment, CourierPaymentSnapshot, CourierPaymentSummary, CourierProvider } from '@/integrations/courier/types';

/**
 * Courier settlement.
 *
 * A courier pays in batches: one transfer covers many orders, and it never
 * matches the order totals exactly because the courier keeps its delivery and
 * COD charges. The batch is recorded once, then each order inside it is matched
 * with the amount the courier actually paid for that order. Matching an order
 * moves its settlement dimension to IN_PAYMENT; reaching the collectable total
 * moves it to SETTLED. The internal and courier dimensions are untouched.
 */

const PAYMENT_SELECT = {
  id: true,
  provider: true,
  paymentId: true,
  status: true,
  method: true,
  dueBills: true,
  paidBills: true,
  verificationError: true,
  paidAt: true,
  amount: true,
  deliveryCharge: true,
  codCharge: true,
  otherCharge: true,
  returnCharge: true,
  allocatedDeductions: true,
  unallocatedAmount: true,
  isVerified: true,
  createdAt: true,
} satisfies Prisma.CourierPaymentSelect;

export type CourierPaymentRow = Prisma.CourierPaymentGetPayload<{ select: typeof PAYMENT_SELECT }>;

export async function recordCourierPayment(user: SessionUser, input: CourierPaymentInput): Promise<{ id: string }> {
  const amount = money(dec(input.amount));
  if (!amount.greaterThan(0)) throw new ValidationError('Enter the amount the courier actually paid.', { amount: ['Must be greater than zero'] });
  const deductions = sum([input.deliveryCharge, input.codCharge, input.otherCharge, input.returnCharge]);
  if (deductions.greaterThan(amount)) {
    throw new ValidationError('Deductions cannot exceed the amount received.', { amount: ['Deductions are larger than the payment'] });
  }

  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'courier-payment.create');
    const existing = await tx.courierPayment.findUnique({ where: { provider_paymentId: { provider: input.provider, paymentId: input.paymentId } }, select: { id: true } });
    if (existing) throw new ConflictError('This courier payment has already been recorded.', { paymentId: input.paymentId });

    const payment = await tx.courierPayment.create({
      data: {
        provider: input.provider,
        paymentId: input.paymentId,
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
      entityRef: `${input.provider}/${input.paymentId}`,
      reason: input.note ?? null,
      afterData: { amount: amount.toString(), deductions: deductions.toString() },
    });
    return payment;
  });
}

/**
 * Matches one order against a payment batch. The order's own settlement state is
 * derived from how much has been matched so far, so partial matches are normal:
 * the courier may pay an order across two batches.
 */
export async function allocatePayment(user: SessionUser, input: { paymentId: string; orderId: string; amount: string; note?: string | null }): Promise<void> {
  const amount = money(dec(input.amount));
  if (!amount.greaterThan(0)) throw new ValidationError('Enter the amount matched to this order.', { amount: ['Must be greater than zero'] });

  await withTransaction(async (tx) => {
    const payment = await tx.courierPayment.findUnique({
      where: { id: input.paymentId },
      select: { id: true, provider: true, paymentId: true, amount: true, status: true },
    });
    if (!payment) throw new NotFoundError('Courier payment');
    if (payment.status === 'CANCELLED_PAYMENT') throw new DomainError('A cancelled payment cannot be matched.', 'PAYMENT_CANCELLED');

    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { id: true, code: true, storeId: true, customerCollectable: true, courierStatus: true, settlementStatus: true },
    });
    if (!order) throw new NotFoundError('Order');
    if (order.settlementStatus === 'NOT_APPLICABLE') throw new DomainError('This order is marked not applicable for settlement.', 'NOT_APPLICABLE');

    // Check the batch first: an amount bigger than what is left in the transfer
    // is a settlement problem even when the order also happens to owe it.
    const paymentOpen = await paymentOpenAmount(tx, payment.id, payment.amount);
    if (amount.greaterThan(paymentOpen)) {
      throw new DomainError(`Only ${paymentOpen.toFixed(2)} of this courier payment is still unmatched.`, 'PAYMENT_EXHAUSTED');
    }
    const open = await openAmountOf(tx, order.id, order.customerCollectable);
    if (amount.greaterThan(open)) {
      throw new DomainError(`That is more than the order still owes: ${open.toFixed(2)} remains open.`, 'OVER_ALLOCATION');
    }

    await tx.orderPaymentAssociation.create({
      data: {
        orderId: order.id,
        courierPaymentId: payment.id,
        amount,
        allocationNote: input.note ?? null,
        actorId: user.id,
        actorName: user.name,
      },
    });

    const matched = await matchedAmountOf(tx, order.id);
    const nextSettlement = matched.greaterThanOrEqualTo(money(order.customerCollectable)) ? 'SETTLED' : 'IN_PAYMENT';
    await tx.order.update({
      where: { id: order.id },
      data: {
        settlementStatus: nextSettlement,
        ...(nextSettlement === 'SETTLED' ? { collectedAmount: matched } : {}),
        version: { increment: 1 },
      },
    });
    await recomputePaymentTotals(tx, payment.id);
    await recordActivity(tx, user, {
      module: 'payments',
      action: 'PAYMENT_MATCHED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.note ?? null,
      beforeData: { settlement: order.settlementStatus },
      afterData: { settlement: nextSettlement, matched: matched.toString(), payment: `${payment.provider}/${payment.paymentId}` },
    });
  });
}

/** Reverses a match — the courier corrected the statement, or it was a mistake. */
export async function unallocatePayment(user: SessionUser, input: { associationId: string; reason: string }): Promise<void> {
  await withTransaction(async (tx) => {
    const association = await tx.orderPaymentAssociation.findUnique({
      where: { id: input.associationId },
      select: { id: true, amount: true, isActive: true, orderId: true, courierPaymentId: true, order: { select: { code: true, storeId: true, customerCollectable: true } } },
    });
    if (!association) throw new NotFoundError('Payment match');
    if (!association.isActive) throw new DomainError('This match was already reversed.', 'ALREADY_REVERSED');

    await tx.orderPaymentAssociation.update({
      where: { id: association.id },
      data: { isActive: false, replacedAt: new Date(), replacedReason: input.reason, actorId: user.id, actorName: user.name },
    });

    const matched = await matchedAmountOf(tx, association.orderId);
    const settlement = matched.isZero() ? 'UNSETTLED' : matched.greaterThanOrEqualTo(money(association.order.customerCollectable)) ? 'SETTLED' : 'IN_PAYMENT';
    await tx.order.update({
      where: { id: association.orderId },
      data: { settlementStatus: settlement, collectedAmount: matched, version: { increment: 1 } },
    });
    await recomputePaymentTotals(tx, association.courierPaymentId);
    await recordActivity(tx, user, {
      module: 'payments',
      action: 'PAYMENT_UNMATCHED',
      entityType: 'Order',
      entityId: association.orderId,
      entityRef: association.order.code,
      storeId: association.order.storeId,
      reason: input.reason,
      beforeData: { matched: association.amount.toString() },
      afterData: { settlement, matched: matched.toString() },
    });
  });
}

/**
 * Recomputes the derived totals on a batch after any match change.
 *
 * Verification is a separate fact: it means the courier confirmed the payment,
 * not that some order has been matched to it. Older code conflated the two, which
 * made every freshly synced batch look unverified and every matched one verified.
 */
async function recomputePaymentTotals(tx: Tx, paymentId: string): Promise<void> {
  const payment = await tx.courierPayment.findUniqueOrThrow({ where: { id: paymentId }, select: { amount: true } });
  const active = await tx.orderPaymentAssociation.aggregate({ where: { courierPaymentId: paymentId, isActive: true }, _sum: { amount: true } });
  const allocated = money(dec(active._sum.amount ?? 0));
  const remaining = money(dec(payment.amount).minus(allocated));
  await tx.courierPayment.update({
    where: { id: paymentId },
    data: { unallocatedAmount: remaining.lessThan(0) ? dec(0) : remaining },
  });
}

async function matchedAmountOf(tx: Tx, orderId: string) {
  const result = await tx.orderPaymentAssociation.aggregate({ where: { orderId, isActive: true }, _sum: { amount: true } });
  return money(dec(result._sum.amount ?? 0));
}

async function openAmountOf(tx: Tx, orderId: string, collectable: Prisma.Decimal | string | number) {
  const matched = await matchedAmountOf(tx, orderId);
  return money(dec(collectable).minus(matched));
}

async function paymentOpenAmount(tx: Tx, paymentId: string, amount: Prisma.Decimal | string | number) {
  const active = await tx.orderPaymentAssociation.aggregate({ where: { courierPaymentId: paymentId, isActive: true }, _sum: { amount: true } });
  return money(dec(amount).minus(dec(active._sum.amount ?? 0)));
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
        { unmatchedRecords: { some: { resolvedAt: null } } },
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
    conditions.push({ OR: [{ unmatchedRecords: { some: { resolvedAt: null } } }, { unallocatedAmount: { gt: 0 } }] });
  } else if (matching === 'matched') {
    conditions.push({ associations: { some: { isActive: true } }, unmatchedRecords: { none: { resolvedAt: null } } });
  }
  // A discrepancy is a money fact, so it is checked in memory rather than in SQL:
  // the courier collected one figure per order and paid another in the batch.
  const discrepancyOnly = params.discrepancy?.toLowerCase() === 'any';
  if (params.q) {
    conditions.push({
      OR: [
        { paymentId: { contains: params.q } },
        { provider: { contains: params.q } },
        { associations: { some: { order: { code: { contains: params.q } } } } },
        { associations: { some: { order: { consignment: { is: { consignmentId: { contains: params.q } } } } } } },
        { unmatchedRecords: { some: { reference: { contains: params.q } } } },
      ],
    });
  }
  const where: Prisma.CourierPaymentWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const hasDiscrepancy = (row: { associations: Array<{ amount: Prisma.Decimal; order: { customerCollectable: Prisma.Decimal } }> }) =>
    row.associations.some((entry) => !entry.amount.equals(entry.order.customerCollectable));
  const [rows, dbTotal, totals] = await Promise.all([
    prisma.courierPayment.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        ...PAYMENT_SELECT,
        _count: { select: { associations: { where: { isActive: true } }, unmatchedRecords: { where: { resolvedAt: null } } } },
        unmatchedRecords: { where: { resolvedAt: null }, select: { id: true } },
        associations: {
          where: { isActive: true },
          select: { amount: true, allocatedDeduction: true, order: { select: { code: true, customerCollectable: true, settlementStatus: true, courierStatus: true } } },
        },
      },
    }).then((rows) => (discrepancyOnly ? rows.filter(hasDiscrepancy) : rows)),
    prisma.courierPayment.count({ where }),
    prisma.courierPayment.aggregate({ where, _sum: { amount: true, unallocatedAmount: true, returnCharge: true } }),
  ]);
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
          { unmatchedRecords: { some: { resolvedAt: null } } },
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
  unmatchedRecords?: Array<unknown>;
  associations?: Array<{ amount: Prisma.Decimal | number | string; order: { customerCollectable: Prisma.Decimal | number | string; settlementStatus: string } }>;
}): Array<'Unmatched' | 'Discrepancy' | 'Unverified'> {
  const warnings: Array<'Unmatched' | 'Discrepancy' | 'Unverified'> = [];
  if ((payment.unmatchedRecords?.length ?? 0) > 0) warnings.push('Unmatched');
  if (!payment.isVerified || payment.status === 'UNVERIFIED' || payment.verificationError) warnings.push('Unverified');
  // A discrepancy is the courier paying something other than what the order owes.
  const differs = (payment.associations ?? []).some((entry) => !dec(entry.amount).equals(dec(entry.order.customerCollectable)));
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
          allocatedDeduction: true,
          allocatedDelivery: true,
          allocatedCod: true,
          allocatedOther: true,
          allocatedReturn: true,
          matchedBy: true,
          allocationNote: true,
          actorName: true,
          createdAt: true,
          order: {
            select: {
              id: true,
              code: true,
              customerName: true,
              customerCollectable: true,
              collectedAmount: true,
              courierStatus: true,
              settlementStatus: true,
              consignment: { select: { consignmentId: true, trackingCode: true } },
            },
          },
        },
      },
      unmatchedRecords: { where: { resolvedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true, reference: true, collectedAmount: true, deliveryCharge: true, codCharge: true, otherCharge: true } },
    },
  });
  if (!payment) throw new NotFoundError('Courier payment');
  const replaced = await prisma.orderPaymentAssociation.findMany({
    where: { courierPaymentId: id, isActive: false },
    orderBy: { replacedAt: 'desc' },
    select: { id: true, replacedAt: true, replacedReason: true, actorName: true, order: { select: { id: true, code: true } } },
  });
  return { ...payment, replaced };
}

/** Unsettled delivered orders, the usual candidates for a new batch. */
export async function matchableOrders(q?: string, limit = 25) {
  const orders = await prisma.order.findMany({
    where: {
      courierStatus: { in: ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED'] },
      settlementStatus: { in: ['UNSETTLED', 'IN_PAYMENT'] },
      ...(q ? { OR: [{ code: { contains: q } }, { customerName: { contains: q } }, { customerPhone: { contains: q } }] } : {}),
    },
    orderBy: { deliveredAt: 'desc' },
    take: limit,
    select: { id: true, code: true, customerName: true, customerPhone: true, customerCollectable: true, settlementStatus: true, courierStatus: true },
  });
  if (orders.length === 0) return [];
  // How much of each order has already been matched, so the dialog can offer the
  // remaining amount instead of the full collectable.
  const matched = await prisma.orderPaymentAssociation.groupBy({
    by: ['orderId'],
    where: { isActive: true, orderId: { in: orders.map((order) => order.id) } },
    _sum: { amount: true },
  });
  const byOrder = new Map(matched.map((row) => [row.orderId, money(dec(row._sum.amount ?? 0))]));
  return orders.map((order) => {
    const alreadyMatched = byOrder.get(order.id) ?? money(0);
    return {
      ...order,
      matchedAmount: alreadyMatched,
      openAmount: money(dec(order.customerCollectable).minus(alreadyMatched)),
    };
  });
}

export async function paymentProviders(): Promise<string[]> {
  const rows = await prisma.courierPayment.groupBy({ by: ['provider'], _count: { _all: true } });
  return rows.map((row) => row.provider).sort();
}

export async function unsettledSummary() {
  const [matched, paid] = await Promise.all([
    prisma.orderPaymentAssociation.aggregate({ where: { isActive: true }, _sum: { amount: true } }),
    prisma.courierPayment.aggregate({ where: { status: 'PAID' }, _sum: { amount: true } }),
  ]);
  return {
    matched: money(dec(matched._sum.amount ?? 0)),
    received: money(dec(paid._sum.amount ?? 0)),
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
  const account = await prisma.courierAccount.findUnique({ where: { provider: providerId } });
  const provider = getProvider(providerId);
  return {
    provider,
    credentials: providerCredentials(account, providerId),
    supportsPayments: Boolean(provider.listPayments && provider.fetchPayment),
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

type MatchOutcome = { matched: string[]; unmatched: CourierPaymentConsignment[] };

/**
 * Automatic matching (spec 12.5): courier references resolve to an order through
 * its consignment id, its tracking code, or — when the courier bills by invoice —
 * the order code. Never by amount: a wrong but equal amount is still a wrong order.
 */
async function matchConsignments(
  tx: Tx,
  user: SessionUser,
  payment: { id: string; provider: string },
  consignments: CourierPaymentConsignment[],
): Promise<MatchOutcome> {
  const matched: string[] = [];
  const unmatched: CourierPaymentConsignment[] = [];

  for (const consignment of consignments) {
    const reference = consignment.reference.trim();
    const order = reference
      ? await tx.order.findFirst({
          where: {
            OR: [
              { code: reference },
              { consignment: { is: { consignmentId: reference } } },
              { consignment: { is: { trackingCode: reference } } },
              ...(consignment.trackingCode ? [{ consignment: { is: { trackingCode: consignment.trackingCode } } }] : []),
            ],
          },
          select: { id: true, code: true, storeId: true, customerCollectable: true, settlementStatus: true, deliveredAt: true },
        })
      : null;

    if (!order) {
      unmatched.push(consignment);
      continue;
    }

    await upsertAssociation(tx, {
      user,
      paymentId: payment.id,
      order,
      amount: consignment.collectedAmount,
      matchedBy: 'AUTOMATIC',
      deductions: {
        delivery: consignment.deliveryCharge,
        cod: consignment.codCharge,
        other: consignment.otherCharge,
        returnCharge: consignment.returnCharge,
      },
    });
    matched.push(order.code);
  }

  return { matched, unmatched };
}

/**
 * Writes one association and keeps the order's settlement dimension honest.
 *
 * Re-running a sync must not double-count, so an existing active association for
 * the same order and payment is updated in place rather than added again.
 */
async function upsertAssociation(
  tx: Tx,
  input: {
    user: SessionUser;
    paymentId: string;
    order: { id: string; code: string; storeId: string; customerCollectable: Prisma.Decimal; settlementStatus: string };
    amount: string | null;
    matchedBy: 'AUTOMATIC' | 'MANUAL';
    deductions?: { delivery: string | null; cod: string | null; other: string | null; returnCharge: string | null };
    note?: string | null;
  },
): Promise<void> {
  // The courier's collected figure is what it actually paid for the order; when
  // it reports nothing, the order's collectable is the only sensible fallback.
  const amount = money(dec(input.amount ?? input.order.customerCollectable));
  const existing = await tx.orderPaymentAssociation.findFirst({
    where: { orderId: input.order.id, courierPaymentId: input.paymentId, isActive: true },
    select: { id: true },
  });

  const data = {
    amount,
    matchedBy: input.matchedBy,
    allocatedDelivery: input.deductions?.delivery ? dec(input.deductions.delivery) : null,
    allocatedCod: input.deductions?.cod ? dec(input.deductions.cod) : null,
    allocatedOther: input.deductions?.other ? dec(input.deductions.other) : null,
    allocatedReturn: input.deductions?.returnCharge ? dec(input.deductions.returnCharge) : null,
    allocationNote: input.note ?? null,
    actorId: input.user.id,
    actorName: input.user.name,
  };

  if (existing) {
    await tx.orderPaymentAssociation.update({ where: { id: existing.id }, data });
  } else {
    await tx.orderPaymentAssociation.create({ data: { ...data, orderId: input.order.id, courierPaymentId: input.paymentId } });
  }

  await syncOrderSettlement(tx, input.order.id);
}

/**
 * Derives settlement from the associations (spec 12.6). In-store orders are
 * settled at the counter and never wait on a courier, so they stay NOT_APPLICABLE.
 */
async function syncOrderSettlement(tx: Tx, orderId: string): Promise<void> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { customerCollectable: true, channel: true, settlementStatus: true, collectedAmount: true },
  });
  if (order.channel === 'IN_STORE') {
    // A walk-in sale is paid at the counter. Matching is refused before this runs,
    // so this only guards a metadata sync that happens to touch an in-store order.
    await tx.order.update({ where: { id: orderId }, data: { settlementStatus: 'NOT_APPLICABLE' } });
    return;
  }
  const matched = await matchedAmountOf(tx, orderId);
  const settlement = matched.isZero()
    ? 'UNSETTLED'
    : matched.greaterThanOrEqualTo(money(order.customerCollectable))
      ? 'SETTLED'
      : 'IN_PAYMENT';
  await tx.order.update({
    where: { id: orderId },
    data: { settlementStatus: settlement, ...(matched.isZero() ? {} : { collectedAmount: matched }), version: { increment: 1 } },
  });
}

export type SyncPaymentsResult = {
  newCount: number;
  updatedCount: number;
  unmatchedCount: number;
  failed: Array<{ reference: string; reason: string }>;
  provider: string;
};

/**
 * Sync Payments (spec 12.2).
 *
 * Imports every payment the provider offers, updating anything already imported
 * instead of duplicating it. A provider outage throws before anything is written,
 * so a failed sync leaves the database exactly as it was.
 */
export async function syncCourierPayments(user: SessionUser, providerId: string): Promise<SyncPaymentsResult> {
  const { provider, credentials, supportsPayments } = await paymentProviderFor(providerId);
  if (!supportsPayments) {
    throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');
  }
  if (!provider.isConfigured(credentials)) {
    throw new ValidationError(`${provider.info.name} is not configured yet. Add its credentials in courier settings.`);
  }
  if (!provider.listPayments) throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');

  let summaries: CourierPaymentSummary[];
  try {
    summaries = await provider.listPayments(credentials);
  } catch (error) {
    // A courier outage is one error for the whole run — never a half import.
    throw new DomainError(
      `Could not reach ${provider.info.name}: ${error instanceof Error ? error.message : 'unknown error'}. Nothing was imported.`,
      'COURIER_UNAVAILABLE',
    );
  }

  const result: SyncPaymentsResult = { newCount: 0, updatedCount: 0, unmatchedCount: 0, failed: [], provider: providerId };

  for (const summary of summaries) {
    try {
      const snapshot = provider.fetchPayment ? await provider.fetchPayment(credentials, summary.paymentId) : null;
      if (!snapshot) throw new Error('The payment could not be retrieved.');
      const imported = await upsertPaymentFromProvider(user, providerId, snapshot);
      if (imported.created) result.newCount += 1;
      else result.updatedCount += 1;
      result.unmatchedCount += imported.unmatched;
    } catch (error) {
      result.failed.push({ reference: summary.paymentId, reason: error instanceof Error ? error.message : 'Unknown error' });
    }
  }

  await recordActivity(prisma, user, {
    module: 'payments',
    action: 'COURIER_PAYMENTS_SYNCED',
    entityType: 'CourierPayment',
    entityId: null,
    entityRef: providerId,
    afterData: { new: result.newCount, updated: result.updatedCount, unmatched: result.unmatchedCount, failed: result.failed.length },
  });

  return result;
}

/** Persists one provider snapshot, creating or updating by provider + payment id. */
async function upsertPaymentFromProvider(
  user: SessionUser,
  providerId: string,
  snapshot: CourierPaymentSnapshot,
): Promise<{ id: string; created: boolean; unmatched: number }> {
  return withTransaction(async (tx) => {
    const status = toPaymentStatus(snapshot.status);
    const existing = await tx.courierPayment.findUnique({
      where: { provider_paymentId: { provider: providerId, paymentId: snapshot.paymentId } },
      select: { id: true },
    });

    const data = {
      status,
      method: snapshot.method ?? null,
      paidAt: snapshot.paidAt ? new Date(snapshot.paidAt) : null,
      amount: dec(snapshot.amount),
      deliveryCharge: snapshot.deliveryCharge ? dec(snapshot.deliveryCharge) : null,
      codCharge: snapshot.codCharge ? dec(snapshot.codCharge) : null,
      otherCharge: snapshot.otherCharge ? dec(snapshot.otherCharge) : null,
      returnCharge: snapshot.returnCharge ? dec(snapshot.returnCharge) : null,
      paidBills: snapshot.paidBills,
      dueBills: snapshot.dueBills ?? null,
      isVerified: true,
      verificationError: null,
      rawPayload: snapshot.responsePayload as Prisma.InputJsonValue,
    };

    const payment = existing
      ? await tx.courierPayment.update({ where: { id: existing.id }, data, select: { id: true } })
      : await tx.courierPayment.create({ data: { ...data, provider: providerId, paymentId: snapshot.paymentId }, select: { id: true } });

    const match = await matchConsignments(tx, user, { id: payment.id, provider: providerId }, snapshot.consignments);

    // Unmatched references are recorded so staff can match them by hand later.
    for (const consignment of match.unmatched) {
      await tx.courierPaymentUnmatched.upsert({
        where: { courierPaymentId_reference: { courierPaymentId: payment.id, reference: consignment.reference } },
        create: {
          courierPaymentId: payment.id,
          reference: consignment.reference,
          invoice: consignment.invoice,
          trackingCode: consignment.trackingCode,
          collectedAmount: consignment.collectedAmount ? dec(consignment.collectedAmount) : null,
          deliveryCharge: consignment.deliveryCharge ? dec(consignment.deliveryCharge) : null,
          codCharge: consignment.codCharge ? dec(consignment.codCharge) : null,
          otherCharge: consignment.otherCharge ? dec(consignment.otherCharge) : null,
          returnCharge: consignment.returnCharge ? dec(consignment.returnCharge) : null,
          ...(consignment.responsePayload !== undefined ? { rawPayload: consignment.responsePayload as Prisma.InputJsonValue } : {}),
        },
        // A reference that matched on a later sync must not stay on the open list.
        update: {
          invoice: consignment.invoice,
          trackingCode: consignment.trackingCode,
          collectedAmount: consignment.collectedAmount ? dec(consignment.collectedAmount) : null,
          deliveryCharge: consignment.deliveryCharge ? dec(consignment.deliveryCharge) : null,
          codCharge: consignment.codCharge ? dec(consignment.codCharge) : null,
          otherCharge: consignment.otherCharge ? dec(consignment.otherCharge) : null,
          returnCharge: consignment.returnCharge ? dec(consignment.returnCharge) : null,
          ...(consignment.responsePayload !== undefined ? { rawPayload: consignment.responsePayload as Prisma.InputJsonValue } : {}),
          resolvedAt: null,
          resolvedOrderId: null,
          resolvedActorName: null,
        },
      });
    }
    // References that now match an order are cleared from the unmatched list.
    if (match.matched.length > 0) {
      const matchedReferences = snapshot.consignments.filter((entry) => !match.unmatched.includes(entry)).map((entry) => entry.reference);
      await tx.courierPaymentUnmatched.deleteMany({
        where: { courierPaymentId: payment.id, reference: { in: matchedReferences }, resolvedAt: null },
      });
    }

    await recomputePaymentTotals(tx, payment.id);
    return { id: payment.id, created: !existing, unmatched: match.unmatched.length };
  });
}

/**
 * Add Payment manually (spec 12.3) and Verify.
 *
 * The system tries to retrieve the payment from the courier. Success stores the
 * courier's data and its matched orders. Failure still records the payment, but
 * as Pending/Unverified with the warning that it can be verified later — the
 * point is that staff are never blocked by a courier outage.
 */
export async function importCourierPayment(
  user: SessionUser,
  input: { provider: string; paymentId: string },
): Promise<{ id: string; verified: boolean; message: string }> {
  const { provider, credentials, supportsPayments } = await paymentProviderFor(input.provider);

  let snapshot: CourierPaymentSnapshot | null = null;
  let failure: string | null = null;
  if (!supportsPayments) {
    failure = `${provider.info.name} does not expose a payment API.`;
  } else if (!provider.isConfigured(credentials)) {
    failure = `${provider.info.name} is not configured yet.`;
  } else if (provider.fetchPayment) {
    try {
      snapshot = await provider.fetchPayment(credentials, input.paymentId);
    } catch (error) {
      failure = error instanceof Error ? error.message : 'The courier could not be reached.';
    }
  }

  if (snapshot) {
    const imported = await upsertPaymentFromProvider(user, input.provider, snapshot);
    await recordActivity(prisma, user, {
      module: 'payments',
      action: 'COURIER_PAYMENT_IMPORTED',
      entityType: 'CourierPayment',
      entityId: imported.id,
      entityRef: `${input.provider}/${input.paymentId}`,
      afterData: { source: 'api', unmatched: imported.unmatched },
    });
    return { id: imported.id, verified: true, message: 'Verified with the courier.' };
  }

  // Unverified fallback (BP-63): record the reference, keep the warning visible.
  const payment = await prisma.courierPayment.upsert({
    where: { provider_paymentId: { provider: input.provider, paymentId: input.paymentId } },
    create: {
      provider: input.provider,
      paymentId: input.paymentId,
      status: 'UNVERIFIED',
      amount: dec(0),
      isVerified: false,
      verificationError: 'Could not verify with the courier. You can verify it later.',
    },
    update: { status: 'UNVERIFIED', isVerified: false, verificationError: 'Could not verify with the courier. You can verify it later.' },
    select: { id: true },
  });
  await recordActivity(prisma, user, {
    module: 'payments',
    action: 'COURIER_PAYMENT_UNVERIFIED',
    entityType: 'CourierPayment',
    entityId: payment.id,
    entityRef: `${input.provider}/${input.paymentId}`,
    reason: failure,
    afterData: { source: 'manual' },
  });
  return { id: payment.id, verified: false, message: 'Could not verify with the courier. You can verify it later.' };
}

/** Verify retries retrieval for an unverified payment (spec 12.3). */
export async function verifyCourierPayment(user: SessionUser, paymentId: string): Promise<{ verified: boolean; message: string }> {
  const payment = await prisma.courierPayment.findUnique({ where: { id: paymentId }, select: { id: true, provider: true, paymentId: true } });
  if (!payment) throw new NotFoundError('Courier payment');
  const { provider, credentials, supportsPayments } = await paymentProviderFor(payment.provider);
  if (!supportsPayments || !provider.fetchPayment) {
    throw new DomainError(`${provider.info.name} does not expose a payment API.`, 'NO_PAYMENT_API');
  }
  const snapshot = await provider.fetchPayment(credentials, payment.paymentId);
  await upsertPaymentFromProvider(user, payment.provider, snapshot);
  await recordActivity(prisma, user, {
    module: 'payments',
    action: 'COURIER_PAYMENT_VERIFIED',
    entityType: 'CourierPayment',
    entityId: payment.id,
    entityRef: `${payment.provider}/${payment.paymentId}`,
  });
  return { verified: true, message: 'Verified with the courier.' };
}

/**
 * Matches an unmatched courier reference, or reassigns an active association, to
 * an order chosen by staff (spec 12.5).
 *
 * When the order already belongs to another active payment the caller must
 * replace explicitly; the old association is deactivated, never deleted, so the
 * history keeps its date, actor and reason.
 */
export async function matchOrderToPayment(
  user: SessionUser,
  input: { paymentId: string; orderId: string; unmatchedReference?: string | null; replaceAssociation?: boolean; reason?: string | null },
): Promise<{ replaced: boolean; previousPaymentId: string | null }> {
  return withTransaction(async (tx) => {
    const payment = await tx.courierPayment.findUnique({
      where: { id: input.paymentId },
      select: { id: true, provider: true, paymentId: true, amount: true, status: true },
    });
    if (!payment) throw new NotFoundError('Courier payment');

    const order = await tx.order.findUnique({
      where: { id: input.orderId },
      select: { id: true, code: true, storeId: true, customerCollectable: true, settlementStatus: true, channel: true },
    });
    if (!order) throw new NotFoundError('Order');
    if (order.channel === 'IN_STORE') {
      throw new DomainError('In-store orders are settled at the counter and cannot be matched to a courier payment.', 'NOT_APPLICABLE');
    }

    // Which payment currently holds this order?
    const current = await tx.orderPaymentAssociation.findFirst({
      where: { orderId: order.id, isActive: true },
      select: { id: true, courierPaymentId: true, amount: true, courierPayment: { select: { paymentId: true } } },
    });
    const replace = input.replaceAssociation === true;
    if (current && !replace) {
      throw new ConflictError(`This order is already linked to payment ${current.courierPayment.paymentId}. Replace the existing association?`, {
        currentPayment: current.courierPayment.paymentId,
      });
    }
    if (current && current.courierPaymentId !== payment.id) {
      await tx.orderPaymentAssociation.update({
        where: { id: current.id },
        data: {
          isActive: false,
          replacedAt: new Date(),
          replacedReason: input.reason ?? 'Replaced during matching',
          actorId: user.id,
          actorName: user.name,
        },
      });
    }

    await upsertAssociation(tx, {
      user,
      paymentId: payment.id,
      order: { ...order, customerCollectable: order.customerCollectable, settlementStatus: order.settlementStatus },
      amount: null,
      matchedBy: 'MANUAL',
      note: input.reason ?? null,
    });

    if (input.unmatchedReference) {
      await tx.courierPaymentUnmatched.updateMany({
        where: { courierPaymentId: payment.id, reference: input.unmatchedReference, resolvedAt: null },
        data: { resolvedAt: new Date(), resolvedOrderId: order.id, resolvedActorName: user.name },
      });
    }

    await recomputePaymentTotals(tx, payment.id);
    if (current && current.courierPaymentId !== payment.id) await recomputePaymentTotals(tx, current.courierPaymentId);

    await recordActivity(tx, user, {
      module: 'payments',
      action: 'PAYMENT_ORDER_MATCHED',
      entityType: 'Order',
      entityId: order.id,
      entityRef: order.code,
      storeId: order.storeId,
      reason: input.reason ?? null,
      beforeData: current ? { payment: current.courierPayment.paymentId } : null,
      afterData: { payment: payment.paymentId },
    });

    return { replaced: Boolean(current && current.courierPaymentId !== payment.id), previousPaymentId: current?.courierPaymentId ?? null };
  });
}

/**
 * Allocates part of a payment's aggregate deductions to one order (spec 12.4).
 *
 * Couriers that report only a batch-level total leave the deduction unattributed.
 * It stays unallocated — deliberately not copied onto every order — until someone
 * with the authority says which order actually cost that money.
 */
export async function allocateDeduction(
  user: SessionUser,
  input: { paymentId: string; orderId: string; amount: string; reason: string },
): Promise<void> {
  const amount = money(dec(input.amount));
  if (!amount.greaterThan(0)) throw new ValidationError('Enter the amount to allocate.', { amount: ['Must be greater than zero'] });

  await withTransaction(async (tx) => {
    const payment = await tx.courierPayment.findUnique({
      where: { id: input.paymentId },
      select: { id: true, provider: true, paymentId: true, deliveryCharge: true, codCharge: true, otherCharge: true, returnCharge: true, allocatedDeductions: true },
    });
    if (!payment) throw new NotFoundError('Courier payment');

    const association = await tx.orderPaymentAssociation.findFirst({
      where: { courierPaymentId: payment.id, orderId: input.orderId, isActive: true },
      select: { id: true, allocatedDeduction: true, order: { select: { code: true, storeId: true } } },
    });
    if (!association) throw new DomainError('That order is not associated with this payment.', 'NOT_ASSOCIATED');

    const totalDeductions = money(
      dec(payment.deliveryCharge ?? 0).plus(dec(payment.codCharge ?? 0)).plus(dec(payment.otherCharge ?? 0)).plus(dec(payment.returnCharge ?? 0)),
    );
    const allocated = money(dec(payment.allocatedDeductions));
    const remaining = money(totalDeductions.minus(allocated));
    if (amount.greaterThan(remaining)) {
      throw new DomainError(`Only ${remaining.toFixed(2)} of deductions is still unallocated.`, 'OVER_ALLOCATION');
    }

    await tx.orderPaymentAssociation.update({
      where: { id: association.id },
      data: { allocatedDeduction: dec(association.allocatedDeduction).plus(amount), allocationNote: input.reason },
    });
    await tx.courierPayment.update({ where: { id: payment.id }, data: { allocatedDeductions: allocated.plus(amount) } });

    await recordActivity(tx, user, {
      module: 'payments',
      action: 'PAYMENT_DEDUCTION_ALLOCATED',
      entityType: 'Order',
      entityId: input.orderId,
      entityRef: association.order.code,
      storeId: association.order.storeId,
      reason: input.reason,
      afterData: { allocated: amount.toString(), payment: payment.paymentId },
    });
  });
}
