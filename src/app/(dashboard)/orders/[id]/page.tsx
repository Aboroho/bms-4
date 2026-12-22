import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, CalendarDays, Clock, Pencil, Truck } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { OrderStatusActions } from '@/features/orders/ui/components//status-actions';
import { CancelExchangeOrderButton } from '@/features/returns/ui/components//cancel-exchange-order-button';
import { formatMoney } from '@/lib/money';
import { ResolveAttentionButton } from '@/features/orders/ui/components//resolve-attention-button';
import { OrderLifecycleActions } from '@/features/orders/ui/components//order-lifecycle-actions';
import { OrderLabelManager } from '@/features/orders/ui/components//order-label-manager';
import { formatDate, formatDateTime } from '@/lib/dates';
import { CopyButton } from '@/components/shared/copy-button';
import { InvoicePrintButton } from '@/features/pos/ui/components//invoice-print-button';
import { PRE_DISPATCH_STATUSES } from '@/features/orders/shared';
import { getOrderTitle, loadOrderDetailPage } from '@/features/orders/server';
import { OrderDetailTabs } from '@/features/orders/ui/components/order-detail-tabs';
import { OrderNextSteps } from '@/features/orders/ui/components//order-next-steps';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const title = await getOrderTitle(id);
  return { title: title ?? 'Order' };
}


