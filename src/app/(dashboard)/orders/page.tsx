import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, Plus, ShoppingBag, Store } from 'lucide-react';
import type { OrderLineStatus, OrderStatus } from '@prisma/client';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { DataTable } from '@/components/shared/data-table-shell';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Pagination } from '@/components/shared/pagination';
import { requirePermission, getStoreContext } from '@/lib/auth/session';
import { hasOrderStatusOverride } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { listOrders, orderStatusCountsFor, type OrderListRow } from '@/features/orders/service';
import { INTERNAL_STATUS_LABELS, permissionForTransition } from '@/features/orders/status';
import { LINE_STATUS_FILTERS, STATUS_ORDER } from '@/features/orders/status-rules';
import { OrderBulkBar } from '@/features/orders/components/order-bulk-bar';
import { OrderCardGrid, type OrderCardGridItem } from '@/features/orders/components/order-card-grid';
import { OrderExpandedRow, OrderExpandedRowMobile } from '@/features/orders/components/order-expanded-row';
import { OrderFilters } from '@/features/orders/components/order-filters';
import { OrderGridCard } from '@/features/orders/components/order-grid-card';
import { OrderListCard, rowTargets } from '@/features/orders/components/order-list-card';
import { SendAllToCourier } from '@/features/orders/components/send-all-to-courier';
import { StatusChips } from '@/features/orders/components/status-chips';
import { courierConfigurationSummary } from '@/integrations/courier';
import { getInvoiceSettings } from '@/features/pos/queries';
import { CourierInvoiceBulkPrintDialog } from '@/features/pos/components/courier-invoice-bulk-print-dialog';

export const metadata: Metadata = { title: 'Orders' };

