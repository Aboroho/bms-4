import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { getStoreContext, requirePermission } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { ReceiveForm } from '@/features/purchases/components/receive-form';
import { getPurchaseDetail } from '@/features/purchases/purchase-service';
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
  if (purchase.status === 'COMPLETE') redirect(`/purchases/${id}`);

  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const storeContext = await getStoreContext();

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Receive ${purchase.code}`}
        description={`Record what actually arrived from ${purchase.vendorName}. Receiving moves stock out of In air and onto the store's On hand shelf; the supplier's price is kept on the receipt, never written onto the product.`}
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
        supplierName={purchase.vendorName}
        stores={storeContext.stores.map((store) => ({ id: store.id, name: store.name }))}
        defaultStoreId={
          storeContext.isAllStores
            ? (purchase.storeId ?? storeContext.stores[0]?.id ?? null)
            : (storeContext.activeStoreId ?? null)
        }
        showCosts={showCosts}
        receivedAtDefault={toDateInputValue(new Date())}
        lines={purchase.lines.map((line) => ({
          id: line.id,
          productId: line.variant.product.id,
          snapshotSku: line.snapshotSku,
          snapshotTitle: line.snapshotTitle,
          snapshotVariantLabel: line.snapshotVariantLabel,
          imageUrl: line.variant.imageUrl ?? line.variant.product.primaryImage,
          chips: [line.variant.label].filter(Boolean),
          quantity: line.orderedQuantity,
          receivedQuantity: line.receivedQuantity,
          lostQuantity: line.lostQuantity,
          plannedUnitCost: showCosts && line.unitCost !== null ? String(line.unitCost) : null,
        }))}
      />
    </div>
  );
}
