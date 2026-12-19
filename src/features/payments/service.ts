import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { isUniqueConstraintError, withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { dec, money, sum } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import type { SessionUser } from '@/lib/auth/session';
import type { CourierPaymentInput } from '@/features/payments/schemas';
import { getProvider, providerCredentials, providerSupportsPayments } from '@/integrations/courier';
import { fetchCourierPayment as fetchPaymentFromAdapter, listCourierPaymentSummaries, normalizeCourierPaymentId } from '@/integrations/courier/service';
import type { CourierCredentials, CourierPaymentConsignment, CourierPaymentSnapshot, CourierPaymentSummary, CourierPaymentUnmatchedRow, CourierProvider } from '@/integrations/courier/types';
import { recalculateOrderProfitLoss } from '@/features/orders/line-service';

/**
 * Courier settlement.
 *
 * A courier pays in batches: one transfer covers many orders, and it never
 * matches the order totals exactly because the courier keeps its own delivery
 * and COD charges. Those courier deductions are separate from each order's
 * customer-facing delivery charge. The batch is recorded once; each order in it
 * is matched to the amount the courier actually paid for it. Matching an order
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
  apiTotalCollected: true,
  totalCollectedOverride: true,
  apiTotalReceived: true,
  totalReceivedOverride: true,
  totalOrderCount: true,
  matchedOrderCount: true,
  unmatchedOrderCount: true,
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
        totalReceivedOverride: amount,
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

/**
 * Removes an order from the payment. The association remains as history, while
 * every payment-derived field on the order is recalculated and automatic resync
 * is prevented from silently re-adding an explicitly removed order.
 */
export async function unallocatePayment(
  user: SessionUser,
  input: { paymentId: string; associationId: string; reason: string; confirmed: true },
): Promise<{ paymentId: string; orderId: string }> {
  return withTransaction(async (tx) => {
    const association = await tx.orderPaymentAssociation.findUnique({
      where: { id: input.associationId },
      select: {
        id: true,
        amount: true,
        isActive: true,
        orderId: true,
        courierPaymentId: true,
        order: { select: { code: true, storeId: true } },
        courierPayment: { select: { paymentId: true } },
      },
    });
    if (!association) throw new NotFoundError('Payment match');
    if (association.courierPaymentId !== input.paymentId) throw new ConflictError('This order is not associated with the selected courier payment.');
    if (!association.isActive) throw new DomainError('This order was already removed from the payment.', 'ALREADY_REVERSED');
    if (input.confirmed !== true || input.reason.trim().length < 5) throw new ValidationError('Confirm the removal and provide a reason.');

    await tx.orderPaymentAssociation.update({
      where: { id: association.id },
      data: {
        isActive: false,
        activeOrderId: null,
        suppressAutomaticMatch: true,
        replacedAt: new Date(),
        replacedReason: input.reason,
        actorId: user.id,
        actorName: user.name,
      },
    });

    await syncOrderSettlement(tx, association.orderId);
    await recomputePaymentTotals(tx, association.courierPaymentId);
    await recordActivity(tx, user, {
      module: 'payments',
      action: 'PAYMENT_ORDER_REMOVED',
      entityType: 'Order',
      entityId: association.orderId,
      entityRef: association.order.code,
      storeId: association.order.storeId,
      reason: input.reason,
      beforeData: { payment: association.courierPayment.paymentId, matched: association.amount.toString() },
      afterData: { associationActive: false, courierPaymentDataCleared: true },
    });
    return { paymentId: association.courierPaymentId, orderId: association.orderId };
  });
}

/**
 * Recomputes the derived totals on a batch after any match change.
 *
 * Verification is a separate fact: it means the courier confirmed the payment,
 * not that some order has been matched to it. Older code conflated the two, which
 * made every freshly synced batch look unverified and every matched one verified.
 */
async function activeAssociationTotals(tx: Tx, paymentId: string): Promise<{ matched: Prisma.Decimal; allocatedDeductions: Prisma.Decimal }> {
  const active = await tx.orderPaymentAssociation.aggregate({
    where: { courierPaymentId: paymentId, isActive: true },
    _sum: {
      amount: true,
      allocatedDeduction: true,
      allocatedDelivery: true,
      allocatedCod: true,
      allocatedOther: true,
      allocatedReturn: true,
    },
  });
  return {
    matched: money(dec(active._sum.amount ?? 0)),
    allocatedDeductions: money(sum([
      active._sum.allocatedDeduction,
      active._sum.allocatedDelivery,
      active._sum.allocatedCod,
      active._sum.allocatedOther,
      active._sum.allocatedReturn,
    ])),
  };
}

async function recomputePaymentTotals(tx: Tx, paymentId: string): Promise<void> {
  const payment = await tx.courierPayment.findUniqueOrThrow({ where: { id: paymentId }, select: { amount: true } });
  const active = await activeAssociationTotals(tx, paymentId);
  const remaining = money(dec(payment.amount).minus(active.matched));
  await tx.courierPayment.update({
    where: { id: paymentId },
    data: {
      unallocatedAmount: remaining.lessThan(0) ? dec(0) : remaining,
      allocatedDeductions: active.allocatedDeductions,
    },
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
  const hasDiscrepancy = (row: { associations: Array<{ amount: Prisma.Decimal; order: { customerCollectable: Prisma.Decimal; amountPaid: Prisma.Decimal | null } }> }) =>
    row.associations.some((entry) => !entry.amount.equals(amountDueToCourier(entry.order.customerCollectable, entry.order.amountPaid)));
  const [rows, dbTotal, totals] = await Promise.all([
    prisma.courierPayment.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        ...PAYMENT_SELECT,
        _count: { select: { associations: { where: { isActive: true } } } },
        associations: {
          where: { isActive: true },
          select: { amount: true, allocatedDeduction: true, order: { select: { code: true, customerCollectable: true, amountPaid: true, settlementStatus: true, courierStatus: true } } },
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
  associations?: Array<{ amount: Prisma.Decimal | number | string; order: { customerCollectable: Prisma.Decimal | number | string; amountPaid?: Prisma.Decimal | number | string | null; settlementStatus: string } }>;
}): Array<'Unmatched' | 'Discrepancy' | 'Unverified'> {
  const warnings: Array<'Unmatched' | 'Discrepancy' | 'Unverified'> = [];
  if ((payment.unmatchedOrderCount ?? 0) > 0) warnings.push('Unmatched');
  if (!payment.isVerified || payment.status === 'UNVERIFIED' || payment.verificationError) warnings.push('Unverified');
  // A discrepancy is the courier paying something other than what the order owes.
  const differs = (payment.associations ?? []).some((entry) =>
    !dec(entry.amount).equals(amountDueToCourier(entry.order.customerCollectable, entry.order.amountPaid)),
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
          allocatedDeduction: true,
          allocatedDelivery: true,
          allocatedCod: true,
          allocatedOther: true,
          allocatedReturn: true,
          matchedBy: true,
          courierReference: true,
          allocationNote: true,
          actorName: true,
          createdAt: true,
          order: {
            select: {
              id: true,
              code: true,
              customerName: true,
              customerCollectable: true,
              amountPaid: true,
              collectedAmount: true,
              courierDeductionDelivery: true,
              courierDeductionCod: true,
              courierDeductionOther: true,
              courierDeductionReturn: true,
              courierStatus: true,
              settlementStatus: true,
              consignment: { select: { consignmentId: true, trackingCode: true } },
            },
          },
        },
      },
    },
  });
  if (!payment) throw new NotFoundError('Courier payment');
  const allocatedDeductions = money(sum(payment.associations.flatMap((association) => [
    association.allocatedDeduction,
    association.allocatedDelivery,
    association.allocatedCod,
    association.allocatedOther,
    association.allocatedReturn,
  ])));
  const replaced = await prisma.orderPaymentAssociation.findMany({
    where: { courierPaymentId: id, isActive: false },
    orderBy: { replacedAt: 'desc' },
    select: { id: true, replacedAt: true, replacedReason: true, actorName: true, order: { select: { id: true, code: true } } },
  });
  return { ...payment, allocatedDeductions, replaced };
}

/** Eligible courier orders: delivered/returned orders, plus any order with a consignment ID. */
export async function matchableOrders(q?: string, limit = 25, includeAssociated = false) {
  const conditions: Prisma.OrderWhereInput[] = [
    { channel: { not: 'IN_STORE' } },
    {
      OR: [
        {
          courierStatus: { in: ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED'] },
          settlementStatus: includeAssociated ? { not: 'NOT_APPLICABLE' } : { in: ['UNSETTLED', 'IN_PAYMENT'] },
        },
        { consignment: { is: { consignmentId: { not: null } } } },
      ],
    },
    ...(!includeAssociated ? [{ paymentAssociations: { none: { isActive: true } } }] : []),
  ];
  if (q) {
    conditions.push({
      OR: [
        { code: { contains: q, mode: 'insensitive' } },
        { customerName: { contains: q, mode: 'insensitive' } },
        { customerPhone: { contains: q, mode: 'insensitive' } },
        { consignment: { is: { consignmentId: { contains: q, mode: 'insensitive' } } } },
        { consignment: { is: { trackingCode: { contains: q, mode: 'insensitive' } } } },
      ],
    });
  }

  const orders = await prisma.order.findMany({
    where: { AND: conditions },
    orderBy: { deliveredAt: 'desc' },
    take: limit,
    select: {
      id: true,
      code: true,
      customerName: true,
      customerPhone: true,
      customerCollectable: true,
      amountPaid: true,
      settlementStatus: true,
      courierStatus: true,
      consignment: { select: { consignmentId: true, trackingCode: true } },
      paymentAssociations: {
        where: { isActive: true },
        take: 1,
        select: { id: true, courierPaymentId: true, amount: true, courierPayment: { select: { paymentId: true } } },
      },
    },
  });
  return orders
    .map((order) => {
      const openAmount = amountDueToCourier(order.customerCollectable, order.amountPaid);
      const { paymentAssociations, ...candidate } = order;
      const active = paymentAssociations[0] ?? null;
      return {
        ...candidate,
        matchedAmount: active?.amount ?? money(0),
        activePaymentId: active?.courierPaymentId ?? null,
        activePaymentRef: active?.courierPayment.paymentId ?? null,
        activeAssociationId: active?.id ?? null,
        openAmount,
      };
    })
    .filter((order) =>
      (includeAssociated && order.activePaymentId !== null) ||
      order.openAmount.greaterThan(0) ||
      Boolean(order.consignment?.consignmentId?.trim()),
    );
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
    select: { id: true, paymentId: true, totalReceivedOverride: true },
  });
  if (exact) return exact;
  const alias = steadfastPaymentIdAlias(providerId, canonical);
  return alias
    ? tx.courierPayment.findUnique({
        where: { provider_paymentId: { provider: providerId, paymentId: alias } },
        select: { id: true, paymentId: true, totalReceivedOverride: true },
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
      const key = row.consignmentId!.toLowerCase();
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
    amount,
    totalReceived: amount,
    totalCollected,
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
  // Never derive a system payment total from courier-reported per-order figures.
  return snapshot.totalCollected === null || snapshot.totalCollected === undefined
    ? null
    : money(dec(snapshot.totalCollected));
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
  const expectedAutomaticOrderIds = new Set<string>();

  for (const consignment of consignments) {
    const reference = consignment.reference.trim();
    const consignmentId = isValidCourierConsignmentId(consignment.consignmentId) ? consignment.consignmentId!.trim() : null;
    if (!consignmentId) {
      unmatched.push({ consignment, reason: 'No valid courier consignment ID was reported; automatic matching was skipped.' });
      continue;
    }

    const orders = await tx.order.findMany({
      where: { consignment: { is: { provider: payment.provider, consignmentId } } },
      take: 2,
      select: {
        id: true,
        code: true,
        storeId: true,
        customerCollectable: true,
        amountPaid: true,
        channel: true,
        settlementStatus: true,
      },
    });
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
      select: { id: true, courierPaymentId: true, matchedBy: true, courierPayment: { select: { paymentId: true } } },
    });
    if (active && active.courierPaymentId !== payment.id) {
      unmatched.push({ consignment, reason: `Order is already associated with courier payment ${active.courierPayment.paymentId}.` });
      continue;
    }
    if (active?.matchedBy === 'MANUAL') {
      // Keep an explicit manual association authoritative, but count this exact ID match.
      matched.push(order.code);
      continue;
    }

    if (!active) {
      const suppressed = await tx.orderPaymentAssociation.findFirst({
        where: { orderId: order.id, courierPaymentId: payment.id, isActive: false, suppressAutomaticMatch: true },
        select: { id: true },
      });
      if (suppressed) {
        unmatched.push({ consignment, reason: 'This order was explicitly removed from the payment; automatic rematching is suppressed.' });
        continue;
      }
    }

    // Per-order amounts come from our order ledger, not the courier row.
    const amount = amountDueToCourier(order.customerCollectable, order.amountPaid);
    const associationData = {
      activeOrderId: order.id,
      amount,
      matchedBy: 'AUTOMATIC',
      courierReference: reference,
      allocatedDelivery: consignment.deliveryCharge === null ? null : dec(consignment.deliveryCharge),
      allocatedCod: consignment.codCharge === null ? null : dec(consignment.codCharge),
      allocatedOther: consignment.otherCharge === null ? null : dec(consignment.otherCharge),
      allocatedReturn: consignment.returnCharge === null ? null : dec(consignment.returnCharge),
      allocationNote: null,
      suppressAutomaticMatch: false,
      actorId: user.id,
      actorName: user.name,
    };
    if (active) {
      await tx.orderPaymentAssociation.update({ where: { id: active.id }, data: associationData });
    } else {
      await tx.orderPaymentAssociation.create({
        data: { ...associationData, orderId: order.id, courierPaymentId: payment.id },
      });
    }
    await syncOrderSettlement(tx, order.id);
    expectedAutomaticOrderIds.add(order.id);
    matched.push(order.code);
  }

  // Automatic associations no longer backed by a valid consignment ID are stale.
  // Manual rows are intentionally excluded and stay untouched when absent from the API.
  const activeAutomatic = await tx.orderPaymentAssociation.findMany({
    where: { courierPaymentId: payment.id, isActive: true, matchedBy: 'AUTOMATIC' },
    select: { id: true, orderId: true },
  });
  for (const association of activeAutomatic) {
    if (expectedAutomaticOrderIds.has(association.orderId)) continue;
    await tx.orderPaymentAssociation.update({
      where: { id: association.id },
      data: {
        isActive: false,
        activeOrderId: null,
        replacedAt: new Date(),
        replacedReason: 'Removed by courier payment resync: no longer reported with a valid consignment ID.',
        actorId: null,
        actorName: 'System',
        suppressAutomaticMatch: false,
      },
    });
    await syncOrderSettlement(tx, association.orderId);
  }

  return { matched, unmatched };
}

