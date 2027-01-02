import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PageHeader } from '@/components/shared/page-header';
import { PurchaseForm, type PurchaseFormInitial } from '@/features/purchases/ui/components//purchase-form';
import { getPurchaseDetail } from '@/features/purchases/server';
import { activeSupplierOptions } from '@/features/suppliers/server';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/shared';
import { purchaseAttributePrecedence, sortPurchaseDraft } from '@/features/purchases/domain/purchase-sorting';
import { toDateInputValue } from '@/lib/dates';
import { can, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Edit purchase' };

/** Form inputs take a plain decimal: no currency symbol and no digit grouping. */
const inputAmount = (value: { toFixed: (digits: number) => string } | null) => (value === null ? '' : value.toFixed(2));

type PurchaseLine = Awaited<ReturnType<typeof getPurchaseDetail>>['lines'][number];

/** Rebuilds the picker's product grouping from saved purchase lines. */
function groupLinesByProduct(lines: PurchaseLine[], showCosts: boolean): PurchaseFormInitial['products'] {
  const byProduct = new Map<string, PurchaseFormInitial['products'][number]>();
  const precedenceByProduct = new Map<string, string[]>();
  for (const line of lines) {
    const product = line.stockItem.product;
    const productId = line.stockItem.productId;
    if (!byProduct.has(productId)) {
      // The generation attribute precedence (imagePriority asc, attributeId
      // asc) — the same rule that ordered the variant SKUs at creation.
      const precedence = purchaseAttributePrecedence(product.attributes);
      precedenceByProduct.set(productId, precedence);
      byProduct.set(productId, {
        productId,
        title: product.title,
        baseSku: product.baseSku,
        imageUrl: product.primaryImage,
        categoryName: product.category.name,
        brandName: product.brand?.name ?? null,
        baseCost: '',
        attributes: product.attributes.map((attribute) => ({
          attributeId: attribute.attributeId,
          imagePriority: attribute.imagePriority,
        })),
        variants: [],
      });
    }
    byProduct.get(productId)!.variants.push({
      lineId: line.id,
      minQuantity: line.receivedQuantity + line.lostQuantity,
      stockItemId: line.stockItemId,
      sku: line.snapshotSku,
      label: line.snapshotVariantLabel ?? 'Default',
      attributes: (line.stockItem.variant?.attributes ?? []).map((attribute) => ({
        attributeId: attribute.attributeId,
        value: attribute.attributeValue.value,
      })),
      // Chips read in generation precedence order — the sorter projects the
      // tagged values onto the same precedence, so list order == chip order.
      chips: precedenceByProduct
        .get(productId)!
        .map((attributeId) =>
          line.stockItem.variant?.attributes.find((attribute) => attribute.attributeId === attributeId)?.attributeValue.value ?? '',
        )
        .filter((value) => value !== ''),
      imageUrl: resolveStockItemImage({
        stockItemImage: line.stockItem.imageUrl,
        variant: line.stockItem.variant
          ? {
              imageUrl: line.stockItem.variant.imageUrl,
              attributeValueIds: line.stockItem.variant.attributes.map((attribute) => attribute.attributeValueId),
            }
          : null,
        attributeImages: attributeImageMap(product.attributes),
        productImage: product.primaryImage,
      }),
      defaultUnitCost: showCosts ? line.stockItem.currentCost?.toString() ?? null : null,
      quantity: String(line.orderedQuantity),
      unitCost: showCosts && line.unitCost !== null ? inputAmount(line.unitCost) : '',
    });
  }
  // The shared purchase order: base products by base SKU, variants by their
  // generation attribute precedence — never the historical PurchaseLine.position.
  return sortPurchaseDraft([...byProduct.values()]);
}

export default async function EditPurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePermission('purchases.edit');
  const purchase = await getPurchaseDetail(id, user);

  // A closed purchase is history; the service enforces the same rule on save.
  if (purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED') notFound();

  const showCosts = user.isSuperAdmin || can(user, 'costs.view');
  const canSeeSuppliers = user.isSuperAdmin || can(user, 'suppliers.view');
  const suppliers = canSeeSuppliers ? await activeSupplierOptions() : [];
  // Keep the purchase's own vendor selectable even after it was archived.
  const vendorOptions =
    purchase.vendor && !suppliers.some((supplier) => supplier.id === purchase.vendor?.id)
      ? [...suppliers, { id: purchase.vendor.id, name: purchase.vendor.name, contactPerson: null, phone: null }]
      : suppliers;

  const initial: PurchaseFormInitial = {
    purchaseId: purchase.id,
    code: purchase.code,
    expectedVersion: purchase.version,
    hasReceipts: purchase.receipts.length > 0,
    storeId: purchase.storeId,
    purchaseDate: toDateInputValue(purchase.purchaseDate),
    vendorId: purchase.vendorId ?? '',
    vendorName: purchase.vendorName ?? '',
    vendorContactPerson: purchase.vendorContactPerson ?? '',
    vendorPhone: purchase.vendorPhone ?? '',
    vendorEmail: purchase.vendorEmail ?? '',
    vendorAddress: purchase.vendorAddress ?? '',
    invoiceNo: purchase.invoiceNo ?? '',
    declaredTotal: showCosts ? inputAmount(purchase.declaredTotal) : '',
    extraCharge: showCosts ? inputAmount(purchase.extraCharge) : '',
    note: purchase.note ?? '',
    // Lines are stored flat but edited per product: regroup them so the form
    // shows the same expandable rows it used when the purchase was created.
    products: groupLinesByProduct(purchase.lines, showCosts),
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Edit ${purchase.code}`}
        description="Vendor, date, note and ordered quantities stay editable until the purchase is completed. Received, lost and extra quantities are locked history."
        breadcrumbs={[
          { label: 'Purchases', href: '/purchases' },
          { label: purchase.code, href: `/purchases/${purchase.id}` },
          { label: 'Edit' },
        ]}
      />
      <PurchaseForm
        stores={[{ id: purchase.storeId, name: purchase.store.name }]}
        activeStoreId={purchase.storeId}
        showCosts={showCosts}
        suppliers={vendorOptions}
        initial={initial}
      />
    </div>
  );
}
