import type { Metadata } from 'next';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { OrderForm } from '@/features/orders/components/order-form';
import { purchasePickerFilters } from '@/features/purchases/picker';

export const metadata: Metadata = { title: 'Create order' };

/**
 * Order entry.
 *
 * Exchanges are no longer created here. An exchange is its own document
 * (`OrderExchange`) created from the original order, because the replacement
 * order has to stay linked to the line it replaces — a normal create form has
 * no way to express that link, and letting one stand in for the other is how
 * the original goods silently went missing from the ledger.
 */
export default async function NewOrderPage() {
  const user = await requirePermission('orders.create');
  const context = await getStoreContext();
  const stores = context.stores.filter((store) => user.isAdministrator || user.storeIds.includes(store.id));
  const filters = await purchasePickerFilters();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Create order"
        description="Stock is reserved for the chosen store immediately. Courier booking stays a separate step."
        breadcrumbs={[{ label: 'Orders', href: '/orders' }, { label: 'Create' }]}
      />

      <OrderForm
        stores={stores.map((store) => ({ id: store.id, name: store.name }))}
        activeStoreId={context.isAllStores ? '' : context.activeStoreId}
        categories={filters.categories}
        brands={filters.brands}
        canPrintInvoice={user.isAdministrator || user.permissions.has('invoices.print')}
      />
    </div>
  );
}
