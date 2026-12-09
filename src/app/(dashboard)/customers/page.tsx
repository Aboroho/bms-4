import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, Users } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { FiltersBar, filterInputClass } from '@/components/shared/filters-bar';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/shared/status-badge';
import { listCustomers } from '@/features/customers/service';
import { formatPhone } from '@/lib/validation/phone';
import { formatRelative } from '@/lib/dates';

export const metadata: Metadata = { title: 'Customers' };

const PAGE_SIZE = 25;

export default async function CustomersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('customers.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const status = (first('status') || 'ALL') as 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  const page = Math.max(1, Number(first('page') || 1));
  const { rows, total } = await listCustomers({ q, status, page, pageSize: PAGE_SIZE });

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    if (status !== 'ALL') search.set('status', status);
    search.set('page', String(nextPage));
    return `/customers?${search.toString()}`;
  };

  const columns: Column<(typeof rows)[number]>[] = [
    {
      key: 'customer',
      header: 'Customer',
      cell: (row) => (
        <div className="min-w-0">
          <p className="truncate font-medium">{row.name}</p>
          <p className="font-mono text-xs text-muted-foreground">{row.code}</p>
        </div>
      ),
    },
    { key: 'phone', header: 'Phone', cell: (row) => <span className="tabular-nums">{formatPhone(row.primaryPhone)}</span> },
    { key: 'district', header: 'District', cell: (row) => <span className="text-sm">{row.addresses[0]?.district ?? '—'}</span>, hideOnMobile: true },
    { key: 'orders', header: 'Orders', align: 'right', cell: (row) => <span className="tabular-nums">{row._count.orders}</span>, hideOnMobile: true },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
    { key: 'updated', header: 'Updated', align: 'right', cell: (row) => <span className="text-xs text-muted-foreground">{formatRelative(row.updatedAt)}</span>, hideOnMobile: true },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Customers"
        description="Matched by phone — records are never merged automatically, so staff always pick the right profile."
        breadcrumbs={[{ label: 'Customers' }]}
        actions={
          user.permissions.has('customers.create') || user.isAdministrator ? (
            <Button asChild>
              <Link href="/customers/new">
                <Plus className="size-4" /> Add customer
              </Link>
            </Button>
          ) : undefined
        }
      />
      <FiltersBar>
        <form method="get" action="/customers" className="flex flex-1 flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
              Search
            </label>
            <input id="q" name="q" defaultValue={q} placeholder="Name, phone or code" className={`${filterInputClass()} w-[240px]`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="status" className="text-xs font-medium text-muted-foreground">
              Status
            </label>
            <select id="status" name="status" defaultValue={status} className={filterInputClass()}>
              <option value="ALL">All</option>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
              <option value="ARCHIVED">Archived</option>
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
        getRowHref={(row) => `/customers/${row.id}`}
        emptyTitle="No customers yet"
        emptyDescription="Customers are created automatically during order entry, or add one now."
        emptyIcon={Users}
        emptyAction={
          user.permissions.has('customers.create') || user.isAdministrator ? (
            <Button asChild size="sm">
              <Link href="/customers/new">Add customer</Link>
            </Button>
          ) : undefined
        }
        footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />}
      />
    </div>
  );
}
