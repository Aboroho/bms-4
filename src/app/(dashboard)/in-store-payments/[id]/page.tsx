import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/session';
import { NotFoundError } from '@/lib/errors';
import { getInStorePayment, listEligibleInStoreOrders } from '@/features/in-store-payments/service';
import { InStorePaymentDetailWorkspace } from '@/features/in-store-payments/ui/components//in-store-payment-detail-workspace';

export const metadata: Metadata = { title: 'In-Store Payment' };

export default async function InStorePaymentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('payments.in_store.view');
  const { id } = await params;
  const canManage = user.isAdministrator || user.permissions.has('payments.in_store.manage');
  let record;
  try {
    record = await getInStorePayment(user, id);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const eligibleOrders = canManage ? await listEligibleInStoreOrders(user) : [];
  const payment = {
    id: record.id,
    reference: record.reference,
    totalCollected: record.totalCollected.toString(),
    profitLossAmount: record.profitLossAmount.toString(),
    accountingStatus: record.accountingStatus,
    accountingBatch: record.accountingBatch,
    createdByName: record.createdByName,
    createdAt: record.createdAt.toISOString(),
    orderCount: record._count.associations,
    associations: record.associations,
  };

  return <InStorePaymentDetailWorkspace payment={payment} eligibleOrders={eligibleOrders} canManage={canManage} />;
}
