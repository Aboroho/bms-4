import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, CalendarDays, Clock, Truck } from 'lucide-react';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { OrderActionBar } from '@/features/orders/ui/components/order-action-bar';
import { OrderLabelBadges } from '@/features/orders/ui/components/order-label-badges';
import { formatMoney } from '@/lib/money';
import { formatDate, formatDateTime } from '@/lib/dates';
import { CopyButton } from '@/components/shared/copy-button';
import { PRE_DISPATCH_STATUSES } from '@/features/orders/shared';
import { getOrderTitle, loadOrderDetailPage } from '@/features/orders/server';
import { orderHasCommunicationHistory } from '@/features/communications/server';
import { OrderCommunicationHistoryTab } from '@/features/communications/ui/components/order-communication-history-tab';
import { OrderDetailTabs } from '@/features/orders/ui/components/order-detail-tabs';
import { ChangeOrderCodeButton } from '@/features/orders/ui/components/change-order-code-button';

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
    permittedStatusTargets,
    canViewProducts,
    productHrefByLineId,
    canOverride,
    canManageCourier,
    canDispatch,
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
    canStartReturn,
    canReceiveReturn,
    lineOutcomePermissions,
    canCancelExchange,
    canViewExchanges,
    canStartExchange,
    showFullOrderEdit,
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
  /*
   * Communication history (Meta messaging) for this order, from the stores the
   * viewer may read. The tab only appears when there is captured history —
   * the order page's existing tabs are untouched otherwise.
   *
   * Only EXISTENCE is probed here (one conversation id). The conversations,
   * messages and attachments themselves load when the tab is opened, via
   * `OrderCommunicationHistoryTab` and its server action, so an order page
   * whose Communication tab is never opened no longer pays for them.
   */
  const hasCommunication = await orderHasCommunicationHistory(user, id).catch(() => false);
  /*
   * The lifecycle actions gate: a cancelled exchange is read-only except for an
   * administrator deleting it.
   */
  const showLifecycleActions = !order.isExchange || (isCancelledExchange && user.isSuperAdmin);
  // Cancelling an exchange replacement needs the granular exchange cancellation
  // permission plus order cancellation, both in the store that owns the order.
  const showCancelExchangeAction =
    order.isExchange &&
    !isCancelledExchange &&
    canViewExchanges &&
    canCancelExchange &&
    !exchangeGoodsAlreadyReceived &&
    (PRE_DISPATCH_STATUSES.includes(order.status) || (order.status === 'CANCELLED' && hasPendingExchangeLinksAsNew));
  return (
    <div className="space-y-5">
      <PageHeader
        title={
          /*
           * The order code sits beside its own copy button: staff read it down the
           * phone, and it is the key everything else on this page is about.
           */
          <span className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <span className="min-w-0 break-all">{order.code}</span>
            <CopyButton value={order.code} label="Order code" srLabel={`Copy order code ${order.code}`} className="shrink-0" />
            {/* Dedicated permission, pre-dispatch only; the server re-checks both. */}
            {can('orders.change_code') && PRE_DISPATCH_STATUSES.includes(order.status) && !order.dispatchedAt ? (
              <ChangeOrderCodeButton orderId={order.id} code={order.code} version={order.version} />
            ) : null}
          </span>
        }
        description={
          /*
           * Header hierarchy: timestamps sit directly under the order number,
           * then the labelled status facts. Settlement status is financial
           * information and lives only inside the Financial summary tab.
           */
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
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
          </div>
        }
        breadcrumbs={[{ label: 'Orders', href: '/orders' }, { label: order.code }]}
      />

      {/* Order → labels → actions: the order's labels sit immediately above
          the action bar (the label dialog itself stays in the bar's menu). */}
      {orderLabels.length > 0 ? <OrderLabelBadges labels={orderLabels} /> : null}

      {/*
        The single order-level action bar: courier booking, physical dispatch,
        the status workflow and the overflow menu of secondary operations all
        live here. Every server action behind it keeps its own validation.
      */}
      <OrderActionBar
        orderId={order.id}
        orderCode={order.code}
        status={order.status}
        version={order.version}
        isExchange={order.isExchange}
        isCancelledExchange={isCancelledExchange}
        booked={order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment)}
        consignmentCancelled={Boolean(order.consignment?.cancelledAt) || order.courierStatus === 'CANCELLED'}
        hasLiveConsignment={Boolean(order.consignment) && !order.consignment?.cancelledAt && order.courierStatus !== 'CANCELLED'}
        canManageCourier={canManageCourier}
        canDispatch={canDispatch}
        canChangeStatus={canChangeStatus}
        permittedStatusTargets={permittedStatusTargets}
        canOverride={canOverride}
        bookingDefaults={{
          recipientName: order.customerName,
          recipientPhone: order.customerPhone ?? '',
          recipientAddress: defaultRecipientAddress,
          codAmount: codDue.toFixed(2),
        }}
        providerOptions={courierOptions}
        showEditOrder={showFullOrderEdit}
        canPrintInvoice={canPrintInvoice}
        courierLabelUnavailableReason={courierLabelUnavailableReason}
        attentionNeeded={order.attentionNeeded}
        canResolveAttention={canResolveAttention}
        showLifecycleActions={showLifecycleActions}
        canCancel={!order.isExchange && can('orders.cancel')}
        canRestore={!order.isExchange && can('orders.cancel')}
        canDelete={order.isExchange ? user.isSuperAdmin : can('orders.delete')}
        showCancelExchangeAction={showCancelExchangeAction}
        canManageOrderLabels={canManageOrderLabels}
        orderLabels={orderLabels}
        canEditNotes={canEditOrder}
        internalNote={order.internalNote}
        courierNote={order.courierNote}
        isInStore={order.channel === 'IN_STORE'}
      />

      {order.holdUntil ? (
        <div className="flex min-w-0 items-center gap-2 rounded-xl border border-info/30 bg-info/5 px-4 py-3 text-sm">
          <CalendarDays className="size-4 shrink-0 text-info" aria-hidden="true" />
          <span className="font-medium text-muted-foreground">Hold until</span>
          <time className="min-w-0 break-words font-semibold tabular-nums text-foreground" dateTime={order.holdUntil.toISOString()}>
            {formatDate(order.holdUntil)}
          </time>
        </div>
      ) : null}

      {/*
        Primary collection information: one compact horizontal row. In-store
        sales keep their single Total collected figure; courier orders show COD
        expected and amount collected side by side in small, tabular figures —
        the full breakdown lives in the Financial summary tab.
      */}
      {order.channel === 'IN_STORE' ? (
        <p data-order-collection-row className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
          <span className="font-medium text-muted-foreground">Total collected</span>
          <span className="font-semibold tabular-nums text-foreground">{formatMoney(financials.totalCollected)}</span>
        </p>
      ) : (
        <p data-order-collection-row className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 text-sm">
          <span className="inline-flex items-baseline gap-2">
            <span className="font-medium text-muted-foreground">COD due</span>
            <span className="text-base font-semibold tabular-nums text-foreground">{formatMoney(codDue)}</span>
          </span>
          <span aria-hidden="true" className="text-muted-foreground">·</span>
          <span className="inline-flex items-baseline gap-2">
            <span className="font-medium text-muted-foreground">Collected</span>
            <span className="text-base font-semibold tabular-nums text-foreground">{formatMoney(financials.totalCollected)}</span>
          </span>
        </p>
      )}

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
        canViewProducts={canViewProducts}
        productHrefByLineId={productHrefByLineId}
        isCancelledExchange={isCancelledExchange}
        showCosts={showCosts}
        canManageCourier={canManageCourier}
        can={can}
        requiresEditReason={requiresEditReason}
        canEditOrder={canEditOrder}
        canEditLineItems={canEditLineItems}
        canRecordDelivery={canRecordDelivery}
        canStartReturn={canStartReturn}
        canReceiveReturn={canReceiveReturn}
        lineOutcomePermissions={lineOutcomePermissions}
        canCancelExchange={canCancelExchange}
        canViewExchanges={canViewExchanges}
        canStartExchange={canStartExchange}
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
        communication={
          hasCommunication ? (
            <OrderCommunicationHistoryTab orderId={id} openChatFrom={`/orders/${id}`} />
          ) : undefined
        }
      />
    </div>
  );
}