/** Read-only counterpart used to display the courier's current unmatched rows. */
async function previewConsignmentMatches(
  payment: { id: string; provider: string },
  consignments: CourierPaymentConsignment[],
): Promise<MatchOutcome> {
  const matched: string[] = [];
  const unmatched: UnmatchedConsignment[] = [];
  const ids = [...new Set(consignments
    .map((row) => (isValidCourierConsignmentId(row.consignmentId) ? row.consignmentId!.trim() : null))
    .filter((id): id is string => Boolean(id)))];
  const orders = ids.length === 0 ? [] : await prisma.order.findMany({
    where: { consignment: { is: { provider: payment.provider, consignmentId: { in: ids } } } },
    select: {
      id: true,
      code: true,
      channel: true,
      settlementStatus: true,
      consignment: { select: { consignmentId: true } },
      paymentAssociations: {
        where: { OR: [{ isActive: true }, { suppressAutomaticMatch: true }] },
        select: {
          isActive: true,
          courierPaymentId: true,
          suppressAutomaticMatch: true,
          courierPayment: { select: { paymentId: true } },
        },
      },
    },
  });
  const byConsignmentId = new Map<string, typeof orders>();
  for (const order of orders) {
    const consignmentId = order.consignment?.consignmentId;
    if (!consignmentId) continue;
    byConsignmentId.set(consignmentId, [...(byConsignmentId.get(consignmentId) ?? []), order]);
  }

  for (const consignment of consignments) {
    const consignmentId = isValidCourierConsignmentId(consignment.consignmentId) ? consignment.consignmentId!.trim() : null;
    if (!consignmentId) {
      unmatched.push({ consignment, reason: 'No valid courier consignment ID was reported; automatic matching was skipped.' });
      continue;
    }
    const matches = byConsignmentId.get(consignmentId) ?? [];
    if (matches.length === 0) {
      unmatched.push({ consignment, reason: 'No system order has this courier consignment ID.' });
      continue;
    }
    if (matches.length > 1) {
      unmatched.push({ consignment, reason: 'More than one system order has this courier consignment ID.' });
      continue;
    }
    const order = matches[0]!;
    if (order.channel === 'IN_STORE' || order.settlementStatus === 'NOT_APPLICABLE') {
      unmatched.push({ consignment, reason: 'Order is not eligible for courier settlement.' });
      continue;
    }
    const active = order.paymentAssociations.find((association) => association.isActive);
    if (active && active.courierPaymentId !== payment.id) {
      unmatched.push({ consignment, reason: `Order is already associated with courier payment ${active.courierPayment.paymentId}.` });
      continue;
    }
    const suppressed = order.paymentAssociations.some((association) =>
      association.courierPaymentId === payment.id && !association.isActive && association.suppressAutomaticMatch,
    );
    if (!active && suppressed) {
      unmatched.push({ consignment, reason: 'This order was explicitly removed from the payment; automatic rematching is suppressed.' });
      continue;
    }
    matched.push(order.code);
  }
  return { matched, unmatched };
}

