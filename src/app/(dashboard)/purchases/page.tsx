import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, Truck } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { listPurchases } from '@/features/purchases/service';
import { PURCHASE_STATUS_FILTERS, type PurchaseStatusFilter } from '@/features/purchases/domain/status';
import { formatMoney } from '@/lib/money';
import { formatDate } from '@/lib/dates';

export const metadata: Metadata = { title: 'Purchases' };

const PAGE_SIZE = 20;

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('purchases.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const requestedStatus = first('status') || 'ALL';
  const status: 'ALL' | PurchaseStatusFilter =
    requestedStatus === 'ALL' || PURCHASE_STATUS_FILTERS.includes(requestedStatus as PurchaseStatusFilter)
      ? requestedStatus as 'ALL' | PurchaseStatusFilter
      : 'ALL';
  const page = Math.max(1, Number(first('page') || 1));
  const vendorId = first('vendorId');
  const { rows, total } = await listPurchases({
    q,
    status,
    vendorId,
    storeId: context.isAllStores ? null : context.activeStoreId,
    page,
    pageSize: PAGE_SIZE,
  });
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const activeFilterCount = [vendorId, status !== 'ALL' ? status : ''].filter(Boolean).length;

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (status !== 'ALL') search.set('status', status);
    if (vendorId) search.set('vendorId', vendorId);
    search.set('page', String(nextPage));
    return `/purchases?${search.toString()}`;
  };

  const columns: Column<(typeof rows)[number]>[] = [
    {
      key: 'code',
      header: 'Purchase',
      cell: (row) => (
        <div>
          <p className="font-mono text-sm font-medium">{row.code}</p>
          <p className="text-xs text-muted-foreground">
            {row.store.name} · {formatDate(row.purchaseDate)}
          </p>
        </div>
      ),
    },
    { key: 'vendor', header: 'Vendor', cell: (row) => <span className="text-sm">{row.vendorName ?? '—'}</span>, hideOnMobile: true },
    {
      key: 'progress',
      header: 'Receiving',
      cell: (row) => {
        const ordered = row.lines.reduce((sum, line) => sum + line.orderedQuantity, 0);
        const received = row.lines.reduce((sum, line) => sum + line.receivedQuantity, 0);
        const lost = row.lines.reduce((sum, line) => sum + line.lostQuantity, 0);
        const percent = ordered === 0 ? 0 : Math.round(((received + lost) / ordered) * 100);
        return (
          <div className="w-32 space-y-1">
            <Progress value={percent} className="h-1.5" />
            <p className="text-xs tabular-nums text-muted-foreground">
              {received}/{ordered} received{lost > 0 ? ` · ${lost} lost` : ''}
            </p>
          </div>
        );
      },
      hideOnMobile: true,
      hideInCompact: true,
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    ...(showCosts
      ? [
          {
            key: 'total',
            header: 'Declared total',
            align: 'right' as const,
            cell: (row: (typeof rows)[number]) => <span className="tabular-nums">{formatMoney(row.declaredTotal)}</span>,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Purchases"
        description="Vendor details are captured per purchase. Units enter In air when ordered and move into Available only when received."
        breadcrumbs={[{ label: 'Purchasing' }, { label: 'Purchases' }]}
        actions={
          user.permissions.has('purchases.create') || user.isAdministrator ? (
            <Button asChild className="hidden md:inline-flex">
              <Link href="/purchases/new">
                <Plus className="size-4" /> New purchase
              </Link>
            </Button>
          ) : undefined
        }
      />
      <ResponsiveFilters defaultHeight={0.55}
        action="/purchases"
        activeCount={activeFilterCount}
        clearHref="/purchases"
        title="Filter purchases"
        description="Find purchases by vendor or status."
        search={
          <form method="get" action="/purchases" className="flex w-full items-center gap-2">
            {status !== 'ALL' ? <input type="hidden" name="status" value={status} /> : null}
            {vendorId ? <input type="hidden" name="vendorId" value={vendorId} /> : null}
            <div className="relative min-w-0 flex-1">
              <label htmlFor="q" className="sr-only">Search purchases</label>
              <input id="q" name="q" defaultValue={q} placeholder="Search purchase code, vendor or invoice…" className={`${filterInputClass()} w-full`} />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          </form>
        }
      >
        {q ? <input type="hidden" name="q" value={q} /> : null}
        {vendorId ? <input type="hidden" name="vendorId" value={vendorId} /> : null}
        <FilterField label="Status">
          <select id="status" name="status" defaultValue={status} className={`${filterInputClass()} w-full`}>
            <option value="ALL">All statuses</option>
            {PURCHASE_STATUS_FILTERS.map((purchaseStatus) => (
              <option key={purchaseStatus} value={purchaseStatus}>
                {purchaseStatus.replaceAll('_', ' ').toLowerCase().replace(/^./, (letter) => letter.toUpperCase())}
              </option>
            ))}
          </select>
        </FilterField>
        {vendorId ? (
          <p className="rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            Filtered to a specific vendor. <Link href="/purchases" className="underline underline-offset-2">Clear vendor filter</Link>
          </p>
        ) : null}
      </ResponsiveFilters>
      <DataTable
        columns={columns}
        rows={rows}
        compact
        compactLabel={(row) => row.code}
        getRowKey={(row) => row.id}
        getRowHref={(row) => `/purchases/${row.id}`}
        mobileCard={(row) => {
          const ordered = row.lines.reduce((sum, line) => sum + line.orderedQuantity, 0);
          const received = row.lines.reduce((sum, line) => sum + line.receivedQuantity, 0);
          const percent = ordered === 0 ? 0 : Math.round((received / ordered) * 100);
          return (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-semibold">{row.code}</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{row.store.name} · {formatDate(row.purchaseDate)}</p>
                  {row.vendorName ? <p className="mt-0.5 truncate text-xs text-muted-foreground">{row.vendorName}</p> : null}
                </div>
                <div className="shrink-0 text-right">
                  {showCosts ? <p className="text-sm font-semibold tabular-nums">{formatMoney(row.declaredTotal)}</p> : null}
                  <div className="mt-1"><StatusBadge status={row.status} /></div>
                </div>
              </div>
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>Received</span>
                  <span className="tabular-nums">{received}/{ordered} units · {percent}%</span>
                </div>
                <Progress value={percent} className="h-1.5" />
              </div>
            </div>
          );
        }}
        emptyTitle={Boolean(q || (status && status !== 'ALL')) ? 'No purchases match this view' : 'No purchases yet'}
        emptyDescription={Boolean(q || (status && status !== 'ALL')) ? 'Nothing matches that search and status. Clear the filters to see every purchase.' : 'Raise a purchase to bring stock in and track what the supplier owes you.'}
        emptyClearHref={Boolean(q || (status && status !== 'ALL')) ? '/purchases' : null}
        emptyIcon={Truck}
        emptyAction={
          user.permissions.has('purchases.create') || user.isAdministrator ? (
            <Button asChild size="sm">
              <Link href="/purchases/new">New purchase</Link>
            </Button>
          ) : undefined
        }
        footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
      />
      <MobileCreateFab
        label="Create purchase"
        items={user.permissions.has('purchases.create') || user.isAdministrator ? [{ href: '/purchases/new', label: 'New purchase' }] : []}
      />
    </div>
  );
}
