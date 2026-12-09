import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, Plus, ShoppingBag } from 'lucide-react';
import type { OrderInternalStatus } from '@prisma/client';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { FiltersBar, filterInputClass } from '@/components/shared/filters-bar';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { listOrders, orderStatusCountsFor, type OrderListRow } from '@/features/orders/service';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status';
import { OrderBulkBar } from '@/features/orders/components/order-bulk-bar';
import { courierConfigurationSummary } from '@/integrations/courier';
import { formatMoney } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { formatPhone } from '@/lib/validation/phone';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Orders' };

const PAGE_SIZE = 25;

const CHANNELS: Record<string, string> = { FACEBOOK: 'Facebook', IN_STORE: 'In-store', OTHER: 'Other' };

/** Every internal status, in workflow order, for the quick filters and indicators. */
const STATUS_ORDER: OrderInternalStatus[] = [
  'PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED',
  'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING',
  'PARTIALLY_EXCHANGED', 'EXCHANGED', 'CANCELLED',
];

/** Toggleable persistent-warning filters (spec 7.1 flag chips). */
const FLAGS: Array<{ key: string; label: string }> = [
  { key: 'courier_sync', label: 'Courier Sync Required' },
  { key: 'line_resolution', label: 'Line Resolution Needed' },
  { key: 'courier_conflict', label: 'Courier conflict' },
  { key: 'exchange_not_received', label: 'Exchanged goods not received' },
  { key: 'pending_inspection', label: 'Pending inspection' },
];

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('orders.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const many = (key: string) => (Array.isArray(params[key]) ? (params[key] as string[]) : params[key] ? [params[key] as string] : []);

  const q = first('q');
  const statuses = many('status').filter((value): value is OrderInternalStatus => STATUS_ORDER.includes(value as OrderInternalStatus));
  const courier = first('courier');
  const settlement = first('settlement');
  const flag = first('flag');
  const channel = first('channel');
  const customerName = first('customerName');
  const phone = first('phone');
  const courierProvider = first('courier');
  const paymentStatus = first('payment');
  const product = first('product');
  const isExchange = (first('exchange') === 'yes' || first('exchange') === 'no' ? first('exchange') : undefined) as 'yes' | 'no' | undefined;
  const district = first('district');
  const from = first('from');
  const to = first('to');
  const page = Math.max(1, Number(first('page') || 1));

  // Only administrators browse across stores; everyone else is scoped.
  const storeId = context.isAllStores ? null : context.activeStoreId;
  const filters = {
    q: q || undefined,
    statuses: statuses.length > 0 ? statuses : undefined,
    courierStatus: courier || undefined,
    settlement: settlement || undefined,
    flag: flag || undefined,
    channel: channel || undefined,
    customerName: customerName || undefined,
    phone: phone || undefined,
    courierProvider: courierProvider || undefined,
    paymentStatus: paymentStatus || undefined,
    product: product || undefined,
    isExchange,
    district: district || undefined,
    from: from || undefined,
    to: to || undefined,
    storeId,
  };

  const [{ rows, total }, counts, couriers, stores] = await Promise.all([
    listOrders({ ...filters, page, pageSize: PAGE_SIZE }),
    orderStatusCountsFor(filters),
    courierConfigurationSummary().catch(() => []),
    user.isAdministrator ? prisma.store.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }) : Promise.resolve([]),
  ]);

  const canCreate = user.isAdministrator || user.permissions.has('orders.create');
  const canBookCourier = user.isAdministrator || user.permissions.has('orders.courier');
  // Any single status permission unlocks the bar; the dialog and the action
  // then authorise each target against its own permission (spec 7.2/7.6).
  const canChangeStatus = user.isAdministrator || ['orders.confirm', 'orders.dispatch', 'orders.hold', 'orders.cancel', 'orders.status_override'].some((permission) => user.permissions.has(permission as never));
  const canOverride = user.isAdministrator || user.permissions.has('orders.status_override');

  const totalsByStatus = STATUS_ORDER.reduce(
    (accumulator, status) => {
      accumulator[status] = counts[status] ?? 0;
      return accumulator;
    },
    {} as Record<OrderInternalStatus, number>,
  );
  const grandTotal = Object.values(totalsByStatus).reduce((sum, value) => sum + value, 0);

  const query = (overrides: Record<string, string | string[] | undefined>) => {
    const search = new URLSearchParams();
    const base: Record<string, string | string[] | undefined> = {
      q,
      status: statuses,
      courier,
      settlement,
      flag,
      channel,
      customerName,
      phone,
      payment: paymentStatus,
      product,
      exchange: isExchange,
      district,
      from,
      to,
      ...overrides,
    };
    for (const [key, value] of Object.entries(base)) {
      if (Array.isArray(value)) value.filter(Boolean).forEach((entry) => search.append(key, entry));
      else if (value) search.set(key, value);
    }
    return search;
  };

  const pageHref = (nextPage: number) => {
    const search = query({});
    search.set('page', String(nextPage));
    return `/orders?${search.toString()}`;
  };

  const toggleStatus = (status: OrderInternalStatus) => {
    const next = statuses.includes(status) ? statuses.filter((entry) => entry !== status) : [...statuses, status];
    const search = query({ status: next, page: undefined });
    return `/orders?${search.toString()}`;
  };

  const toggleFlag = (key: string) => {
    const search = query({ flag: flag === key ? undefined : key, page: undefined });
    return `/orders?${search.toString()}`;
  };

  const columns: Column<OrderListRow>[] = [];

  if (canBookCourier || canChangeStatus) {
    columns.push({
      key: 'select',
      header: <span className="sr-only">Select</span>,
      className: 'w-10',
      cell: (row) => (
        <input
          type="checkbox"
          data-bulk-form="orders-bulk"
          value={row.id}
          aria-label={`Select ${row.code}`}
          className="size-4 rounded border-input accent-primary"
        />
      ),
    });
  }

  columns.push(
    {
      key: 'order',
      header: 'Order number',
      cell: (row) => (
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5 font-mono text-sm font-medium">
            {row.code}
            {row.isExchange && row.originalOrderId ? (
              <Link href={`/orders/${row.originalOrderId}`} className="rounded bg-info/10 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-info hover:underline">
                Exchange
              </Link>
            ) : null}
          </p>
          <p className="text-xs text-muted-foreground">{formatDate(row.orderDate)}</p>
        </div>
      ),
    },
    {
      key: 'customer',
      header: 'Customer',
      cell: (row) => (
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{row.customerName}</p>
          <p className="text-xs tabular-nums text-muted-foreground">{formatPhone(row.customerPhone)}</p>
        </div>
      ),
    },
    { key: 'phone', header: 'Phone', hideOnMobile: true, cell: (row) => <span className="tabular-nums text-sm">{formatPhone(row.customerPhone)}</span> },
    { key: 'channel', header: 'Channel', hideOnMobile: true, cell: (row) => <span className="text-sm">{CHANNELS[row.channel] ?? row.channel}</span> },
    { key: 'store', header: 'Store', hideOnMobile: true, cell: (row) => <span className="text-sm">{row.store.name}</span> },
    { key: 'total', header: 'Total amount', align: 'right', cell: (row) => <span className="font-medium tabular-nums">{formatMoney(row.customerCollectable)}</span> },
    { key: 'internal', header: 'Internal status', cell: (row) => <StatusBadge status={row.internalStatus} /> },
    {
      key: 'courier',
      header: 'Courier status',
      hideOnMobile: true,
      cell: (row) => (row.courierStatus === 'NOT_BOOKED' ? <span className="text-xs text-muted-foreground">—</span> : <StatusBadge status={row.courierStatus} />),
    },
    { key: 'settlement', header: 'Settlement', hideOnMobile: true, cell: (row) => <StatusBadge status={row.settlementStatus} /> },
    {
      key: 'warnings',
      header: 'Warnings',
      cell: (row) => {
        const warnings: string[] = [];
        if (row.courierSyncStatus === 'REQUIRED') warnings.push('Courier Sync Required');
        if (row.courierStatus === 'UNKNOWN') warnings.push('Courier conflict');
        if (row.lineResolutionNeeded) warnings.push('Line Resolution Needed');
        if (row.isExchange && ['DELIVERED', 'PARTIALLY_DELIVERED'].includes(row.internalStatus)) warnings.push('Exchanged goods not received');
        if (row.lines.some((line) => line.inspectionStatus === 'PENDING' || line.inspectionStatus === 'PARTIALLY_INSPECTED')) warnings.push('Pending inspection');
        if (warnings.length === 0) return <span className="text-xs text-muted-foreground">—</span>;
        return (
          <span className="flex items-center gap-0.5" title={warnings.join(' · ')}>
            {warnings.map((warning) => (
              <AlertTriangle key={warning} className="size-3.5 text-warning" aria-label={warning} />
            ))}
          </span>
        );
      },
    },
    {
      key: 'actions',
      header: 'Actions',
      cell: (row) => <RowAction row={row} canEdit={user.isAdministrator || user.permissions.has('orders.edit')} />,
    },
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title="Orders"
        description="Internal, courier and settlement statuses move independently — a delivered consignment never silently settles an order."
        breadcrumbs={[{ label: 'Orders' }]}
        actions={
          canCreate ? (
            <Button asChild>
              <Link href="/orders/new">
                <Plus className="size-4" /> Create Order
              </Link>
            </Button>
          ) : undefined
        }
      />

      {/* Summary indicators: each is a shortcut to its own status filter. */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        <Link
          href={query({ status: undefined, page: undefined }) ? `/orders?${query({ status: undefined, page: undefined }).toString()}` : '/orders'}
          className={cn('rounded-lg border bg-card px-3 py-2 transition-colors hover:bg-accent', statuses.length === 0 && 'border-primary')}
        >
          <p className="text-xs text-muted-foreground">Total orders</p>
          <p className="text-lg font-semibold tabular-nums">{grandTotal}</p>
        </Link>
        {STATUS_ORDER.map((status) => (
          <Link
            key={status}
            href={toggleStatus(status)}
            className={cn('rounded-lg border bg-card px-3 py-2 transition-colors hover:bg-accent', statuses.includes(status) && 'border-primary')}
          >
            <p className="truncate text-xs text-muted-foreground">{INTERNAL_STATUS_LABELS[status]}</p>
            <p className="text-lg font-semibold tabular-nums">{totalsByStatus[status]}</p>
          </Link>
        ))}
      </div>

      {/* Quick status chips */}
      <div className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
        <Link
          href={query({ status: undefined, page: undefined }) ? `/orders?${query({ status: undefined, page: undefined }).toString()}` : '/orders'}
          className={cn(
            'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
            statuses.length === 0 ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-accent',
          )}
        >
          All
          <span className={cn('rounded-full px-1.5 text-[10px] tabular-nums', statuses.length === 0 ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{grandTotal}</span>
        </Link>
        {STATUS_ORDER.map((status) => {
          const active = statuses.includes(status);
          return (
            <Link
              key={status}
              href={toggleStatus(status)}
              className={cn(
                'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                active ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-accent',
              )}
            >
              {INTERNAL_STATUS_LABELS[status]}
              <span className={cn('rounded-full px-1.5 text-[10px] tabular-nums', active ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{totalsByStatus[status]}</span>
            </Link>
          );
        })}
      </div>

      {/* Flag chips are toggles, not a dropdown: they are operational alarms. */}
      <div className="flex flex-wrap items-center gap-1.5">
        {FLAGS.map((entry) => (
          <Link
            key={entry.key}
            href={toggleFlag(entry.key)}
            className={cn(
              'flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors',
              flag === entry.key ? 'border-warning bg-warning/15 text-warning-foreground' : 'bg-card hover:bg-accent',
            )}
          >
            <AlertTriangle className="size-3" /> {entry.label}
          </Link>
        ))}
      </div>

      <FiltersBar>
        <form method="get" action="/orders" className="flex flex-1 flex-wrap items-end gap-2">
          {statuses.map((status) => (
            <input key={status} type="hidden" name="status" value={status} />
          ))}
          {flag ? <input type="hidden" name="flag" value={flag} /> : null}
          <div className="space-y-1">
            <label htmlFor="q" className="text-xs font-medium text-muted-foreground">
              Search
            </label>
            <input id="q" name="q" defaultValue={q} placeholder="Order no, name, phone, tracking" className={`${filterInputClass()} w-[240px]`} />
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
            <label htmlFor="customerName" className="text-xs font-medium text-muted-foreground">
              Customer name
            </label>
            <input id="customerName" name="customerName" defaultValue={customerName} className={`${filterInputClass()} w-[150px]`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="phone" className="text-xs font-medium text-muted-foreground">
              Phone
            </label>
            <input id="phone" name="phone" defaultValue={phone} inputMode="tel" className={`${filterInputClass()} w-[140px]`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="district" className="text-xs font-medium text-muted-foreground">
              District
            </label>
            <input id="district" name="district" defaultValue={district} className={`${filterInputClass()} w-[130px]`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="product" className="text-xs font-medium text-muted-foreground">
              Product or variant
            </label>
            <input id="product" name="product" defaultValue={product} placeholder="Name or SKU" className={`${filterInputClass()} w-[160px]`} />
          </div>
          <div className="space-y-1">
            <label htmlFor="channel" className="text-xs font-medium text-muted-foreground">
              Channel
            </label>
            <select id="channel" name="channel" defaultValue={channel} className={filterInputClass()}>
              <option value="">Any</option>
              <option value="FACEBOOK">Facebook</option>
              <option value="IN_STORE">In-store</option>
              <option value="OTHER">Other</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="courier" className="text-xs font-medium text-muted-foreground">
              Courier
            </label>
            <select id="courier" name="courier" defaultValue={courier} className={filterInputClass()}>
              <option value="">Any</option>
              {couriers.map((entry) => (
                <option key={entry.provider.id} value={entry.provider.id}>
                  {entry.provider.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="settlement" className="text-xs font-medium text-muted-foreground">
              Settlement
            </label>
            <select id="settlement" name="settlement" defaultValue={settlement} className={filterInputClass()}>
              <option value="">Any</option>
              <option value="UNSETTLED">Unsettled</option>
              <option value="IN_PAYMENT">In payment</option>
              <option value="SETTLED">Settled</option>
              <option value="NOT_APPLICABLE">Not applicable</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="payment" className="text-xs font-medium text-muted-foreground">
              Courier payment
            </label>
            <select id="payment" name="payment" defaultValue={paymentStatus} className={filterInputClass()}>
              <option value="">Any</option>
              <option value="PENDING">Pending / Unverified</option>
              <option value="UNPAID">Unpaid</option>
              <option value="PAID">Paid</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="exchange" className="text-xs font-medium text-muted-foreground">
              Exchange order
            </label>
            <select id="exchange" name="exchange" defaultValue={isExchange ?? ''} className={filterInputClass()}>
              <option value="">Any</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </div>
          {user.isAdministrator ? (
            <div className="space-y-1">
              <label htmlFor="store" className="text-xs font-medium text-muted-foreground">
                Store
              </label>
              <select id="store" name="store" defaultValue={storeId ?? ''} className={filterInputClass()} disabled>
                <option value="">Active store</option>
                {stores.map((store) => (
                  <option key={store.id} value={store.id}>
                    {store.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <Button type="submit" size="sm" variant="secondary">
            Apply
          </Button>
          {statuses.length > 0 ? (
            <Badge variant="secondary" className="mb-1">
              {statuses.length} status filter{statuses.length === 1 ? '' : 's'}
            </Badge>
          ) : null}
          {flag ? (
            <Badge variant="warning" className="mb-1">
              Filtered: {FLAGS.find((entry) => entry.key === flag)?.label ?? flag}
            </Badge>
          ) : null}
        </form>
      </FiltersBar>

      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        bulkBar={<OrderBulkBar orderIds={rows.map((row) => row.id)} canBookCourier={canBookCourier} canChangeStatus={canChangeStatus} canOverride={canOverride} />}
        emptyTitle="No orders here"
        emptyDescription={q || statuses.length > 0 || courier || settlement || flag ? 'Try clearing filters or another status.' : 'Create your first order to start tracking sales.'}
        emptyIcon={ShoppingBag}
        emptyAction={
          canCreate ? (
            <Button asChild size="sm">
              <Link href="/orders/new">Create order</Link>
            </Button>
          ) : undefined
        }
        footer={<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={pageHref} />}
      />
    </div>
  );
}

/**
 * One contextual primary button by status (spec 7.1). Secondary operations live
 * on the detail page, where the full workflow and its guards are visible.
 */
function RowAction({ row, canEdit }: { row: OrderListRow; canEdit: boolean }) {
  if (row.internalStatus === 'PENDING') {
    return (
      <Button asChild size="sm" variant="outline">
        <Link href={`/orders/${row.id}`}>Confirm</Link>
      </Button>
    );
  }
  if (row.internalStatus === 'CONFIRMED' && canEdit) {
    return (
      <Button asChild size="sm" variant="outline">
        <Link href={`/orders/${row.id}`}>Send to Courier</Link>
      </Button>
    );
  }
  if (row.internalStatus === 'READY_TO_DISPATCH') {
    return (
      <Button asChild size="sm" variant="outline">
        <Link href={`/orders/${row.id}`}>Mark Dispatched</Link>
      </Button>
    );
  }
  return (
    <Button asChild size="sm" variant="ghost">
      <Link href={`/orders/${row.id}`}>View</Link>
    </Button>
  );
}
