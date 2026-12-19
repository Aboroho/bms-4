import type { Metadata } from 'next';
import Link from 'next/link';
import { AlertTriangle, CalendarDays, Clock, Pencil, Truck } from 'lucide-react';
import { prisma } from '@/lib/db';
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
import { loadOrderDetailPage } from '@/features/orders/server';
import { OrderDetailTabs } from '@/features/orders/ui/components/order-detail-tabs';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const order = await prisma.order.findUnique({ where: { id }, select: { code: true } });
  return { title: order?.code ?? 'Order' };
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
    profitSnapshot,
    canViewFinancialSummary,
    dispatchedCost,
    exchangeRelationshipBlocks,
    relatedActivity,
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
            <span className="font-medium text-foreground">Dispatched</span>{' '}
            <span className="tabular-nums">{order.dispatchedAt ? formatDateTime(order.dispatchedAt) : 'Not dispatched yet'}</span>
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
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge status={order.status} label={internalStatusDisplay} />
            <span className="text-muted-foreground">Courier</span>
            <StatusBadge status={order.courierStatus} />
            <span className="text-muted-foreground">Settlement</span>
            <StatusBadge status={order.settlementStatus} />
            <Badge variant="outline">{order.store.name}</Badge>
            {order.isExchange ? <Badge variant="info">Exchange order</Badge> : null}
            {isCancelledExchange ? <Badge variant="outline">View only</Badge> : null}
            {order.status === 'PARTIALLY_EXCHANGED' ? <Badge variant="warning">Partially exchanged</Badge> : null}
            {order.status === 'EXCHANGED' ? <Badge variant="info">Exchanged</Badge> : null}
            {order.originalOrder ? (
              <Link href={`/orders/${order.originalOrder.id}`} className="text-xs underline">
                from {order.originalOrder.code}
              </Link>
            ) : null}
          </span>
        }
        breadcrumbs={[{ label: 'Orders', href: '/orders' }, { label: order.code }]}
        actions={
          <>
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
            ) : null}
            {order.attentionNeeded && !isCancelledExchange ? <ResolveAttentionButton orderId={order.id} canResolve={canResolveAttention} /> : null}
          </>
        }
      />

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
              {formatMoney(order.collectedAmount ?? order.amountPaid ?? order.customerCollectable)}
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
              <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{formatMoney(order.collectedAmount ?? 0)}</p>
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
        profitSnapshot={profitSnapshot}
        canViewFinancialSummary={canViewFinancialSummary}
        dispatchedCost={dispatchedCost}
        exchangeRelationshipBlocks={exchangeRelationshipBlocks}
        relatedActivity={relatedActivity}
      />
    </div>
  );
}
