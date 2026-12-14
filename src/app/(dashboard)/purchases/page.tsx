import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, Truck } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { listPurchases } from '@/features/purchases/purchase-service';
import { formatMoney } from '@/lib/money';
import { formatDate } from '@/lib/dates';

export const metadata: Metadata = { title: 'Purchases' };

/**
 * A purchase has no declared total in the new schema: its value is what the
 * lines record. Received quantities use the recorded unit cost; anything still
 * pending uses the planned cost on the same line.
 */
function purchaseValue(
  lines: Array<{ orderedQuantity: number; receivedQuantity: number; lostQuantity: number; unitCost: { toString(): string } | null }>,
): string {
  return lines
    .reduce((sum, line) => {
      const cost = Number(line.unitCost?.toString() ?? 0);
      // Lost units still cost money: they were paid for and never arrived.
      return sum + (line.orderedQuantity - line.receivedQuantity > 0 ? line.receivedQuantity : line.orderedQuantity) * cost;
    }, 0)
    .toFixed(2);
}

const PAGE_SIZE = 20;

export default async function PurchasesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('purchases.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const status = (first('status') || 'ALL') as 'ALL' | 'PENDING' | 'PARTIALLY_RECEIVED' | 'COMPLETE';
  const page = Math.max(1, Number(first('page') || 1));
  const supplierId = first('supplierId');
  const { rows, total } = await listPurchases({
    q,
    status: status === 'ALL' ? undefined : status,
    vendorId: supplierId || undefined,
    page,
    pageSize: PAGE_SIZE,
  });
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const activeFilterCount = [supplierId, status !== 'ALL' ? status : ''].filter(Boolean).length;

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (status !== 'ALL') search.set('status', status);
    if (supplierId) search.set('supplierId', supplierId);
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
            {row.store?.name ?? 'No store'} · {formatDate(row.purchaseDate)}
          </p>
        </div>
      ),
    },
    { key: 'supplier', header: 'Supplier', cell: (row) => <span className="text-sm">{row.vendorName}</span>, hideOnMobile: true },
    {
      key: 'progress',
      header: 'Receiving',
      cell: (row) => {
        const ordered = row.lines.reduce((sum, line) => sum + line.orderedQuantity, 0);
        const received = row.lines.reduce((sum, line) => sum + line.receivedQuantity, 0);
        const percent = ordered === 0 ? 0 : Math.round((received / ordered) * 100);
        return (
          <div className="w-32 space-y-1">
            <Progress value={percent} className="h-1.5" />
            <p className="text-xs tabular-nums text-muted-foreground">
              {received}/{ordered} units · {percent}%
            </p>
          </div>
        );
      },
      hideOnMobile: true,
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    ...(showCosts
      ? [
          {
            key: 'total',
            header: 'Value',
            align: 'right' as const,
            cell: (row: (typeof rows)[number]) => <span className="tabular-nums">{formatMoney(purchaseValue(row.lines))}</span>,
          },
        ]
      : []),
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Purchases"
        description="Supplier details are captured per purchase. Stock moves only when goods are received."
        breadcrumbs={[{ label: 'Purchasing' }, { label: 'Purchases' }]}
        actions={
          user.permissions.has('purchases.create') || user.isAdministrator ? (
            <Button asChild>
              <Link href="/purchases/new">
                <Plus className="size-4" /> New purchase
              </Link>
            </Button>
          ) : undefined
        }
      />
      <ResponsiveFilters
        action="/purchases"
        activeCount={activeFilterCount}
        clearHref="/purchases"
        title="Filter purchases"
        description="Find purchases by supplier or status."
        search={
          <form method="get" action="/purchases" className="flex w-full items-center gap-2">
            {status !== 'ALL' ? <input type="hidden" name="status" value={status} /> : null}
            {supplierId ? <input type="hidden" name="supplierId" value={supplierId} /> : null}
            <div className="relative min-w-0 flex-1">
              <label htmlFor="q" className="sr-only">Search purchases</label>
              <input id="q" name="q" defaultValue={q} placeholder="Search purchase code or supplier…" className={`${filterInputClass()} w-full`} />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          </form>
        }
      >
        {q ? <input type="hidden" name="q" value={q} /> : null}
        {supplierId ? <input type="hidden" name="supplierId" value={supplierId} /> : null}
        <FilterField label="Status">
          <select id="status" name="status" defaultValue={status} className={`${filterInputClass()} w-full`}>
            <option value="ALL">All statuses</option>
            <option value="PENDING">Pending</option>
            <option value="PARTIALLY_RECEIVED">Partially received</option>
            <option value="COMPLETE">Complete</option>
          </select>
        </FilterField>
        {supplierId ? (
          <p className="rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            Filtered to a specific supplier. <Link href="/purchases" className="underline underline-offset-2">Clear supplier filter</Link>
          </p>
        ) : null}
      </ResponsiveFilters>
      <DataTable
        columns={columns}
        rows={rows}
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
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{row.store?.name ?? 'No store'} · {formatDate(row.purchaseDate)}</p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{row.vendorName}</p>
                </div>
                <div className="shrink-0 text-right">
                  {showCosts ? <p className="text-sm font-semibold tabular-nums">{formatMoney(purchaseValue(row.lines))}</p> : null}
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
    </div>
  );
}
