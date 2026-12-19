import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { PurchaseForm, type PurchaseFormInitial } from '@/features/purchases/ui/components//purchase-form';
import { getPurchaseDetail } from '@/features/purchases/service';
import { activeSupplierOptions } from '@/features/suppliers/service';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/domain/image-inheritance';
import { toDateInputValue } from '@/lib/dates';

export const metadata: Metadata = { title: 'Edit purchase' };

/** Form inputs take a plain decimal: no currency symbol and no digit grouping. */
const inputAmount = (value: { toFixed: (digits: number) => string } | null) => (value === null ? '' : value.toFixed(2));

type PurchaseLine = Awaited<ReturnType<typeof getPurchaseDetail>>['lines'][number];

/** Rebuilds the picker's product grouping from saved purchase lines. */
function groupLinesByProduct(lines: PurchaseLine[], showCosts: boolean): PurchaseFormInitial['products'] {
  const byProduct = new Map<string, PurchaseFormInitial['products'][number]>();
  for (const line of lines) {
    const product = line.stockItem.product;
    const productId = line.stockItem.productId;
    if (!byProduct.has(productId)) {
      byProduct.set(productId, {
        productId,
        title: product.title,
        baseSku: product.baseSku,
        imageUrl: product.primaryImage,
        categoryName: product.category.name,
        brandName: product.brand?.name ?? null,
        baseCost: '',
        variants: [],
      });
    }
    byProduct.get(productId)!.variants.push({
      lineId: line.id,
      minQuantity: line.receivedQuantity + line.lostQuantity,
      stockItemId: line.stockItemId,
      sku: line.snapshotSku,
      label: line.snapshotVariantLabel ?? 'Default',
      chips: line.stockItem.variant?.attributes.map((attribute) => attribute.attributeValue.value) ?? [],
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
      defaultUnitCost: showCosts ? line.stockItem.variant?.cost?.toString() ?? null : null,
      quantity: String(line.orderedQuantity),
      unitCost: showCosts && line.unitCost !== null ? inputAmount(line.unitCost) : '',
    });
  }
  return [...byProduct.values()];
}

export default async function EditPurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePermission('purchases.edit');
  const purchase = await getPurchaseDetail(id, user);

  // A closed purchase is history; the service enforces the same rule on save.
  if (purchase.status === 'COMPLETE' || purchase.status === 'CANCELLED') notFound();

  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const canSeeSuppliers = user.isAdministrator || user.permissions.has('suppliers.view');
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
