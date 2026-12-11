import type { Metadata } from 'next';
import { SlidersHorizontal } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { AdjustmentForm } from '@/features/inventory/components/adjustment-form';
import { ADJUSTMENT_REASON_LABELS } from '@/features/inventory/adjustment-constants';
import { listAdjustments } from '@/features/inventory/adjustments';
import { formatDateTime } from '@/lib/dates';
import type { AdjustmentReasonKind } from '@prisma/client';

export const metadata: Metadata = { title: 'Stock adjustments' };

const PAGE_SIZE = 20;

type AdjustmentRow = Awaited<ReturnType<typeof listAdjustments>>['rows'][number];

export default async function AdjustmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('inventory.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const bucket = first('bucket');
  const page = Math.max(1, Number(first('page') || 1));

  if (context.isAllStores) {
    return (
      <div className="space-y-4">
        <PageHeader title="Stock adjustments" description="Adjustments are recorded against one store's stock." breadcrumbs={[{ label: 'Catalog' }, { label: 'Adjustments' }]} />
        <EmptyState
          icon={SlidersHorizontal}
          title="Choose a store to adjust stock"
          description="Use the store switcher in the top bar. An adjustment always belongs to a single location so the ledger stays unambiguous."
        />
      </div>
    );
  }

  const canAdjust = user.isAdministrator || user.permissions.has('inventory.adjust');
  const canOverride = user.isAdministrator || user.permissions.has('inventory.override');
  const { rows, total } = await listAdjustments({ storeId: context.activeStoreId, q, bucket, page, pageSize: PAGE_SIZE });
  const activeFilterCount = [bucket].filter(Boolean).length;
  const storeName = context.stores.find((store) => store.id === context.activeStoreId)?.name ?? 'Store';
  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (bucket) search.set('bucket', bucket);
    search.set('page', String(nextPage));
    return `/inventory/adjustments?${search.toString()}`;
  };

  const columns: Column<AdjustmentRow>[] = [
    {
      key: 'code',
      header: 'Adjustment',
      cell: (row) => (
        <div>
          <p className="font-mono text-sm font-medium">{row.code}</p>
          <p className="text-xs text-muted-foreground">{formatDateTime(row.createdAt)}</p>
        </div>
      ),
    },
    {
      key: 'item',
      header: 'Item',
      cell: (row) => (
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{row.stockItem.title}</p>
          <p className="font-mono text-xs text-muted-foreground">{row.stockItem.sku}</p>
        </div>
      ),
    },
    {
      key: 'change',
      header: 'Change',
      align: 'right',
      cell: (row) => (
        <div className="tabular-nums">
          <p className={row.direction === 1 ? 'font-medium text-success' : 'font-medium text-destructive'}>
            {row.direction === 1 ? '+' : '−'}
            {row.quantity}
          </p>
          <p className="text-xs text-muted-foreground">
            {row.onHandBefore} → {row.onHandAfter}
          </p>
        </div>
      ),
    },
    {
      key: 'bucket',
      header: 'Bucket',
      hideOnMobile: true,
      cell: (row) => <Badge variant="outline">{row.bucket.replaceAll('_', ' ').toLowerCase()}</Badge>,
    },
    {
      key: 'reason',
      header: 'Reason',
      cell: (row) => (
        <div className="max-w-[280px]">
          <p className="text-sm">{ADJUSTMENT_REASON_LABELS[row.reasonKind as AdjustmentReasonKind] ?? row.reasonKind}</p>
          <p className="truncate text-xs text-muted-foreground">{row.reason}</p>
        </div>
      ),
    },
    { key: 'actor', header: 'By', hideOnMobile: true, cell: (row) => <span className="text-sm text-muted-foreground">{row.actorName ?? 'System'}</span> },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Stock adjustments"
        description={`Correcting stock at ${storeName}. Every correction writes a ledger entry and an activity record — nothing is edited silently.`}
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Inventory', href: '/inventory' }, { label: 'Adjustments' }]}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href="#new-adjustment">New adjustment</a>
          </Button>
        }
      />

      {canAdjust ? (
        <Card id="new-adjustment">
          <CardHeader>
            <CardTitle className="text-base">Record an adjustment</CardTitle>
          </CardHeader>
          <CardContent>
            <AdjustmentForm storeId={context.activeStoreId} canOverrideNegative={canOverride} />
          </CardContent>
        </Card>
      ) : (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
          You can review the adjustment history but your role cannot record adjustments.
        </p>
      )}

      <div className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 className="text-sm font-semibold">History</h2>
          <p className="text-xs text-muted-foreground">{total} adjustment(s)</p>
        </div>
        <ResponsiveFilters
          action="/inventory/adjustments"
          activeCount={activeFilterCount}
          clearHref="/inventory/adjustments"
          title="Filter adjustments"
          description="Narrow adjustment history by bucket."
          search={
            <form method="get" action="/inventory/adjustments" className="flex w-full items-center gap-2">
              {bucket ? <input type="hidden" name="bucket" value={bucket} /> : null}
              <div className="relative min-w-0 flex-1">
                <label htmlFor="q" className="sr-only">Search adjustments</label>
                <input id="q" name="q" defaultValue={q} placeholder="Search code, SKU, item, or reason…" className={`${filterInputClass()} w-full`} />
              </div>
              <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
            </form>
          }
        >
          {q ? <input type="hidden" name="q" value={q} /> : null}
          <FilterField label="Bucket">
            <select id="bucket" name="bucket" defaultValue={bucket} className={`${filterInputClass()} w-full`}>
              <option value="">Any bucket</option>
              <option value="SELLABLE">Sellable</option>
              <option value="DAMAGED">Damaged</option>
              <option value="PENDING_INSPECTION">Pending inspection</option>
            </select>
          </FilterField>
        </ResponsiveFilters>

        <DataTable
          columns={columns}
          rows={rows}
          getRowKey={(row) => row.id}
          mobileCard={(row) => (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-semibold">{row.code}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{formatDateTime(row.createdAt)}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className={row.direction === 1 ? 'text-sm font-semibold tabular-nums text-success' : 'text-sm font-semibold tabular-nums text-destructive'}>
                    {row.direction === 1 ? '+' : '−'}{row.quantity}
                  </p>
                  <p className="text-[11px] tabular-nums text-muted-foreground">{row.onHandBefore} → {row.onHandAfter}</p>
                </div>
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{row.stockItem.title}</p>
                <p className="font-mono text-[11px] text-muted-foreground">{row.stockItem.sku}</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="outline">{row.bucket.replaceAll('_', ' ').toLowerCase()}</Badge>
                <span className="text-xs text-muted-foreground">{ADJUSTMENT_REASON_LABELS[row.reasonKind as AdjustmentReasonKind] ?? row.reasonKind}</span>
              </div>
              {row.reason ? <p className="line-clamp-2 text-xs text-muted-foreground">{row.reason}</p> : null}
              <p className="text-[11px] text-muted-foreground">By {row.actorName ?? 'System'}</p>
            </div>
          )}
          emptyTitle="No adjustments yet"
          emptyDescription={q || bucket ? 'Try clearing the filters.' : 'Stock corrections recorded here will show up with a full audit trail.'}
          emptyIcon={SlidersHorizontal}
          footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
        />
      </div>
    </div>
  );
}
