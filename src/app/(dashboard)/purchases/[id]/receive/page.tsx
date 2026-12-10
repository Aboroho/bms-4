import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { ReceiveForm } from '@/features/purchases/components/receive-form';
import { getPurchaseDetail } from '@/features/purchases/service';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/image-inheritance';
import { toDateInputValue } from '@/lib/dates';
import { loadOr404 } from '@/lib/not-found';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const purchase = await prisma.purchase.findUnique({ where: { id }, select: { code: true } });
  return { title: purchase ? `Receive ${purchase.code}` : 'Receive purchase' };
}

/**
 * Dedicated receiving page (spec 5.5). A wide workspace beats the dialog when a
 * supplier ships many lines at once or the same purchase arrives in several
 * shipments; the dialog stays on the detail page for one-click receiving.
 */
export default async function ReceivePurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('purchases.receive');
  const { id } = await params;
  const purchase = await loadOr404(() => getPurchaseDetail(id));

  // Nothing left to receive, or a closed purchase: send people back to the
  // record instead of showing a form that cannot be submitted.
  if (purchase.status === 'RECEIVED' || purchase.status === 'CANCELLED') redirect(`/purchases/${id}`);

  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const canOverReceive = user.isAdministrator || user.permissions.has('purchases.receive_over');

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Receive ${purchase.code}`}
        description={`Record what actually arrived from ${purchase.supplier?.name ?? purchase.supplierName}. Receiving updates stock and the weighted average cost.`}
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

      <ReceiveForm
        purchaseId={purchase.id}
        purchaseCode={purchase.code}
        supplierName={purchase.supplier?.name ?? purchase.supplierName ?? 'the supplier'}
        canOverReceive={canOverReceive}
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
          quantity: line.quantity,
          receivedQuantity: line.receivedQuantity,
          plannedUnitCost: showCosts && line.plannedUnitCost !== null ? String(line.plannedUnitCost) : null,
        }))}
      />
    </div>
  );
}
