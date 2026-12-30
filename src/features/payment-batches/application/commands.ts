import 'server-only';
import type { Prisma } from '@prisma/client';


import { type Tx } from '@/lib/db';
import { isUniqueConstraintError, withTransaction } from '@/lib/db-utils';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { nextDocumentNumber } from '@/lib/documents';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { lockAccountingBatchRow, lockOrderRow, lockPaymentBatchRow, refreshAccountingBatchSummary } from '@/features/financials/server';
import { ORDER_FINANCIAL_SELECT, orderFinancialsFromRow } from '@/features/financials/server';
import {
  buildPaymentBatchSnapshot,
  evaluatePaymentBatchEligibility,
  summarizePaymentBatchOrders,
} from '@/features/payment-batches/domain/payment-batch';
import {
  addPaymentBatchOrdersSchema,
  createPaymentBatchSchema,
  deletePaymentBatchSchema,
  removePaymentBatchOrderSchema,
  renamePaymentBatchSchema,
  resyncPaymentBatchSchema,
} from '@/features/payment-batches/schemas/payment-batches.schema';
import { canInStore } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Payment batch commands.
 *
 * A batch is created from an explicit order selection, then every order in it
 * carries an immutable snapshot. Re-syncing recalculates only the orders that
 * are currently part of the batch; it never adds or removes one. A batch whose
 * parent accounting batch is closed is locked against every mutation.
 */

type LockedBatch = { id: string; reference: string; storeId: string; accountingBatchId: string | null };

async function requireOpenBatch(tx: Tx, paymentBatchId: string): Promise<LockedBatch> {
  /*
   * Canonical lock order for every batch operation: AccountingBatch →
   * PaymentBatch → Expense → Order. Accounting commands lock the parent
   * first; locking the payment batch first here deadlocked against
   * finalization/reopening (each side then waited on the other's lock).
   *
   * So: read the current parent without locking, lock it FIRST when one
   * exists, then lock the payment batch and verify the relationship still
   * matches what was read. While the parent lock is held its status cannot
   * change, and a concurrent attach/detach (which must take the same locks
   * in this order, or contend for the payment-batch row) surfaces as the
   * explicit conflict below instead of a corrupted summary or a deadlock.
   * An unassigned batch takes no parent lock at all.
   */
  const current = await tx.paymentBatch.findUnique({
    where: { id: paymentBatchId },
    select: { id: true, accountingBatchId: true },
  });
  if (!current) throw new NotFoundError('Payment batch');
  let locked: Awaited<ReturnType<typeof lockAccountingBatchRow>> = null;
  if (current.accountingBatchId) {
    locked = await lockAccountingBatchRow(tx, current.accountingBatchId);
    // A missing parent row (null) means it was deleted concurrently (the FK
    // nulls this reference); the re-read below then mismatches and aborts.
  }
  const lockedBatch = await lockPaymentBatchRow(tx, paymentBatchId);
  if (!lockedBatch) throw new NotFoundError('Payment batch');
  const batch = await tx.paymentBatch.findUniqueOrThrow({
    where: { id: paymentBatchId },
    select: { id: true, reference: true, storeId: true, accountingBatchId: true },
  });
  if (batch.accountingBatchId !== current.accountingBatchId) {
    throw new ConflictError('This payment batch was attached to or detached from an accounting batch while the change was being prepared. Nothing was changed; try again.');
  }
  if (locked && locked.accountingStatus === 'ACCOUNTED') {
    throw new ConflictError('This payment batch belongs to a closed accounting batch and is locked.');
  }
  return batch;
}

async function snapshotOrder(tx: Tx, orderId: string) {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: ORDER_FINANCIAL_SELECT });
  if (!order) throw new NotFoundError('Order');
  const financials = orderFinancialsFromRow(order);
  const snapshot = buildPaymentBatchSnapshot({
    id: order.id,
    code: order.code,
    channel: order.channel,
    collectable: order.collectable?.amount ?? null,
    collections: order.collections,
    charges: order.charges,
    refunds: order.refunds,
    lines: order.lines,
    exchangeLinks: order.exchangeLinks,
    consignmentCod: order.consignment?.codAmount ?? null,
  });
  return { order, financials, snapshot };
}

