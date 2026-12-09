import type { Metadata } from 'next';
import { requirePermission, getStoreContext, requireStoreAccess } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { PurchaseForm } from '@/features/purchases/components/purchase-form';
import { getSettings } from '@/lib/settings';

export const metadata: Metadata = { title: 'New purchase' };

export default async function NewPurchasePage() {
  const user = await requirePermission('purchases.create');
  const context = await getStoreContext();
  const stores = context.stores.filter((store) => user.isAdministrator || user.storeIds.includes(store.id));
  const activeStoreId = stores[0]?.id ?? '';
  if (activeStoreId) await requireStoreAccess(activeStoreId, user);
  await getSettings();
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
        showCosts={user.isAdministrator || user.permissions.has('costs.view')}
      />
    </div>
  );
}
