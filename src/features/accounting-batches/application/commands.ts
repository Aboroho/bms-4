import 'server-only';


import { Prisma } from '@prisma/client';
import { recordActivity } from '@/lib/activity';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { nextDocumentNumber } from '@/lib/documents';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { reserveIdempotencyKey } from '@/lib/idempotency';
import { money } from '@/lib/money';
import {
  lockAccountingBatchRow,
  lockPaymentBatchRow,
  refreshAccountingBatchSummary,
} from '@/features/financials/server';
import {
  accountingBatchIdSchema,
  createAccountingBatchSchema,
  deleteAccountingBatchSchema,
  reverseAccountingBatchSchema,
} from '@/features/accounting-batches/schemas/accounting-batches.schema';
import { canInStore } from '@/lib/auth/authorize';
import type { PermissionKey } from '@/lib/permissions';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Accounting batches.
 *
 * Sources are payment batches and expenses, all from one store. A payment batch
 * must be resolved and free of stale snapshots before it can be closed; a closed
 * parent locks its sources against resync, removal, deletion and editing.
 *
 * Accounting P/L = Σ payment batch P/L − Σ expenses.
 */

async function lockSources(tx: Tx, batchId: string): Promise<{ paymentBatchIds: string[]; expenseIds: string[] }> {
  const paymentBatchIds = (await tx.paymentBatch.findMany({
    where: { accountingBatchId: batchId },
    select: { id: true },
    orderBy: { id: 'asc' },
  })).map((row) => row.id);
  // Stable lock order: payment batches, then expenses.
  for (const paymentBatchId of paymentBatchIds) await lockPaymentBatchRow(tx, paymentBatchId);
  const expenses = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Expense" WHERE "accountingBatchId" = ${batchId} ORDER BY "id" FOR UPDATE
  `;
  return { paymentBatchIds, expenseIds: expenses.map((row) => row.id) };
}

export async function createAccountingBatch(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string }> {
  // Denial outranks validation (the action-guard invariant): authorize the
  // claimed target store from the raw payload before schema parsing, then
  // re-check authoritatively on the parsed input below.
  const claimedStoreId =
    typeof raw === 'object' && raw !== null ? (raw as { storeId?: unknown }).storeId : undefined;
  if (typeof claimedStoreId === 'string' && claimedStoreId && !canInStore(user, claimedStoreId, 'accounting_batches.create')) {
    throw new ForbiddenError('You need the "accounting_batches.create" permission in that store for this action.');
  }
  const input = createAccountingBatchSchema.parse(raw);
  if (!canInStore(user, input.storeId, 'accounting_batches.create')) throw new ForbiddenError('You need the "accounting_batches.create" permission in that store for this action.');
  if (input.paymentBatchIds.length + input.expenseIds.length === 0) {
    throw new ValidationError('Select at least one eligible record for the batch.');
  }

  return withTransaction(async (tx) => {
    await reserveIdempotencyKey(tx, input.idempotencyKey, 'accounting-batch.create');
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, isActive: true, name: true, deletedAt: true } });
    if (!store || !store.isActive || store.deletedAt) throw new ValidationError('Choose an active store.', { storeId: ['Choose an active store'] });

    // Cross-store association is rejected here, before anything is written.
    if (input.paymentBatchIds.length > 0) {
      const batches = await tx.paymentBatch.findMany({
        where: { id: { in: input.paymentBatchIds } },
        select: { id: true, storeId: true, accountingBatchId: true, isResolved: true, staleOrderCount: true, _count: { select: { orders: true } } },
      });
      for (const batchId of input.paymentBatchIds) {
        const batch = batches.find((candidate) => candidate.id === batchId);
        if (!batch) throw new NotFoundError('Payment batch');
        if (batch.storeId !== input.storeId) {
          throw new ConflictError('Every selected payment batch must belong to the chosen store.');
        }
        if (batch.accountingBatchId) {
          throw new ConflictError('One or more selected payment batches are already part of another accounting batch.');
        }
        if (batch._count.orders === 0) throw new ConflictError('A payment batch with no orders cannot be accounted.');
        if (!batch.isResolved) throw new ConflictError('A payment batch with an unresolved profit/loss cannot be accounted.');
        if (batch.staleOrderCount > 0) throw new ConflictError('A payment batch with stale snapshots must be re-synced before it can be accounted.');
      }
    }
    if (input.expenseIds.length > 0) {
      const expenses = await tx.expense.findMany({
        where: { id: { in: input.expenseIds } },
        select: { id: true, storeId: true, accountingBatchId: true, accountingStatus: true },
      });
      for (const expenseId of input.expenseIds) {
        const expense = expenses.find((candidate) => candidate.id === expenseId);
        if (!expense) throw new NotFoundError('Expense');
        if (expense.storeId !== input.storeId) throw new ConflictError('Every selected expense must belong to the chosen store.');
        if (expense.accountingStatus !== 'NOT_ACCOUNTED') throw new ConflictError('An accounted expense cannot be added to a batch.');
        if (expense.accountingBatchId) throw new ConflictError('One or more selected expenses are already part of another accounting batch.');
      }
    }

    const reference = await nextDocumentNumber(tx, 'ACCOUNTING_BATCH');
    const batch = await tx.accountingBatch.create({
      data: {
        reference,
        accountingPeriod: input.accountingPeriod,
        storeId: input.storeId,
        createdById: user.id,
        createdByName: user.name,
      },
      select: { id: true, reference: true },
    });

    /*
     * Canonical lock order (this batch's row is already locked by the insert
     * above): AccountingBatch → PaymentBatch → Expense, each in id order —
     * the same order finalization uses. Hold the locks, then re-validate
     * every source so a concurrent resync, attach, or edit that raced the
     * unlocked pre-checks above cannot slip an ineligible record in; the
     * conditional attach below remains the final guard.
     */
    for (const paymentBatchId of [...input.paymentBatchIds].sort()) {
      if (!(await lockPaymentBatchRow(tx, paymentBatchId))) throw new NotFoundError('Payment batch');
    }
    if (input.expenseIds.length > 0) {
      await tx.$queryRaw`
        SELECT "id" FROM "Expense" WHERE "id" IN (${Prisma.join([...input.expenseIds].sort())}) ORDER BY "id" FOR UPDATE
      `;
    }
    if (input.paymentBatchIds.length > 0) {
      const lockedBatches = await tx.paymentBatch.findMany({
        where: { id: { in: input.paymentBatchIds } },
        select: { id: true, storeId: true, accountingBatchId: true, isResolved: true, staleOrderCount: true, _count: { select: { orders: true } } },
      });
      for (const batchId of input.paymentBatchIds) {
        const batch = lockedBatches.find((candidate) => candidate.id === batchId);
        if (!batch) throw new NotFoundError('Payment batch');
        if (batch.storeId !== input.storeId) {
          throw new ConflictError('Every selected payment batch must belong to the chosen store.');
        }
        if (batch.accountingBatchId) {
          throw new ConflictError('One or more selected payment batches are already part of another accounting batch.');
        }
        if (batch._count.orders === 0) throw new ConflictError('A payment batch with no orders cannot be accounted.');
        if (!batch.isResolved) throw new ConflictError('A payment batch with an unresolved profit/loss cannot be accounted.');
        if (batch.staleOrderCount > 0) throw new ConflictError('A payment batch with stale snapshots must be re-synced before it can be accounted.');
      }
    }
    if (input.expenseIds.length > 0) {
      const lockedExpenses = await tx.expense.findMany({
        where: { id: { in: input.expenseIds } },
        select: { id: true, storeId: true, accountingBatchId: true, accountingStatus: true },
      });
      for (const expenseId of input.expenseIds) {
        const expense = lockedExpenses.find((candidate) => candidate.id === expenseId);
        if (!expense) throw new NotFoundError('Expense');
        if (expense.storeId !== input.storeId) throw new ConflictError('Every selected expense must belong to the chosen store.');
        if (expense.accountingStatus !== 'NOT_ACCOUNTED') throw new ConflictError('An accounted expense cannot be added to a batch.');
        if (expense.accountingBatchId) throw new ConflictError('One or more selected expenses are already part of another accounting batch.');
      }
    }

    const paymentBatchResult = input.paymentBatchIds.length === 0 ? { count: 0 } : await tx.paymentBatch.updateMany({
      where: { id: { in: input.paymentBatchIds }, accountingBatchId: null, storeId: input.storeId },
      data: { accountingBatchId: batch.id },
    });
    const expenseResult = input.expenseIds.length === 0 ? { count: 0 } : await tx.expense.updateMany({
      where: { id: { in: input.expenseIds }, accountingBatchId: null, accountingStatus: 'NOT_ACCOUNTED', storeId: input.storeId },
      data: { accountingBatchId: batch.id },
    });
    if (paymentBatchResult.count !== input.paymentBatchIds.length || expenseResult.count !== input.expenseIds.length) {
      throw new ConflictError('One or more selected records are no longer eligible or have been assigned to another batch. Nothing was changed.');
    }

    await refreshAccountingBatchSummary(tx, batch.id);
    await recordActivity(tx, user, {
      module: 'accounting_batches',
      action: 'ACCOUNTING_BATCH_CREATED',
      entityType: 'AccountingBatch',
      entityId: batch.id,
      entityRef: batch.reference,
      storeId: input.storeId,
      afterData: {
        accountingPeriod: input.accountingPeriod,
        storeName: store.name,
        paymentBatches: input.paymentBatchIds.length,
        expenses: input.expenseIds.length,
      },
    });
    if (input.idempotencyKey) {
      await tx.idempotencyKey.updateMany({ where: { key: input.idempotencyKey, scope: 'accounting-batch.create' }, data: { resultRef: batch.id } });
    }
    return batch;
  });
}


/**
 * Pre-validation authorization for resource commands: resolve the batch's
 * owning store from the raw payload's id and require `permission` there, so
 * a denial outranks schema errors (the action-guard invariant). A missing
 * or malformed id falls through to schema parsing and the existing
 * NOT_FOUND handling inside the transaction. The in-transaction check on
 * the locked row remains authoritative.
 */
async function assertBatchPermissionFromRaw(
  user: SessionUser,
  raw: unknown,
  permission: PermissionKey,
): Promise<void> {
  const batchId =
    typeof raw === 'object' && raw !== null ? (raw as { batchId?: unknown }).batchId : undefined;
  if (typeof batchId !== 'string' || !batchId) return;
  const batch = await prisma.accountingBatch.findUnique({
    where: { id: batchId },
    select: { storeId: true },
  });
  if (batch && !canInStore(user, batch.storeId, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission in that store for this action.`);
  }
}

