import type { Metadata } from 'next';
import { Layers } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { requirePermission } from '@/lib/auth/session';
import { AccountingBatchesWorkspace } from '@/features/accounting-batches/components/accounting-batches-workspace';
import { listAccountingBatchCandidates, listAccountingBatches } from '@/features/accounting-batches/service';
import { businessDateKey } from '@/lib/dates';

export const metadata: Metadata = { title: 'Accounting Batches' };

export default async function AccountingBatchesPage() {
  const user = await requirePermission('accounting_batches.view');
  const canCreate = user.isAdministrator || user.permissions.has('accounting_batches.create');
  const [records, candidates] = await Promise.all([
    listAccountingBatches(user),
    canCreate ? listAccountingBatchCandidates(user) : Promise.resolve({ courierPayments: [], blockedCourierPayments: [], inStorePayments: [], expenses: [] }),
  ]);
  const batches = records.map((batch) => ({
    id: batch.id,
    reference: batch.reference,
    accountingPeriod: batch.accountingPeriod,
    accountingStatus: batch.accountingStatus,
    totalInStoreProfitLoss: batch.totalInStoreProfitLoss.toString(),
    totalCourierPaymentProfitLoss: batch.totalCourierPaymentProfitLoss.toString(),
    totalExpenses: batch.totalExpenses.toString(),
    profitLossAmount: batch.profitLossAmount.toString(),
    createdByName: batch.createdByName,
    createdAt: batch.createdAt.toISOString(),
    finalizedAt: batch.finalizedAt?.toISOString() ?? null,
    finalizedByName: batch.finalizedByName,
    lastRevertedAt: batch.lastRevertedAt?.toISOString() ?? null,
    lastRevertedByName: batch.lastRevertedByName,
    lastReversalReason: batch.lastReversalReason,
    counts: batch._count,
  }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Accounting Batches"
        description="Track monthly reporting periods and lock selected payment and expense snapshots. No journal entries or ledger postings are created."
        badge={<Layers className="size-5 text-primary" aria-hidden />}
      />
      <AccountingBatchesWorkspace
        batches={batches}
        candidates={candidates}
        canCreate={canCreate}
        defaultPeriod={businessDateKey(new Date()).slice(0, 7)}
      />
    </div>
  );
}
