import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { TransferForm, type TransferFormInitial } from '@/features/inventory/components/transfer-form';
import { getTransferDetail, transferStoreOptions } from '@/features/inventory/transfers';

export const metadata: Metadata = { title: 'Edit transfer' };

export default async function EditTransferPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePermission('transfers.create');
  const transfer = await getTransferDetail(id);

  // Only a draft is editable: once in transit the stock has already moved and
  // the lines are frozen history (spec 4.5).
  if (transfer.status !== 'DRAFT') notFound();

  const allowed = await transferStoreOptions();
  const initial: TransferFormInitial = {
    transferId: transfer.id,
    code: transfer.code,
    expectedVersion: transfer.version,
    fromStoreId: transfer.fromStoreId,
    toStoreId: transfer.toStoreId,
    note: transfer.note ?? '',
    lines: transfer.lines.map((line) => ({
      stockItemId: line.stockItemId,
      productId: line.stockItem.productId,
      sku: line.snapshotSku,
      title: line.snapshotTitle,
      variantLabel: line.snapshotVariantLabel,
      imageUrl: line.stockItem.imageUrl ?? line.stockItem.product.primaryImage,
      quantity: line.quantity,
    })),
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={`Edit ${transfer.code}`}
        description="A draft holds no stock, so its items and stores can still change. Sending is a separate step on the transfer page."
        breadcrumbs={[
          { label: 'Transfers', href: '/transfers' },
          { label: transfer.code, href: `/transfers/${transfer.id}` },
          { label: 'Edit' },
        ]}
      />
      <TransferForm stores={allowed} defaultFromStoreId={transfer.fromStoreId} initial={initial} />
    </div>
  );
}