export async function finalizeAccountingBatch(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string; profitLossAmount: string }> {
  await assertBatchPermissionFromRaw(user, raw, 'accounting_batches.finalize');
  const input = accountingBatchIdSchema.parse(raw);
  return withTransaction(async (tx) => {
    const before = await tx.accountingBatch.findUnique({
      where: { id: input.batchId },
      select: { id: true, reference: true, accountingPeriod: true, accountingStatus: true, storeId: true },
    });
    if (!before) throw new NotFoundError('Accounting batch');
    if (!canInStore(user, before.storeId, 'accounting_batches.finalize')) throw new ForbiddenError('You need the "accounting_batches.finalize" permission in that store for this action.');
    if (before.accountingStatus !== 'NOT_ACCOUNTED') throw new ConflictError('This batch has already been accounted.');
    if (!(await lockAccountingBatchRow(tx, before.id))) throw new NotFoundError('Accounting batch');
    const sources = await lockSources(tx, before.id);
    if (sources.paymentBatchIds.length + sources.expenseIds.length === 0) {
      throw new ConflictError('This batch has no associated records to finalize.');
    }

    const current = await tx.accountingBatch.findUnique({
      where: { id: before.id },
      select: {
        id: true,
        reference: true,
        accountingPeriod: true,
        accountingStatus: true,
        storeId: true,
        paymentBatches: {
          select: {
            id: true,
            reference: true,
            storeId: true,
            accountingBatchId: true,
            isResolved: true,
            staleOrderCount: true,
            profitLossAmount: true,
            _count: { select: { orders: true } },
          },
        },
        expenses: { select: { id: true, accountingStatus: true, accountingBatchId: true, storeId: true, amount: true } },
      },
    });
    if (!current) throw new NotFoundError('Accounting batch');
    if (current.accountingStatus !== 'NOT_ACCOUNTED') throw new ConflictError('This batch was changed while finalization was in progress.');

    // Every source must still be attached, in this store, and account-ready.
    const brokenPaymentBatches = current.paymentBatches.filter((batch) => (
      batch.accountingBatchId !== current.id
      || batch.storeId !== current.storeId
      || !batch.isResolved
      || batch.staleOrderCount > 0
      || batch._count.orders === 0
    ));
    if (brokenPaymentBatches.length > 0) {
      const reasons = brokenPaymentBatches.map((batch) => {
        if (batch.accountingBatchId !== current.id) return `${batch.reference} was detached.`;
        if (batch.storeId !== current.storeId) return `${batch.reference} belongs to another store.`;
        if (batch._count.orders === 0) return `${batch.reference} has no orders.`;
        if (!batch.isResolved) return `${batch.reference} has an unresolved profit/loss.`;
        return `${batch.reference} has stale snapshots; re-sync it first.`;
      });
      throw new ConflictError(`The batch cannot be closed. ${reasons.join(' ')}`);
    }
    if (current.expenses.some((expense) => expense.accountingStatus !== 'NOT_ACCOUNTED' || expense.accountingBatchId !== current.id || expense.storeId !== current.storeId)) {
      throw new ConflictError('Every linked expense must still be Not Accounted and assigned to this batch. Nothing was finalized.');
    }

    const totalPaymentBatchProfitLoss = money(current.paymentBatches.reduce((total, batch) => total.plus(batch.profitLossAmount), money(0)));
    const totalExpenses = money(current.expenses.reduce((total, expense) => total.plus(expense.amount), money(0)));
    const profitLossAmount = money(totalPaymentBatchProfitLoss.minus(totalExpenses));

    const expenseResult = current.expenses.length === 0 ? { count: 0 } : await tx.expense.updateMany({
      where: { id: { in: current.expenses.map((expense) => expense.id) }, accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: current.id },
      data: { accountingStatus: 'ACCOUNTED' },
    });
    if (expenseResult.count !== current.expenses.length) {
      throw new ConflictError('One or more source records changed during finalization. Nothing was finalized.');
    }

    const finalizedAt = new Date();
    const batchResult = await tx.accountingBatch.updateMany({
      where: { id: current.id, accountingStatus: 'NOT_ACCOUNTED' },
      data: {
        accountingStatus: 'ACCOUNTED',
        totalPaymentBatchProfitLoss,
        totalExpenses,
        profitLossAmount,
        finalizedAt,
        finalizedById: user.id,
        finalizedByName: user.name,
      },
    });
    if (batchResult.count !== 1) throw new ConflictError('The batch was changed before it could be finalized.');
    await recordActivity(tx, user, {
      module: 'accounting_batches',
      action: 'ACCOUNTING_BATCH_FINALIZED',
      entityType: 'AccountingBatch',
      entityId: current.id,
      entityRef: current.reference,
      storeId: current.storeId,
      afterData: {
        accountingPeriod: current.accountingPeriod,
        finalizedAt: finalizedAt.toISOString(),
        finalizedById: user.id,
        totalPaymentBatchProfitLoss: totalPaymentBatchProfitLoss.toString(),
        totalExpenses: totalExpenses.toString(),
        profitLossAmount: profitLossAmount.toString(),
        sourceCounts: { paymentBatches: current.paymentBatches.length, expenses: current.expenses.length },
      },
    });
    return { id: current.id, reference: current.reference, profitLossAmount: profitLossAmount.toString() };
  });
}

