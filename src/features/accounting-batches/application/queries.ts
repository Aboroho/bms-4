import 'server-only';


import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { accountingBatchIdSchema } from '@/features/accounting-batches/schemas/accounting-batches.schema';
import { accessibleStoreIds } from '@/features/payment-batches/server';
import { can, hasStoreAccess } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

export async function listAccountingBatches(user: SessionUser) {
  requireBatchPermission(user, 'accounting_batches.view');
  const storeIds = accessibleStoreIds(user);
  return prisma.accountingBatch.findMany({
    where: storeIds ? { storeId: { in: storeIds } } : {},
    select: {
      id: true,
      reference: true,
      accountingPeriod: true,
      accountingStatus: true,
      storeId: true,
      store: { select: { name: true } },
      totalPaymentBatchProfitLoss: true,
      totalExpenses: true,
      profitLossAmount: true,
      createdByName: true,
      createdAt: true,
      finalizedAt: true,
      finalizedByName: true,
      lastRevertedAt: true,
      lastRevertedByName: true,
      lastReversalReason: true,
      _count: { select: { paymentBatches: true, expenses: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

/**
 * Everything an accounting batch can pick up, grouped by store. Payment batches
 * carry their own blockers so the UI can explain why one cannot be closed yet.
 */
export async function listAccountingBatchCandidates(user: SessionUser) {
  requireBatchPermission(user, 'accounting_batches.view');
  const storeIds = accessibleStoreIds(user);
  const storeFilter = storeIds ? { storeId: { in: storeIds } } : {};
  const [stores, paymentBatches, expenses] = await Promise.all([
    prisma.store.findMany({
      where: { isActive: true, deletedAt: null, ...(storeIds ? { id: { in: storeIds } } : {}) },
      select: { id: true, name: true, code: true },
      orderBy: { name: 'asc' },
    }),
    prisma.paymentBatch.findMany({
      where: { accountingBatchId: null, ...storeFilter },
      select: {
        id: true,
        reference: true,
        title: true,
        storeId: true,
        totalCollected: true,
        profitLossAmount: true,
        isResolved: true,
        staleOrderCount: true,
        createdAt: true,
        createdByName: true,
        _count: { select: { orders: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 500,
    }),
    prisma.expense.findMany({
      where: { accountingStatus: 'NOT_ACCOUNTED', accountingBatchId: null, ...storeFilter },
      select: {
        id: true,
        type: true,
        amount: true,
        notes: true,
        storeId: true,
        salaryUser: { select: { id: true, name: true } },
        createdAt: true,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 500,
    }),
  ]);

  return {
    stores,
    paymentBatches: paymentBatches.map((batch) => ({
      id: batch.id,
      reference: batch.reference,
      title: batch.title,
      storeId: batch.storeId,
      totalCollected: batch.totalCollected.toString(),
      profitLossAmount: batch.profitLossAmount.toString(),
      isResolved: batch.isResolved,
      staleOrderCount: batch.staleOrderCount,
      orderCount: batch._count.orders,
      createdAt: batch.createdAt.toISOString(),
      createdByName: batch.createdByName,
      // A payment batch is selectable only when it has no blockers.
      eligible: batch.isResolved && batch.staleOrderCount === 0 && batch._count.orders > 0,
    })),
    expenses: expenses.map((expense) => ({
      id: expense.id,
      type: expense.type,
      amount: expense.amount.toString(),
      notes: expense.notes,
      storeId: expense.storeId,
      salaryUser: expense.salaryUser,
      createdAt: expense.createdAt.toISOString(),
      eligible: true,
    })),
  };
}

export async function getAccountingBatch(user: SessionUser, rawBatchId: unknown) {
  requireBatchPermission(user, 'accounting_batches.view');
  const input = accountingBatchIdSchema.parse({ batchId: rawBatchId });
  const batch = await prisma.accountingBatch.findUnique({
    where: { id: input.batchId },
    select: {
      id: true,
      reference: true,
      accountingPeriod: true,
      accountingStatus: true,
      storeId: true,
      store: { select: { id: true, name: true } },
      totalPaymentBatchProfitLoss: true,
      totalExpenses: true,
      profitLossAmount: true,
      createdById: true,
      createdByName: true,
      createdAt: true,
      updatedAt: true,
      finalizedAt: true,
      finalizedById: true,
      finalizedByName: true,
      lastRevertedAt: true,
      lastRevertedById: true,
      lastRevertedByName: true,
      lastReversalReason: true,
      paymentBatches: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          reference: true,
          title: true,
          totalCollected: true,
          totalCharges: true,
          totalRefunds: true,
          totalProductCost: true,
          profitLossAmount: true,
          isResolved: true,
          staleOrderCount: true,
          lastSyncedAt: true,
          _count: { select: { orders: true } },
          orders: {
            select: { orderCode: true, profitLoss: true, resolved: true, isStale: true },
          },
        },
      },
      expenses: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, type: true, amount: true, notes: true, salaryUser: { select: { id: true, name: true } } },
      },
    },
  });
  if (!batch) throw new NotFoundError('Accounting batch');
  if (!hasStoreAccess(user, batch.storeId)) throw new ForbiddenError('You do not have access to that store.');
  return batch;
}

export function requireBatchPermission(user: SessionUser, permission: 'accounting_batches.view' | 'accounting_batches.create' | 'accounting_batches.finalize' | 'accounting_batches.revert' | 'accounting_batches.delete') {
  if (!user.isSuperAdmin && !can(user, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission for this action.`);
  }
}