export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const {
    user,
    order,
    isCancelledExchange,
    showCosts,
    canChangeStatus,
    canOverride,
    canManageCourier,
    canPrintInvoice,
    courierLabelUnavailableReason,
    can,
    canManageOrderLabels,
    orderLabels,
    requiresEditReason,
    canEditOrder,
    canEditLineItems,
    canResolveAttention,
    canRecordDelivery,
    canCancelExchange,
    showFullOrderEdit,
    catalogueOptions,
    returns,
    returnStores,
    exchangeGoodsAlreadyReceived,
    hasPendingExchangeLinksAsNew,
    pendingExchangeReceipts,
    internalStatusDisplay,
    defaultReturnStoreId,
    refundPanelEntries,
    exchangeEligibleLines,
    lineOutcomeAllocations,
    previousExchangeOrder,
    createdExchangeOrders,
    courierOptions,
    providerName,
    defaultRecipientAddress,
    orderEditorLines,
    codDue,
    financials,
    canViewFinancialSummary,
    dispatchedCost,
    exchangeRelationshipBlocks,
    relatedActivity,
    activityTimeline,
    warnings,
  } = await loadOrderDetailPage(id);
  return (
    <div className="space-y-5">
      {/* Creation/dispatch timestamps above the Order ID (top of page). */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-sm">
        <p className="inline-flex items-center gap-2 text-muted-foreground">
          <Clock className="size-4 shrink-0" aria-hidden />
          <span>
            <span className="font-medium text-foreground">Created</span>{' '}
            <span className="tabular-nums">{formatDateTime(order.createdAt)}</span>
          </span>
        </p>
        <p className="inline-flex items-center gap-2 text-muted-foreground">
          <Truck className="size-4 shrink-0" aria-hidden />
          <span>
            <span className="font-medium text-foreground">Dispatch</span>{' '}
            <span className="tabular-nums">{order.dispatchedAt ? formatDateTime(order.dispatchedAt) : 'not yet'}</span>
          </span>
        </p>
      </div>

      <PageHeader
        title={
          /*
           * The order code sits beside its own copy button: staff read it down the
           * phone, and it is the key everything else on this page is about.
           */
          <span className="flex min-w-0 max-w-full items-center gap-2">
            <span className="min-w-0 break-all">{order.code}</span>
            <CopyButton value={order.code} label="Order code" srLabel={`Copy order code ${order.code}`} className="shrink-0" />
          </span>
        }
        description={
          /*
           * Three different statuses used to run together on one line —
           * "Confirmed Courier NOT Booked Settlement NOT Applicable" — so the
           * words between the badges read like part of the values. Each fact is
           * now labelled above its badge, which is unambiguous on a phone and
           * still compact on a desktop row.
           */
          <div className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-2 text-sm">
            <div className="space-y-1">
              <p className="text-xs font-medium leading-none text-muted-foreground">Order</p>
              <StatusBadge status={order.status} label={internalStatusDisplay} />
            </div>
            <div className="space-y-1">
              <p className="text-xs font-medium leading-none text-muted-foreground">Courier</p>
              <StatusBadge status={order.courierStatus} />
            </div>
            <div className="space-y-1">
              <p className="text-xs font-medium leading-none text-muted-foreground">Settlement</p>
              <StatusBadge status={order.settlementStatus} />
            </div>
            <div className="space-y-1">
              <p className="text-xs font-medium leading-none text-muted-foreground">Store</p>
              <Badge variant="outline" className="whitespace-normal break-words">{order.store.name}</Badge>
            </div>
            {order.isExchange ? <Badge variant="info" className="self-end">Exchange order</Badge> : null}
            {isCancelledExchange ? <Badge variant="outline" className="self-end">View only</Badge> : null}
            {order.status === 'PARTIALLY_EXCHANGED' ? <Badge variant="warning" className="self-end">Partially exchanged</Badge> : null}
            {order.status === 'EXCHANGED' ? <Badge variant="info" className="self-end">Exchanged</Badge> : null}
            {order.originalOrder ? (
              <Link href={`/orders/${order.originalOrder.id}`} className="self-end text-xs underline">
                from {order.originalOrder.code}
              </Link>
            ) : null}
          </div>
        }
        breadcrumbs={[{ label: 'Orders', href: '/orders' }, { label: order.code }]}
        actions={
          /*
           * On a phone every action used to share one 50% grid cell, so the
           * destructive cancel sat as large as the next step. The forward action
           * now spans the row and the secondary actions sit in a 2-up grid.
           */
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
            {!order.isExchange || (isCancelledExchange && user.isAdministrator) ? (
              <OrderLifecycleActions
                orderId={order.id}
                code={order.code}
                status={order.status}
                canCancel={!order.isExchange && can('orders.cancel')}
                canRestore={!order.isExchange && can('orders.cancel')}
                canDelete={order.isExchange ? user.isAdministrator : can('orders.delete')}
                booked={order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment)}
              />
            ) : null}
            {canPrintInvoice ? <InvoicePrintButton orderId={order.id} courierLabelUnavailableReason={courierLabelUnavailableReason} /> : null}
            {showFullOrderEdit ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/orders/${order.id}/edit`}>
                  <Pencil className="size-4" /> Edit order
                </Link>
              </Button>
            ) : null}
            {order.isExchange &&
            !isCancelledExchange &&
            can('exchanges.manage') &&
            can('orders.cancel') &&
            !exchangeGoodsAlreadyReceived &&
            (PRE_DISPATCH_STATUSES.includes(order.status) || (order.status === 'CANCELLED' && hasPendingExchangeLinksAsNew)) ? (
              <CancelExchangeOrderButton exchangeOrderId={order.id} orderCode={order.code} />
            ) : null}
            {!isCancelledExchange ? (
              <div className="col-span-2 min-w-0 sm:col-span-1">
              <OrderStatusActions
                orderId={order.id}
                currentStatus={order.status}
                version={order.version}
                canOverride={canOverride}
                canChangeStatus={canChangeStatus}
                isExchange={order.isExchange}
                booked={order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment)}
                consignmentCancelled={Boolean(order.consignment?.cancelledAt) || order.courierStatus === 'CANCELLED'}
              />
              </div>
            ) : null}
            {order.attentionNeeded && !isCancelledExchange ? <ResolveAttentionButton orderId={order.id} canResolve={canResolveAttention} /> : null}
          </div>
        }
      />

      {/*
        A confirmed order's forward action is the courier handoff. It is promoted
        here, above the tabs, with the other valid order-status moves beside it;
        both run through the existing booking and status workflows.
      */}
      {!isCancelledExchange ? (
        <OrderNextSteps
          orderId={order.id}
          orderCode={order.code}
          status={order.status}
          version={order.version}
          canChangeStatus={canChangeStatus}
          canOverride={canOverride}
          canBook={canManageCourier}
          booked={order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment)}
          consignmentCancelled={Boolean(order.consignment?.cancelledAt) || order.courierStatus === 'CANCELLED'}
          isExchange={order.isExchange}
          bookingDefaults={{
            recipientName: order.customerName,
            recipientPhone: order.customerPhone ?? '',
            recipientAddress: defaultRecipientAddress,
            codAmount: codDue.toFixed(2),
          }}
          providerOptions={courierOptions}
        />
      ) : null}

      {canManageOrderLabels || orderLabels.length > 0 ? (
        <OrderLabelManager orderId={order.id} orderCode={order.code} labels={orderLabels} canManage={canManageOrderLabels} />
      ) : null}
      {order.holdUntil ? (
        <div className="flex min-w-0 items-center gap-2 rounded-xl border border-info/30 bg-info/5 px-4 py-3 text-sm">
          <CalendarDays className="size-4 shrink-0 text-info" aria-hidden="true" />
          <span className="font-medium text-muted-foreground">Hold until</span>
          <time className="min-w-0 break-words font-semibold tabular-nums text-foreground" dateTime={order.holdUntil.toISOString()}>
            {formatDate(order.holdUntil)}
          </time>
        </div>
      ) : null}

      {/* Primary collection information (prominent, in the Order ID section). */}
      <div className={order.channel === 'IN_STORE' ? 'grid gap-3' : 'grid gap-3 sm:grid-cols-2'}>
        {order.channel === 'IN_STORE' ? (
          <div className="rounded-xl border border-primary/30 bg-primary/5 px-4 py-3">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Total collected</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">
              {formatMoney(financials.totalCollected)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">In-store sale — amount collected at the counter.</p>
          </div>
        ) : (
          <>
            <div className="rounded-xl border border-primary/30 bg-primary/5 px-4 py-3">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Courier Collectable (COD)</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{formatMoney(codDue)}</p>
              <p className="mt-1 text-xs text-muted-foreground">Amount the courier is expected to collect.</p>
            </div>
            <div className="rounded-xl border border-success/30 bg-success/5 px-4 py-3">
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Collected</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{formatMoney(financials.totalCollected)}</p>
              <p className="mt-1 text-xs text-muted-foreground">Actual amount collected by the courier.</p>
            </div>
          </>
        )}
      </div>

      {/* Spec 7.5: persistent warnings are promoted above the tabs so nobody
          has to hunt for the reason an order is stuck. */}
      {warnings.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-warning" />
          <span className="font-medium">Needs attention</span>
          {warnings.map((warning) => (
            <Badge key={warning} variant="warning">
              {warning}
            </Badge>
          ))}
        </div>
      ) : null}



      <OrderDetailTabs
        user={user}
        order={order}
        isCancelledExchange={isCancelledExchange}
        showCosts={showCosts}
        canManageCourier={canManageCourier}
        can={can}
        requiresEditReason={requiresEditReason}
        canEditOrder={canEditOrder}
        canEditLineItems={canEditLineItems}
        canRecordDelivery={canRecordDelivery}
        canCancelExchange={canCancelExchange}
        catalogueOptions={catalogueOptions}
        returns={returns}
        returnStores={returnStores}
        pendingExchangeReceipts={pendingExchangeReceipts}
        defaultReturnStoreId={defaultReturnStoreId}
        refundPanelEntries={refundPanelEntries}
        exchangeEligibleLines={exchangeEligibleLines}
        lineOutcomeAllocations={lineOutcomeAllocations}
        previousExchangeOrder={previousExchangeOrder}
        createdExchangeOrders={createdExchangeOrders}
        courierOptions={courierOptions}
        providerName={providerName}
        defaultRecipientAddress={defaultRecipientAddress}
        orderEditorLines={orderEditorLines}
        codDue={codDue}
        financials={financials}
        canViewFinancialSummary={canViewFinancialSummary}
        dispatchedCost={dispatchedCost}
        exchangeRelationshipBlocks={exchangeRelationshipBlocks}
        relatedActivity={relatedActivity}
        activityTimeline={activityTimeline}
      />
    </div>
  );
}
