import type { Metadata } from 'next';
import Link from 'next/link';
import { Plus, Users } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { FiltersBar, filterInputClass, filterWidthClass } from '@/components/shared/filters-bar';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/shared/status-badge';
import { listCustomers } from '@/features/customers/service';
import { CustomerBulkBar } from '@/features/customers/components/customer-bulk-bar';
import { formatPhone } from '@/lib/validation/phone';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { Badge } from '@/components/ui/badge';

export const metadata: Metadata = { title: 'Customers' };

const PAGE_SIZE = 25;

export default async function CustomersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('customers.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const q = first('q');
  const status = (first('status') || 'ALL') as 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  const filterName = first('name');
  const filterPhone = first('phone');
  const activity = first('activity');
  const from = first('from');
  const to = first('to');
  const page = Math.max(1, Number(first('page') || 1));
  const { rows, total } = await listCustomers({ q, filterName, filterPhone, activity, from, to, status, page, pageSize: PAGE_SIZE });

  const makeHref = (nextPage: number) => {
    const search = new URLSearchParams();
    if (q) search.set('q', q);
    for (const [key, value] of Object.entries({ name: filterName, phone: filterPhone, activity, from, to })) {
      if (value) search.set(key, value);
    }
    if (status !== 'ALL') search.set('status', status);
    search.set('page', String(nextPage));
    return `/customers?${search.toString()}`;
  };

  const canEdit = user.isAdministrator || user.permissions.has('customers.edit');

  const columns: Column<(typeof rows)[number]>[] = [
    {
      key: 'customer',
      header: 'Customer name',
      interactive: true,
      cell: (row) => (
        <div className="min-w-0">
          {/*
            The name is the link to the profile. The row-wide link used to open
            the customer from anywhere, which is why the checkbox beside it also
            navigated away instead of selecting the row.
          */}
          <Link href={`/customers/${row.id}`} className="truncate font-medium underline-offset-4 hover:underline">
            {row.name}
          </Link>
          <div className="flex flex-wrap items-center gap-1">
            <p className="font-mono text-xs text-muted-foreground">{row.code}</p>
            {row.sharedPhoneCount > 0 ? (
              <Badge variant="warning" className="text-[10px]">
                Shares phone with {row.sharedPhoneCount} {row.sharedPhoneCount === 1 ? 'other' : 'others'}
              </Badge>
            ) : null}
          </div>
        </div>
      ),
    },
    { key: 'phone', header: 'Primary phone', cell: (row) => <span className="tabular-nums">{formatPhone(row.primaryPhone)}</span> },
    {
      key: 'altPhone',
      header: 'Alternative phone',
      hideOnMobile: true,
      cell: (row) => <span className="tabular-nums text-muted-foreground">{row.altPhone ? formatPhone(row.altPhone) : '—'}</span>,
    },
    { key: 'orders', header: 'Orders', align: 'right', cell: (row) => <span className="tabular-nums">{row._count.orders}</span> },
    {
      key: 'value',
      header: 'Total purchase value',
      align: 'right',
      hideOnMobile: true,
      cell: (row) => <span className="tabular-nums">{formatMoney(row.totalPurchaseValue)}</span>,
    },
    {
      key: 'lastOrder',
      header: 'Last order date',
      align: 'right',
      hideOnMobile: true,
      cell: (row) => <span className="text-xs text-muted-foreground">{row.lastOrderDate ? formatDate(row.lastOrderDate) : 'Never'}</span>,
    },
    { key: 'status', header: 'Status', cell: (row) => <StatusBadge status={row.status} /> },
  ];

  if (canEdit) {
    columns.unshift({
      key: 'select',
      header: <span className="sr-only">Select</span>,
      mobileLabel: 'Select',
      className: 'w-10',
      interactive: true,
      hideOnMobile: false,
      cell: (row) => (
        <input
          type="checkbox"
          data-bulk-form="customers-bulk"
          value={row.id}
          aria-label={`Select ${row.name}`}
          className="size-4 rounded border-input accent-primary"
        />
      ),
    });
  }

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
            <input id="q" name="q" defaultValue={q} placeholder="Name, phone or code" className={`${filterInputClass()} ${filterWidthClass(240)}`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="name" className="text-xs font-medium text-muted-foreground">
              Name
            </label>
            <input id="name" name="name" defaultValue={filterName} placeholder="Customer name" className={`${filterInputClass()} ${filterWidthClass(160)}`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="phone" className="text-xs font-medium text-muted-foreground">
              Phone
            </label>
            <input id="phone" name="phone" defaultValue={filterPhone} placeholder="Primary or alternative" className={`${filterInputClass()} ${filterWidthClass(170)}`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="activity" className="text-xs font-medium text-muted-foreground">
              Activity
            </label>
            <select id="activity" name="activity" defaultValue={activity} className={filterInputClass()}>
              <option value="">Any activity</option>
              <option value="ACTIVE_30">Active in last 30 days</option>
              <option value="ACTIVE_90">Active in last 90 days</option>
              <option value="STALE_90">No orders in 90 days</option>
              <option value="NEVER">Never ordered</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="from" className="text-xs font-medium text-muted-foreground">
              Order date from
            </label>
            <input id="from" name="from" type="date" defaultValue={from} className={filterInputClass()} />
          </div>
          <div className="space-y-1">
            <label htmlFor="to" className="text-xs font-medium text-muted-foreground">
              to
            </label>
            <input id="to" name="to" type="date" defaultValue={to} className={filterInputClass()} />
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
        bulkBar={<CustomerBulkBar selectableIds={rows.map((row) => row.id)} canEdit={canEdit} />}
        getRowHref={(row) => `/customers/${row.id}`}
        emptyTitle={Boolean(q || (status && status !== 'ALL')) ? 'No customers match this view' : 'No customers yet'}
        emptyDescription={Boolean(q || (status && status !== 'ALL')) ? 'Nothing matches that search and status. Clear the filters to see everyone.' : 'Customers are created automatically during order entry, or add one now.'}
        emptyClearHref={Boolean(q || (status && status !== 'ALL')) ? '/customers' : null}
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
