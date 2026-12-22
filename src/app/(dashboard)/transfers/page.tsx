import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowLeftRight, ArrowRight, Plus } from 'lucide-react';

import { PageHeader } from '@/components/shared/page-header';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { filterInputClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { listTransfers, type TransferListRow } from '@/features/inventory/server';
import { formatDateTime } from '@/lib/dates';
import { cn } from '@/lib/utils';
import { can, requirePermission } from '@/lib/auth/authorize';
import { getStoreContext } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'Transfers' };

const PAGE_SIZE = 20;

const STAGES = [
  { key: 'ALL', label: 'All' },
  { key: 'POSTED', label: 'Posted' },
  { key: 'REVERSED', label: 'Reversed' },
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
  // A transfer belongs to two stores, so the store filter runs on either side.
  const { rows, total } = await listTransfers({ storeIds, q, status: status === 'ALL' ? undefined : status, page, pageSize: PAGE_SIZE });
  const counts: Record<string, number> = { ALL: total };
  for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;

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
  const canCreate = user.isSuperAdmin || can(user, 'transfers.create');

  const columns: Column<TransferListRow>[] = [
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
          <StatusBadge status={row.status} />
          {row.status === 'REVERSED' ? <span className="text-xs text-muted-foreground">{row.reversedAt ? formatDateTime(row.reversedAt) : ''}</span> : null}
        </div>
      ),
    },
    { key: 'date', header: 'Moved on', hideOnMobile: true, hideInCompact: true, cell: (row) => <span className="text-sm text-muted-foreground">{formatDateTime(row.transferDate)}</span> },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Stock transfers"
        description="Moving stock between branches. Posting moves units immediately in one transaction; a mistake is corrected by reversing the transfer."
        breadcrumbs={[{ label: 'Catalog' }, { label: 'Transfers' }]}
        actions={
          canCreate ? (
            <Button asChild className="hidden md:inline-flex">
              <Link href="/transfers/new">
                <Plus className="size-4" /> New transfer
              </Link>
            </Button>
          ) : undefined
        }
      />

      <div className="scrollbar-thin -mx-1 hidden gap-1 overflow-x-auto px-1 pb-1 md:flex">
        {STAGES.map((stage) => {
          const count = stage.key === 'ALL' ? total : (counts[stage.key] ?? 0);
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
              <span className={cn('rounded-full px-1.5 text-xs tabular-nums', status === stage.key ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{count}</span>
            </Link>
          );
        })}
      </div>

      <ResponsiveFilters defaultHeight={0.55}
        action="/transfers"
        activeCount={status !== 'ALL' ? 1 : 0}
        clearHref="/transfers"
        title="Filter transfers"
        description="Narrow the transfer history by status."
        search={
          <form method="get" action="/transfers" className="flex w-full items-center gap-2">
            {status !== 'ALL' ? <input type="hidden" name="status" value={status} /> : null}
            <div className="relative min-w-0 flex-1">
              <label htmlFor="q" className="sr-only">Search transfers</label>
              <input id="q" name="q" defaultValue={q} placeholder="Search transfer no or store…" className={`${filterInputClass()} w-full`} />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          </form>
        }
      >
        {q ? <input type="hidden" name="q" value={q} /> : null}
        <FilterField label="Status">
          <select id="status" name="status" defaultValue={status} className={`${filterInputClass()} w-full`}>
            {STAGES.map((stage) => <option key={stage.key} value={stage.key}>{stage.label}</option>)}
          </select>
        </FilterField>
      </ResponsiveFilters>

      <DataTable
        columns={columns}
        rows={rows}
        compact
        compactLabel={(row) => row.code}
        getRowKey={(row) => row.id}
        getRowHref={(row) => `/transfers/${row.id}`}
        mobileCard={(row) => {
          const units = row.lines.reduce((sum, line) => sum + line.quantity, 0);
          return (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-semibold">{row.code}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{formatDateTime(row.createdAt)}</p>
                </div>
                <StatusBadge status={row.status} />
              </div>
              <div className="flex items-center gap-2 text-sm">
                <span className="truncate font-medium">{row.fromStore.name}</span>
                <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate font-medium">{row.toStore.name}</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {units} unit{units === 1 ? '' : 's'} · {row.lines.length} line{row.lines.length === 1 ? '' : 's'}
              </p>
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
      <MobileCreateFab label="Create transfer" items={canCreate ? [{ href: '/transfers/new', label: 'New transfer' }] : []} />
    </div>
  );
}