/** Reopening requires a reason, releases every source, and keeps the audit trail. */
export async function reopenAccountingBatch(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string; released: { paymentBatchIds: string[]; expenseIds: string[] } }> {
  await assertBatchPermissionFromRaw(user, raw, 'accounting_batches.revert');
  const input = reverseAccountingBatchSchema.parse(raw);
  return withTransaction(async (tx) => {
    const before = await tx.accountingBatch.findUnique({ where: { id: input.batchId }, select: { id: true, reference: true, accountingStatus: true, storeId: true } });
    if (!before) throw new NotFoundError('Accounting batch');
    if (!canInStore(user, before.storeId, 'accounting_batches.revert')) throw new ForbiddenError('You need the "accounting_batches.revert" permission in that store for this action.');
    if (before.accountingStatus !== 'ACCOUNTED') throw new ConflictError('Only a closed batch can be reopened.');
    if (!(await lockAccountingBatchRow(tx, before.id))) throw new NotFoundError('Accounting batch');
    await lockSources(tx, before.id);

    const current = await tx.accountingBatch.findUnique({
      where: { id: before.id },
      select: {
        id: true,
        reference: true,
        accountingStatus: true,
        paymentBatches: { select: { id: true, accountingBatchId: true } },
        expenses: { select: { id: true, accountingStatus: true, accountingBatchId: true } },
      },
    });
    if (!current) throw new NotFoundError('Accounting batch');
    if (current.accountingStatus !== 'ACCOUNTED') throw new ConflictError('This batch was changed while reopening was in progress.');
    if (current.paymentBatches.some((batch) => batch.accountingBatchId !== current.id)
      || current.expenses.some((expense) => expense.accountingStatus !== 'ACCOUNTED' || expense.accountingBatchId !== current.id)) {
      throw new ConflictError('All source records must still be accounted and assigned to this batch before it can be reopened.');
    }

    const paymentBatchResult = current.paymentBatches.length === 0 ? { count: 0 } : await tx.paymentBatch.updateMany({
      where: { id: { in: current.paymentBatches.map((batch) => batch.id) }, accountingBatchId: current.id },
      data: { accountingBatchId: null },
    });
    const expenseResult = current.expenses.length === 0 ? { count: 0 } : await tx.expense.updateMany({
      where: { id: { in: current.expenses.map((expense) => expense.id) }, accountingStatus: 'ACCOUNTED', accountingBatchId: current.id },
      data: { accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null },
    });
    if (paymentBatchResult.count !== current.paymentBatches.length || expenseResult.count !== current.expenses.length) {
      throw new ConflictError('One or more source records could not be released. Nothing was reopened.');
    }

    const revertedAt = new Date();
    const batchResult = await tx.accountingBatch.updateMany({
      where: { id: current.id, accountingStatus: 'ACCOUNTED' },
      data: {
        accountingStatus: 'NOT_ACCOUNTED',
        lastRevertedAt: revertedAt,
        lastRevertedById: user.id,
        lastRevertedByName: user.name,
        lastReversalReason: input.reason,
      },
    });
    if (batchResult.count !== 1) throw new ConflictError('The batch was changed before reopening could finish.');
    const released = {
      paymentBatchIds: current.paymentBatches.map((batch) => batch.id),
      expenseIds: current.expenses.map((expense) => expense.id),
    };
    await recordActivity(tx, user, {
      module: 'accounting_batches',
      action: 'ACCOUNTING_BATCH_REOPENED',
      entityType: 'AccountingBatch',
      entityId: current.id,
      entityRef: current.reference,
      storeId: before.storeId,
      reason: input.reason,
      beforeData: { accountingStatus: 'ACCOUNTED' },
      afterData: { accountingStatus: 'NOT_ACCOUNTED', revertedAt: revertedAt.toISOString(), released },
    });
    await refreshAccountingBatchSummary(tx, current.id);
    return { id: current.id, reference: current.reference, released };
  });
}

