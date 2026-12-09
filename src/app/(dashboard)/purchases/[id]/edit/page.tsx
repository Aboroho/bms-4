import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { PurchaseForm, type PurchaseFormInitial } from '@/features/purchases/components/purchase-form';
import { getPurchaseDetail } from '@/features/purchases/service';
import { activeSupplierOptions } from '@/features/suppliers/service';
import { dec } from '@/lib/money';
import { toDateInputValue } from '@/lib/dates';

export const metadata: Metadata = { title: 'Edit purchase' };

/** Form inputs take a plain decimal: no currency symbol and no digit grouping. */
const inputAmount = (value: unknown) => (value === null || value === undefined ? '' : dec(value as never).toFixed(2));

export default async function EditPurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requirePermission('purchases.edit');
  const context = await getStoreContext();
  const purchase = await getPurchaseDetail(id);

  // A received or cancelled purchase is closed history and cannot be reopened;
  // the service enforces the same rule again on save.
  if (purchase.status === 'RECEIVED' || purchase.status === 'CANCELLED') notFound();

  const stores = context.stores.filter((store) => user.isAdministrator || user.storeIds.includes(store.id));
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
    declaredTotal: inputAmount(purchase.declaredTotal),
    extraCharge: inputAmount(purchase.extraCharge),
    note: purchase.note ?? '',
    lines: purchase.lines.map((line) => ({
      stockItemId: line.stockItemId,
      sku: line.snapshotSku,
      title: line.snapshotTitle,
      variantLabel: line.snapshotVariantLabel,
      quantity: String(line.quantity),
      plannedUnitCost: inputAmount(line.plannedUnitCost),
    })),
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
        showCosts={user.isAdministrator || user.permissions.has('costs.view')}
        suppliers={supplierOptions}
        initial={initial}
      />
    </div>
  );
}
