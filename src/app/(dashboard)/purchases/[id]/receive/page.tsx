import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { ReceiveForm } from '@/features/purchases/ui/components//receive-form';
import { getPurchaseDetail } from '@/features/purchases/server';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';
import { availableToDraftOf } from '@/features/purchases/shared';
import { purchaseAttributePrecedence } from '@/features/purchases/domain/purchase-sorting';
import { toDateInputValue } from '@/lib/dates';
import { loadOr404 } from '@/lib/not-found';
import { can, requirePermission } from '@/lib/auth/authorize';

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
 * Dedicated receiving page (policy §3.2) — stage 1 of the receipt lifecycle.
 * A purchase can arrive in several shipments, so this is a workspace to
 * revisit: every line shows ordered, confirmed received, lost, draft-reserved
 * and the quantity still receivable, and saving creates a DRAFT receipt in the
 * purchase's own store. Confirming the draft on the purchase page is what
 * moves the units from In air into Available. There is no store picker.
 */
export default async function ReceivePurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('purchases.receive');
  const { id } = await params;
  const purchase = await loadOr404(() => getPurchaseDetail(id, user));

  // Nothing left to receive, or a closed purchase: send people back to the
  // record instead of showing a form that cannot be submitted.
  if (purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED') notFound();

  const showCosts = user.isSuperAdmin || can(user, 'costs.view');
  const vendorName = purchase.vendor?.name ?? purchase.vendorName ?? 'the vendor';

  // Active draft receipts reserve part of the remaining receivable quantity —
  // the same calculation the receiving command validates with.
  const draftReserved = new Map<string, number>();
  for (const receipt of purchase.receipts) {
    if (receipt.deletedAt || receipt.confirmedAt) continue;
    for (const line of receipt.lines) {
      if (line.deletedAt || line.quantity <= 0) continue;
      draftReserved.set(line.purchaseLineId, (draftReserved.get(line.purchaseLineId) ?? 0) + line.quantity);
    }
  }
  // The generation attribute precedence per product (imagePriority asc,
  // attributeId asc) — the same rule that ordered the variant SKUs, so chips
  // and the shared purchase order agree with creation and editing.
  const precedenceByProduct = new Map<string, string[]>();
  for (const line of purchase.lines) {
    const productId = line.stockItem.productId;
    if (!precedenceByProduct.has(productId)) {
      precedenceByProduct.set(productId, purchaseAttributePrecedence(line.stockItem.product.attributes));
    }
  }
  const receivableLines = purchase.lines.map((line) => {
    const draftReservedQuantity = draftReserved.get(line.id) ?? 0;
    return {
      line,
      draftReservedQuantity,
      receivableQuantity: Math.max(availableToDraftOf(line, draftReservedQuantity), 0),
    };
  });
  const anyReceivable = receivableLines.some((entry) => entry.receivableQuantity > 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Receive ${purchase.code}`}
        description={`Record what actually arrived from ${vendorName}. The receipt is saved as a draft; confirming it moves the units from In air into ${purchase.store.name}.`}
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

      {!anyReceivable ? (
        <p className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">
          Every line has been received, written off, or is already reserved by draft receipts awaiting confirmation.
          Confirm those drafts on the purchase page, or complete the purchase there.
        </p>
      ) : (
        <ReceiveForm
          purchaseId={purchase.id}
          vendorName={vendorName}
          storeName={purchase.store.name}
          showCosts={showCosts}
          receivedAtDefault={toDateInputValue(new Date())}
          lines={receivableLines.map(({ line, draftReservedQuantity, receivableQuantity }) => ({
            id: line.id,
            productId: line.stockItem.productId,
            baseSku: line.stockItem.product.baseSku,
            snapshotSku: line.snapshotSku,
            snapshotTitle: line.snapshotTitle,
            snapshotVariantLabel: line.snapshotVariantLabel,
            attributes: (line.stockItem.variant?.attributes ?? []).map((attribute) => ({
              attributeId: attribute.attributeId,
              value: attribute.attributeValue.value,
            })),
            productAttributes: line.stockItem.product.attributes.map((attribute) => ({
              attributeId: attribute.attributeId,
              imagePriority: attribute.imagePriority,
            })),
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
            chips: precedenceByProduct
              .get(line.stockItem.productId)!
              .map((attributeId) =>
                line.stockItem.variant?.attributes.find((attribute) => attribute.attributeId === attributeId)?.attributeValue.value ?? '',
              )
              .filter((value) => value !== ''),
            quantity: line.orderedQuantity,
            receivedQuantity: line.receivedQuantity,
            lostQuantity: line.lostQuantity,
            draftReservedQuantity,
            receivableQuantity,
            // A non-null purchase-order cost is THE cost: shown read-only. A
            // null cost is entered here by a cost-visible user.
            lockedUnitCost: showCosts && line.unitCost !== null ? String(line.unitCost) : null,
            reportedUnitCost: null,
          }))}
        />
      )}
    </div>
  );
}