/**
 * Fetches the latest payment detail only for display. Unmatched row details are
 * returned to the page, never written to the database.
 */
export async function getCourierPaymentReconciliationDetails(paymentId: string): Promise<{
  matchedCount: number;
  totalOrderCount: number | null;
  unmatchedRows: UnmatchedPaymentReference[];
  error: string | null;
}> {
  const stored = await prisma.courierPayment.findUnique({
    where: { id: paymentId },
    select: { id: true, provider: true, paymentId: true, matchedOrderCount: true, totalOrderCount: true },
  });
  if (!stored) throw new NotFoundError('Courier payment');
  if (stored.provider === 'manual') {
    return {
      matchedCount: stored.matchedOrderCount ?? 0,
      totalOrderCount: stored.totalOrderCount,
      unmatchedRows: [],
      error: 'This payment was entered manually and has no live courier detail endpoint.',
    };
  }
  try {
    const { provider, credentials, supportsPayments } = await paymentProviderFor(stored.provider);
    if (!supportsPayments) {
      return { matchedCount: stored.matchedOrderCount ?? 0, totalOrderCount: stored.totalOrderCount, unmatchedRows: [], error: 'This courier does not provide live payment details.' };
    }
    if (!provider.isConfigured(credentials)) {
      return { matchedCount: stored.matchedOrderCount ?? 0, totalOrderCount: stored.totalOrderCount, unmatchedRows: [], error: 'Courier credentials are not configured; resync to refresh unmatched details.' };
    }
    const requestedId = canonicalPaymentId(provider.info.id, stored.paymentId);
    const snapshot = validatePaymentSnapshot(
      provider.info.id,
      await fetchPaymentFromAdapter(provider, credentials, requestedId),
      requestedId,
    );
    const match = await previewConsignmentMatches({ id: stored.id, provider: stored.provider }, snapshot.consignments);
    const unmatchedRows = match.unmatched.map(({ consignment, reason }) => toUnmatchedPaymentReference(consignment, reason));
    return {
      matchedCount: match.matched.length,
      totalOrderCount: snapshot.totalOrderCount ?? snapshot.consignments.length,
      unmatchedRows,
      error: null,
    };
  } catch (error) {
    return {
      matchedCount: stored.matchedOrderCount ?? 0,
      totalOrderCount: stored.totalOrderCount,
      unmatchedRows: [],
      error: `Could not fetch current courier details: ${error instanceof Error ? error.message : 'unknown error'}`,
    };
  }
}

