import 'server-only';

import type { Tx } from '@/lib/db';
import { ConflictError } from '@/lib/errors';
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

type OrderPaymentAssociation = {
  paymentBatchOrderId: string;
  paymentBatchId: string;
  accountingBatchId: string | null;
  accountingStatus: string | null;
};

async function readOrderPaymentAssociation(tx: Tx, orderId: string): Promise<OrderPaymentAssociation | null> {
  const snapshot = await tx.paymentBatchOrder.findUnique({
    where: { orderId },
    select: {
      id: true,
      paymentBatchId: true,
      paymentBatch: { select: { accountingBatchId: true, accountingBatch: { select: { accountingStatus: true } } } },
    },
  });
  if (!snapshot) return null;
  return {
    paymentBatchOrderId: snapshot.id,
    paymentBatchId: snapshot.paymentBatchId,
    accountingBatchId: snapshot.paymentBatch.accountingBatchId,
    accountingStatus: snapshot.paymentBatch.accountingBatch ? String(snapshot.paymentBatch.accountingBatch.accountingStatus) : null,
  };
}

function sameAssociation(a: OrderPaymentAssociation | null, b: OrderPaymentAssociation | null): boolean {
  // Identity only: the accounting *status* may legitimately change while a
  // transaction waits for the parent lock (finalization closing an open
  // batch). That is re-read under the lock and reported through the
  // returned context, not treated as an association change.
  if (a === null || b === null) return a === b;
  return a.paymentBatchOrderId === b.paymentBatchOrderId
    && a.paymentBatchId === b.paymentBatchId
    && a.accountingBatchId === b.accountingBatchId;
}

/**
 * The payment/accounting context an order financial mutation runs under,
 * after every relevant row has been locked in canonical order.
 */
export type OrderFinancialLockContext =
  | { kind: 'UNASSIGNED'; paymentBatchId: null; accountingBatchId: null; accountingStatus: null; paymentBatchOrderId: null }
  | { kind: 'UNATTACHED'; paymentBatchId: string; accountingBatchId: null; accountingStatus: null; paymentBatchOrderId: string }
  | { kind: 'OPEN_ACCOUNTING'; paymentBatchId: string; accountingBatchId: string; accountingStatus: string; paymentBatchOrderId: string }
  | { kind: 'ACCOUNTED'; paymentBatchId: string; accountingBatchId: string; accountingStatus: 'ACCOUNTED'; paymentBatchOrderId: string };

function contextFromAssociation(association: OrderPaymentAssociation | null): OrderFinancialLockContext {
  if (!association) {
    return { kind: 'UNASSIGNED', paymentBatchId: null, accountingBatchId: null, accountingStatus: null, paymentBatchOrderId: null };
  }
  if (!association.accountingBatchId) {
    return { kind: 'UNATTACHED', paymentBatchId: association.paymentBatchId, accountingBatchId: null, accountingStatus: null, paymentBatchOrderId: association.paymentBatchOrderId };
  }
  if (association.accountingStatus === 'ACCOUNTED') {
    return { kind: 'ACCOUNTED', paymentBatchId: association.paymentBatchId, accountingBatchId: association.accountingBatchId, accountingStatus: 'ACCOUNTED', paymentBatchOrderId: association.paymentBatchOrderId };
  }
  return { kind: 'OPEN_ACCOUNTING', paymentBatchId: association.paymentBatchId, accountingBatchId: association.accountingBatchId, accountingStatus: association.accountingStatus ?? 'NOT_ACCOUNTED', paymentBatchOrderId: association.paymentBatchOrderId };
}

/**
 * Locks an order's financial context in the canonical order
 * AccountingBatch → PaymentBatch → Order and returns the verified context.
 *
 * The association is first read without locking, the planned parents are
 * locked, the order row is locked last, and the association is then re-read
 * under those locks. If membership or the accounting parent changed while
 * the locks were being acquired (a concurrent batch creation, attach or
 * detach), a ConflictError aborts the whole transaction so the caller can
 * retry against the current relationship — the newly discovered parent is
 * never locked while the order lock is already held, which is exactly the
 * inversion that deadlocked against payment-batch resynchronization.
 *
 * Returns null when the order does not exist (nothing was locked beyond a
 * possibly vanished parent/payment row, which the caller's rollback or
 * not-found path releases with the transaction).
 */
export async function lockOrderFinancialContext(tx: Tx, orderId: string): Promise<OrderFinancialLockContext | null> {
  const planned = await readOrderPaymentAssociation(tx, orderId);
  let lockedAccountingStatus: string | null = null;
  if (planned?.accountingBatchId) {
    const locked = await lockAccountingBatchRow(tx, planned.accountingBatchId);
    lockedAccountingStatus = locked?.accountingStatus ?? null;
  }
  if (planned) await lockPaymentBatchRow(tx, planned.paymentBatchId);
  if (!(await lockOrderRow(tx, orderId))) return null;
  const current = await readOrderPaymentAssociation(tx, orderId);
  if (!sameAssociation(planned, current)
    || (planned?.accountingBatchId && lockedAccountingStatus !== current?.accountingStatus)) {
    throw new ConflictError('The payment-batch association for this order changed while its financial locks were being taken. Nothing was changed; try again.');
  }
  return contextFromAssociation(current);
}

