import 'server-only';
import type { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ConflictError, DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { dec, money, sum } from '@/lib/money';
import { parseBusinessDate } from '@/lib/dates';
import type { SessionUser } from '@/lib/auth/session';
import type { CourierPaymentInput } from '@/features/payments/schemas/payments.schema';
import { getProvider } from '@/integrations/courier';
import { normalizeCourierPaymentId } from '@/integrations/courier/service';
import { lockCourierPaymentRow, lockOrderRow, refreshCourierPaymentSummary } from '@/features/financials/application/workflows/recalculation';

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

export const PAYMENT_SELECT = {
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

/**
 * Recomputes the derived totals on a batch after any match change.
 *
 * Verification is a separate fact: it means the courier confirmed the payment,
 * not that some order has been matched to it. Older code conflated the two, which
 * made every freshly synced batch look unverified and every matched one verified.
 */
export async function activeAssociationTotals(tx: Tx, paymentId: string): Promise<{ matched: Prisma.Decimal }> {
  const active = await tx.orderPaymentAssociation.aggregate({
    where: { courierPaymentId: paymentId, isActive: true, isIncluded: true },
    _sum: { amount: true },
  });
  return { matched: money(dec(active._sum.amount ?? 0)) };
}

export async function refreshCourierPaymentMatchCounts(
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

export async function recomputePaymentTotals(tx: Tx, paymentId: string): Promise<void> {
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

export function canonicalPaymentId(providerId: string, value: string): string {
  return normalizeCourierPaymentId(getProvider(providerId), value);
}

export function steadfastPaymentIdAlias(providerId: string, value: string): string | null {
  if (providerId !== 'steadfast') return null;
  const canonical = canonicalPaymentId(providerId, value);
  const display = /^SFC[-_ ]?(\d+)$/i.exec(canonical);
  if (display) return display[1]!;
  const numeric = /^(\d+)$/.exec(canonical);
  return numeric ? `SFC-${numeric[1]}` : null;
}

export async function findPaymentBySnapshotId(tx: Tx, providerId: string, paymentId: string) {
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
