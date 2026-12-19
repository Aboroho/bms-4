import type { Metadata } from 'next';
import Link from 'next/link';
import { Boxes, Search } from 'lucide-react';
import { requireUser, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Pagination } from '@/components/shared/pagination';
import { RackPageHeader, type RackSectionKey } from '@/features/inventory/ui/components//rack-page-header';
import { RackListWorkspace } from '@/features/inventory/ui/components//rack-list-workspace';
import { getRackStoreSelection, listRackPage, listRackVariantPage, parseRackPageNumber } from '@/features/inventory/application/queries/rack-queries';

export const metadata: Metadata = { title: 'Rack list' };
const PAGE_SIZE = 12;

export default async function InventoryRacksPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const canView = user.isAdministrator || user.permissions.has('inventory.racks.view');
  const canManage = user.isAdministrator || user.permissions.has('inventory.racks.manage');
  if (!canView && !canManage) {
    return <div className="space-y-4"><PageHeader title="Rack list" breadcrumbs={[{ label: 'Catalog', href: '/inventory' }, { label: 'Racks' }]} /><EmptyState icon={Boxes} title="No rack access" description="Ask an administrator for rack viewing or rack management permission." /></div>;
  }

  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const selection = await getRackStoreSelection(user, context, first('store'));
  const storeId = selection.storeId;
  if (!storeId || !selection.store) {
    return <div className="space-y-4"><PageHeader title="Rack list" breadcrumbs={[{ label: 'Catalog', href: '/inventory' }, { label: 'Racks' }]} /><EmptyState icon={Boxes} title="No accessible stores" description="Assign this account to an active store before opening its racks." /></div>;
  }
  const q = first('q').trim();
  const requestedView = first('view') === 'variants' ? 'variants' : 'racks';
  const view = requestedView === 'variants' && canView ? 'variants' : 'racks';
  const page = parseRackPageNumber(first('page'));
  const base = { storeId, q, page, pageSize: PAGE_SIZE };
  const result = view === 'racks' ? await listRackPage(user, base) : await listRackVariantPage(user, base);
  const availableSections: RackSectionKey[] = ['list'];
  if (user.isAdministrator || user.permissions.has('inventory.racks.transfer')) availableSections.push('transfer');
  if (canView || user.isAdministrator || user.permissions.has('inventory.racks.in') || user.permissions.has('inventory.racks.out')) availableSections.push('pending');
  if (user.isAdministrator || user.permissions.has('inventory.ready_parcel.view')) availableSections.push('ready-parcel');
  const makeHref = (nextPage: number) => {
    const query = new URLSearchParams({ store: storeId, view, page: String(nextPage) });
    if (q) query.set('q', q);
    return `/inventory/racks?${query.toString()}`;
  };

  return (
    <div className="space-y-4">
      <RackPageHeader
        title="Rack list"
        description={`${selection.store.name} · physical rack locations and rack-held quantities. Inventory balances remain separate from rack stock.`}
        active="list"
        stores={selection.stores}
        storeId={storeId}
        availableSections={availableSections}
      />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <nav aria-label="Rack list view" role="tablist" className="flex min-h-11 items-center gap-1 rounded-xl border bg-card p-1">
          <Link href={makeViewHref(storeId, q, 'racks')} role="tab" aria-selected={view === 'racks'} className={`rounded-lg px-3 py-2 text-sm font-medium ${view === 'racks' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}`}>Rack view</Link>
          {canView ? <Link href={makeViewHref(storeId, q, 'variants')} role="tab" aria-selected={view === 'variants'} className={`rounded-lg px-3 py-2 text-sm font-medium ${view === 'variants' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}`}>Variant view</Link> : null}
        </nav>
        <form method="get" action="/inventory/racks" role="search" className="flex w-full items-center gap-2 sm:max-w-sm">
          <input type="hidden" name="store" value={storeId} />
          <input type="hidden" name="view" value={view} />
          <label htmlFor="rack-search" className="sr-only">{view === 'racks' ? 'Search rack number' : 'Search variants by SKU or name'}</label>
          <Input id="rack-search" name="q" defaultValue={q} placeholder={view === 'racks' ? 'Search rack number' : 'Search SKU or variant name'} className="min-h-11" />
          <Button type="submit" variant="outline" className="min-h-11 min-w-11 px-3" aria-label="Search racks"><Search className="size-4" /><span className="sr-only sm:not-sr-only">Search</span></Button>
        </form>
      </div>

      <RackListWorkspace key={storeId} storeId={storeId} view={view} rows={result.rows} canManage={canManage} canView={canView} />
      <Pagination page={page} pageSize={PAGE_SIZE} total={result.total} makeHref={makeHref} />
    </div>
  );
}

function makeViewHref(storeId: string, q: string, view: 'racks' | 'variants') {
  const query = new URLSearchParams({ store: storeId, view });
  if (q) query.set('q', q);
  return `/inventory/racks?${query.toString()}`;
}
