import type { Metadata } from 'next';
import { Layers } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { requirePermission } from '@/lib/auth/session';
import { AccountingBatchesWorkspace } from '@/features/accounting-batches/ui/components//accounting-batches-workspace';
import { listAccountingBatchCandidates, listAccountingBatches } from '@/features/accounting-batches/server';
import { businessDateKey } from '@/lib/dates';

export const metadata: Metadata = { title: 'Accounting Batches' };

export default async function AccountingBatchesPage() {
  const user = await requirePermission('accounting_batches.view');
  const canCreate = user.isAdministrator || user.permissions.has('accounting_batches.create');
  const [records, candidates] = await Promise.all([
    listAccountingBatches(user),
    canCreate ? listAccountingBatchCandidates(user) : Promise.resolve({ stores: [], paymentBatches: [], expenses: [] }),
  ]);
  const batches = records.map((batch) => ({
    id: batch.id,
    reference: batch.reference,
    accountingPeriod: batch.accountingPeriod,
    accountingStatus: batch.accountingStatus,
    storeId: batch.storeId,
    store: batch.store,
    totalPaymentBatchProfitLoss: batch.totalPaymentBatchProfitLoss.toString(),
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
        description="Group one store's resolved payment batches and expenses into an accounting period, then finalize to lock the summary. No journal entries or ledger postings are created."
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
