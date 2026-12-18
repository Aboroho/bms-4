import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, Plus, ShoppingBag } from 'lucide-react';
import type { OrderStatus, OrderLineStatus } from '@prisma/client';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { OrderListCard, rowTargets, rowWarnings } from '@/features/orders/components/order-list-card';
import { OrderRowActions } from '@/features/orders/components/order-row-actions';
import { OrderExpandedRow, OrderExpandedRowMobile } from '@/features/orders/components/order-expanded-row';
import { Pagination } from '@/components/shared/pagination';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { listOrders, orderStatusCountsFor, type OrderListRow } from '@/features/orders/service';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status';
import { OrderBulkBar } from '@/features/orders/components/order-bulk-bar';
import { OrderFilters } from '@/features/orders/components/order-filters';
import { StatusChips } from '@/features/orders/components/status-chips';
import { LINE_STATUS_FILTERS, STATUS_ORDER } from '@/features/orders/status-rules';
import { SendAllToCourier } from '@/features/orders/components/send-all-to-courier';
import { CopyButton } from '@/components/shared/copy-button';
import { courierConfigurationSummary } from '@/integrations/courier';
import { formatMoney } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { formatPhone } from '@/lib/validation/phone';
import { cn } from '@/lib/utils';
import { hasOrderStatusOverride } from '@/lib/permissions';
import { getInvoiceSettings } from '@/features/pos/queries';
import { CourierInvoiceBulkPrintDialog } from '@/features/pos/components/courier-invoice-bulk-print-dialog';

export const metadata: Metadata = { title: 'Orders' };

const PAGE_SIZE = 25;

const CHANNELS: Record<string, string> = { FACEBOOK: 'Facebook', IN_STORE: 'In-store', OTHER: 'Other', WEBSITE: 'Website' };

/** Every internal status, in workflow order, for the quick filters and indicators. */

