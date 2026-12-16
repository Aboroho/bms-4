import type { Metadata } from 'next';
import { Boxes, Search, Sparkles } from 'lucide-react';
import { requireUser, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { EmptyState } from '@/components/ui/empty-state';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Pagination } from '@/components/shared/pagination';
import { RackPageHeader, type RackSectionKey } from '@/features/inventory/components/rack-page-header';
import { getRackStoreSelection, listRackSuggestionPage, parseRackPageNumber } from '@/features/inventory/rack-queries';

export const metadata: Metadata = { title: 'Rack suggestion' };
const PAGE_SIZE = 20;

export default async function RackSuggestionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const canView = user.isAdministrator || user.permissions.has('inventory.racks.view');
  if (!canView) {
    return <div className="space-y-4"><PageHeader title="Rack suggestion" breadcrumbs={[{ label: 'Catalog', href: '/inventory' }, { label: 'Racks', href: '/inventory/racks' }, { label: 'Rack suggestion' }]} /><EmptyState icon={Boxes} title="No rack suggestion access" description="Ask an administrator to grant rack stock viewing permission." /></div>;
  }
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const selection = await getRackStoreSelection(user, context, first('store'));
  const storeId = selection.storeId;
  if (!storeId || !selection.store) {
    return <div className="space-y-4"><PageHeader title="Rack suggestion" /><EmptyState title="No accessible stores" description="Assign this account to an active store before viewing rack suggestions." /></div>;
  }
  const q = first('q').trim();
  const page = parseRackPageNumber(first('page'));
  const result = await listRackSuggestionPage(user, { storeId, q, page, pageSize: PAGE_SIZE });
  const availableSections: RackSectionKey[] = ['list', 'pending', 'suggestions'];
  if (user.isAdministrator || user.permissions.has('inventory.racks.transfer')) availableSections.splice(1, 0, 'transfer');
  const makeHref = (nextPage: number) => {
    const query = new URLSearchParams({ store: storeId, page: String(nextPage) });
    if (q) query.set('q', q);
    return `/inventory/racks/suggestions?${query.toString()}`;
  };

  return (
    <div className="space-y-4">
      <RackPageHeader title="Rack suggestion" description={`${selection.store.name} · fixed pick plans for Ready to dispatch orders. Suggestions are read-only.`} active="suggestions" stores={selection.stores} storeId={storeId} availableSections={availableSections} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted-foreground">Pick from the smallest positive rack quantity first; ties use the lowest rack number.</p>
        <form method="get" action="/inventory/racks/suggestions" role="search" className="flex w-full items-center gap-2 sm:max-w-sm">
          <input type="hidden" name="store" value={storeId} />
          <label htmlFor="rack-suggestion-search" className="sr-only">Search SKU or variant name</label>
          <Input id="rack-suggestion-search" name="q" defaultValue={q} placeholder="Search SKU or variant name" className="min-h-11" />
          <Button type="submit" variant="outline" className="min-h-11 min-w-11 px-3" aria-label="Search rack suggestions"><Search className="size-4" /><span className="sr-only sm:not-sr-only">Search</span></Button>
        </form>
      </div>
      {result.rows.length ? <div className="space-y-3">{result.rows.map((row) => (
        <Card key={row.id}>
          <CardContent className="space-y-3 p-4">
            <div className="flex items-start gap-3">
              {row.imageUrl ? <img src={row.imageUrl} alt="" className="size-14 shrink-0 rounded-lg border object-cover" loading="lazy" /> : <span className="flex size-14 shrink-0 items-center justify-center rounded-lg border bg-muted"><Boxes className="size-5 text-muted-foreground" /></span>}
              <div className="min-w-0 flex-1"><p className="truncate font-mono text-sm font-semibold">{row.sku}</p><p className="mt-0.5 truncate text-sm text-muted-foreground">{row.title}{row.variantLabel ? ` · ${row.variantLabel}` : ''}</p></div>
              <Badge variant="outline" className="shrink-0">Ready {row.quantity}</Badge>
            </div>
            {row.blockedByPending ? (
              <p className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-warning-foreground">No suggestion: pending rack-in ({row.pendingIn}) or rack-out ({row.pendingOut}) work means rack stock is not current.</p>
            ) : (
              <div className="rounded-xl border bg-muted/30 p-3">
                <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold"><Sparkles className="size-4 text-primary" /> Suggested pick plan</p>
                {row.plan.length ? <ol className="space-y-2">{row.plan.map((plan) => <li key={plan.rackId} className="flex min-h-11 items-center justify-between rounded-lg border bg-background px-3 py-2 text-sm"><span>Rack {plan.rackNumber}</span><span className="font-semibold tabular-nums">{plan.quantity} unit(s)</span></li>)}</ol> : <p className="text-sm text-muted-foreground">No rack stock is available for this variant.</p>}
                {row.shortfall > 0 ? <p className="mt-2 text-sm font-medium text-warning-foreground">Shortfall: {row.shortfall} unit(s) are not yet in a rack.</p> : null}
              </div>
            )}
          </CardContent>
        </Card>
      ))}</div> : <Card><EmptyState icon={Sparkles} title="No Ready to dispatch items" description={q ? 'No matching variants are ready in this store. Try a different search.' : 'Variants from Ready to dispatch orders will appear here.'} /></Card>}
      <Pagination page={page} pageSize={PAGE_SIZE} total={result.total} makeHref={makeHref} />
    </div>
  );
}
