import 'server-only';

import type { Prisma } from '@prisma/client';
import type { Tx } from '@/lib/db';
import { computeOrderProfitSnapshot } from '@/features/orders/profit';
import { computeCourierPaymentProfitLoss } from '@/features/payments/profit';
import { dec, money } from '@/lib/money';

export const ORDER_FINANCIAL_SELECT = {
  id: true,
  channel: true,
  isExchange: true,
  originalOrderId: true,
  collectedAmount: true,
  amountPaid: true,
  courierCollectedAmount: true,
  courierDeductionDelivery: true,
  courierDeductionCod: true,
  refundedAmount: true,
  exchangeItemCost: true,
  lines: { select: { quantity: true, status: true, productCostSnapshot: true } },
  exchangeLinksAsNew: {
    where: { status: { not: 'CANCELLED' } },
    select: { quantity: true, status: true, originalLine: { select: { productCostSnapshot: true } } },
  },
} satisfies Prisma.OrderSelect;

type OrderFinancialRow = Prisma.OrderGetPayload<{ select: typeof ORDER_FINANCIAL_SELECT }>;

/** Locks an order-payment source before reading its accounting status. */
export async function lockCourierPaymentRow(tx: Tx, paymentId: string): Promise<string | null> {
  const rows = await tx.$queryRaw<Array<{ accountingStatus: string }>>`
    SELECT "accountingStatus"::text AS "accountingStatus"
    FROM "CourierPayment"
    WHERE "id" = ${paymentId}
    FOR UPDATE
  `;
  return rows[0]?.accountingStatus ?? null;
}

export async function lockInStorePaymentRow(tx: Tx, paymentId: string): Promise<string | null> {
  const rows = await tx.$queryRaw<Array<{ accountingStatus: string }>>`
    SELECT "accountingStatus"::text AS "accountingStatus"
    FROM "InStorePayment"
    WHERE "id" = ${paymentId}
    FOR UPDATE
  `;
  return rows[0]?.accountingStatus ?? null;
}

export async function lockOrderRow(tx: Tx, orderId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE
  `;
  return rows.length > 0;
}

function orderSnapshot(order: OrderFinancialRow) {
  return computeOrderProfitSnapshot(order);
}

/** Recalculates the shared order P/L and refreshes its unaccounted payment source. */
export async function recalculateOrderFinancials(tx: Tx, orderId: string): Promise<void> {
  if (!(await lockOrderRow(tx, orderId))) return;
  const order = await tx.order.findUnique({ where: { id: orderId }, select: ORDER_FINANCIAL_SELECT });
  if (!order) return;
  const snapshot = orderSnapshot(order);
  await tx.order.update({
    where: { id: orderId },
    data: {
      profitLossResolved: snapshot.resolved,
      profitLossAmount: snapshot.profitLossAmount,
      resolvedLineItemCost: snapshot.resolvedLineItemCost,
    },
  });
  await refreshPaymentSummaryForOrder(tx, orderId);
}

/** Refreshes an unaccounted batch's stored reporting totals. */
export async function refreshAccountingBatchSummary(tx: Tx, batchId: string): Promise<void> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "AccountingBatch" WHERE "id" = ${batchId} FOR UPDATE
  `;
  if (locked.length === 0) return;
  const batch = await tx.accountingBatch.findUnique({
    where: { id: batchId },
    select: {
      id: true,
      accountingStatus: true,
      inStorePayments: { select: { profitLossAmount: true } },
      courierPayments: { select: { profitLossAmount: true } },
      expenses: { select: { amount: true } },
    },
  });
  if (!batch || batch.accountingStatus === 'ACCOUNTED') return;

  const totalInStoreProfitLoss = money(batch.inStorePayments.reduce((total, payment) => total.plus(payment.profitLossAmount), dec(0)));
  const totalCourierPaymentProfitLoss = money(batch.courierPayments.reduce((total, payment) => total.plus(payment.profitLossAmount), dec(0)));
  const totalExpenses = money(batch.expenses.reduce((total, expense) => total.plus(expense.amount), dec(0)));
  const profitLossAmount = money(totalInStoreProfitLoss.plus(totalCourierPaymentProfitLoss).minus(totalExpenses));

  await tx.accountingBatch.updateMany({
    where: { id: batch.id, accountingStatus: 'NOT_ACCOUNTED' },
    data: { totalInStoreProfitLoss, totalCourierPaymentProfitLoss, totalExpenses, profitLossAmount },
  });
}

