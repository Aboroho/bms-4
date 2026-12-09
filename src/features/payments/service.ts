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

/** Recomputes the derived totals on a batch after any match change. */
async function recomputePaymentTotals(tx: Tx, paymentId: string): Promise<void> {
  const payment = await tx.courierPayment.findUniqueOrThrow({ where: { id: paymentId }, select: { amount: true, returnCharge: true } });
  const active = await tx.orderPaymentAssociation.aggregate({ where: { courierPaymentId: paymentId, isActive: true }, _sum: { amount: true } });
  const allocated = money(dec(active._sum.amount ?? 0));
  const remaining = money(dec(payment.amount).minus(allocated));
  await tx.courierPayment.update({
    where: { id: paymentId },
    data: { unallocatedAmount: remaining.lessThan(0) ? dec(0) : remaining, isVerified: allocated.greaterThan(0) },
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

export async function listCourierPayments(params: { q?: string; provider?: string; status?: string; page: number; pageSize: number }) {
  const conditions: Prisma.CourierPaymentWhereInput[] = [];
  if (params.provider) conditions.push({ provider: params.provider });
  if (params.status) conditions.push({ status: params.status as never });
  if (params.q) conditions.push({ OR: [{ paymentId: { contains: params.q } }, { provider: { contains: params.q } }] });
  const where: Prisma.CourierPaymentWhereInput = conditions.length > 0 ? { AND: conditions } : {};
  const [rows, total, totals] = await Promise.all([
    prisma.courierPayment.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
      select: { ...PAYMENT_SELECT, _count: { select: { associations: { where: { isActive: true } } } } },
    }),
    prisma.courierPayment.count({ where }),
    prisma.courierPayment.aggregate({ where, _sum: { amount: true, unallocatedAmount: true, returnCharge: true } }),
  ]);
  return { rows, total, totals };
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
          allocationNote: true,
          actorName: true,
          createdAt: true,
          order: { select: { id: true, code: true, customerName: true, customerCollectable: true, courierStatus: true, settlementStatus: true } },
        },
      },
    },
  });
  if (!payment) throw new NotFoundError('Courier payment');
  return payment;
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
    select: { id: true, code: true, customerName: true, customerCollectable: true, settlementStatus: true, courierStatus: true },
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
