import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { PurchaseForm, type PurchaseFormInitial } from '@/features/purchases/components/purchase-form';
import { getPurchaseDetail } from '@/features/purchases/service';
import { activeSupplierOptions } from '@/features/suppliers/service';
import { dec } from '@/lib/money';
import { attributeImageMap, resolveStockItemImage } from '@/features/catalogue/image-inheritance';
import { toDateInputValue } from '@/lib/dates';

export const metadata: Metadata = { title: 'Edit purchase' };

/** Form inputs take a plain decimal: no currency symbol and no digit grouping. */
const inputAmount = (value: unknown) => (value === null || value === undefined ? '' : dec(value as never).toFixed(2));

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
      defaultUnitCost: showCosts
        ? line.stockItem.variant?.purchaseCost?.toString() ?? product.purchaseCost?.toString() ?? null
        : null,
      quantity: String(line.quantity),
      unitCost: showCosts ? inputAmount(line.plannedUnitCost) : '',
    });
  }
  return [...byProduct.values()];
}

export default async function EditPurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePermission('purchases.edit');
  const context = await getStoreContext();
  const purchase = await getPurchaseDetail(id);

  // A received or cancelled purchase is closed history and cannot be reopened;
  // the service enforces the same rule again on save.
  if (purchase.status === 'RECEIVED' || purchase.status === 'CANCELLED') notFound();

  const stores = context.stores.filter((store) => user.isAdministrator || user.storeIds.includes(store.id));
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const canSeeSuppliers = user.isAdministrator || user.permissions.has('suppliers.view');
  const suppliers = canSeeSuppliers ? await activeSupplierOptions() : [];
  // Keep the purchase's own supplier selectable even after it was archived.
  const supplierOptions =
    purchase.supplier && !suppliers.some((supplier) => supplier.id === purchase.supplier?.id)
      ? [...suppliers, { id: purchase.supplier.id, name: purchase.supplier.name, contactPerson: null, phone: null }]
      : suppliers;

  const initial: PurchaseFormInitial = {
    purchaseId: purchase.id,
    code: purchase.code,
    expectedVersion: purchase.version,
    hasReceipts: purchase.receipts.length > 0,
    storeId: purchase.storeId,
    purchaseDate: toDateInputValue(purchase.purchaseDate),
    supplierId: purchase.supplierId ?? '',
    supplierName: purchase.supplierName ?? '',
    supplierContactPerson: purchase.supplierContactPerson ?? '',
    supplierPhone: purchase.supplierPhone ?? '',
    supplierEmail: purchase.supplierEmail ?? '',
    supplierAddress: purchase.supplierAddress ?? '',
    supplierInvoiceNo: purchase.supplierInvoiceNo ?? '',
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
        description="Supplier, date and note stay editable. Once stock has been received the items and quantities are locked history."
        breadcrumbs={[
          { label: 'Purchases', href: '/purchases' },
          { label: purchase.code, href: `/purchases/${purchase.id}` },
          { label: 'Edit' },
        ]}
      />
      <PurchaseForm
        stores={stores.map((store) => ({ id: store.id, name: store.name }))}
        activeStoreId={purchase.storeId}
        showCosts={showCosts}
        suppliers={supplierOptions}
        initial={initial}
      />
    </div>
  );
}
