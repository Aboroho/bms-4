import type { Metadata } from 'next';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { OrderForm } from '@/features/orders/components/order-form';

export const metadata: Metadata = { title: 'Create order' };

export default async function NewOrderPage() {
  const user = await requirePermission('orders.create');
  const context = await getStoreContext();
  const stores = context.stores.filter((store) => user.isAdministrator || user.storeIds.includes(store.id));
  return (
    <div className="space-y-5">
      <PageHeader
        title="Create order"
        description="Stock is reserved for the chosen store immediately. Courier booking and settlement stay separate."
        breadcrumbs={[{ label: 'Orders', href: '/orders' }, { label: 'Create' }]}
      />
      <OrderForm stores={stores.map((store) => ({ id: store.id, name: store.name }))} activeStoreId={context.isAllStores ? '' : context.activeStoreId} />
    </div>
  );
}
