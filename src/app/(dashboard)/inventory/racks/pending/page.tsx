import type { Metadata } from 'next';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { requireUser, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Pagination } from '@/components/shared/pagination';
import { RackPageHeader, type RackSectionKey } from '@/features/inventory/ui/components//rack-page-header';
import { RackPendingWorkspace } from '@/features/inventory/ui/components//rack-pending-workspace';
import { getRackStoreSelection, listPendingRackPage, listRackOptions, parseRackPageNumber } from '@/features/inventory/application/queries/rack-queries';

export const metadata: Metadata = { title: 'Pending rack assign' };
const PAGE_SIZE = 20;

export default async function PendingRackPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const canView = user.isAdministrator || user.permissions.has('inventory.racks.view');
  const canRackIn = user.isAdministrator || user.permissions.has('inventory.racks.in');
  const canRackOut = user.isAdministrator || user.permissions.has('inventory.racks.out');
  if (!canView && !canRackIn && !canRackOut) {
    return <div className="space-y-4"><PageHeader title="Pending rack assign" breadcrumbs={[{ label: 'Catalog', href: '/inventory' }, { label: 'Racks', href: '/inventory/racks' }, { label: 'Pending rack assign' }]} /><EmptyState title="No rack work access" description="Ask an administrator for rack viewing, rack-in, or rack-out permission." /></div>;
  }
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const selection = await getRackStoreSelection(user, context, first('store'));
  const storeId = selection.storeId;
  if (!storeId || !selection.store) {
    return <div className="space-y-4"><PageHeader title="Pending rack assign" /><EmptyState title="No accessible stores" description="Assign this account to an active store before opening rack tasks." /></div>;
  }

  const requestedTask = first('task') === 'OUT' ? 'OUT' : 'IN';
  const requestedTaskAllowed = canView || (requestedTask === 'IN' ? canRackIn : canRackOut);
  const task = requestedTaskAllowed ? requestedTask : canRackIn ? 'IN' : 'OUT';
  const q = first('q').trim();
  const page = parseRackPageNumber(first('page'));
  const [result, racks] = await Promise.all([
    listPendingRackPage(user, { storeId, task, q, page, pageSize: PAGE_SIZE }),
    task === 'IN' ? listRackOptions(user, storeId, ['inventory.racks.view', 'inventory.racks.in']) : Promise.resolve([]),
  ]);
  const availableSections: RackSectionKey[] = [];
  if (canView || user.isAdministrator || user.permissions.has('inventory.racks.manage')) availableSections.push('list');
  if (user.isAdministrator || user.permissions.has('inventory.racks.transfer')) availableSections.push('transfer');
  availableSections.push('pending');
  if (user.isAdministrator || user.permissions.has('inventory.ready_parcel.view')) availableSections.push('ready-parcel');
  const makeHref = (nextPage: number) => {
    const query = new URLSearchParams({ store: storeId, task, page: String(nextPage) });
    if (q) query.set('q', q);
    return `/inventory/racks/pending?${query.toString()}`;
  };
  const taskHref = (nextTask: 'IN' | 'OUT') => {
    const query = new URLSearchParams({ store: storeId, task: nextTask });
    if (q) query.set('q', q);
    return `/inventory/racks/pending?${query.toString()}`;
  };

  return (
    <div className="space-y-4">
      <RackPageHeader title="Pending rack assign" description={`${selection.store.name} · complete physical put-away and pull-out work without changing inventory buckets.`} active="pending" stores={selection.stores} storeId={storeId} availableSections={availableSections} />
      <nav aria-label="Pending rack task" role="tablist" className="flex min-h-11 w-fit max-w-full items-center gap-1 rounded-xl border bg-card p-1">
        {(canView || canRackIn) ? <Link href={taskHref('IN')} role="tab" aria-selected={task === 'IN'} className={`rounded-lg px-3 py-2 text-sm font-medium ${task === 'IN' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}`}>Rack in</Link> : null}
        {(canView || canRackOut) ? <Link href={taskHref('OUT')} role="tab" aria-selected={task === 'OUT'} className={`rounded-lg px-3 py-2 text-sm font-medium ${task === 'OUT' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent'}`}>Rack out</Link> : null}
      </nav>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">{task === 'IN' ? 'Only variants with pending rack-in quantity are listed.' : 'Only variants with pending rack-out quantity are listed.'}</p>
        <form method="get" action="/inventory/racks/pending" role="search" className="flex w-full items-center gap-2 sm:max-w-sm">
          <input type="hidden" name="store" value={storeId} /><input type="hidden" name="task" value={task} />
          <label htmlFor="pending-rack-search" className="sr-only">Search by SKU or variant name</label>
          <Input id="pending-rack-search" name="q" defaultValue={q} placeholder="Search SKU or variant name" className="min-h-11" />
          <Button type="submit" variant="outline" className="min-h-11 min-w-11 px-3" aria-label="Search pending rack work"><Search className="size-4" /><span className="sr-only sm:not-sr-only">Search</span></Button>
        </form>
      </div>
      <RackPendingWorkspace key={storeId} task={task} rows={result.rows} racks={racks} canRackIn={canRackIn} canRackOut={canRackOut} />
      <Pagination page={page} pageSize={PAGE_SIZE} total={result.total} makeHref={makeHref} />
    </div>
  );
}
