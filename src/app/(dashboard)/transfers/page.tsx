import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeftRight, ArrowRight, Plus } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { filterInputClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { listTransfers, transferStatusCounts, type TransferRow } from '@/features/inventory/transfers';
import { formatDateTime } from '@/lib/dates';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Transfers' };

const PAGE_SIZE = 20;

const STAGES = [
  { key: 'ALL', label: 'All' },
  { key: 'DRAFT', label: 'Drafts' },
  { key: 'IN_TRANSIT', label: 'In transit' },
  { key: 'RECEIVED', label: 'Received' },
  { key: 'CANCELLED', label: 'Cancelled' },
];

export default async function TransfersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('transfers.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const status = first('status') || 'ALL';
  const page = Math.max(1, Number(first('page') || 1));

  const storeIds = context.isAllStores ? context.stores.map((store) => store.id) : [context.activeStoreId];
  const [{ rows, total }, counts] = await Promise.all([
    listTransfers({ storeIds, q, status: status === 'ALL' ? undefined : status, page, pageSize: PAGE_SIZE }),
    transferStatusCounts(storeIds),
  ]);

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (status !== 'ALL') search.set('status', status);
    search.set('page', String(nextPage));
    return `/transfers?${search.toString()}`;
  };
  const stageHref = (key: string) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (key !== 'ALL') search.set('status', key);
    return `/transfers?${search.toString()}`;
  };
  const canCreate = user.isAdministrator || user.permissions.has('transfers.create');
  const canReceive = user.isAdministrator || user.permissions.has('transfers.receive');

  const columns: Column<TransferRow>[] = [
    {
      key: 'code',
      header: 'Transfer',
      cell: (row) => (
        <div>
          <p className="font-mono text-sm font-medium">{row.code}</p>
          <p className="text-xs text-muted-foreground">{formatDateTime(row.createdAt)}</p>
        </div>
      ),
    },
    {
      key: 'route',
      header: 'Route',
      cell: (row) => (
        <div className="flex items-center gap-2 text-sm">
          <span className="truncate font-medium">{row.fromStore.name}</span>
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate font-medium">{row.toStore.name}</span>
        </div>
      ),
    },
    {
      key: 'units',
      header: 'Units',
      align: 'right',
      hideOnMobile: true,
      cell: (row) => (
        <span className="tabular-nums">
          {row.lines.reduce((sum, line) => sum + line.quantity, 0)}
          <span className="text-xs text-muted-foreground"> ({row.lines.length} lines)</span>
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge status={row.status === 'RECEIVED' ? 'RECEIVED_TRANSFER' : row.status} />
          {/* Actionable nudge: this branch is the destination and stock is
              sitting in transit waiting to be booked in (spec 4.5). */}
          {row.status === 'IN_TRANSIT' && row.toStoreId === context.activeStoreId && canReceive ? (
            <Badge variant="warning" className="text-[10px]">
              Awaiting your receipt
            </Badge>
          ) : null}
        </div>
      ),
    },
    {
      key: 'progress',
      header: 'Received',
      cell: (row) => {
        if (row.status !== 'IN_TRANSIT' && row.status !== 'RECEIVED') return <span className="text-xs text-muted-foreground">—</span>;
        const sent = row.lines.reduce((sum, line) => sum + line.quantity, 0);
        const got = row.lines.reduce((sum, line) => sum + line.receivedQuantity, 0);
        return (
          <span className={cn('text-sm tabular-nums', got < sent ? 'font-medium text-destructive' : 'text-muted-foreground')}>
            {got}/{sent}
          </span>
        );
      },
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Stock transfers"
        description="Moving stock between branches. A draft holds nothing; sending removes stock from the origin; receiving adds only what physically arrived."
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Transfers' }]}
        actions={
          canCreate ? (
            <Button asChild>
              <Link href="/transfers/new">
                <Plus className="size-4" /> New transfer
              </Link>
            </Button>
          ) : undefined
        }
      />

      <div className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        {STAGES.map((stage) => {
          const count = stage.key === 'ALL' ? Object.values(counts).reduce((sum, value) => sum + value, 0) : (counts[stage.key] ?? 0);
          return (
            <Link
              key={stage.key}
              href={stageHref(stage.key)}
              aria-current={status === stage.key ? 'page' : undefined}
              className={cn(
                'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                status === stage.key ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-accent',
              )}
            >
              {stage.label}
              <span className={cn('rounded-full px-1.5 text-[10px] tabular-nums', status === stage.key ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{count}</span>
            </Link>
          );
        })}
      </div>

      <div className="flex flex-col gap-2 rounded-xl border bg-card p-3 sm:flex-row sm:items-center">
        <form method="get" action="/transfers" className="flex w-full items-center gap-2">
          {status !== 'ALL' ? <input type="hidden" name="status" value={status} /> : null}
          <div className="relative min-w-0 flex-1">
            <label htmlFor="q" className="sr-only">Search transfers</label>
            <input id="q" name="q" defaultValue={q} placeholder="Search transfer no or store…" className={`${filterInputClass()} w-full`} />
          </div>
          <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          {q ? (
            <Button asChild type="button" variant="ghost" size="sm" className="shrink-0">
              <Link href={status !== 'ALL' ? `/transfers?status=${status}` : '/transfers'}>Clear</Link>
            </Button>
          ) : null}
        </form>
      </div>

      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        getRowHref={(row) => `/transfers/${row.id}`}
        mobileCard={(row) => {
          const sent = row.lines.reduce((sum, line) => sum + line.quantity, 0);
          const got = row.lines.reduce((sum, line) => sum + line.receivedQuantity, 0);
          return (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-semibold">{row.code}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{formatDateTime(row.createdAt)}</p>
                </div>
                <StatusBadge status={row.status === 'RECEIVED' ? 'RECEIVED_TRANSFER' : row.status} />
              </div>
              <div className="flex items-center gap-2 text-sm">
                <span className="truncate font-medium">{row.fromStore.name}</span>
                <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate font-medium">{row.toStore.name}</span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="tabular-nums">{sent} unit{sent === 1 ? '' : 's'} · {row.lines.length} line{row.lines.length === 1 ? '' : 's'}</span>
                {row.status === 'IN_TRANSIT' || row.status === 'RECEIVED' ? (
                  <span className={cn('tabular-nums', got < sent ? 'font-medium text-destructive' : '')}>Received {got}/{sent}</span>
                ) : null}
              </div>
              {row.status === 'IN_TRANSIT' && row.toStoreId === context.activeStoreId && canReceive ? (
                <Badge variant="warning" className="text-[10px]">Awaiting your receipt</Badge>
              ) : null}
            </div>
          );
        }}
        emptyTitle={Boolean(q || (status && status !== 'ALL')) ? 'No transfers match this view' : 'No transfers yet'}
        emptyDescription={Boolean(q || (status && status !== 'ALL')) ? 'Nothing matches that search and status. Clear the filters to see every transfer.' : 'Move stock between stores without changing its cost or its history.'}
        emptyClearHref={Boolean(q || (status && status !== 'ALL')) ? '/transfers' : null}
        emptyIcon={ArrowLeftRight}
        emptyAction={
          canCreate ? (
            <Button asChild size="sm">
              <Link href="/transfers/new">New transfer</Link>
            </Button>
          ) : undefined
        }
        footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
      />
    </div>
  );
}