/** @deprecated Use `reopenAccountingBatch`; retained for existing call sites. */
export const reverseAccountingBatch = reopenAccountingBatch;

export async function deleteAccountingBatch(user: SessionUser, raw: unknown): Promise<{ id: string; reference: string }> {
  await assertBatchPermissionFromRaw(user, raw, 'accounting_batches.delete');
  const input = deleteAccountingBatchSchema.parse(raw);
  return withTransaction(async (tx) => {
    const before = await tx.accountingBatch.findUnique({ where: { id: input.batchId }, select: { id: true, reference: true, accountingStatus: true, storeId: true } });
    if (!before) throw new NotFoundError('Accounting batch');
    if (!canInStore(user, before.storeId, 'accounting_batches.delete')) throw new ForbiddenError('You need the "accounting_batches.delete" permission in that store for this action.');
    if (before.accountingStatus !== 'NOT_ACCOUNTED') throw new ConflictError('Accounted batches cannot be deleted.');
    if (!(await lockAccountingBatchRow(tx, before.id))) throw new NotFoundError('Accounting batch');
    await lockSources(tx, before.id);

    const current = await tx.accountingBatch.findUnique({
      where: { id: before.id },
      select: {
        id: true,
        reference: true,
        accountingStatus: true,
        paymentBatches: { select: { id: true } },
        expenses: { select: { id: true, accountingStatus: true } },
      },
    });
    if (!current) throw new NotFoundError('Accounting batch');
    if (current.accountingStatus !== 'NOT_ACCOUNTED') throw new ConflictError('Accounted batches cannot be deleted.');
    if (current.expenses.some((expense) => expense.accountingStatus !== 'NOT_ACCOUNTED')) {
      throw new ConflictError('A batch with accounted expenses cannot be deleted.');
    }

    if (current.paymentBatches.length > 0) {
      await tx.paymentBatch.updateMany({
        where: { id: { in: current.paymentBatches.map((batch) => batch.id) }, accountingBatchId: current.id },
        data: { accountingBatchId: null },
      });
    }
    if (current.expenses.length > 0) {
      await tx.expense.updateMany({
        where: { id: { in: current.expenses.map((expense) => expense.id) }, accountingBatchId: current.id, accountingStatus: 'NOT_ACCOUNTED' },
        data: { accountingBatchId: null },
      });
    }
    await recordActivity(tx, user, {
      module: 'accounting_batches',
      action: 'ACCOUNTING_BATCH_DELETED',
      entityType: 'AccountingBatch',
      entityId: current.id,
      entityRef: current.reference,
      storeId: before.storeId,
      beforeData: {
        accountingStatus: current.accountingStatus,
        released: { paymentBatchIds: current.paymentBatches.map((batch) => batch.id), expenseIds: current.expenses.map((expense) => expense.id) },
      },
    });
    const deleted = await tx.accountingBatch.deleteMany({ where: { id: current.id, accountingStatus: 'NOT_ACCOUNTED' } });
    if (deleted.count !== 1) throw new ConflictError('The batch changed before it could be deleted.');
    return { id: current.id, reference: current.reference };
  });
}
