import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, CalendarDays, MapPin, Plus, ShoppingBag, Truck } from 'lucide-react';
import type { OrderInternalStatus, OrderLineStatus } from '@prisma/client';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { DataTable, type Column } from '@/components/shared/data-table-shell';
import { OrderRowActions, type RowActionTarget } from '@/features/orders/components/order-row-actions';
import { OrderExpandedRow, OrderExpandedRowMobile } from '@/features/orders/components/order-expanded-row';
import { Pagination } from '@/components/shared/pagination';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { listOrders, orderStatusCountsFor, type OrderListRow } from '@/features/orders/service';
import { INTERNAL_STATUS_LABELS, allowedInternalTransitions } from '@/features/orders/status';
import { OrderBulkBar } from '@/features/orders/components/order-bulk-bar';
import { OrderFilters } from '@/features/orders/components/order-filters';
import { STATUS_ORDER } from '@/features/orders/status-rules';
import { StatusChips } from '@/features/orders/components/status-chips';
import { SendAllToCourier } from '@/features/orders/components/send-all-to-courier';
import { CopyButton } from '@/components/shared/copy-button';
import { courierConfigurationSummary } from '@/integrations/courier';
import { formatMoney } from '@/lib/money';
import { formatDate } from '@/lib/dates';
import { formatPhone } from '@/lib/validation/phone';
import { cn } from '@/lib/utils';
import { hasOrderStatusOverride } from '@/lib/permissions';

export const metadata: Metadata = { title: 'Orders' };

const PAGE_SIZE = 25;