async function refreshPaymentBatchTotals(tx: Tx, paymentBatchId: string): Promise<void> {
  const rows = await tx.paymentBatchOrder.findMany({
    where: { paymentBatchId },
    select: {
      totalCollected: true,
      totalCharges: true,
      totalRefunds: true,
      productCost: true,
      originalExchangedCost: true,
      profitLoss: true,
      resolved: true,
      isStale: true,
    },
  });
  const totals = summarizePaymentBatchOrders(rows);
  await tx.paymentBatch.update({
    where: { id: paymentBatchId },
    data: {
      totalCollected: totals.totalCollected,
      totalCharges: totals.totalCharges,
      totalRefunds: totals.totalRefunds,
      totalProductCost: totals.totalProductCost,
      totalOriginalExchangedCost: totals.totalOriginalExchangedCost,
      profitLossAmount: totals.profitLossAmount,
      isResolved: totals.isResolved,
      staleOrderCount: rows.filter((row) => row.isStale).length,
    },
  });
}

export async function createPaymentBatch(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string; orderCount: number }> {
  // Denial outranks validation (the action-guard invariant): authorize the
  // claimed target store from the raw payload before schema parsing, then
  // re-check authoritatively on the parsed input below.
  const claimedStoreId =
    typeof raw === 'object' && raw !== null ? (raw as { storeId?: unknown }).storeId : undefined;
  if (typeof claimedStoreId === 'string' && claimedStoreId && !canInStore(user, claimedStoreId, 'payments.batches.create')) {
    throw new ForbiddenError('You need the "payments.batches.create" permission in that store for this action.');
  }
  const input = createPaymentBatchSchema.parse(raw);
  if (!canInStore(user, input.storeId, 'payments.batches.create')) throw new ForbiddenError('You need the "payments.batches.create" permission in that store for this action.');
  if (input.orderIds.length === 0) throw new ValidationError('Select at least one eligible order.');

  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'payment-batch.create');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true, name: true, deletedAt: true } });
    if (!store || !store.isActive || store.deletedAt) throw new ValidationError('Choose an active store.', { storeId: ['Choose an active store'] });

    // Stable lock order prevents deadlocks between concurrent batch creations.
    const orderIds = [...input.orderIds].sort();
    for (const orderId of orderIds) {
      if (!(await lockOrderRow(tx, orderId))) throw new NotFoundError('Order');
    }

    const snapshots: Array<{ orderId: string; orderCode: string; snapshot: ReturnType<typeof buildPaymentBatchSnapshot> }> = [];
    const failures: string[] = [];
    for (const orderId of orderIds) {
      const { order, financials, snapshot } = await snapshotOrder(tx, orderId);
      const eligibility = evaluatePaymentBatchEligibility({
        code: order.code,
        storeId: order.storeId,
        targetStoreId: input.storeId,
        channel: order.channel,
        lines: order.lines,
        financials,
        alreadyBatched: order.paymentBatchOrder !== null,
      });
      if (!eligibility.eligible) failures.push(...eligibility.reasons);
      else snapshots.push({ orderId: order.id, orderCode: order.code, snapshot });
    }
    if (failures.length > 0) {
      throw new ConflictError(`Some selected orders are not eligible for a payment batch. ${failures.join(' ')}`);
    }

    const reference = await nextDocumentNumber(tx, 'PAYMENT_BATCH');
    const batch = await tx.paymentBatch.create({
      data: {
        reference,
        title: input.title?.trim() || null,
        storeId: input.storeId,
        createdById: user.id,
        createdByName: user.name,
        lastSyncedAt: new Date(),
        lastSyncedById: user.id,
        lastSyncedByName: user.name,
      },
      select: { id: true, reference: true },
    });

    const now = new Date();
    try {
      for (const entry of snapshots) {
        await tx.paymentBatchOrder.create({
          data: {
            paymentBatchId: batch.id,
            orderId: entry.orderId,
            orderCode: entry.orderCode,
            totalCollected: entry.snapshot.totalCollected,
            totalCharges: entry.snapshot.totalCharges,
            netReceived: entry.snapshot.netReceived,
            totalRefunds: entry.snapshot.totalRefunds,
            productCost: entry.snapshot.productCost,
            originalExchangedCost: entry.snapshot.originalExchangedCost,
            profitLoss: entry.snapshot.profitLoss,
            resolved: entry.snapshot.resolved,
            breakdown: entry.snapshot.breakdown as unknown as Prisma.InputJsonValue,
            snapshotAt: now,
          },
        });
      }
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictError('One of the selected orders was added to another payment batch at the same time. Nothing was changed.');
      }
      throw error;
    }
    await refreshPaymentBatchTotals(tx, batch.id);

    await recordActivity(tx, user, {
      module: 'payment_batches',
      action: 'PAYMENT_BATCH_CREATED',
      entityType: 'PaymentBatch',
      entityId: batch.id,
      entityRef: batch.reference,
      storeId: input.storeId,
      afterData: {
        storeName: store.name,
        orderCount: snapshots.length,
        orderCodes: snapshots.map((entry) => entry.orderCode),
      },
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'payment-batch.create' }, data: { resultRef: batch.id } });
    }
    return { ...batch, orderCount: snapshots.length };
  });
}

