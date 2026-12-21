import type { Metadata } from 'next';
import Link from 'next/link';
import { Phone, Plus, Users } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { ResponsiveFilters, FilterField } from '@/components/shared/responsive-filters';
import { filterInputClass } from '@/components/shared/filters-bar';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/shared/status-badge';
import { CopyButton } from '@/components/shared/copy-button';
import { listCustomers } from '@/features/customers/server';
import { CustomerBulkBar } from '@/features/customers/ui/components//customer-bulk-bar';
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

  const activeFilterCount = [filterName, filterPhone, activity, from, to, status !== 'ALL' ? status : ''].filter(Boolean).length;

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
              <Badge variant="warning" className="text-xs">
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
      hideInCompact: true,
      cell: (row) => <span className="tabular-nums text-muted-foreground">{row.altPhone ? formatPhone(row.altPhone) : '—'}</span>,
    },
    { key: 'orders', header: 'Orders', align: 'right', cell: (row) => <span className="tabular-nums">{row._count.orders}</span> },
    {
      key: 'value',
      header: 'Total purchase value',
      align: 'right',
      hideOnMobile: true,
      hideInCompact: true,
      cell: (row) => <span className="tabular-nums">{formatMoney(row.totalPurchaseValue)}</span>,
    },
    {
      key: 'lastOrder',
      header: 'Last order date',
      align: 'right',
      hideOnMobile: true,
      hideInCompact: true,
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
        description="Search by name or phone. Two people who share a number stay as separate profiles, so orders are never mixed up."
        breadcrumbs={[{ label: 'Customers' }]}
        actions={
          user.permissions.has('customers.create') || user.isAdministrator ? (
            <Button asChild className="hidden md:inline-flex">
              <Link href="/customers/new">
                <Plus className="size-4" /> Add customer
              </Link>
            </Button>
          ) : undefined
        }
      />
      <ResponsiveFilters defaultHeight={0.65}
        action="/customers"
        activeCount={activeFilterCount}
        clearHref="/customers"
        title="Filter customers"
        description="Find customers by name, phone, activity, date range, or status."
        search={
          <form method="get" action="/customers" className="flex w-full items-center gap-2">
            {filterName ? <input type="hidden" name="name" value={filterName} /> : null}
            {filterPhone ? <input type="hidden" name="phone" value={filterPhone} /> : null}
            {activity ? <input type="hidden" name="activity" value={activity} /> : null}
            {from ? <input type="hidden" name="from" value={from} /> : null}
            {to ? <input type="hidden" name="to" value={to} /> : null}
            {status !== 'ALL' ? <input type="hidden" name="status" value={status} /> : null}
            <div className="relative min-w-0 flex-1">
              <label htmlFor="q" className="sr-only">Search customers</label>
              <input id="q" name="q" defaultValue={q} placeholder="Name or phone" className={`${filterInputClass()} w-full`} />
            </div>
            <Button type="submit" size="sm" variant="secondary" className="shrink-0">Search</Button>
          </form>
        }
      >
        {q ? <input type="hidden" name="q" value={q} /> : null}
        <FilterField label="Name">
          <input id="name" name="name" defaultValue={filterName} placeholder="Customer name" className={`${filterInputClass()} w-full`} />
        </FilterField>
        <FilterField label="Phone">
          <input id="phone" name="phone" defaultValue={filterPhone} placeholder="Primary or alternative" className={`${filterInputClass()} w-full`} />
        </FilterField>
        <FilterField label="Activity">
          <select id="activity" name="activity" defaultValue={activity} className={`${filterInputClass()} w-full`}>
            <option value="">Any activity</option>
            <option value="ACTIVE_30">Active in last 30 days</option>
            <option value="ACTIVE_90">Active in last 90 days</option>
            <option value="STALE_90">No orders in 90 days</option>
            <option value="NEVER">Never ordered</option>
          </select>
        </FilterField>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FilterField label="Order date from">
            <input id="from" name="from" type="date" defaultValue={from} className={`${filterInputClass()} w-full`} />
          </FilterField>
          <FilterField label="Order date to">
            <input id="to" name="to" type="date" defaultValue={to} className={`${filterInputClass()} w-full`} />
          </FilterField>
        </div>
        <FilterField label="Status">
          <select id="status" name="status" defaultValue={status} className={`${filterInputClass()} w-full`}>
            <option value="ALL">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
            <option value="ARCHIVED">Archived</option>
          </select>
        </FilterField>
      </ResponsiveFilters>
      <DataTable
        columns={columns}
        rows={rows}
        compact
        compactLabel={(row) => row.name}
        getRowKey={(row) => row.id}
        bulkBar={<CustomerBulkBar selectableIds={rows.map((row) => row.id)} canEdit={canEdit} />}
        getRowHref={(row) => `/customers/${row.id}`}
        mobileCard={(row) => (
          <div className="space-y-1.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Link href={`/customers/${row.id}`} data-touch-target="true" className="block break-words text-[15px] font-medium leading-snug underline-offset-4 hover:underline">
                  {row.name}
                </Link>
                <p className="font-mono text-xs text-muted-foreground">{row.code}</p>
              </div>
              <StatusBadge status={row.status} className="shrink-0 text-xs" />
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              {/* The phone is the reason this screen is opened: call it directly. */}
              <a
                href={`tel:${row.primaryPhone}`}
                className="inline-flex min-h-11 items-center gap-1.5 tabular-nums underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`Call ${row.name} on ${formatPhone(row.primaryPhone)}`}
              >
                <Phone className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                {formatPhone(row.primaryPhone)}
              </a>
              <CopyButton value={row.primaryPhone} label="Phone number" compact />
              <span className="text-xs text-muted-foreground">{row._count.orders} order{row._count.orders === 1 ? '' : 's'}</span>
            </div>
            {row.sharedPhoneCount > 0 ? (
              <Badge variant="warning" className="text-xs">
                Shares phone with {row.sharedPhoneCount} {row.sharedPhoneCount === 1 ? 'other' : 'others'}
              </Badge>
            ) : null}
          </div>
        )}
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
      <MobileCreateFab
        label="Create customer"
        items={user.permissions.has('customers.create') || user.isAdministrator ? [{ href: '/customers/new', label: 'Add customer' }] : []}
      />
    </div>
  );
}