const PAGE_SIZE = 25;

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
  const canOverride = user.isAdministrator || hasOrderStatusOverride(user.permissions);
  // The bulk status workflow supports normal order transitions, dispatch, and
  // authorized overrides. Courier-only booking has its own permission/action.
  const canChangeStatus =
    user.isAdministrator ||
    ['orders.confirm', 'orders.hold', 'orders.cancel', 'orders.mark_dispatched'].some((permission) => user.permissions.has(permission as never)) ||
    canOverride;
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

  const activeFilterCount =
    [channel, settlement, preorderAvailability, paymentStatus, district, product, isExchange, courierProvider, lineStatus, flag, from || to]
      .filter(Boolean).length + (statuses.length > 0 ? 1 : 0);
  const hasActiveFilters = Boolean(
    q || statuses.length > 0 || lineStatus || courier || settlement || preorderAvailability || flag || channel || customerName || phone ||
    paymentStatus || product || isExchange || district || from || to,
  );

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
  const canSelectOrders = canBookCourier || canChangeStatus;
  const selectableRows = canSelectOrders
    ? rows.filter((row) => !(row.isExchange && row.status === 'CANCELLED'))
    : [];
  const selectableOrderIds = selectableRows.map((row) => row.id);
  const currentStatuses = Object.fromEntries(selectableRows.map((row) => [row.id, row.status]));
  const allowedTargets = STATUS_ORDER.filter((status) => user.isAdministrator || user.permissions.has(permissionForTransition(status)));
  const permittedTargetsById = new Map(
    rows.map((row) => [
      row.id,
      rowTargets(row).filter((target) => user.isAdministrator || user.permissions.has(permissionForTransition(target.status))),
    ] as const),
  );
  const targetsForRow = (row: OrderListRow) => permittedTargetsById.get(row.id) ?? [];
  const activeStatusLabel = statuses.length === 1
    ? INTERNAL_STATUS_LABELS[statuses[0]!]
    : statuses.length > 1
      ? 'Multiple statuses'
      : 'All statuses';

  const orderCards: OrderCardGridItem[] = rows.map((row) => ({
    id: row.id,
    code: row.code,
    card: <OrderGridCard row={row} canSelect={canSelectOrders} targets={targetsForRow(row)} />,
    details: <OrderExpandedRow order={row} />,
  }));

  // The one-click sweep only represents the filters its server action accepts.
  // Selected-row bulk operations remain available for every filtered result set.
  const canSendAllVisibleConfirmed =
    canBookCourier && statuses.length === 1 && statuses[0] === 'CONFIRMED' &&
    !lineStatus && !courier && !settlement && !preorderAvailability && !flag && !channel && !customerName && !phone &&
    !paymentStatus && !product && !isExchange && !from && !to;

  const emptyAction = hasActiveFilters ? (
    <Button asChild size="sm" variant="outline">
      <Link href="/orders">Clear filters</Link>
    </Button>
  ) : canCreate ? (
    <Button asChild size="sm">
      <Link href="/orders/new">Create order</Link>
    </Button>
  ) : undefined;

  const activeStore = context.stores.find((store) => store.id === context.activeStoreId);
  const storeLabel = context.isAllStores ? `All stores · ${context.stores.length}` : activeStore?.name ?? 'Active store';

  return (
    <div className="space-y-4">
      <header className="flex min-w-0 items-center justify-between gap-3 border-b border-border/70 pb-3">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold leading-tight tracking-[-0.035em] text-foreground sm:text-3xl">Orders</h1>
            <Badge variant="secondary" className="h-6 rounded-full px-2.5 text-[11px] tabular-nums">{grandTotal} orders</Badge>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Badge variant="outline" className="h-6 max-w-full gap-1.5 rounded-full px-2.5 text-[10px] font-medium">
              <Store className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{storeLabel}</span>
            </Badge>
            <p className="hidden text-xs text-muted-foreground sm:block">Order, courier and settlement status stay independent.</p>
          </div>
        </div>
        <div className="hidden shrink-0 items-center gap-2 md:flex">
          {canPrintInvoices && invoiceSettings ? <CourierInvoiceBulkPrintDialog stores={context.stores} settings={invoiceSettings} /> : null}
          {canCreate ? (
            <Button asChild size="sm" className="h-9 gap-1.5 px-3">
              <Link href="/orders/new">
                <Plus className="size-4" /> Create order
              </Link>
            </Button>
          ) : null}
        </div>
      </header>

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
        activeCount={activeFilterCount}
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

      {canSendAllVisibleConfirmed ? (
        <div className="hidden flex-wrap items-center justify-between gap-2 rounded-lg border border-success/30 bg-success/5 px-3 py-2 md:flex">
          <p className="text-xs text-muted-foreground">
            Booking every confirmed order books each parcel and moves it to Ready to Dispatch.
          </p>
          <SendAllToCourier count={totalsByStatus.CONFIRMED} filterQ={q || undefined} district={district || undefined} />
        </div>
      ) : null}

      {canSelectOrders && selectableOrderIds.length > 0 ? (
        <div className="hidden rounded-xl border bg-card px-3 py-3 shadow-sm shadow-foreground/[0.025] md:block">
          <OrderBulkBar
            orderIds={selectableOrderIds}
            currentStatuses={currentStatuses}
            canBookCourier={canBookCourier}
            canChangeStatus={canChangeStatus}
            canOverride={canOverride}
            allowedTargets={allowedTargets}
            activeStatusLabel={activeStatusLabel}
          />
        </div>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState
          icon={ShoppingBag}
          title="No orders here"
          description={hasActiveFilters ? 'Try clearing filters or choosing another status.' : 'Create your first order to start tracking sales.'}
          action={emptyAction}
        />
      ) : (
        <>
          <div className="hidden md:block">
            <OrderCardGrid label={`Orders, ${rows.length} displayed`} items={orderCards} />
          </div>
          <div className="md:hidden">
            <DataTable
              columns={[]}
              rows={rows}
              getRowKey={(row) => row.id}
              className="overflow-visible rounded-none border-0 bg-transparent shadow-none"
              mobileContainerClassName="grid grid-cols-1 gap-3 p-2 sm:grid-cols-2 sm:p-3"
              mobileItemClassName="overflow-hidden rounded-xl border bg-card shadow-sm"
              mobileDisclosureClassName="overflow-hidden rounded-xl border bg-card shadow-sm"
              mobileDisclosureOpenClassName="border-primary/25 shadow-md ring-1 ring-primary/10"
              mobileDetailLabel={(row) => `Show order details for ${row.code}`}
              mobileCard={(row) => (
                <OrderListCard
                  row={row}
                  canSelect={false}
                  showSettlement
                  showCourierReference
                  targets={targetsForRow(row)}
                />
              )}
              mobileExpandRow={(row) => <OrderExpandedRowMobile order={row} />}
              emptyTitle="No orders here"
            />
          </div>
          <div className="rounded-xl border bg-card px-3 py-3">
            <Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={pageHref} />
          </div>
        </>
      )}
      <MobileCreateFab label="Create order" items={canCreate ? [{ href: '/orders/new', label: 'Create order' }] : []} />
    </div>
  );
}