/**
 * Re-synchronizes a batch from the current order records.
 *
 * Every order currently in the batch is recalculated inside one transaction and
 * its snapshot is replaced; no order is added or removed. Stale snapshots are
 * reported before the sync but are never used as a fallback afterwards.
 */
export async function resyncPaymentBatch(user: SessionUser, raw: unknown): Promise<{ id: string; orderCount: number; staleBefore: number }> {
  const input = resyncPaymentBatchSchema.parse(raw);
  return withTransaction(async (tx) => {
    const batch = await requireOpenBatch(tx, input.paymentBatchId);
    if (!canInStore(user, batch.storeId, 'payments.batches.manage')) throw new ForbiddenError('You need the "payments.batches.manage" permission in that store for this action.');
    const rows = await tx.paymentBatchOrder.findMany({
      where: { paymentBatchId: batch.id },
      select: { id: true, orderId: true, isStale: true },
      orderBy: { orderId: 'asc' },
    });
    const staleBefore = rows.filter((row) => row.isStale).length;
    for (const row of rows) {
      if (!(await lockOrderRow(tx, row.orderId))) {
        throw new ConflictError(`Order ${row.orderId} no longer exists; remove it from the batch first.`);
      }
    }
    const now = new Date();
    for (const row of rows) {
      const { order, snapshot } = await snapshotOrder(tx, row.orderId);
      await tx.paymentBatchOrder.update({
        where: { id: row.id },
        data: {
          orderCode: order.code,
          totalCollected: snapshot.totalCollected,
          totalCharges: snapshot.totalCharges,
          netReceived: snapshot.netReceived,
          totalRefunds: snapshot.totalRefunds,
          productCost: snapshot.productCost,
          originalExchangedCost: snapshot.originalExchangedCost,
          profitLoss: snapshot.profitLoss,
          resolved: snapshot.resolved,
          breakdown: snapshot.breakdown as unknown as Prisma.InputJsonValue,
          snapshotAt: now,
          isStale: false,
          staleReason: null,
        },
      });
    }
    await tx.paymentBatch.update({
      where: { id: batch.id },
      data: { lastSyncedAt: now, lastSyncedById: user.id, lastSyncedByName: user.name },
    });
    await refreshPaymentBatchTotals(tx, batch.id);
    if (batch.accountingBatchId) await refreshAccountingBatchSummary(tx, batch.accountingBatchId);
    await recordActivity(tx, user, {
      module: 'payment_batches',
      action: 'PAYMENT_BATCH_RESYNCED',
      entityType: 'PaymentBatch',
      entityId: batch.id,
      entityRef: batch.reference,
      storeId: batch.storeId,
      reason: input.reason ?? null,
      beforeData: { staleOrderCount: staleBefore },
      afterData: { orderCount: rows.length },
    });
    return { id: batch.id, orderCount: rows.length, staleBefore };
  });
}

