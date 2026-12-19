import type { Metadata } from 'next';
import { CreditCard } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { requirePermission } from '@/lib/auth/session';
import { listEligibleInStoreOrders, listInStorePayments } from '@/features/in-store-payments/service';
import { InStorePaymentsWorkspace } from '@/features/in-store-payments/ui/components//in-store-payments-workspace';

export const metadata: Metadata = { title: 'In-Store Payments' };

export default async function InStorePaymentsPage() {
  const user = await requirePermission('payments.in_store.view');
  const canCreate = user.isAdministrator || user.permissions.has('payments.in_store.create');
  const [payments, eligibleOrders] = await Promise.all([
    listInStorePayments(user),
    canCreate ? listEligibleInStoreOrders(user) : Promise.resolve([]),
  ]);
  const rows = payments.map((payment) => ({
    id: payment.id,
    reference: payment.reference,
    totalCollected: payment.totalCollected.toString(),
    profitLossAmount: payment.profitLossAmount.toString(),
    accountingStatus: payment.accountingStatus,
    accountingBatch: payment.accountingBatch,
    createdAt: payment.createdAt.toISOString(),
    createdByName: payment.createdByName,
    orderCount: payment._count.associations,
  }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="In-Store Payments"
        description="Group eligible in-store orders into payment records. Order IDs stay linked to one active courier or in-store payment."
        badge={<CreditCard className="size-5 text-primary" aria-hidden />}
      />
      <InStorePaymentsWorkspace payments={rows} eligibleOrders={eligibleOrders} canCreate={canCreate} />
    </div>
  );
}
