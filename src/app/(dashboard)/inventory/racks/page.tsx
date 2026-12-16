import type { Metadata } from 'next';
import { Boxes } from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { PageHeader } from '@/components/shared/page-header';
import { getStoreContext, requireUser } from '@/lib/auth/session';
import { getRackWorkspace } from '@/features/inventory/racks';
import { RackWorkspace } from '@/features/inventory/components/rack-workspace';

export const metadata: Metadata = { title: 'Store racks' };

export default async function InventoryRacksPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  if (!user.isAdministrator && !user.permissions.has('inventory.racks.view') && !user.permissions.has('inventory.racks.manage')) {
    return (
      <div className="space-y-4">
        <PageHeader title="Store racks" breadcrumbs={[{ label: 'Catalog' }, { label: 'Racks' }]} />
        <EmptyState icon={Boxes} title="No rack access" description="Ask an administrator to grant rack viewing or management permission." />
      </div>
    );
  }
  const context = await getStoreContext();
  const params = await searchParams;
  const requestedStore = Array.isArray(params.store) ? params.store[0] : params.store;
  const visibleRequestedStore = requestedStore && context.stores.some((store) => store.id === requestedStore) ? requestedStore : null;
  const storeId = visibleRequestedStore
    ?? (context.isAllStores ? context.stores[0]?.id : context.activeStoreId)
    ?? '';
  const canManage = user.isAdministrator || user.permissions.has('inventory.racks.manage');

  const storeSelector = context.stores.length > 1 ? (
    <form method="get" action="/inventory/racks" className="flex flex-col gap-2 rounded-xl border bg-card p-3 sm:flex-row sm:items-end">
      <div className="min-w-0 flex-1 space-y-1.5">
        <label htmlFor="rack-store" className="text-xs font-medium text-muted-foreground">Store</label>
        <select id="rack-store" name="store" defaultValue={storeId} className="min-h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm sm:min-w-56">
          {context.stores.map((store) => <option key={store.id} value={store.id}>{store.name} · {store.code}</option>)}
        </select>
      </div>
      <button type="submit" className="inline-flex min-h-10 items-center justify-center rounded-md border bg-secondary px-4 text-sm font-medium transition-colors hover:bg-secondary/80 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">View store</button>
    </form>
  ) : undefined;

  if (!storeId) {
    return (
      <div className="space-y-4">
        <PageHeader title="Store racks" description="Physical rack positions for store On hand stock." breadcrumbs={[{ label: 'Catalog' }, { label: 'Racks' }]} />
        <EmptyState icon={Boxes} title="No accessible stores" description="Assign this account to a store before opening its rack locations." />
      </div>
    );
  }

  const data = await getRackWorkspace(storeId);
  return (
    <div className="space-y-5">
      <PageHeader
        title="Store racks"
        description={`${data.store.name} · physical rack positions for On hand stock only (Available + Booked). Other buckets are not assigned to racks. Inventory movements create pending rack work separately; completing rack work never changes inventory balances.`}
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Racks' }]}
        actions={storeSelector}
      />
      <RackWorkspace data={data} canManage={canManage} />
    </div>
  );
}