/** Toggleable persistent-warning filters (spec 7.1 flag chips). */
const FLAGS: Array<{ key: string; label: string }> = [
  { key: 'courier_sync', label: 'Courier Sync Required' },
  { key: 'courier_conflict', label: 'Courier conflict' },
  { key: 'exchange_not_received', label: 'Exchanged goods not received' },
  // Units sitting in Return processing or Exchange processing at a store.
  { key: 'return_pending', label: 'Return or exchange in progress' },
  { key: 'delivery_attention', label: 'Courier delivery needs review' },
];

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('orders.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const many = (key: string) => (Array.isArray(params[key]) ? (params[key] as string[]) : params[key] ? [params[key] as string] : []);

  const q = first('q');
  const statuses = many('status').filter((value): value is OrderStatus => STATUS_ORDER.includes(value as OrderStatus));
  const lineStatusValue = first('lineStatus');
  const lineStatus = LINE_STATUS_FILTERS.includes(lineStatusValue as OrderLineStatus) ? lineStatusValue as OrderLineStatus : undefined;
  const courier = first('courier');
  const settlement = first('settlement');
  const preorderAvailabilityValue = first('preorderAvailability');
  const preorderAvailability = preorderAvailabilityValue === 'AVAILABLE' || preorderAvailabilityValue === 'UNAVAILABLE'
    ? preorderAvailabilityValue as 'AVAILABLE' | 'UNAVAILABLE'
    : undefined;
  const flag = first('flag');
  const channel = first('channel');
  const customerName = first('customerName');
  const phone = first('phone');
  const courierProvider = first('courier');
  const paymentStatus = first('payment');
  const product = first('product');
  const isExchange = (first('exchange') === 'yes' || first('exchange') === 'no' ? first('exchange') : undefined) as
    'yes' | 'no' | undefined;
  const district = first('district');
  const from = first('from');
  const to = first('to');
  const page = Math.max(1, Number(first('page') || 1));

  // Only administrators browse across stores; everyone else is scoped.
  const storeId = context.isAllStores ? null : context.activeStoreId;
  const filters = {
    q: q || undefined,
    statuses: statuses.length > 0 ? statuses : undefined,
    lineStatus,
    courierStatus: courier || undefined,
    settlement: settlement || undefined,
    preorderAvailability,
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

  const canPrintInvoices = user.isAdministrator || user.permissions.has('invoices.print');
  const [{ rows, total }, counts, couriers, invoiceSettings] = await Promise.all([
    listOrders({ ...filters, page, pageSize: PAGE_SIZE }),
    orderStatusCountsFor(filters),
    courierConfigurationSummary().catch(() => []),
    canPrintInvoices ? getInvoiceSettings() : Promise.resolve(null),
  ]);

  const canCreate = user.isAdministrator || user.permissions.has('orders.create');
  const canBookCourier = user.isAdministrator || user.permissions.has('orders.courier');
  // Any single status permission unlocks the bar; the dialog and the action
  // then authorise each target against its own permission (spec 7.2/7.6).
  const canChangeStatus =
    user.isAdministrator ||
    ['orders.confirm', 'orders.hold', 'orders.cancel', 'orders.mark_dispatched', 'orders.book_courier'].some((permission) => user.permissions.has(permission as never)) ||
    hasOrderStatusOverride(user.permissions);
  const canOverride = user.isAdministrator || hasOrderStatusOverride(user.permissions);
  const canSeeNeedsAttention =
    canBookCourier ||
    canChangeStatus ||
    user.permissions.has('returns.manage' as never) ||
    user.permissions.has('returns.inspect' as never) ||
    user.permissions.has('exchanges.manage' as never);

  const totalsByStatus = STATUS_ORDER.reduce(
    (accumulator, status) => {
      accumulator[status] = counts[status] ?? 0;
      return accumulator;
    },
    {} as Record<OrderStatus, number>,
  );
  const grandTotal = Object.values(totalsByStatus).reduce((sum, value) => sum + value, 0);

  const query = (overrides: Record<string, string | string[] | undefined>) => {
    const search = new URLSearchParams();
    const base: Record<string, string | string[] | undefined> = {
      q,
      status: statuses,
      lineStatus,
      courier,
      settlement,
      preorderAvailability,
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

  const toggleStatus = (status: OrderStatus) => {
    const next = statuses.includes(status) && statuses.length === 1 ? [] : [status];
    return `/orders?${query({ status: next }).toString()}`;
  };

  const toggleFlag = (key: string) => `/orders?${query({ flag: flag === key ? undefined : key }).toString()}`;

  const columns: Column<OrderListRow>[] = [];

  if (canBookCourier || canChangeStatus) {
    columns.push({
      key: 'select',
      header: <span className="sr-only">Select</span>,
      className: 'w-10',
      cell: (row) => row.isExchange && row.status === 'CANCELLED' ? null : (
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
      interactive: true,
      cell: (row) => (
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-1.5 font-mono text-sm font-medium">
            <Link href={`/orders/${row.id}`} className="underline-offset-4 hover:underline">
              {row.code}
            </Link>
            <CopyButton value={row.code} label="Order code" />
            {row.isExchange && row.originalOrderId ? (
              <Link
                href={`/orders/${row.originalOrderId}`}
                className="rounded bg-info/10 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-info hover:underline"
              >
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
          <p className="flex items-center gap-0.5 text-xs font-medium tabular-nums text-foreground">
            {formatPhone(row.customerPhone)}
            <CopyButton value={row.customerPhone} label="Phone number" />
          </p>
          {/* Where the parcel actually goes: the two fields a courier asks for first. */}
          {row.deliveryDistrict ? (
            <p className="truncate text-[11px] text-muted-foreground">
              {[row.deliveryUpazila, row.deliveryDistrict].filter(Boolean).join(', ')}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      key: 'phone',
      header: 'Phone',
      hideInCompact: true,
      cell: (row) => <span className="text-sm font-medium tabular-nums text-foreground">{formatPhone(row.customerPhone)}</span>,
    },
    {
      key: 'channel',
      header: 'Channel',
      hideInCompact: true,
      cell: (row) => <span className="text-sm">{CHANNELS[row.channel] ?? row.channel}</span>,
    },
    { key: 'store', header: 'Store', hideInCompact: true, cell: (row) => <span className="text-sm">{row.store.name}</span> },
    {
      key: 'total',
      header: 'Total amount',
      align: 'right',
      cell: (row) => <span className="font-semibold tabular-nums text-foreground">{formatMoney(row.customerCollectable)}</span>,
    },
    {
      key: 'internal',
      header: 'Status',
      cell: (row) => (
        <StatusBadge
          status={row.status}
          label={row.status === 'PRE_ORDER' && row.preOrderAvailability === 'AVAILABLE' ? 'Pre-order (Available)' : undefined}
        />
      ),
    },
    {
      key: 'outcomes',
      header: 'Quantity outcomes',
      hideInCompact: true,
      cell: (row) => {
        // Each line holds exactly one status, so the tallies are plain sums. A
        // line in RETURN_PROCESSING is still owed; returned units live on their
        // own split row once they are physically back.
        const totals = row.lines.reduce((summary, line) => {
          if (line.status === 'READY_TO_DISPATCH') summary.ready += line.quantity;
          if (line.status === 'PACKAGED') summary.packaged += line.quantity;
          if (line.status === 'DELIVERED') summary.delivered += line.quantity;
          if (line.status === 'RETURN_PROCESSING') summary.returnProcessing += line.quantity;
          if (line.status === 'RETURNED') summary.returned += line.quantity;
          if (line.status === 'DAMAGED') summary.damaged += line.quantity;
          if (line.status === 'EXCHANGED' || line.status === 'EXCHANGE_PROCESSING') summary.exchanged += line.quantity;
          return summary;
        }, { ready: 0, packaged: 0, dispatched: 0, delivered: 0, returnProcessing: 0, returned: 0, damaged: 0, exchanged: 0 });
        // Dispatch is recorded once on the order: every unit not yet settled left
        // the store in that parcel. Lines keep the status their quantity is in.
        if (row.status === 'DISPATCHED') {
          totals.dispatched = row.lines.reduce(
            (sum, line) => sum + (['CANCELLED', 'RETURNED', 'DAMAGED', 'LOST'].includes(line.status) ? 0 : line.quantity),
            0,
          );
        }
        const entries = [
          ['Ready', totals.ready],
          ['Packaged', totals.packaged],
          ['Dispatched', totals.dispatched],
          ['Delivered', totals.delivered],
          ['Return processing', totals.returnProcessing],
          ['Returned', totals.returned],
          ['Damaged', totals.damaged],
          ['Exchanged', totals.exchanged],
        ].filter(([, quantity]) => Number(quantity) > 0);
        return entries.length === 0 ? <span className="text-xs text-muted-foreground">—</span> : (
          <div className="flex max-w-[230px] flex-wrap gap-1" aria-label="Line-item quantity outcomes">
            {entries.map(([label, quantity]) => <Badge key={label} variant="outline" className="whitespace-nowrap text-[10px]">{label} {quantity}</Badge>)}
          </div>
        );
      },
    },
    {
      key: 'courier',
      header: 'Courier',
      /*
       * The consignment id sits above the status: it is the reference staff read
       * out to the courier, and hunting for it in the detail page mid-call was
       * the slowest part of chasing a parcel.
       */
      cell: (row) => (
        <div className="space-y-0.5">
          {/*
            The consignment ID and the tracking code are different strings, and
            both get asked for. When only one is present it is shown with its own
            copy button; when both are present each gets one, so the value that
            lands on the clipboard is always the value that was clicked.
          */}
          {row.consignment?.consignmentId ? (
            <p className="flex items-center gap-0.5 font-mono text-xs">
              {row.consignment.consignmentId}
              <CopyButton value={row.consignment.consignmentId} label="Consignment ID" />
            </p>
          ) : null}
          {row.consignment?.trackingCode ? (
            <p className="flex items-center gap-0.5 font-mono text-xs text-muted-foreground">
              {row.consignment.trackingCode}
              <CopyButton value={row.consignment.trackingCode} label="Tracking code" />
            </p>
          ) : null}
          {row.courierStatus === 'NOT_BOOKED' ? (
            <span className="text-xs text-muted-foreground">Not booked</span>
          ) : (
            <StatusBadge status={row.courierStatus} />
          )}
        </div>
      ),
    },
    { key: 'settlement', header: 'Settlement', hideInCompact: true, cell: (row) => <StatusBadge status={row.settlementStatus} /> },
    {
      key: 'warnings',
      header: 'Warnings',
      hideInCompact: true,
      cell: (row) => {
        const warnings = rowWarnings(row);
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
      interactive: true,
      cell: (row) => (
        <OrderRowActions
          orderId={row.id}
          code={row.code}
          status={row.status}
          total={row.customerCollectable.toString()}
          targets={rowTargets(row)}
          warnings={rowWarnings(row)}
        />
      ),
    },
  );

  return (
    <div className="space-y-4">
      <PageHeader
        title="Orders"
        description="Internal, courier and settlement statuses move independently — a delivered consignment never silently settles an order."
        descriptionClassName="hidden md:block"
        breadcrumbs={[{ label: 'Orders' }]}
        actions={canCreate || (canPrintInvoices && invoiceSettings) ? (
          <div className="flex flex-wrap items-center gap-2">
            {canPrintInvoices && invoiceSettings ? <CourierInvoiceBulkPrintDialog stores={context.stores} settings={invoiceSettings} /> : null}
            {canCreate ? (
              <Button asChild size="sm" className="hidden h-9 gap-1.5 px-3 md:inline-flex sm:h-10 sm:px-4">
                <Link href="/orders/new">
                  <Plus className="size-4" /> Create Order
                </Link>
              </Button>
            ) : null}
          </div>
        ) : undefined}
      />

      <OrderFilters
        q={q}
        from={from}
        to={to}
        channel={channel}
        courier={courierProvider}
        settlement={settlement}
        preorderAvailability={preorderAvailability ?? ''}
        statuses={statuses}
        statusCounts={totalsByStatus}
        totalOrders={grandTotal}
        flags={canSeeNeedsAttention ? FLAGS : []}
        lineStatus={lineStatus ?? ''}
        paymentStatus={paymentStatus}
        district={district}
        product={product}
        isExchange={isExchange ?? ''}
        flag={flag}
        couriers={couriers}
        activeCount={
          [channel, settlement, preorderAvailability, paymentStatus, district, product, isExchange, courierProvider, lineStatus, flag, from || to].filter(Boolean).length +
          (statuses.length > 0 ? 1 : 0)
        }
      />

      {canSeeNeedsAttention ? (
        <div className="hidden flex-wrap items-center gap-1.5 md:flex">
          <span className="shrink-0 text-[11px] font-medium text-muted-foreground">Needs attention:</span>
          {FLAGS.map((entry) => (
            <Link
              key={entry.key}
              href={toggleFlag(entry.key)}
              className={cn(
                'flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors',
                flag === entry.key ? 'border-warning bg-warning/15 text-warning-foreground' : 'bg-card hover:bg-accent',
              )}
            >
              <AlertTriangle className="size-3" aria-hidden="true" /> {entry.label}
            </Link>
          ))}
        </div>
      ) : null}

      <StatusChips
        className="hidden md:flex"
        statuses={statuses}
        counts={totalsByStatus}
        total={grandTotal}
        labels={INTERNAL_STATUS_LABELS}
        hrefFor={(status) => {
          if (!status) return `/orders?${query({ status: [] }).toString()}`;
          return toggleStatus(status);
        }}
      />

      {/*
        The one-click sweep, offered only while looking at Confirmed. Anywhere else
        it would act on rows that are not on screen.
      */}
      {canBookCourier && statuses.length === 1 && statuses[0] === 'CONFIRMED' ? (
        <div className="hidden flex-wrap items-center justify-between gap-2 rounded-lg border border-success/30 bg-success/5 px-3 py-2 md:flex">
          <p className="text-xs text-muted-foreground">
            Booking every confirmed order books each parcel and moves it to Ready to Dispatch.
          </p>
          <SendAllToCourier count={totalsByStatus.CONFIRMED} filterQ={q || undefined} district={district || undefined} />
        </div>
      ) : null}

      <DataTable
        columns={columns}
        rows={rows}
        compact
        compactLabel={(row) => row.code}
        getRowKey={(row) => row.id}
        className="rounded-none border-0 bg-transparent shadow-none md:overflow-hidden md:rounded-xl md:border md:bg-card"
        mobileContainerClassName="space-y-3 p-2 sm:p-3"
        mobileItemClassName="overflow-hidden rounded-xl border bg-card shadow-sm"
        mobileDisclosureClassName="overflow-hidden rounded-xl border bg-card shadow-sm"
        mobileDisclosureOpenClassName="border-primary/25 shadow-md ring-1 ring-primary/10"
        mobileDetailLabel={(row) => `Show details for ${row.code}`}
        mobileCard={(row) => (
          <OrderListCard row={row} canSelect={false} />
        )}
        hideBulkBarOnMobile
        hideSelectionOnMobile
        bulkBar={
          <OrderBulkBar
            orderIds={rows.map((row) => row.id)}
            currentStatuses={Object.fromEntries(rows.map((row) => [row.id, row.status]))}
            canBookCourier={canBookCourier}
            canChangeStatus={canChangeStatus}
            canOverride={canOverride}
          />
        }
        mobileExpandRow={(row) => <OrderExpandedRowMobile order={row} />}
        expandRow={{
          content: Object.fromEntries(rows.map((row) => [row.id, <OrderExpandedRow key={row.id} order={row} />])),
          labels: Object.fromEntries(rows.map((row) => [row.id, `Show lines and history for ${row.code}`])),
        }}
        emptyTitle="No orders here"
        emptyDescription={
          q || statuses.length > 0 || courier || settlement || flag
            ? 'Try clearing filters or another status.'
            : 'Create your first order to start tracking sales.'
        }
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
      <MobileCreateFab label="Create order" items={canCreate ? [{ href: '/orders/new', label: 'Create order' }] : []} />
    </div>
  );
}