/**
 * Adds orders to an existing payment batch.
 *
 * The batch (and its accounting parent, when attached) is locked first —
 * see `requireOpenBatch` for the canonical order — so its accounting status
 * and membership cannot change underneath the operation; orders are then locked in id order (the same
 * order removal and creation use) and re-evaluated with the shared eligibility
 * policy against their live financial records. Each new membership gets a fresh
 * snapshot: a previously removed order comes back with today's numbers, not its
 * old deleted row.
 */
export async function addOrdersToPaymentBatch(
  user: SessionUser,
  raw: unknown,
): Promise<{ id: string; orderIds: string[]; orderCodes: string[] }> {
  const input = addPaymentBatchOrdersSchema.parse(raw);
  return withTransaction(async (tx) => {
    const batch = await requireOpenBatch(tx, input.paymentBatchId);
    if (!canInStore(user, batch.storeId, 'payments.batches.manage')) throw new ForbiddenError('You need the "payments.batches.manage" permission in that store for this action.');

    const orderIds = [...input.orderIds].sort();
    for (const orderId of orderIds) {
      if (!(await lockOrderRow(tx, orderId))) throw new NotFoundError('Order');
    }

    const entries: Array<{ orderId: string; orderCode: string; snapshot: ReturnType<typeof buildPaymentBatchSnapshot> }> = [];
    const failures: string[] = [];
    for (const orderId of orderIds) {
      const { order, financials, snapshot } = await snapshotOrder(tx, orderId);
      const membership = order.paymentBatchOrder;
      if (membership) {
        failures.push(membership.paymentBatchId === batch.id
          ? `Order ${order.code} is already in this payment batch.`
          : `Order ${order.code} is already in another payment batch.`);
        continue;
      }
      const eligibility = evaluatePaymentBatchEligibility({
        code: order.code,
        storeId: order.storeId,
        targetStoreId: batch.storeId,
        channel: order.channel,
        lines: order.lines,
        financials,
        alreadyBatched: false,
      });
      if (!eligibility.eligible) {
        failures.push(...eligibility.reasons);
        continue;
      }
      entries.push({ orderId: order.id, orderCode: order.code, snapshot });
    }
    if (failures.length > 0) {
      throw new ConflictError(`Some selected orders cannot be added to this batch. ${failures.join(' ')}`);
    }

    const now = new Date();
    try {
      for (const entry of entries) {
        await tx.paymentBatchOrder.create({
          data: {
            paymentBatchId: batch.id,
            orderId: entry.orderId,
            orderCode: entry.orderCode,
            totalCollected: entry.snapshot.totalCollected,
            totalCharges: entry.snapshot.totalCharges,
            netReceived: entry.snapshot.netReceived,
            totalRefunds: entry.snapshot.totalRefunds,
            productCost: entry.snapshot.productCost,
            originalExchangedCost: entry.snapshot.originalExchangedCost,
            profitLoss: entry.snapshot.profitLoss,
            resolved: entry.snapshot.resolved,
            breakdown: entry.snapshot.breakdown as unknown as Prisma.InputJsonValue,
            snapshotAt: now,
          },
        });
      }
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictError('One of the selected orders was added to another payment batch at the same time. Nothing was changed.');
      }
      throw error;
    }

    await tx.paymentBatch.update({
      where: { id: batch.id },
      data: { lastSyncedAt: now, lastSyncedById: user.id, lastSyncedByName: user.name },
    });
    await refreshPaymentBatchTotals(tx, batch.id);
    if (batch.accountingBatchId) await refreshAccountingBatchSummary(tx, batch.accountingBatchId);
    await recordActivity(tx, user, {
      module: 'payment_batches',
      action: 'PAYMENT_BATCH_ORDERS_ADDED',
      entityType: 'PaymentBatch',
      entityId: batch.id,
      entityRef: batch.reference,
      storeId: batch.storeId,
      afterData: { orderIds: entries.map((entry) => entry.orderId), orderCodes: entries.map((entry) => entry.orderCode) },
    });
    return { id: batch.id, orderIds: entries.map((entry) => entry.orderId), orderCodes: entries.map((entry) => entry.orderCode) };
  });
}