/** Recomputes the shared order P/L and immutable-unless-accounted in-store snapshot. */
export async function refreshInStorePaymentSummary(tx: Tx, paymentId: string, options: { refreshBatch?: boolean } = {}): Promise<void> {
  const accountingStatus = await lockInStorePaymentRow(tx, paymentId);
  if (!accountingStatus || accountingStatus === 'ACCOUNTED') return;
  const payment = await tx.inStorePayment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      accountingStatus: true,
      accountingBatchId: true,
      associations: {
        where: { isActive: true, isIncluded: true },
        select: { order: { select: ORDER_FINANCIAL_SELECT } },
      },
    },
  });
  if (!payment || payment.accountingStatus === 'ACCOUNTED') return;

  let totalCollected = dec(0);
  let profitLossAmount = dec(0);
  for (const association of payment.associations) {
    const snapshot = orderSnapshot(association.order);
    totalCollected = totalCollected.plus(snapshot.totalCollected);
    profitLossAmount = profitLossAmount.plus(snapshot.profitLossAmount);
  }
  totalCollected = money(totalCollected);
  profitLossAmount = money(profitLossAmount);

  await tx.inStorePayment.update({ where: { id: payment.id }, data: { totalCollected, profitLossAmount } });
  if (payment.accountingBatchId && options.refreshBatch !== false) await refreshAccountingBatchSummary(tx, payment.accountingBatchId);
}

/** Recomputes matched-order P/L only; courier gross collections are never profit. */
export async function refreshCourierPaymentSummary(tx: Tx, paymentId: string, options: { refreshBatch?: boolean } = {}): Promise<void> {
  const accountingStatus = await lockCourierPaymentRow(tx, paymentId);
  if (!accountingStatus || accountingStatus === 'ACCOUNTED') return;
  const payment = await tx.courierPayment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      accountingStatus: true,
      accountingBatchId: true,
      apiCharges: true,
      deliveryCharge: true,
      codCharge: true,
      otherCharge: true,
      returnCharge: true,
      associations: {
        where: { isActive: true, isIncluded: true },
        select: { order: { select: ORDER_FINANCIAL_SELECT } },
      },
    },
  });
  if (!payment || payment.accountingStatus === 'ACCOUNTED') return;

  const profitLossAmount = computeCourierPaymentProfitLoss(
    payment.associations.map((association) => orderSnapshot(association.order).profitLossAmount),
    payment,
  );

  await tx.courierPayment.update({ where: { id: payment.id }, data: { profitLossAmount } });
  if (payment.accountingBatchId && options.refreshBatch !== false) await refreshAccountingBatchSummary(tx, payment.accountingBatchId);
}

/**
 * An order mutation refreshes its one active source payment if that payment has
 * not been accounted. The unique shared association key guarantees there can be
 * at most one such source across courier and in-store payments.
 */
export async function refreshPaymentSummaryForOrder(tx: Tx, orderId: string): Promise<void> {
  const association = await tx.orderPaymentAssociation.findFirst({
    where: { orderId, isActive: true },
    select: { courierPaymentId: true, inStorePaymentId: true },
  });
  if (!association) return;
  if (association.courierPaymentId) {
    await refreshCourierPaymentSummary(tx, association.courierPaymentId);
  } else if (association.inStorePaymentId) {
    await refreshInStorePaymentSummary(tx, association.inStorePaymentId);
  }
}
