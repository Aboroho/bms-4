import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/session';
import { NotFoundError } from '@/lib/errors';
import { AccountingBatchDetailWorkspace } from '@/features/accounting-batches/ui/components//accounting-batch-detail-workspace';
import { getAccountingBatch } from '@/features/accounting-batches/server';

export const metadata: Metadata = { title: 'Accounting Batch' };

export default async function AccountingBatchDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('accounting_batches.view');
  const { id } = await params;
  let record;
  try {
    record = await getAccountingBatch(user, id);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const batch = {
    id: record.id,
    reference: record.reference,
    accountingPeriod: record.accountingPeriod,
    accountingStatus: record.accountingStatus,
    storeName: record.store.name,
    totalPaymentBatchProfitLoss: record.totalPaymentBatchProfitLoss.toString(),
    totalExpenses: record.totalExpenses.toString(),
    profitLossAmount: record.profitLossAmount.toString(),
    createdByName: record.createdByName,
    createdAt: record.createdAt.toISOString(),
    finalizedAt: record.finalizedAt?.toISOString() ?? null,
    finalizedByName: record.finalizedByName,
    lastRevertedAt: record.lastRevertedAt?.toISOString() ?? null,
    lastRevertedByName: record.lastRevertedByName,
    lastReversalReason: record.lastReversalReason,
    paymentBatches: record.paymentBatches.map((source) => ({
      id: source.id,
      reference: source.reference,
      title: source.title,
      totalCollected: source.totalCollected.toString(),
      totalCharges: source.totalCharges.toString(),
      totalRefunds: source.totalRefunds.toString(),
      totalProductCost: source.totalProductCost.toString(),
      profitLossAmount: source.profitLossAmount.toString(),
      isResolved: source.isResolved,
      staleOrderCount: source.staleOrderCount,
      lastSyncedAt: source.lastSyncedAt?.toISOString() ?? null,
      orderCount: source._count.orders,
      orders: source.orders.map((order) => ({
        orderCode: order.orderCode,
        profitLoss: order.profitLoss?.toString() ?? null,
        resolved: order.resolved,
        isStale: order.isStale,
      })),
    })),
    expenses: record.expenses.map((expense) => ({
      id: expense.id,
      type: expense.type,
      amount: expense.amount.toString(),
      notes: expense.notes,
      salaryUser: expense.salaryUser,
    })),
  };
  const canFinalize = user.isAdministrator || user.permissions.has('accounting_batches.finalize');
  const canReopen = user.isAdministrator || user.permissions.has('accounting_batches.revert');
  const canDelete = user.isAdministrator || user.permissions.has('accounting_batches.delete');

  return <AccountingBatchDetailWorkspace batch={batch} canFinalize={canFinalize} canReopen={canReopen} canDelete={canDelete} />;
}