export async function removeOrderFromPaymentBatch(user: SessionUser, raw: unknown): Promise<{ id: string; orderId: string }> {
  const input = removePaymentBatchOrderSchema.parse(raw);
  return withTransaction(async (tx) => {
    const batch = await requireOpenBatch(tx, input.paymentBatchId);
    if (!canInStore(user, batch.storeId, 'payments.batches.manage')) throw new ForbiddenError('You need the "payments.batches.manage" permission in that store for this action.');
    if (!(await lockOrderRow(tx, input.orderId))) throw new NotFoundError('Order');
    const row = await tx.paymentBatchOrder.findUnique({
      where: { orderId: input.orderId },
      select: { id: true, paymentBatchId: true, orderCode: true },
    });
    if (!row || row.paymentBatchId !== batch.id) throw new ConflictError('That order is not part of this payment batch.');
    await tx.paymentBatchOrder.delete({ where: { id: row.id } });
    await refreshPaymentBatchTotals(tx, batch.id);
    if (batch.accountingBatchId) await refreshAccountingBatchSummary(tx, batch.accountingBatchId);
    await recordActivity(tx, user, {
      module: 'payment_batches',
      action: 'PAYMENT_BATCH_ORDER_REMOVED',
      entityType: 'PaymentBatch',
      entityId: batch.id,
      entityRef: batch.reference,
      storeId: batch.storeId,
      reason: input.reason,
      beforeData: { orderId: input.orderId, orderCode: row.orderCode },
    });
    return { id: batch.id, orderId: input.orderId };
  });
}

export async function renamePaymentBatch(user: SessionUser, raw: unknown): Promise<{ id: string; title: string | null }> {
  const input = renamePaymentBatchSchema.parse(raw);
  return withTransaction(async (tx) => {
    const batch = await requireOpenBatch(tx, input.paymentBatchId);
    if (!canInStore(user, batch.storeId, 'payments.batches.manage')) throw new ForbiddenError('You need the "payments.batches.manage" permission in that store for this action.');
    const title = input.title?.trim() || null;
    await tx.paymentBatch.update({ where: { id: batch.id }, data: { title } });
    await recordActivity(tx, user, {
      module: 'payment_batches',
      action: 'PAYMENT_BATCH_RENAMED',
      entityType: 'PaymentBatch',
      entityId: batch.id,
      entityRef: batch.reference,
      storeId: batch.storeId,
      afterData: { title },
    });
    return { id: batch.id, title };
  });
}

export async function deletePaymentBatch(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string }> {
  const input = deletePaymentBatchSchema.parse(raw);
  return withTransaction(async (tx) => {
    const batch = await requireOpenBatch(tx, input.paymentBatchId);
    if (!canInStore(user, batch.storeId, 'payments.batches.manage')) throw new ForbiddenError('You need the "payments.batches.manage" permission in that store for this action.');
    if (batch.accountingBatchId) {
      await tx.paymentBatch.update({ where: { id: batch.id }, data: { accountingBatchId: null } });
      await refreshAccountingBatchSummary(tx, batch.accountingBatchId);
    }
    await recordActivity(tx, user, {
      module: 'payment_batches',
      action: 'PAYMENT_BATCH_DELETED',
      entityType: 'PaymentBatch',
      entityId: batch.id,
      entityRef: batch.reference,
      storeId: batch.storeId,
      beforeData: { accountingBatchId: batch.accountingBatchId },
    });
    const deleted = await tx.paymentBatch.deleteMany({ where: { id: batch.id } });
    if (deleted.count !== 1) throw new ConflictError('The payment batch changed before it could be deleted.');
    return { id: batch.id, reference: batch.reference };
  });
}
