import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/session';
import { NotFoundError } from '@/lib/errors';
import { AccountingBatchDetailWorkspace } from '@/features/accounting-batches/ui/components//accounting-batch-detail-workspace';
import { getAccountingBatch } from '@/features/accounting-batches/service';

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
    totalInStoreProfitLoss: record.totalInStoreProfitLoss.toString(),
    totalCourierPaymentProfitLoss: record.totalCourierPaymentProfitLoss.toString(),
    totalExpenses: record.totalExpenses.toString(),
    profitLossAmount: record.profitLossAmount.toString(),
    createdByName: record.createdByName,
    createdAt: record.createdAt.toISOString(),
    finalizedAt: record.finalizedAt?.toISOString() ?? null,
    finalizedByName: record.finalizedByName,
    lastRevertedAt: record.lastRevertedAt?.toISOString() ?? null,
    lastRevertedByName: record.lastRevertedByName,
    lastReversalReason: record.lastReversalReason,
    courierPayments: record.courierPayments.map((payment) => ({
      id: payment.id,
      provider: payment.provider,
      paymentId: payment.paymentId,
      status: payment.status,
      amount: payment.amount.toString(),
      apiTotalCollected: payment.apiTotalCollected?.toString() ?? null,
      apiTotalReceived: payment.apiTotalReceived?.toString() ?? null,
      profitLossAmount: payment.profitLossAmount.toString(),
      associations: payment.associations,
    })),
    inStorePayments: record.inStorePayments.map((payment) => ({
      id: payment.id,
      reference: payment.reference,
      totalCollected: payment.totalCollected.toString(),
      profitLossAmount: payment.profitLossAmount.toString(),
      associations: payment.associations,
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
  const canReverse = user.isAdministrator || user.permissions.has('accounting_batches.revert');
  const canDelete = user.isAdministrator || user.permissions.has('accounting_batches.delete');

  return <AccountingBatchDetailWorkspace batch={batch} canFinalize={canFinalize} canReverse={canReverse} canDelete={canDelete} />;
}