const CHANNELS: Record<string, string> = { FACEBOOK: 'Facebook', IN_STORE: 'In-store', OTHER: 'Other' };
const LINE_OUTCOME_FILTERS: OrderLineStatus[] = ['DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'EXCHANGED'];

/** Every internal status, in workflow order, for the quick filters and indicators. */

/** Toggleable persistent-warning filters (spec 7.1 flag chips). */
const FLAGS: Array<{ key: string; label: string }> = [
  { key: 'courier_sync', label: 'Courier Sync Required' },
  { key: 'courier_conflict', label: 'Courier conflict' },
  { key: 'exchange_not_received', label: 'Exchanged goods not received' },
  { key: 'pending_inspection', label: 'Pending inspection' },
  { key: 'delivery_attention', label: 'Courier delivery needs review' },
];

export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('orders.view');
  const context = await getStoreContext();
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';
  const many = (key: string) => (Array.isArray(params[key]) ? (params[key] as string[]) : params[key] ? [params[key] as string] : []);

  const q = first('q');
  const statuses = many('status').filter((value): value is OrderInternalStatus => STATUS_ORDER.includes(value as OrderInternalStatus));
  const lineStatusValue = first('lineStatus');
  const lineStatus = LINE_OUTCOME_FILTERS.includes(lineStatusValue as OrderLineStatus) ? lineStatusValue as OrderLineStatus : undefined;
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

  const [{ rows, total }, counts, couriers] = await Promise.all([
    listOrders({ ...filters, page, pageSize: PAGE_SIZE }),
    orderStatusCountsFor(filters),
    courierConfigurationSummary().catch(() => []),
  ]);

  const canCreate = user.isAdministrator || user.permissions.has('orders.create');
  const canBookCourier = user.isAdministrator || user.permissions.has('orders.courier');
  // Any single status permission unlocks the bar; the dialog and the action
  // then authorise each target against its own permission (spec 7.2/7.6).
  const canChangeStatus =
    user.isAdministrator ||
    ['orders.confirm', 'orders.dispatch', 'orders.hold', 'orders.cancel'].some((permission) => user.permissions.has(permission as never)) ||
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
    {} as Record<OrderInternalStatus, number>,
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

  /*
   * One status at a time. Chips used to append, so "Confirmed" then "Cancelled"
   * narrowed to nothing — an empty list that looked like a bug rather than a
   * filter. Picking the active chip again clears the filter.
   */
  const toggleStatus = (status: OrderInternalStatus) => {
    const next = statuses.includes(status) && statuses.length === 1 ? [] : [status];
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
      hideOnMobile: true,
      cell: (row) => <span className="text-sm font-medium tabular-nums text-foreground">{formatPhone(row.customerPhone)}</span>,
    },
    {
      key: 'channel',
      header: 'Channel',
      hideOnMobile: true,
      cell: (row) => <span className="text-sm">{CHANNELS[row.channel] ?? row.channel}</span>,
    },
    { key: 'store', header: 'Store', hideOnMobile: true, cell: (row) => <span className="text-sm">{row.store.name}</span> },
    {
      key: 'total',
      header: 'Total amount',
      align: 'right',
      cell: (row) => <span className="font-semibold tabular-nums text-foreground">{formatMoney(row.customerCollectable)}</span>,
    },
    {
      key: 'internal',
      header: 'Internal status',
      cell: (row) => (
        <StatusBadge
          status={row.internalStatus}
          label={row.internalStatus === 'PRE_ORDER' && row.preOrderAvailability === 'AVAILABLE' ? 'Pre-order (Available)' : undefined}
        />
      ),
    },
    {
      key: 'outcomes',
      header: 'Quantity outcomes',
      cell: (row) => {
        const totals = row.lines.reduce((summary, line) => {
          if (line.status === 'DISPATCHED') summary.dispatched += line.quantity;
          if (line.status === 'DELIVERED') summary.delivered += line.quantity;
          if (line.status === 'RETURN_PROCESSING') summary.returnProcessing += Math.max(0, line.returnedQuantity - line.restockedQuantity - line.damagedQuantity);
          summary.returned += line.restockedQuantity;
          summary.damaged += line.damagedQuantity || (line.status === 'DAMAGED' ? line.quantity : 0);
          summary.exchanged += line.exchangedQuantity;
          return summary;
        }, { dispatched: 0, delivered: 0, returnProcessing: 0, returned: 0, damaged: 0, exchanged: 0 });
        const entries = [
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
      hideOnMobile: true,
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
    { key: 'settlement', header: 'Settlement', hideOnMobile: true, cell: (row) => <StatusBadge status={row.settlementStatus} /> },
    {
      key: 'warnings',
      header: 'Warnings',
      cell: (row) => {
        const warnings: string[] = [];
        if (row.courierSyncStatus === 'REQUIRED') warnings.push('Courier Sync Required');
        if (row.courierStatus === 'UNKNOWN') warnings.push('Courier conflict');
        if (row.attentionNeeded) warnings.push('Courier delivery needs review');
        if (hasOutstandingExchangeGoods(row)) warnings.push('Exchanged goods not received');
        if (row.lines.some((line) => line.inspectionStatus === 'PENDING' || line.inspectionStatus === 'PARTIALLY_INSPECTED'))
          warnings.push('Pending inspection');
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
          status={row.internalStatus}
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
        actions={
          canCreate ? (
            <Button asChild size="sm" className="h-9 gap-1.5 px-3 sm:h-10 sm:px-4">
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
        preorderAvailability={preorderAvailability ?? ''}
        statuses={statuses}
        lineStatus={lineStatus ?? ''}
        paymentStatus={paymentStatus}
        district={district}
        product={product}
        isExchange={isExchange ?? ''}
        flag={flag}
        couriers={couriers}
        activeCount={[channel, settlement, preorderAvailability, paymentStatus, district, product, isExchange, courierProvider, lineStatus].filter(Boolean).length}
      />

      {/* Persistent-warning toggles: operational alarms, not filters. */}
      {canSeeNeedsAttention ? (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 [-webkit-overflow-scrolling:touch] md:flex-wrap md:overflow-visible md:pb-0">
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
              <AlertTriangle className="size-3" /> {entry.label}
            </Link>
          ))}
        </div>
      ) : null}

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

      {/*
        The one-click sweep, offered only while looking at Confirmed. Anywhere else
        it would act on rows that are not on screen.
      */}
      {canBookCourier && statuses.length === 1 && statuses[0] === 'CONFIRMED' ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/30 bg-success/5 px-3 py-2">
          <p className="text-xs text-muted-foreground">
            Booking every confirmed order books each parcel and moves it to Ready to Dispatch.
          </p>
          <SendAllToCourier count={totalsByStatus.CONFIRMED} filterQ={q || undefined} district={district || undefined} />
        </div>
      ) : null}

      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        className="rounded-none border-0 bg-transparent shadow-none md:overflow-hidden md:rounded-xl md:border md:bg-card"
        mobileCardRendersSelection={true}
        mobileContainerClassName="space-y-3 p-2 sm:p-3"
        mobileItemClassName="overflow-hidden rounded-xl border bg-card shadow-sm"
        mobileDisclosureClassName="overflow-hidden rounded-xl border bg-card shadow-sm"
        mobileDisclosureOpenClassName="border-primary/25 shadow-md ring-1 ring-primary/10"
        mobileDetailLabel={(row) => `Show details for ${row.code}`}
        mobileCard={(row) => {
          const location = [row.deliveryUpazila, row.deliveryDistrict].filter(Boolean).join(', ');
          const lineStatuses = lineStatusSummary(row);
          const codAmount = formatMoney(row.customerCollectable);
          const canSelect = canBookCourier || canChangeStatus;
          const bookingDate = row.consignment?.submittedAt ? formatDate(row.consignment.submittedAt) : null;
          return (
            <div className="space-y-2.5">
              {/* Row 1: two columns */}
              <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5 -mb-2">
                    <Link href={`/orders/${row.id}`} className="font-mono text-sm font-semibold underline-offset-4 hover:underline">
                      {row.code}
                    </Link>
                    <CopyButton value={row.code} label="Order code" />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mb-2">
                    {row.isExchange ? (
                      row.originalOrderId ? (
                        <Link
                          href={`/orders/${row.originalOrderId}`}
                          className="inline-flex rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-[10px] font-semibold text-info hover:underline"
                        >
                          Exchange
                        </Link>
                      ) : (
                        <span className="inline-flex rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-[10px] font-semibold text-info">
                          Exchange
                        </span>
                      )
                    ) : (
                      <span className="inline-flex rounded-full border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                        Regular
                      </span>
                    )}
                    <StatusBadge
                      status={row.internalStatus}
                      label={row.internalStatus === 'PRE_ORDER' && row.preOrderAvailability === 'AVAILABLE' ? 'Pre-order (Available)' : undefined}
                    />
                    
                    
                   

                  </div>
                  <div className="space-y-1.5">
                    <p className="truncate text-sm font-medium leading-tight text-foreground">{row.customerName || 'Walk-in customer'}</p>
                    <p className="flex min-w-0 items-center gap-1 text-xs leading-tight h-3 mb-2">
                      <span className="truncate font-medium tabular-nums text-foreground">{row.customerPhone ? formatPhone(row.customerPhone) : 'No phone'}</span>
                      {row.customerPhone ? <CopyButton value={row.customerPhone} label="Phone number" /> : null}
                    </p>
                    {location ? (
                      <p className="flex min-w-0 items-start gap-1 text-[11px] leading-tight text-muted-foreground">
                        <MapPin className="mt-0.5 size-3 shrink-0" aria-hidden />
                        <span className="min-w-0 break-words">{location}</span>
                      </p>
                    ) : null}
                    
                  </div>
                </div>

                <div className="flex min-w-[7.5rem] max-w-[42vw] flex-col items-end gap-1.5 text-right">
                  <div className="flex items-start justify-end gap-2">
                    <div className="min-w-0">
                      <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">COD</p>
                      <p className="text-sm font-semibold tabular-nums text-foreground">{codAmount}</p>
                    </div>
                    {canSelect ? (
                      <label className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border bg-background hover:bg-accent" title={`Select ${row.code}`}>
                        <input
                          type="checkbox"
                          data-bulk-form="orders-bulk"
                          value={row.id}
                          aria-label={`Select ${row.code}`}
                          className="size-4 rounded border-input accent-primary"
                        />
                      </label>
                    ) : null}
                  </div>
                  <div className="space-y-1 text-[11px] text-muted-foreground">
                    <p className="flex items-center justify-end gap-1">
                      <CalendarDays className="size-3 shrink-0" aria-hidden />
                      <span className="whitespace-nowrap tabular-nums">{formatDate(row.createdAt)}</span>
                    </p>
                    <p className="flex items-center justify-end gap-1" title={row.dispatchedAt ? `Dispatched ${formatDate(row.dispatchedAt)}` : 'Not dispatched yet'}>
                      <Truck className="size-3 shrink-0" aria-hidden />
                      <span className="whitespace-nowrap tabular-nums">{row.dispatchedAt ? formatDate(row.dispatchedAt) : 'Not dispatched'}</span>
                    </p>
                     <span className="inline-flex items-center gap-1 text-muted-foreground">
                       
                    
                      <span className="sr-only">Courier status</span>
                    
                      <StatusBadge  status={row.courierStatus} />
                    </span>
                  </div>
                </div>
              </div>

              {/* Row 2: courier booking date + courier status + every line-item status (statuses kept in place) */}
              <div className="space-y-1.5 border-t border-dashed pt-2">
                <div className="space-y-1">
                  

                  {/** *
                   * Review later. Hidden for now
                   
                   <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <CalendarDays className="size-3 shrink-0" aria-hidden />
                    <span className="whitespace-nowrap tabular-nums">{bookingDate ? `Booked ${bookingDate}` : 'Not booked'}</span>
                    <StatusBadge status={row.courierStatus} />
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <Truck className="size-3.5 shrink-0" aria-hidden />
                      <span className="sr-only">Courier status</span>
                    </span>
                    <StatusBadge status={row.courierStatus} />
                  </div>

                  */}
                </div>
                {lineStatuses.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {lineStatuses.map((entry) => (
                      <span
                        key={entry.status}
                        className="inline-flex items-center rounded-full border bg-muted/30 px-1.5 py-0.5 text-[10px] font-medium text-foreground"
                      >
                        <span className="text-muted-foreground">{entry.label}</span>
                        <span className="ml-1 tabular-nums">{entry.quantity}</span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] text-muted-foreground">No line items</p>
                )}
              </div>

              {/* Row 3: actions + View */}
              <div className="flex items-center justify-end border-t border-dashed pt-2">
                <OrderRowActions
                  orderId={row.id}
                  code={row.code}
                  status={row.internalStatus}
                  total={row.customerCollectable.toString()}
                  targets={rowTargets(row)}
                  warnings={rowWarnings(row)}
                />
              </div>
            </div>
          );
        }}
        bulkBar={
          <OrderBulkBar
            orderIds={rows.map((row) => row.id)}
            currentStatuses={Object.fromEntries(rows.map((row) => [row.id, row.internalStatus]))}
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
    </div>
  );
}

/**
 * What each row action actually does, in words staff understand.
 *
 * The list used to show bare status names, so "Confirm" gave no hint that it
 * re-checks stock, or that "Dispatch" is the point of no return for editing.
 * Cancelling stays off the list: it needs a reason and a decision, so it lives on
 * the detail page where the whole order is in view.
 */
const ACTION_EFFECTS: Partial<Record<OrderInternalStatus, string>> = {
  CONFIRMED: 'Stock is re-checked and the reservation is kept. The order is now ready to book with a courier.',
  ON_HOLD: 'The order is paused and its stock reservation is released, so the units can be sold to someone else.',
  PRE_ORDER: 'The order is flagged as waiting for stock. It cannot be sent to the courier until the units are available.',
  PENDING: 'The order returns to the start of the queue. Stock is reserved again if any is available.',
  DISPATCHED: 'On-hand stock leaves the store now. This cannot be undone without a return, and editing needs extra permission.',
  DELIVERED: 'The parcel is marked as delivered. The customer is treated as having received everything.',
  RETURN_PROCESSING: 'Expected return quantities are recorded. Physical receipt and stock disposition are recorded separately; refunds remain a separate decision.',
  EXCHANGE_PROCESSING: 'Selected original quantities are linked after the replacement order saves. Physical receipt of the original goods remains separate from replacement delivery.',
};

/** Only the moves worth offering inline; the detail page owns everything else. */
function rowTargets(row: OrderListRow): RowActionTarget[] {
  const skip = new Set([
    'RETURN_PROCESSING',
    'RETURNED',
    'DAMAGED',
    'EXCHANGE_PROCESSING',
    'PARTIALLY_EXCHANGED',
    'EXCHANGED',
    'CANCELLED',
  ]);
  if (skip.has(row.internalStatus)) return [];
  const shortLines = row.lines.filter((line) => line.status === 'ON_HOLD' || line.status === 'PRE_ORDER');
  return allowedInternalTransitions(row.internalStatus).filter((status) => status !== 'READY_TO_DISPATCH').map((status) => ({
    status,
    effect: ACTION_EFFECTS[status] ?? 'The order moves to this status. Stock rules and the transition matrix still apply.',
    warnings:
      status === 'DISPATCHED' && shortLines.length > 0
        ? [`${shortLines.length} line(s) are still waiting for stock — dispatching now will take on-hand stock negative.`]
        : status === 'CONFIRMED' && shortLines.length > 0
          ? [`${shortLines.length} line(s) exceed available stock; confirming may fail unless stock arrives.`]
          : undefined,
  }));
}

/** Whether any linked original exchange quantity is still physically outstanding. */
function hasOutstandingExchangeGoods(row: OrderListRow): boolean {
  return [...row.exchangeLinks, ...row.exchangeLinksAsNew].some((link) => {
    if (link.status === 'CANCELLED' || !link.exchangeOrderId) return false;
    // Older receipts had only a timestamp; treat those as a full receipt.
    const received = link.goodsReceivedAt && link.goodsReceivedQuantity === 0 ? link.quantity : link.goodsReceivedQuantity;
    return received < link.quantity;
  });
}

/** Row-level alarms, shown in the action dialog so context is not lost. */
function rowWarnings(row: OrderListRow): string[] {
  const warnings: string[] = [];
  if (row.courierSyncStatus === 'REQUIRED') warnings.push('Courier sync required');
  if (row.courierStatus === 'UNKNOWN') warnings.push('Courier conflict');
  if (row.attentionNeeded) warnings.push('Courier delivery needs review');
  if (hasOutstandingExchangeGoods(row)) warnings.push('Exchanged goods not received');
  if (row.lines.some((line) => line.inspectionStatus === 'PENDING' || line.inspectionStatus === 'PARTIALLY_INSPECTED'))
    warnings.push('Pending inspection');
  return warnings;
}

function formatLineStatusLabel(status: string): string {
  return (INTERNAL_STATUS_LABELS as Record<string, string>)[status] ?? status.replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Every line-item status present on the order, grouped by status (no statuses missed). */
function lineStatusSummary(row: OrderListRow): Array<{ status: OrderLineStatus; label: string; quantity: number }> {
  const totals = new Map<OrderLineStatus, number>();
  for (const line of row.lines) {
    totals.set(line.status, (totals.get(line.status) ?? 0) + line.quantity);
  }
  const knownOrder: OrderLineStatus[] = [
    'PENDING',
    'PRE_ORDER',
    'ON_HOLD',
    'CONFIRMED',
    'READY_TO_DISPATCH',
    'DISPATCHED',
    'DELIVERED',
    'RETURN_PROCESSING',
    'RETURNED',
    'DAMAGED',
    'EXCHANGE_PROCESSING',
    'EXCHANGED',
    'CANCELLED',
  ];
  const seen = new Set<OrderLineStatus>();
  const result: Array<{ status: OrderLineStatus; label: string; quantity: number }> = [];
  for (const status of knownOrder) {
    const quantity = totals.get(status) ?? 0;
    if (quantity > 0) {
      seen.add(status);
      result.push({ status, label: formatLineStatusLabel(status), quantity });
    }
  }
  for (const [status, quantity] of totals.entries()) {
    if (!seen.has(status) && quantity > 0) {
      result.push({ status, label: formatLineStatusLabel(status), quantity });
    }
  }
  return result;
}
