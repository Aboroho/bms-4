import type { Metadata } from 'next';
import { SlidersHorizontal } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { FiltersBar, filterInputClass, filterWidthClass } from '@/components/shared/filters-bar';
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
        <FiltersBar>
          <form method="get" action="/inventory/adjustments" className="flex flex-1 flex-wrap items-end gap-2">
            <div className="space-y-1">
              <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
                Search
              </label>
              <input id="q" name="q" defaultValue={q} placeholder="Code, SKU, item or reason" className={`${filterInputClass()} ${filterWidthClass(240)}`} />
            </div>
            <div className="space-y-1">
              <label htmlFor="bucket" className="text-xs font-medium text-muted-foreground">
                Bucket
              </label>
              <select id="bucket" name="bucket" defaultValue={bucket} className={filterInputClass()}>
                <option value="">Any</option>
                <option value="SELLABLE">Sellable</option>
                <option value="DAMAGED">Damaged</option>
                <option value="PENDING_INSPECTION">Pending inspection</option>
              </select>
            </div>
            <Button type="submit" size="sm" variant="secondary">
              Apply
            </Button>
          </form>
        </FiltersBar>

        <DataTable
          columns={columns}
          rows={rows}
          getRowKey={(row) => row.id}
          emptyTitle="No adjustments yet"
          emptyDescription={q || bucket ? 'Try clearing the filters.' : 'Stock corrections recorded here will show up with a full audit trail.'}
          emptyIcon={SlidersHorizontal}
          footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
        />
      </div>
    </div>
  );
}
