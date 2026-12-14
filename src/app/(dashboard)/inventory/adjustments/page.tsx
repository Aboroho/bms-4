import type { Metadata } from 'next';
import Link from 'next/link';
import { SlidersHorizontal } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { AdjustmentForm } from '@/features/inventory/components/adjustment-form';
import { listAdjustments, type AdjustmentLineRow } from '@/features/inventory/adjustments';
import { ADJUSTMENT_REASON_LABELS } from '@/features/inventory/adjustment-constants';
import { BUCKET_SHORT_LABELS } from '@/features/inventory/buckets';
import { formatDateTime } from '@/lib/dates';

export const metadata: Metadata = { title: 'Stock adjustments' };

const PAGE_SIZE = 20;

const STATUS_VARIANT: Record<string, 'secondary' | 'success' | 'warning' | 'destructive'> = {
  DRAFT: 'warning',
  POSTED: 'success',
  REVERSED: 'destructive',
};

export default async function AdjustmentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('inventory.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const status = first('status');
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

  const canAdjust = user.isAdministrator || user.permissions.has('inventory.adjust.create');
  const { rows, total } = await listAdjustments(user, { storeId: context.activeStoreId, q, status, page, pageSize: PAGE_SIZE });
  const storeName = context.stores.find((store) => store.id === context.activeStoreId)?.name ?? 'Store';
  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (status) search.set('status', status);
    search.set('page', String(nextPage));
    return `/inventory/adjustments?${search.toString()}`;
  };

  const columns: Column<AdjustmentLineRow>[] = [
    {
      key: 'code',
      header: 'Adjustment',
      cell: (row) => (
        <div>
          <p className="font-mono text-sm font-medium">{row.code}</p>
          <div className="mt-0.5 flex items-center gap-1.5">
            <Badge variant={STATUS_VARIANT[row.status] ?? 'secondary'}>{row.status.toLowerCase()}</Badge>
            <span className="text-xs text-muted-foreground">{formatDateTime(row.createdAt)}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'item',
      header: 'Item',
      cell: (row) => (
        <div className="min-w-0">
          <Link href={`/inventory/variants/${row.variantId}/movements`} className="truncate text-sm font-medium hover:underline">
            {row.title}
          </Link>
          <p className="font-mono text-xs text-muted-foreground">
            {row.sku}
            {row.variantLabel ? ` · ${row.variantLabel}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'change',
      header: 'Change',
      align: 'right',
      cell: (row) => (
        <div className="tabular-nums">
          <p className={row.toBucket === 'ON_HAND' ? 'font-medium text-success' : 'font-medium text-destructive'}>
            {row.toBucket === 'ON_HAND' ? '+' : row.fromBucket === 'ON_HAND' ? '−' : ''}
            {row.quantity}
          </p>
          <p className="text-xs text-muted-foreground">
            {BUCKET_SHORT_LABELS[row.fromBucket as keyof typeof BUCKET_SHORT_LABELS] ?? row.fromBucket} →{' '}
            {BUCKET_SHORT_LABELS[row.toBucket as keyof typeof BUCKET_SHORT_LABELS] ?? row.toBucket}
          </p>
        </div>
      ),
    },
    {
      key: 'reason',
      header: 'Reason',
      cell: (row) => (
        <div className="max-w-[280px]">
          <p className="text-sm">
            {row.reasonKind ? (ADJUSTMENT_REASON_LABELS[row.reasonKind as keyof typeof ADJUSTMENT_REASON_LABELS] ?? row.reasonKind) : 'Adjustment'}
          </p>
          <p className="truncate text-xs text-muted-foreground">{row.reason}</p>
        </div>
      ),
    },
    { key: 'actor', header: 'By', hideOnMobile: true, cell: (row) => <span className="text-sm text-muted-foreground">{row.createdByName ?? 'System'}</span> },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Stock adjustments"
        description={`Correcting stock at ${storeName}. Every correction writes a ledger entry and an activity record — nothing is edited silently.`}
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Inventory', href: '/inventory' }, { label: 'Adjustments' }]}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/inventory">Back to inventory</Link>
          </Button>
        }
      />

      {canAdjust ? (
        <AdjustmentForm storeId={context.activeStoreId} />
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
          activeCount={[q, status].filter(Boolean).length}
          clearHref="/inventory/adjustments"
          title="Filter adjustments"
          description="Narrow adjustment history by status."
          search={
            <form method="get" action="/inventory/adjustments" className="flex w-full items-center gap-2">
              {status ? <input type="hidden" name="status" value={status} /> : null}
              <div className="relative min-w-0 flex-1">
                <label htmlFor="q" className="sr-only">Search adjustments</label>
                <input id="q" name="q" defaultValue={q} placeholder="Search code, SKU, item, or reason…" className={`${filterInputClass()} w-full`} />
              </div>
              <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
            </form>
          }
        >
          {q ? <input type="hidden" name="q" value={q} /> : null}
          <FilterField label="Status">
            <select id="status" name="status" defaultValue={status} className={`${filterInputClass()} w-full`}>
              <option value="">Any status</option>
              <option value="DRAFT">Draft</option>
              <option value="POSTED">Posted</option>
              <option value="REVERSED">Reversed</option>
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
                  <p className={row.toBucket === 'ON_HAND' ? 'text-sm font-semibold tabular-nums text-success' : 'text-sm font-semibold tabular-nums text-destructive'}>
                    {row.toBucket === 'ON_HAND' ? '+' : '−'}{row.quantity}
                  </p>
                  <p className="text-[11px] tabular-nums text-muted-foreground">
                    {BUCKET_SHORT_LABELS[row.fromBucket as keyof typeof BUCKET_SHORT_LABELS] ?? row.fromBucket} →{' '}
                    {BUCKET_SHORT_LABELS[row.toBucket as keyof typeof BUCKET_SHORT_LABELS] ?? row.toBucket}
                  </p>
                </div>
              </div>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{row.title}</p>
                <p className="font-mono text-[11px] text-muted-foreground">{row.sku}</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant={STATUS_VARIANT[row.status] ?? 'secondary'}>{row.status.toLowerCase()}</Badge>
                <span className="text-xs text-muted-foreground">{row.reason}</span>
              </div>
              <p className="text-[11px] text-muted-foreground">By {row.createdByName ?? 'System'}</p>
            </div>
          )}
          emptyTitle="No adjustments yet"
          emptyDescription={q || status ? 'Try clearing the filters.' : 'Stock corrections recorded here will show up with a full audit trail.'}
          emptyIcon={SlidersHorizontal}
          footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
        />
      </div>
    </div>
  );
}
