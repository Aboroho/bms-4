import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/session';
import { NotFoundError } from '@/lib/errors';
import { PaymentBatchDetailWorkspace, type PaymentBatchDetail } from '@/features/payment-batches/ui/components/payment-batch-detail-workspace';
import { getPaymentBatch } from '@/features/payment-batches/server';

export const metadata: Metadata = { title: 'Payment Batch' };

export default async function PaymentBatchDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('payments.batches.view');
  const { id } = await params;
  let record;
  try {
    record = await getPaymentBatch(user, id);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const batch: PaymentBatchDetail = {
    id: record.id,
    reference: record.reference,
    title: record.title,
    storeId: record.store.id,
    storeName: record.store.name,
    totalCollected: record.totalCollected.toString(),
    totalCharges: record.totalCharges.toString(),
    totalRefunds: record.totalRefunds.toString(),
    totalProductCost: record.totalProductCost.toString(),
    totalOriginalExchangedCost: record.totalOriginalExchangedCost.toString(),
    profitLossAmount: record.profitLossAmount.toString(),
    isResolved: record.isResolved,
    staleOrderCount: record.staleOrderCount,
    lastSyncedAt: record.lastSyncedAt?.toISOString() ?? null,
    lastSyncedByName: record.lastSyncedByName,
    createdByName: record.createdByName,
    createdAt: record.createdAt.toISOString(),
    accountingBatch: record.accountingBatch,
    orderCount: record.orderCount,
    locked: record.locked,
    blockers: record.blockers,
    orders: record.orders.map((order) => ({
      id: order.id,
      orderId: order.orderId,
      orderCode: order.orderCode,
      totalCollected: order.totalCollected.toString(),
      totalCharges: order.totalCharges.toString(),
      netReceived: order.netReceived.toString(),
      totalRefunds: order.totalRefunds.toString(),
      productCost: order.productCost.toString(),
      originalExchangedCost: order.originalExchangedCost.toString(),
      profitLoss: order.profitLoss.toString(),
      resolved: order.resolved,
      snapshotAt: order.snapshotAt.toISOString(),
      isStale: order.isStale,
      staleReason: order.staleReason,
      breakdown: {
        courier: order.breakdown.courier,
        collections: order.breakdown.collections.map((collection) => ({ amount: collection.amount, source: collection.source, paymentMethod: collection.paymentMethod })),
        charges: order.breakdown.charges.map((charge) => ({ amount: charge.amount, chargeType: charge.chargeType, source: charge.source })),
        refunds: order.breakdown.refunds.map((refund) => ({ amount: refund.amount, code: refund.code })),
        lines: order.breakdown.lines,
        exchange: order.breakdown.exchange,
        unresolvedReasons: order.breakdown.unresolvedReasons,
      },
    })),
  };
  const canManage = user.isAdministrator || user.permissions.has('payments.batches.manage');

  return <PaymentBatchDetailWorkspace batch={batch} canManage={canManage} />;
}