/**
 * Batch form of {@link lockOrderFinancialContext} for workflows that touch
 * several orders at once (courier payment snapshots): every associated
 * accounting batch is locked first (id order), then every payment batch
 * (id order), then every order (id order), and each association is verified
 * unchanged under those locks.
 */
export async function lockOrdersFinancialContext(tx: Tx, orderIds: string[]): Promise<void> {
  const uniqueOrderIds = [...new Set(orderIds)].sort();
  if (uniqueOrderIds.length === 0) return;
  const plannedRows = await tx.paymentBatchOrder.findMany({
    where: { orderId: { in: uniqueOrderIds } },
    select: {
      orderId: true,
      id: true,
      paymentBatchId: true,
      paymentBatch: { select: { accountingBatchId: true, accountingBatch: { select: { accountingStatus: true } } } },
    },
  });
  const plannedByOrder = new Map<string, OrderPaymentAssociation>();
  for (const row of plannedRows) {
    plannedByOrder.set(row.orderId, {
      paymentBatchOrderId: row.id,
      paymentBatchId: row.paymentBatchId,
      accountingBatchId: row.paymentBatch.accountingBatchId,
      accountingStatus: row.paymentBatch.accountingBatch ? String(row.paymentBatch.accountingBatch.accountingStatus) : null,
    });
  }
  const accountingBatchIds = [...new Set(plannedRows.map((row) => row.paymentBatch.accountingBatchId).filter((id): id is string => id !== null))].sort();
  for (const batchId of accountingBatchIds) await lockAccountingBatchRow(tx, batchId);
  const paymentBatchIds = [...new Set(plannedRows.map((row) => row.paymentBatchId))].sort();
  for (const batchId of paymentBatchIds) await lockPaymentBatchRow(tx, batchId);
  for (const orderId of uniqueOrderIds) await lockOrderRow(tx, orderId);

  const currentRows = await tx.paymentBatchOrder.findMany({
    where: { orderId: { in: uniqueOrderIds } },
    select: {
      orderId: true,
      id: true,
      paymentBatchId: true,
      paymentBatch: { select: { accountingBatchId: true, accountingBatch: { select: { accountingStatus: true } } } },
    },
  });
  const currentByOrder = new Map<string, OrderPaymentAssociation>();
  for (const row of currentRows) {
    currentByOrder.set(row.orderId, {
      paymentBatchOrderId: row.id,
      paymentBatchId: row.paymentBatchId,
      accountingBatchId: row.paymentBatch.accountingBatchId,
      accountingStatus: row.paymentBatch.accountingBatch ? String(row.paymentBatch.accountingBatch.accountingStatus) : null,
    });
  }
  for (const orderId of uniqueOrderIds) {
    if (!sameAssociation(plannedByOrder.get(orderId) ?? null, currentByOrder.get(orderId) ?? null)) {
      throw new ConflictError('The payment-batch association for an order changed while its financial locks were being taken. Nothing was changed; try again.');
    }
  }
}

/**
 * Flags the payment-batch snapshot of an order as stale.
 *
 * Snapshots are historical evidence: they are never silently rewritten. A stale
 * snapshot blocks the accounting batch from closing until someone resyncs the
 * payment batch, which replaces every snapshot atomically.
 */
export async function markOrderSnapshotStale(
  tx: Tx,
  orderId: string,
  reason: string,
  context?: OrderFinancialLockContext,
): Promise<void> {
  const snapshot = await tx.paymentBatchOrder.findUnique({
    where: { orderId },
    select: {
      id: true,
      isStale: true,
      paymentBatchId: true,
      paymentBatch: { select: { accountingBatch: { select: { accountingStatus: true } } } },
    },
  });
  if (context) {
    // The caller locked and verified the association; never write a stale
    // flag onto a snapshot belonging to a different batch than validated.
    if (context.kind === 'UNASSIGNED' ? snapshot !== null : !snapshot || snapshot.paymentBatchId !== context.paymentBatchId || snapshot.id !== context.paymentBatchOrderId) {
      throw new ConflictError('The payment-batch association for this order changed while its financial locks were being taken. Nothing was changed; try again.');
    }
  }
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
  // Canonical order AccountingBatch → PaymentBatch → Order: lock the
  // payment/accounting context BEFORE the order row, so a concurrent
  // payment-batch resync (which takes the same order of locks) can never
  // deadlock against this refresh. Callers that already hold the order lock
  // for their own workflow re-lock the same rows here as no-ops; the
  // association is re-verified either way.
  const context = await lockOrderFinancialContext(tx, orderId);
  if (!context) return;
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
    context,
  );
}
