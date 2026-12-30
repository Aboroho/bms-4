import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, Plus, ShoppingBag, Store } from 'lucide-react';
import type { OrderLineStatus, OrderStatus } from '@prisma/client';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Pagination } from '@/components/shared/pagination';

import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import { cn } from '@/lib/utils';
import { listOrdersForCards, orderStatusCountsFor, prepareOrderListScope, statusWideCounts, type OrderListCardRow } from '@/features/orders/server';
import { INTERNAL_STATUS_LABELS, permissionForTransition } from '@/features/orders/shared';
import { LINE_STATUS_FILTERS, STATUS_ORDER } from '@/features/orders/shared';
import { type OrderCardGridItem } from '@/features/orders/ui/components//order-card-grid';
import { OrderListSelectionSurface } from '@/features/orders/ui/components//order-list-selection-surface';
import { OrderExpandedRow } from '@/features/orders/ui/components//order-expanded-row';
import { OrderFilters } from '@/features/orders/ui/components//order-filters';
import { isCalendarDate } from '@/features/orders/shared';
import { buildOrderListCardData } from '@/features/orders/ui/view-models/order-list-card-data';
import { rowTargets } from '@/features/orders/ui/components//order-list-card';
import { SendAllToCourier } from '@/features/orders/ui/components//send-all-to-courier';
import { MarkAllConfirmed, MarkAllDispatched } from '@/features/orders/ui/components/order-list-sweeps';
import { StatusChips } from '@/features/orders/ui/components//status-chips';
import { courierConfigurationSummary } from '@/integrations/courier';
import { countReadyToDispatchPrintable, getPrintDocumentSettings } from '@/features/pos/server';
import { printAllVisible } from '@/features/pos/domain/courier-label-print-all';
import { SpreadsheetSyncButton } from '@/features/order-spreadsheet-sync/ui/components/spreadsheet-sync-button';
import { CourierInvoiceBulkPrintDialog } from '@/features/pos/ui/components//courier-invoice-bulk-print-dialog';
import { PrintAllReadyToDispatch } from '@/features/pos/ui/components//print-all-ready-to-dispatch';
import { can, canInStore, requirePermission } from '@/lib/auth/authorize';
import { getStoreContext } from '@/lib/auth/session';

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
  const holdByDateValue = first('holdByDate');
  const holdByDate = isCalendarDate(holdByDateValue) ? holdByDateValue : '';
  const holdEnd = ['1', 'true'].includes(first('holdEnd').toLowerCase());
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
    holdByDate: holdByDate || undefined,
    holdEnd,
    storeId,
  };

  const canPrintInvoices = user.isSuperAdmin || can(user, 'invoices.print');
  // Resolve the shared filters once (pre-order availability is a database query);
  // the rows and the status chips must not repeat that work.
  const scope = await prepareOrderListScope(filters);
  const [{ rows, total }, counts, couriers, courierLabelSettings] = await Promise.all([
    listOrdersForCards({ ...filters, page, pageSize: PAGE_SIZE, scope }),
    orderStatusCountsFor(filters, scope),
    courierConfigurationSummary().catch(() => []),
    canPrintInvoices ? getPrintDocumentSettings('courier-label') : Promise.resolve(null),
  ]);

  // Spec 4: without an order-creation store assignment there is nothing to
  // create from, so the entry is hidden rather than shown and then refused.
  const orderScopes = await resolveStoreScopes(user);
  const canCreate = (user.isSuperAdmin || can(user, 'orders.create')) && orderScopes.orderStoreIds.length > 0;
  // Spreadsheet sync management is store-scoped: shown when the user holds
  // orders.spreadsheet.manage for the active store (or any store in
  // All-Stores mode). The dialog re-authorizes every action server-side.
  const canManageSpreadsheet =
    user.isSuperAdmin ||
    can(user, 'orders.spreadsheet.manage') ||
    context.stores.some((store) => canInStore(user, store.id, 'orders.spreadsheet.manage'));
  const spreadsheetInitialStoreId = context.isAllStores ? null : context.activeStoreId;
  const canBookCourier = can(user, 'courier.booking.create');
  const canOverride = user.isSuperAdmin || can(user, 'orders.status.override');
  // The bulk status workflow supports normal order transitions, dispatch, and
  // authorized overrides. Courier-only booking has its own permission/action.
  const canChangeStatus =
    user.isSuperAdmin ||
    ['orders.confirm', 'orders.hold', 'orders.cancel', 'orders.mark_dispatched'].some((permission) => can(user, permission as never)) ||
    canOverride;
  const canSeeNeedsAttention =
    canBookCourier ||
    canChangeStatus ||
    can(user, 'returns.view') ||
    can(user, 'returns.inspect' as never) ||
    can(user, 'exchanges.view');

  const totalsByStatus = STATUS_ORDER.reduce(
    (accumulator, status) => {
      accumulator[status] = counts[status] ?? 0;
      return accumulator;
    },
    {} as Record<OrderStatus, number>,
  );
  const grandTotal = Object.values(totalsByStatus).reduce((sum, value) => sum + value, 0);

  const activeFilterCount =
    [channel, settlement, preorderAvailability, paymentStatus, district, product, isExchange, courierProvider, lineStatus, flag, from || to, holdByDate]
      .filter(Boolean).length + (statuses.length > 0 ? 1 : 0) + (holdEnd ? 1 : 0);
  const hasActiveFilters = Boolean(
    q || statuses.length > 0 || lineStatus || courier || settlement || preorderAvailability || flag || channel || customerName || phone ||
    paymentStatus || product || isExchange || district || from || to || holdByDate || holdEnd,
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
      holdByDate,
      holdEnd: holdEnd ? '1' : undefined,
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
  const orderCodes = Object.fromEntries(selectableRows.map((row) => [row.id, row.code]));
  const demoCourierActive = couriers.some((entry) => entry.provider.id === 'demo' && entry.effective);
  const allowedTargets = STATUS_ORDER.filter((status) => user.isSuperAdmin || can(user, permissionForTransition(status)));
  const permittedTargetsById = new Map(
    rows.map((row) => [
      row.id,
      rowTargets(row).filter((target) => user.isSuperAdmin || can(user, permissionForTransition(target.status))),
    ] as const),
  );
  const targetsForRow = (row: OrderListCardRow) => permittedTargetsById.get(row.id) ?? [];
  const activeStatusLabel = statuses.length === 1
    ? INTERNAL_STATUS_LABELS[statuses[0]!]
    : statuses.length > 1
      ? 'Multiple statuses'
      : 'All statuses';

  const orderCards: OrderCardGridItem[] = rows.map((row) => ({
    id: row.id,
    data: buildOrderListCardData(row, canSelectOrders, targetsForRow(row)),
    details: <OrderExpandedRow order={row} />,
  }));

  // Status-wide sweeps ("Mark all as confirmed", "Send all to courier",
  // "Mark all as dispatched") act on every matching order in the caller's
  // store scope — never the page, the selection, or any non-status filter.
  // Each button appears ONLY when the status filter is exactly that one
  // status (Pending → confirm all, Confirmed → send all to courier,
  // Packaged → mark all as dispatched): with no filter, several statuses, or
  // any other single status, no status-wide button shows. Visibility also
  // requires the permission the underlying workflow requires and a non-zero
  // server count. The counts are deliberately NOT the list totals above,
  // which reflect the current non-status filters. Ready-to-dispatch orders
  // are never swept: they dispatch one by one through the normal status
  // workflow, which confirms the rack-out warning first.
  const isSoleStatusFilter = (source: OrderStatus) =>
    statuses.length === 1 && statuses[0] === source;
  const mayConfirmAll = user.isSuperAdmin || can(user, 'orders.confirm');
  const mayDispatchAll = user.isSuperAdmin || can(user, 'orders.mark_dispatched');
  const wideCounts =
    mayConfirmAll || mayDispatchAll || canBookCourier
      ? await statusWideCounts(user)
      : { pending: 0, confirmedBookable: 0, packaged: 0 };
  const canMarkAllConfirmed =
    isSoleStatusFilter('PENDING') && mayConfirmAll && wideCounts.pending > 0;
  const canMarkAllDispatched =
    isSoleStatusFilter('PACKAGED') && mayDispatchAll && wideCounts.packaged > 0;
  const canSendAllToCourier =
    canBookCourier && isSoleStatusFilter('CONFIRMED') && wideCounts.confirmedBookable > 0;

  // "Print all" sweeps every eligible READY_TO_DISPATCH order of one store —
  // never the current page or the card selection, never across stores. Its
  // counts are computed server-side only when the strict visibility rule holds.
  const printAllStoreId = context.isAllStores ? null : context.activeStoreId;
  const showPrintAll = printAllVisible({
    statusFilters: statuses,
    isAllStores: context.isAllStores,
    hasPrintPermission: canPrintInvoices,
  });
  const printAllCounts =
    showPrintAll && printAllStoreId && courierLabelSettings
      ? await countReadyToDispatchPrintable(user, printAllStoreId)
      : null;
  const printAllNode = printAllCounts && printAllStoreId && courierLabelSettings ? (
    <PrintAllReadyToDispatch
      storeId={printAllStoreId}
      settings={courierLabelSettings}
      eligibleCount={printAllCounts.eligible}
      excludedCount={printAllCounts.excluded}
    />
  ) : undefined;
  // Bulk Print keeps its own dialog and its own selection behaviour; only its
  // trigger moved from the page header into the shared bulk toolbar.
  const bulkPrintNode = canPrintInvoices && courierLabelSettings ? (
    <CourierInvoiceBulkPrintDialog
      stores={context.stores}
      settings={courierLabelSettings}
      defaultStoreId={context.isAllStores ? null : context.activeStoreId}
    />
  ) : undefined;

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
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold leading-tight tracking-[-0.035em] text-foreground sm:text-3xl">Orders</h1>
            <Badge variant="outline" className="h-6 max-w-full gap-1.5 rounded-full px-2.5 text-xs font-medium">
              <Store className="size-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{storeLabel}</span>
            </Badge>
          </div>
        </div>
        {/* Bulk Print moved into the one desktop bulk toolbar below; the
            header keeps the page-level create action (phones use the FAB)
            plus the spreadsheet-sync manager for authorized users. */}
        <div className="flex shrink-0 items-center gap-2">
          {canManageSpreadsheet ? (
            <SpreadsheetSyncButton initialStoreId={spreadsheetInitialStoreId} />
          ) : null}
          <div className="hidden items-center gap-2 md:flex">
            {canCreate ? (
              <Button asChild size="sm" className="h-9 gap-1.5 px-3">
                <Link href="/orders/new">
                  <Plus className="size-4" /> Create order
                </Link>
              </Button>
            ) : null}
          </div>
        </div>
      </header>

      <OrderFilters
        q={q}
        from={from}
        to={to}
        holdByDate={holdByDate}
        holdEnd={holdEnd}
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
          <span className="shrink-0 text-xs font-medium text-muted-foreground">Needs attention:</span>
          {FLAGS.map((entry) => (
            <Link
              key={entry.key}
              href={toggleFlag(entry.key)}
              className={cn(
                'flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                flag === entry.key ? 'border-warning bg-warning/15 text-warning-foreground' : 'bg-card hover:bg-accent',
              )}
            >
              <AlertTriangle className="size-3" aria-hidden="true" /> {entry.label}
            </Link>
          ))}
        </div>
      ) : null}

      {/* One horizontally scrollable chip row on phones; the desktop layout is unchanged. */}
      <StatusChips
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
        Bulk-action area: the bar is always rendered at every width (it used to
        be `hidden md:block`, so phones never showed the bulk actions at all),
        and selection is shared React state spanning the bar and the cards.
      */}
      <OrderListSelectionSurface
        orderIds={selectableOrderIds}
        currentStatuses={currentStatuses}
        orderCodes={orderCodes}
        demoCourierActive={demoCourierActive}
        canBookCourier={canBookCourier}
        canChangeStatus={canChangeStatus}
        canOverride={canOverride}
        allowedTargets={allowedTargets}
        activeStatusLabel={activeStatusLabel}
        sendAll={
          canSendAllToCourier ? <SendAllToCourier count={wideCounts.confirmedBookable} /> : undefined
        }
        confirmAll={
          canMarkAllConfirmed ? <MarkAllConfirmed count={wideCounts.pending} /> : undefined
        }
        dispatchAll={
          canMarkAllDispatched ? <MarkAllDispatched count={wideCounts.packaged} /> : undefined
        }
        bulkPrint={bulkPrintNode}
        printAll={printAllNode}
        items={orderCards}
        gridLabel={`Orders, ${rows.length} displayed`}
      />

      {rows.length === 0 ? (
        <EmptyState
          icon={ShoppingBag}
          title="No orders here"
          description={hasActiveFilters ? 'Try clearing filters or choosing another status.' : 'Create your first order to start tracking sales.'}
          action={emptyAction}
        />
      ) : (
        <div className="rounded-xl border bg-card px-3 py-3">
          <Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={pageHref} />
        </div>
      )}
      <MobileCreateFab label="Create order" items={canCreate ? [{ href: '/orders/new', label: 'Create order' }] : []} />
    </div>
  );
}