/**
 * Derives settlement and all courier-derived Order fields from its single active
 * payment association. Removing the association restores advances but clears
 * courier collection and deduction values.
 */
async function syncOrderSettlement(tx: Tx, orderId: string): Promise<void> {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { customerCollectable: true, amountPaid: true, channel: true, settlementStatus: true, collectedAmount: true },
  });
  const association = await tx.orderPaymentAssociation.findFirst({
    where: { orderId, isActive: true },
    select: { amount: true, allocatedDeduction: true, allocatedDelivery: true, allocatedCod: true, allocatedOther: true, allocatedReturn: true },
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
    await recalculateOrderProfitLoss(tx, orderId);
    return;
  }

  const advance = money(dec(order.amountPaid ?? 0));
  const courierCollected = money(dec(association?.amount ?? 0));
  const totalCollected = money(advance.plus(courierCollected));
  const collectable = money(dec(order.customerCollectable));
  const settlement = totalCollected.greaterThanOrEqualTo(collectable)
    ? 'SETTLED'
    : totalCollected.greaterThan(0)
      ? 'IN_PAYMENT'
      : 'UNSETTLED';
  const courierDeductionOther = association
    ? association.allocatedOther === null && association.allocatedDeduction.isZero()
      ? null
      : money(dec(association.allocatedOther ?? 0).plus(association.allocatedDeduction))
    : null;

  // Courier-reported fees are written only to courier deduction fields. The
  // customer-facing Order.deliveryCharge and customerCollectable stay unchanged.
  await tx.order.update({
    where: { id: orderId },
    data: {
      settlementStatus: settlement,
      collectedAmount: totalCollected,
      courierDeductionDelivery: association?.allocatedDelivery ?? null,
      courierDeductionCod: association?.allocatedCod ?? null,
      courierDeductionOther,
      courierDeductionReturn: association?.allocatedReturn ?? null,
      version: { increment: 1 },
    },
  });
  await recalculateOrderProfitLoss(tx, orderId);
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

function toUnmatchedPaymentReference(consignment: CourierPaymentConsignment, reason: string): UnmatchedPaymentReference {
  return {
    reference: consignment.reference,
    consignmentId: consignment.consignmentId,
    invoice: consignment.invoice,
    trackingCode: consignment.trackingCode,
    trackingLink: consignment.trackingLink ?? null,
    recipientName: consignment.recipientName ?? null,
    recipientPhone: consignment.recipientPhone ?? null,
    recipientAddress: consignment.recipientAddress ?? null,
    totalLot: consignment.totalLot ?? null,
    codAmount: consignment.codAmount ?? null,
    exchange: consignment.exchange ?? null,
    status: consignment.status ?? null,
    note: consignment.note ?? null,
    createdAt: consignment.createdAt ?? null,
    updatedAt: consignment.updatedAt ?? null,
    reason,
    canManualMatch: isValidCourierConsignmentId(consignment.consignmentId) && ![
      'No system order has this courier consignment ID.',
      'More than one system order has this courier consignment ID.',
      'Order is not eligible for courier settlement.',
    ].includes(reason),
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

/** Writes a validated provider snapshot and its order reconciliation in one transaction. */
async function applyProviderSnapshot(
  tx: Tx,
  user: SessionUser,
  providerId: string,
  snapshot: CourierPaymentSnapshot,
): Promise<SnapshotApplyResult> {
  const existing = await findPaymentBySnapshotId(tx, providerId, snapshot.paymentId);
  const paymentId = existing
    ? preferredPaymentId(providerId, existing.paymentId, snapshot.paymentId)
    : snapshot.paymentId;
  const apiTotalCollected = apiPaymentLevelCollectedTotal(snapshot);
  const apiTotalReceived = money(dec(snapshot.totalReceived ?? snapshot.amount));
  const effectiveTotalReceived = existing?.totalReceivedOverride ?? apiTotalReceived;
  const data: Prisma.CourierPaymentUpdateInput = {
    paymentId,
    status: toPaymentStatus(snapshot.status),
    method: snapshot.method ?? null,
    paidAt: snapshot.paidAt ? new Date(snapshot.paidAt) : null,
    amount: effectiveTotalReceived,
    apiTotalCollected,
    apiTotalReceived,
    totalOrderCount: snapshot.totalOrderCount ?? snapshot.consignments.length,
    deliveryCharge: snapshot.deliveryCharge === null ? null : dec(snapshot.deliveryCharge),
    codCharge: snapshot.codCharge === null ? null : dec(snapshot.codCharge),
    otherCharge: snapshot.otherCharge === null ? null : dec(snapshot.otherCharge),
    returnCharge: snapshot.returnCharge === null ? null : dec(snapshot.returnCharge),
    paidBills: snapshot.paidBills,
    dueBills: snapshot.dueBills ?? null,
    isVerified: true,
    verificationError: null,
    ...(existing ? {} : { totalCollectedOverride: null, totalReceivedOverride: null }),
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
  await tx.courierPayment.update({
    where: { id: payment.id },
    data: { matchedOrderCount: match.matched.length, unmatchedOrderCount: match.unmatched.length },
  });
  await recomputePaymentTotals(tx, payment.id);
  const unmatchedRows = match.unmatched.map(({ consignment, reason }) => toUnmatchedPaymentReference(consignment, reason));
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
      let newCount = 0;
      let updatedCount = 0;
      let unmatchedCount = 0;
      for (const snapshot of snapshots) {
        const imported = await applyProviderSnapshot(tx, user, providerId, snapshot);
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

/**
 * Staff may override only the payment's collected and received totals. Raw API
 * figures remain untouched and the effective received amount is recalculated in
 * the same transaction as its unmatched balance.
 */
export async function updateCourierPaymentTotals(
  user: SessionUser,
  input: { paymentId: string; totalCollectedOverride: string | null; totalReceivedOverride: string | null; reason: string; confirmed: true },
): Promise<void> {
  if (input.confirmed !== true || input.reason.trim().length < 5) throw new ValidationError('Confirm the totals change and provide a reason.');
  const collectedOverride = input.totalCollectedOverride === null ? null : money(dec(input.totalCollectedOverride));
  const receivedOverride = input.totalReceivedOverride === null ? null : money(dec(input.totalReceivedOverride));
  if (collectedOverride?.lessThan(0) || receivedOverride?.lessThan(0)) throw new ValidationError('Payment totals cannot be negative.');

  await withTransaction(async (tx) => {
    const payment = await tx.courierPayment.findUnique({
      where: { id: input.paymentId },
      select: {
        id: true,
        provider: true,
        paymentId: true,
        amount: true,
        apiTotalCollected: true,
        totalCollectedOverride: true,
        apiTotalReceived: true,
        totalReceivedOverride: true,
      },
    });
    if (!payment) throw new NotFoundError('Courier payment');
    const collectedUnchanged =
      (payment.totalCollectedOverride === null && collectedOverride === null) ||
      (payment.totalCollectedOverride !== null && collectedOverride !== null && payment.totalCollectedOverride.equals(collectedOverride));
    const receivedUnchanged =
      (payment.totalReceivedOverride === null && receivedOverride === null) ||
      (payment.totalReceivedOverride !== null && receivedOverride !== null && payment.totalReceivedOverride.equals(receivedOverride));
    if (collectedUnchanged && receivedUnchanged) throw new ValidationError('Change at least one total before saving.');

    const apiBaseReceived = payment.apiTotalReceived ?? payment.amount;
    const effectiveReceived = receivedOverride ?? apiBaseReceived;
    await tx.courierPayment.update({
      where: { id: payment.id },
      data: {
        totalCollectedOverride: collectedOverride,
        totalReceivedOverride: receivedOverride,
        amount: effectiveReceived,
      },
    });
    await recomputePaymentTotals(tx, payment.id);
    await recordActivity(tx, user, {
      module: 'payments',
      action: 'COURIER_PAYMENT_TOTALS_OVERRIDDEN',
      entityType: 'CourierPayment',
      entityId: payment.id,
      entityRef: `${payment.provider}/${payment.paymentId}`,
      reason: input.reason,
      beforeData: {
        apiTotalCollected: payment.apiTotalCollected?.toString() ?? null,
        totalCollectedOverride: payment.totalCollectedOverride?.toString() ?? null,
        apiTotalReceived: payment.apiTotalReceived?.toString() ?? null,
        totalReceivedOverride: payment.totalReceivedOverride?.toString() ?? null,
      },
      afterData: {
        apiTotalCollected: payment.apiTotalCollected?.toString() ?? null,
        totalCollectedOverride: collectedOverride?.toString() ?? null,
        apiTotalReceived: payment.apiTotalReceived?.toString() ?? null,
        totalReceivedOverride: receivedOverride?.toString() ?? null,
      },
    });
  });
}

/** Add an eligible unlinked order with manually confirmed per-order courier figures. */
export async function addOrderToPayment(
  user: SessionUser,
  input: {
    paymentId: string;
    orderId: string;
    unmatchedReference?: string | null;
    collectedAmount: string;
    /** Per-order courier delivery deduction; the customer's Order.deliveryCharge is separate. */
    deliveryCharge: string | null;
    codCharge: string | null;
    otherCharge: string | null;
    returnCharge: string | null;
    reason: string;
    confirmed: true;
    replaceAssociation?: boolean;
    expectedCurrentAssociationId?: string;
  },
): Promise<{ replaced: boolean; previousPaymentId: string | null }> {
  if (input.confirmed !== true || input.reason.trim().length < 5) throw new ValidationError('Confirm the order addition and provide a reason.');
  const collectedAmount = money(dec(input.collectedAmount));
  if (collectedAmount.lessThan(0)) throw new ValidationError('Collected amount cannot be negative.');
  const deductions = {
    delivery: input.deliveryCharge === null ? null : money(dec(input.deliveryCharge)),
    cod: input.codCharge === null ? null : money(dec(input.codCharge)),
    other: input.otherCharge === null ? null : money(dec(input.otherCharge)),
    returnCharge: input.returnCharge === null ? null : money(dec(input.returnCharge)),
  };
  if (Object.values(deductions).some((value) => value?.lessThan(0))) throw new ValidationError('Courier charges cannot be negative.');

  let unmatchedConsignmentId: string | null = null;
  if (input.unmatchedReference) {
    const stored = await prisma.courierPayment.findUnique({
      where: { id: input.paymentId },
      select: { provider: true, paymentId: true },
    });
    if (!stored) throw new NotFoundError('Courier payment');
    const { provider, credentials, supportsPayments } = await paymentProviderFor(stored.provider);
    if (!supportsPayments) throw new DomainError(`${provider.info.name} does not expose payment details.`, 'NO_PAYMENT_API');
    if (!provider.isConfigured(credentials)) throw new ValidationError(`${provider.info.name} is not configured yet.`);
    let snapshot: CourierPaymentSnapshot;
    try {
      const requestedId = canonicalPaymentId(provider.info.id, stored.paymentId);
      snapshot = validatePaymentSnapshot(
        provider.info.id,
        await fetchPaymentFromAdapter(provider, credentials, requestedId),
        requestedId,
      );
    } catch (error) {
      throw new DomainError(`Could not verify this courier reference: ${error instanceof Error ? error.message : 'unknown error'}.`, 'COURIER_UNAVAILABLE');
    }
    const row = snapshot.consignments.find((entry) => entry.reference === input.unmatchedReference);
    if (!row) throw new ConflictError('This courier reference is no longer in the latest payment details. Refresh the payment and try again.');
    if (!isValidCourierConsignmentId(row.consignmentId)) {
      throw new DomainError('This courier reference has no valid consignment ID and cannot be manually linked to a system order.', 'ORDER_NOT_ELIGIBLE');
    }
    unmatchedConsignmentId = row.consignmentId!.trim();
  }

  try {
    return await withTransaction(async (tx) => {
      const payment = await tx.courierPayment.findUnique({
        where: { id: input.paymentId },
        select: { id: true, provider: true, paymentId: true, status: true, matchedOrderCount: true, unmatchedOrderCount: true },
      });
      if (!payment) throw new NotFoundError('Courier payment');
      if (payment.status === 'CANCELLED_PAYMENT') throw new DomainError('A cancelled payment cannot be matched.', 'PAYMENT_CANCELLED');

      const order = await tx.order.findUnique({
        where: { id: input.orderId },
        select: {
          id: true,
          code: true,
          storeId: true,
          customerCollectable: true,
          amountPaid: true,
          courierStatus: true,
          settlementStatus: true,
          channel: true,
          consignment: { select: { provider: true, consignmentId: true } },
        },
      });
      if (!order) throw new NotFoundError('Order');
      if (input.unmatchedReference && (
        !unmatchedConsignmentId ||
        order.consignment?.provider !== payment.provider ||
        order.consignment.consignmentId !== unmatchedConsignmentId
      )) {
        throw new ConflictError('Only the system order with the exact courier consignment ID can be linked to this reference.');
      }
      if (input.unmatchedReference && unmatchedConsignmentId) {
        const matchingOrders = await tx.order.findMany({
          where: { consignment: { is: { provider: payment.provider, consignmentId: unmatchedConsignmentId } } },
          take: 2,
          select: { id: true },
        });
        if (matchingOrders.length !== 1 || matchingOrders[0]?.id !== order.id) {
          throw new ConflictError('This courier consignment ID is not unique across system orders and cannot be linked safely.');
        }
      }
      if (order.channel === 'IN_STORE') {
        throw new DomainError('In-store orders are settled at the counter and cannot be added to courier payments.', 'NOT_APPLICABLE');
      }
      const hasConsignmentId = Boolean(order.consignment?.consignmentId?.trim());
      const courierStatusEligible = ['DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED'].includes(order.courierStatus);
      if (!hasConsignmentId && (order.settlementStatus === 'NOT_APPLICABLE' || !courierStatusEligible)) {
        throw new DomainError('A courier consignment ID is required unless the order is delivered, partially delivered, or returned.', 'ORDER_NOT_ELIGIBLE');
      }

      const current = await tx.orderPaymentAssociation.findFirst({
        where: { orderId: order.id, isActive: true },
        select: { id: true, courierPaymentId: true, courierPayment: { select: { paymentId: true } } },
      });
      const replace = input.replaceAssociation === true;
      if (current && !replace) {
        throw new ConflictError(`This order is already associated with payment ${current.courierPayment.paymentId}. Review and explicitly replace the active association.`, {
          currentPayment: current.courierPayment.paymentId,
          currentPaymentId: current.courierPaymentId,
        });
      }
      if (current && (!input.expectedCurrentAssociationId || input.expectedCurrentAssociationId !== current.id)) {
        throw new ConflictError('The order association changed after you selected it. Refresh the payment and confirm the replacement again.', {
          currentAssociationId: current.id,
          currentPayment: current.courierPayment.paymentId,
          currentPaymentId: current.courierPaymentId,
        });
      }
      if (!current && input.expectedCurrentAssociationId) {
        throw new ConflictError('The order is no longer associated with the payment you selected. Refresh and try again.');
      }
      if (current) {
        await tx.orderPaymentAssociation.update({
          where: { id: current.id },
          data: {
            isActive: false,
            activeOrderId: null,
            suppressAutomaticMatch: true,
            replacedAt: new Date(),
            replacedReason: input.reason,
            actorId: user.id,
            actorName: user.name,
          },
        });
      }

      await tx.orderPaymentAssociation.create({
        data: {
          activeOrderId: order.id,
          orderId: order.id,
          courierPaymentId: payment.id,
          courierReference: input.unmatchedReference ?? order.consignment?.consignmentId ?? null,
          amount: collectedAmount,
          allocatedDelivery: deductions.delivery,
          allocatedCod: deductions.cod,
          allocatedOther: deductions.other,
          allocatedReturn: deductions.returnCharge,
          matchedBy: 'MANUAL',
          allocationNote: input.reason,
          suppressAutomaticMatch: false,
          actorId: user.id,
          actorName: user.name,
        },
      });

      await syncOrderSettlement(tx, order.id);
      if (input.unmatchedReference) {
        await tx.courierPayment.update({
          where: { id: payment.id },
          data: {
            matchedOrderCount: (payment.matchedOrderCount ?? 0) + 1,
            unmatchedOrderCount: Math.max(0, (payment.unmatchedOrderCount ?? 0) - 1),
          },
        });
      }
      await recomputePaymentTotals(tx, payment.id);
      if (current) await recomputePaymentTotals(tx, current.courierPaymentId);
      await recordActivity(tx, user, {
        module: 'payments',
        action: 'PAYMENT_ORDER_MANUALLY_ADDED',
        entityType: 'Order',
        entityId: order.id,
        entityRef: order.code,
        storeId: order.storeId,
        reason: input.reason,
        beforeData: current ? { payment: current.courierPayment.paymentId } : null,
        afterData: {
          payment: payment.paymentId,
          collectedAmount: collectedAmount.toString(),
          charges: Object.fromEntries(Object.entries(deductions).map(([key, value]) => [key, value?.toString() ?? null])),
        },
      });
      return { replaced: Boolean(current), previousPaymentId: current?.courierPaymentId ?? null };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ConflictError('This order was linked to another courier payment at the same time. No changes were made.');
    throw error;
  }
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
      select: { id: true, provider: true, paymentId: true, deliveryCharge: true, codCharge: true, otherCharge: true, returnCharge: true },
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
    const allocated = (await activeAssociationTotals(tx, payment.id)).allocatedDeductions;
    const remaining = money(totalDeductions.minus(allocated));
    if (amount.greaterThan(remaining)) {
      throw new DomainError(`Only ${remaining.toFixed(2)} of deductions is still unallocated.`, 'OVER_ALLOCATION');
    }

    await tx.orderPaymentAssociation.update({
      where: { id: association.id },
      data: { allocatedDeduction: dec(association.allocatedDeduction).plus(amount), allocationNote: input.reason },
    });
    await syncOrderSettlement(tx, input.orderId);
    await recomputePaymentTotals(tx, payment.id);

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
