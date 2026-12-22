import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { PurchaseForm } from '@/features/purchases/ui/components//purchase-form';
import { getSettings } from '@/lib/settings';
import { activeSupplierOptions } from '@/features/suppliers/server';
import { purchasePickerFilters } from '@/features/purchases/server';
import { can, requirePermission } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import { getStoreContext, requireStoreAccess } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'New purchase' };

export default async function NewPurchasePage() {
  const user = await requirePermission('purchases.create');
  const context = await getStoreContext();
  const stores = context.stores.filter((store) => user.isSuperAdmin || assignedStoreIds(user).includes(store.id));
  const activeStoreId = stores[0]?.id ?? '';
  if (activeStoreId) await requireStoreAccess(activeStoreId, user);
  await getSettings();
  // Suppliers are optional here: a purchase can still be recorded against a
  // name typed by hand, but the directory is offered when the user may read it.
  const canSeeSuppliers = user.isSuperAdmin || can(user, 'suppliers.view');
  const suppliers = canSeeSuppliers ? await activeSupplierOptions() : [];
  const filters = await purchasePickerFilters();
  return (
    <div className="space-y-5">
      <PageHeader
        title="New purchase"
        description="Create the purchase now and receive it later — partially or in full."
        breadcrumbs={[{ label: 'Purchases', href: '/purchases' }, { label: 'New' }]}
      />
      <PurchaseForm
        stores={stores.map((store) => ({ id: store.id, name: store.name }))}
        activeStoreId={context.isAllStores ? '' : context.activeStoreId}
        showCosts={user.isSuperAdmin || can(user, 'costs.view')}
        suppliers={suppliers}
        categories={filters.categories}
        brands={filters.brands}
      />
    </div>
  );
}
