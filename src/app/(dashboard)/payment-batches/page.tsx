import type { Metadata } from 'next';
import { CreditCard } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { requirePermission } from '@/lib/auth/session';
import { PaymentBatchesWorkspace } from '@/features/payment-batches/ui/components/payment-batches-workspace';
import { listPaymentBatchStores, listPaymentBatches } from '@/features/payment-batches/server';

export const metadata: Metadata = { title: 'Payment Batches' };

export default async function PaymentBatchesPage() {
  const user = await requirePermission('payments.batches.view');
  const canCreate = user.isAdministrator || user.permissions.has('payments.batches.create');
  const [records, stores] = await Promise.all([
    listPaymentBatches(user),
    canCreate ? listPaymentBatchStores(user) : Promise.resolve([]),
  ]);
  const batches = records.map((batch) => ({
    id: batch.id,
    reference: batch.reference,
    title: batch.title,
    storeId: batch.storeId,
    store: batch.store,
    totalCollected: batch.totalCollected.toString(),
    totalCharges: batch.totalCharges.toString(),
    totalRefunds: batch.totalRefunds.toString(),
    totalProductCost: batch.totalProductCost.toString(),
    profitLossAmount: batch.profitLossAmount.toString(),
    isResolved: batch.isResolved,
    staleOrderCount: batch.staleOrderCount,
    lastSyncedAt: batch.lastSyncedAt?.toISOString() ?? null,
    lastSyncedByName: batch.lastSyncedByName,
    createdByName: batch.createdByName,
    createdAt: batch.createdAt.toISOString(),
    accountingBatchId: batch.accountingBatchId,
    accountingBatch: batch.accountingBatch,
    orderCount: batch._count.orders,
  }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Payment Batches"
        description="Group settled orders of one store into an immutable financial snapshot. Each order may belong to exactly one batch."
        badge={<CreditCard className="size-5 text-primary" aria-hidden />}
      />
      <PaymentBatchesWorkspace batches={batches} stores={stores} canCreate={canCreate} />
    </div>
  );
}
