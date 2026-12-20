import 'server-only';

import type { Tx } from '@/lib/db';
import { dec, money } from '@/lib/money';
import { deriveOrderSettlement } from '@/features/financials/application/queries/order-financials';

/**
 * Financial refresh workflows.
 *
 * Orders no longer cache a profit/loss or collected total. A mutation instead:
 *   1. re-derives the order's settlement status from its collections, and
 *   2. flags any payment-batch snapshot of that order as stale.
 *
 * Payment batches own their snapshots; accounting batches own their summaries.
 * Both are recomputed here from the authoritative records.
 */

export async function lockOrderRow(tx: Tx, orderId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Order" WHERE "id" = ${orderId} FOR UPDATE
  `;
  return rows.length > 0;
}

/** Locks a courier payment row. Courier payments are reconciliation records, not accounting sources. */
export async function lockCourierPaymentRow(tx: Tx, paymentId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "CourierPayment" WHERE "id" = ${paymentId} FOR UPDATE
  `;
  return rows.length > 0;
}

export async function lockPaymentBatchRow(
  tx: Tx,
  paymentBatchId: string,
): Promise<{ id: string; storeId: string; accountingStatus: string | null } | null> {
  const rows = await tx.$queryRaw<Array<{ id: string; storeId: string; accountingStatus: string | null }>>`
    SELECT pb."id", pb."storeId", ab."accountingStatus"::text AS "accountingStatus"
    FROM "PaymentBatch" pb
    LEFT JOIN "AccountingBatch" ab ON ab."id" = pb."accountingBatchId"
    WHERE pb."id" = ${paymentBatchId}
    FOR UPDATE OF pb
  `;
  return rows[0] ?? null;
}

export async function lockAccountingBatchRow(
  tx: Tx,
  batchId: string,
): Promise<{ id: string; storeId: string; accountingStatus: string } | null> {
  const rows = await tx.$queryRaw<Array<{ id: string; storeId: string; accountingStatus: string }>>`
    SELECT "id", "storeId", "accountingStatus"::text AS "accountingStatus"
    FROM "AccountingBatch" WHERE "id" = ${batchId} FOR UPDATE
  `;
  return rows[0] ?? null;
}

/**
 * Flags the payment-batch snapshot of an order as stale.
 *
 * Snapshots are historical evidence: they are never silently rewritten. A stale
 * snapshot blocks the accounting batch from closing until someone resyncs the
 * payment batch, which replaces every snapshot atomically.
 */
export async function markOrderSnapshotStale(tx: Tx, orderId: string, reason: string): Promise<void> {
  const snapshot = await tx.paymentBatchOrder.findUnique({
    where: { orderId },
    select: {
      id: true,
      isStale: true,
      paymentBatchId: true,
      paymentBatch: { select: { accountingBatch: { select: { accountingStatus: true } } } },
    },
  });
  if (!snapshot) return;
  // A closed parent is locked: its snapshot stays exactly as it was accounted.
  if (snapshot.paymentBatch.accountingBatch?.accountingStatus === 'ACCOUNTED') return;
  if (!snapshot.isStale) {
    await tx.paymentBatchOrder.update({
      where: { id: snapshot.id },
      data: { isStale: true, staleReason: reason.slice(0, 500) },
    });
  }
  const staleOrderCount = await tx.paymentBatchOrder.count({
    where: { paymentBatchId: snapshot.paymentBatchId, isStale: true },
  });
  await tx.paymentBatch.update({ where: { id: snapshot.paymentBatchId }, data: { staleOrderCount } });
}

/**
 * Recomputes an unaccounted accounting batch's stored reporting totals from its
 * sources: payment batches (already resolved P/L) and expenses.
 */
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
      paymentBatches: { select: { profitLossAmount: true } },
      expenses: { select: { amount: true } },
    },
  });
  if (!batch || batch.accountingStatus === 'ACCOUNTED') return;

  const totalPaymentBatchProfitLoss = money(batch.paymentBatches.reduce((total, paymentBatch) => total.plus(paymentBatch.profitLossAmount), dec(0)));
  const totalExpenses = money(batch.expenses.reduce((total, expense) => total.plus(expense.amount), dec(0)));
  const profitLossAmount = money(totalPaymentBatchProfitLoss.minus(totalExpenses));

  await tx.accountingBatch.updateMany({
    where: { id: batch.id, accountingStatus: 'NOT_ACCOUNTED' },
    data: { totalPaymentBatchProfitLoss, totalExpenses, profitLossAmount },
  });
}

/**
 * Refreshes an order after any financial mutation.
 *
 * Settlement is derived, never stored from a caller's guess. The optimistic
 * edit version is deliberately *not* touched: `Order.version` is the document
 * revision that guards concurrent form edits, and recording money (a payment,
 * a courier charge, a refund) must never invalidate someone's open order form.
 */
export async function recalculateOrderFinancials(tx: Tx, orderId: string): Promise<void> {
  if (!(await lockOrderRow(tx, orderId))) return;
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { id: true, channel: true } });
  if (!order) return;
  const settlementStatus = order.channel === 'IN_STORE'
    ? 'SETTLED'
    : await deriveOrderSettlement(tx, orderId);
  await tx.order.update({ where: { id: orderId }, data: { settlementStatus } });
  await markOrderSnapshotStale(
    tx,
    orderId,
    'Order financial records changed after this snapshot was taken.',
  );
}
