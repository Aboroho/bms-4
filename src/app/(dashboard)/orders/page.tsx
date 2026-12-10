import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, ExternalLink, Plus, ShoppingBag } from 'lucide-react';
import type { OrderInternalStatus } from '@prisma/client';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { Pagination } from '@/components/shared/pagination';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { listOrders, orderStatusCountsFor, type OrderListRow } from '@/features/orders/service';
import { INTERNAL_STATUS_LABELS, allowedInternalTransitions } from '@/features/orders/status';
import { OrderBulkBar } from '@/features/orders/components/order-bulk-bar';
import { OrderRowAction } from '@/features/orders/components/row-status-button';
import { OrderFilters } from '@/features/orders/components/order-filters';
import { StatusChips } from '@/features/orders/components/status-chips';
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

  const [{ rows, total }, counts, couriers] = await Promise.all([
    listOrders({ ...filters, page, pageSize: PAGE_SIZE }),
    orderStatusCountsFor(filters),
    courierConfigurationSummary().catch(() => []),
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

      <OrderFilters
        q={q}
        from={from}
        to={to}
        channel={channel}
        courier={courierProvider}
        settlement={settlement}
        paymentStatus={paymentStatus}
        district={district}
        product={product}
        isExchange={isExchange ?? ''}
        flag={flag}
        couriers={couriers}
        activeCount={[channel, settlement, paymentStatus, district, product, isExchange, courierProvider].filter(Boolean).length}
      />

      {/* Persistent-warning toggles: operational alarms, not filters. */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-muted-foreground">Needs attention:</span>
        {FLAGS.map((entry) => (
          <Link
            key={entry.key}
            href={toggleFlag(entry.key)}
            className={cn(
              'flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
              flag === entry.key ? 'border-warning bg-warning/15 text-warning-foreground' : 'bg-card hover:bg-accent',
            )}
          >
            <AlertTriangle className="size-3" /> {entry.label}
          </Link>
        ))}
      </div>

      <StatusChips
        statuses={statuses}
        counts={totalsByStatus}
        total={grandTotal}
        labels={INTERNAL_STATUS_LABELS}
        hrefFor={(status) => {
          if (!status) {
            const search = query({ status: undefined, page: undefined });
            return search.toString() ? `/orders?${search.toString()}` : '/orders';
          }
          return toggleStatus(status);
        }}
      />

      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        bulkBar={
          <OrderBulkBar
            orderIds={rows.map((row) => row.id)}
            currentStatuses={Object.fromEntries(rows.map((row) => [row.id, row.internalStatus]))}
            canBookCourier={canBookCourier}
            canChangeStatus={canChangeStatus}
            canOverride={canOverride}
          />
        }
        emptyTitle="No orders here"
        emptyDescription={q || statuses.length > 0 || courier || settlement || flag ? 'Try clearing filters or another status.' : 'Create your first order to start tracking sales.'}
        emptyClearHref={Boolean(q || statuses.length > 0 || courier || settlement || flag) ? '/orders' : null}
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
 * One contextual primary action by status (spec 7.1).
 *
 * The button performs the transition instead of opening the order — clicking
 * "Confirm" on a pending row used to navigate, leaving the order untouched.
 * Cancelling a dispatched parcel is a return, not a row action, so it never
 * appears here; the detail page owns the full workflow.
 */
function RowAction({ row, canEdit }: { row: OrderListRow; canEdit: boolean }) {
  const skip = new Set(['RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'EXCHANGED']);
  // Cancellation is excluded: it needs a reason, so it stays on the detail
  // page (or the bulk dialog) rather than becoming a one-click row action.
  const targets = allowedInternalTransitions(row.internalStatus).filter((status) => status !== 'CANCELLED');
  const actionable = targets.length > 0 && !skip.has(row.internalStatus);

  return (
    <div className="flex items-center justify-end gap-1">
      {actionable ? (
        <OrderRowAction orderId={row.id} code={row.code} targets={targets.slice(0, 2)} />
      ) : null}
      <Button asChild size="sm" variant="outline" className="gap-1">
        <Link href={`/orders/${row.id}`}>
          <ExternalLink className="size-3.5" /> Open
        </Link>
      </Button>
      {!actionable && !canEdit ? null : null}
    </div>
  );
}
