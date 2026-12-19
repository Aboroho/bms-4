import type { Metadata } from 'next';
import { SlidersHorizontal } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Pagination } from '@/components/shared/pagination';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { AdjustmentForm } from '@/features/inventory/ui/components//adjustment-form';
import { AdjustmentActions } from '@/features/inventory/ui/components//adjustment-actions';
import { ADJUSTMENT_REASON_LABELS } from '@/features/inventory/domain/adjustment.constants';
import { BUCKET_LABELS } from '@/features/inventory/domain/types';
import { listAdjustments } from '@/features/inventory/application/adjustments';
import { formatDateTime } from '@/lib/dates';
import type { AdjustmentReasonKind, InventoryBucket } from '@prisma/client';

export const metadata: Metadata = { title: 'Stock adjustments' };

const PAGE_SIZE = 20;

type AdjustmentRow = Awaited<ReturnType<typeof listAdjustments>>['rows'][number];

const STATUS_TONE: Record<string, string> = {
  DRAFT: 'border-muted-foreground/30 bg-muted text-muted-foreground',
  POSTED: 'border-success/30 bg-success/15 text-success',
  REVERSED: 'border-destructive/30 bg-destructive/15 text-destructive',
};

function bucketName(bucket: InventoryBucket): string {
  return BUCKET_LABELS[bucket] ?? bucket;
}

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

  const canAdjust = user.isAdministrator || user.permissions.has('inventory.adjust');
  const canReverse = user.isAdministrator || user.permissions.has('inventory.adjust.reverse');
  const canApprove = user.isAdministrator || user.permissions.has('inventory.adjust.approve');
  const { rows, total } = await listAdjustments({ storeId: context.activeStoreId, q, status, page, pageSize: PAGE_SIZE });
  const activeFilterCount = [status].filter(Boolean).length;
  const storeName = context.stores.find((store) => store.id === context.activeStoreId)?.name ?? 'Store';
  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (status) search.set('status', status);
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
      key: 'lines',
      header: 'Items',
      cell: (row) => {
        const units = row.lines.reduce((totalUnits, line) => totalUnits + line.quantity, 0);
        const firstLine = row.lines[0];
        return (
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">
              {firstLine ? firstLine.stockItem.title : `${row.lines.length} line(s)`}
              {row.lines.length > 1 ? <span className="text-muted-foreground"> +{row.lines.length - 1} more</span> : null}
            </p>
            <p className="text-xs text-muted-foreground">{units} unit(s) · {row.lines.length} line(s)</p>
          </div>
        );
      },
    },
    {
      key: 'movement',
      header: 'Movement',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => (
        <div className="space-y-1">
          {row.lines.slice(0, 3).map((line) => (
            <p key={line.id} className="text-xs">
              <span className="font-medium tabular-nums">{line.quantity}</span>{' '}
              {bucketName(line.sourceBucket)} → {bucketName(line.destinationBucket)}
            </p>
          ))}
          {row.lines.length > 3 ? <p className="text-xs text-muted-foreground">+{row.lines.length - 3} more</p> : null}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (row) => (
        <Badge variant="outline" className={STATUS_TONE[row.status] ?? ''}>
          {row.status.toLowerCase()}
        </Badge>
      ),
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
    {
      key: 'actor',
      header: 'By',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => (
        <div className="text-sm text-muted-foreground">
          <p>{row.postedByName ?? (row.createdByName ? `Draft by ${row.createdByName}` : 'Draft')}</p>
          {row.approvedByName ? <p className="text-xs">Approved by {row.approvedByName}</p> : null}
          {row.reversedAt ? <p className="text-xs">{formatDateTime(row.reversedAt)}</p> : null}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      cell: (row) => (
        <AdjustmentActions
          adjustmentId={row.id}
          code={row.code}
          status={row.status}
          canReverse={canReverse}
          canPost={canAdjust && (user.isAdministrator || row.createdById !== user.id)}
          canApprove={canApprove && row.createdById !== user.id}
          isOwnDraft={row.createdById === user.id}
        />
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Stock adjustments"
        description={`Correcting stock at ${storeName}. Every correction writes a ledger entry and an activity record — posted adjustments are never edited, only reversed.`}
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Inventory', href: '/inventory' }, { label: 'Adjustments' }]}
        actions={
          canAdjust ? (
            <Button asChild variant="outline" size="sm" className="hidden md:inline-flex">
              <a href="#new-adjustment">New adjustment</a>
            </Button>
          ) : undefined
        }
      />

      {canAdjust ? (
        <Card id="new-adjustment">
          <CardHeader>
            <CardTitle className="text-base">Record an adjustment</CardTitle>
          </CardHeader>
          <CardContent>
            <AdjustmentForm storeId={context.activeStoreId} canPostDirectly={user.isAdministrator} />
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
        <ResponsiveFilters defaultHeight={0.58}
          action="/inventory/adjustments"
          activeCount={activeFilterCount}
          clearHref="/inventory/adjustments"
          title="Filter adjustments"
          description="Narrow adjustment history by status or bucket."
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
          compact
          compactLabel={(row) => row.code}
          getRowKey={(row) => row.id}
          mobileCard={(row) => {
            const units = row.lines.reduce((totalUnits, line) => totalUnits + line.quantity, 0);
            return (
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-mono text-sm font-semibold">{row.code}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{formatDateTime(row.createdAt)}</p>
                  </div>
                  <Badge variant="outline" className={`shrink-0 ${STATUS_TONE[row.status] ?? ''}`}>{row.status.toLowerCase()}</Badge>
                </div>
                <div className="space-y-1">
                  {row.lines.map((line) => (
                    <p key={line.id} className="truncate text-sm">
                      <span className="font-medium">{line.stockItem.sku}</span> · {line.quantity} {bucketName(line.sourceBucket)} → {bucketName(line.destinationBucket)}
                    </p>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">{ADJUSTMENT_REASON_LABELS[row.reasonKind as AdjustmentReasonKind] ?? row.reasonKind}</span>
                  <span className="text-xs text-muted-foreground">· {units} unit(s)</span>
                </div>
                {row.reason ? <p className="line-clamp-2 text-xs text-muted-foreground">{row.reason}</p> : null}
                <p className="text-[11px] text-muted-foreground">
                  By {row.postedByName ?? row.createdByName ?? row.store.name}
                  {row.approvedByName ? ` · approved by ${row.approvedByName}` : ''}
                </p>
                <AdjustmentActions
                  adjustmentId={row.id}
                  code={row.code}
                  status={row.status}
                  canReverse={canReverse}
                  canPost={canAdjust && (user.isAdministrator || row.createdById !== user.id)}
                  canApprove={canApprove && row.createdById !== user.id}
                  isOwnDraft={row.createdById === user.id}
                />
              </div>
            );
          }}
          emptyTitle="No adjustments yet"
          emptyDescription={q || status ? 'Try clearing the filters.' : 'Stock corrections recorded here will show up with a full audit trail.'}
          emptyIcon={SlidersHorizontal}
          footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
        />
      </div>
      <MobileCreateFab label="Create stock adjustment" items={canAdjust ? [{ href: '#new-adjustment', label: 'New adjustment' }] : []} />
    </div>
  );
}
