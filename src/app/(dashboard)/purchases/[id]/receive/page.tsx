import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { ReceiveForm } from '@/features/purchases/ui/components//receive-form';
import { getPurchaseDetail } from '@/features/purchases/service';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/domain/image-inheritance';
import { toDateInputValue } from '@/lib/dates';
import { loadOr404 } from '@/lib/not-found';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const user = await requirePermission('purchases.receive');
  const { id } = await params;
  try {
    const purchase = await getPurchaseDetail(id, user);
    return { title: `Receive ${purchase.code}` };
  } catch {
    return { title: 'Receive purchase' };
  }
}

/**
 * Dedicated receiving page (policy §3.2). A purchase can arrive in several
 * shipments, so this is a workspace to revisit: every line shows ordered,
 * already received, lost and remaining, and the receipt moves units from In air
 * to the purchase's own store in one transaction. There is no store picker.
 */
export default async function ReceivePurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('purchases.receive');
  const { id } = await params;
  const purchase = await loadOr404(() => getPurchaseDetail(id, user));

  // Nothing left to receive, or a closed purchase: send people back to the
  // record instead of showing a form that cannot be submitted.
  if (purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED') notFound();

  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const vendorName = purchase.vendor?.name ?? purchase.vendorName ?? 'the vendor';
  const anyPending = purchase.lines.some((line) => line.orderedQuantity - line.receivedQuantity - line.lostQuantity > 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Receive ${purchase.code}`}
        description={`Record what actually arrived from ${vendorName}. Units move out of In air and into ${purchase.store.name}.`}
        breadcrumbs={[
          { label: 'Purchases', href: '/purchases' },
          { label: purchase.code, href: `/purchases/${purchase.id}` },
          { label: 'Receive' },
        ]}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge status={purchase.status} />
            <Button asChild variant="outline" size="sm">
              <Link href={`/purchases/${purchase.id}`}>
                <ArrowLeft className="size-4" /> Back to purchase
              </Link>
            </Button>
          </div>
        }
      />

      {!anyPending ? (
        <p className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">
          Every line has been received or written off. Complete the purchase from its detail page to close it.
        </p>
      ) : (
        <ReceiveForm
          purchaseId={purchase.id}
          purchaseCode={purchase.code}
          vendorName={vendorName}
          storeName={purchase.store.name}
          showCosts={showCosts}
          receivedAtDefault={toDateInputValue(new Date())}
          lines={purchase.lines.map((line) => ({
            id: line.id,
            productId: line.stockItem.productId,
            snapshotSku: line.snapshotSku,
            snapshotTitle: line.snapshotTitle,
            snapshotVariantLabel: line.snapshotVariantLabel,
            imageUrl: resolveStockItemImage({
              stockItemImage: line.stockItem.imageUrl,
              variant: line.stockItem.variant
                ? {
                    imageUrl: line.stockItem.variant.imageUrl,
                    attributeValueIds: line.stockItem.variant.attributes.map((attribute) => attribute.attributeValueId),
                  }
                : null,
              attributeImages: attributeImageMap(line.stockItem.product.attributes),
              productImage: line.stockItem.product.primaryImage,
            }),
            chips: line.stockItem.variant?.attributes.map((attribute) => attribute.attributeValue.value) ?? [],
            quantity: line.orderedQuantity,
            receivedQuantity: line.receivedQuantity,
            reportedUnitCost: showCosts && line.unitCost !== null ? String(line.unitCost) : null,
          }))}
        />
      )}
    </div>
  );
}
