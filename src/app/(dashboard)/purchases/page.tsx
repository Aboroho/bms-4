import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, Truck } from 'lucide-react';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { FiltersBar, filterInputClass, filterWidthClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { listPurchases } from '@/features/purchases/service';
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
  const status = (first('status') || 'ALL') as 'ALL' | 'PENDING' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'CANCELLED';
  const page = Math.max(1, Number(first('page') || 1));
  const supplierId = first('supplierId');
  const { rows, total } = await listPurchases({
    q,
    status,
    supplierId,
    storeId: context.isAllStores ? null : context.activeStoreId,
    page,
    pageSize: PAGE_SIZE,
  });
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');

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
            {row.store.name} · {formatDate(row.purchaseDate)}
          </p>
        </div>
      ),
    },
    { key: 'supplier', header: 'Supplier', cell: (row) => <span className="text-sm">{row.supplierName ?? '—'}</span>, hideOnMobile: true },
    {
      key: 'progress',
      header: 'Receiving',
      cell: (row) => {
        const ordered = row.lines.reduce((sum, line) => sum + line.quantity, 0);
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
      <FiltersBar>
        <form method="get" action="/purchases" className="flex flex-1 flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
              Search
            </label>
            <input id="q" name="q" defaultValue={q} placeholder="Purchase no, supplier, invoice" className={`${filterInputClass()} ${filterWidthClass(240)}`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="status" className="text-xs font-medium text-muted-foreground">
              Status
            </label>
            <select id="status" name="status" defaultValue={status} className={filterInputClass()}>
              <option value="ALL">All</option>
              <option value="PENDING">Pending</option>
              <option value="PARTIALLY_RECEIVED">Partially received</option>
              <option value="RECEIVED">Received</option>
              <option value="CANCELLED">Cancelled</option>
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
        getRowHref={(row) => `/purchases/${row.id}`}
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
