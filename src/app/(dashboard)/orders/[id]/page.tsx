import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AlertTriangle, BadgeCheck, Ban, Clock, MapPin, PackageCheck, PackageSearch, Pencil, Phone, ShoppingBag, Truck, Wallet } from 'lucide-react';
import { requirePermission } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Separator } from '@/components/ui/separator';
import { OrderStatusActions } from '@/features/orders/components/status-actions';
import { CourierPanel } from '@/features/courier/components/courier-panel';
import { courierConfigurationSummary, isCourierDemoAllowed } from '@/integrations/courier';
import { ExchangePanel } from '@/features/returns/components/exchange-panel';
import { RefundsPanel } from '@/features/returns/components/refunds-panel';
import { ExchangeHistoryTab } from '@/features/returns/components/exchange-history-tab';
import { getReturnContext, exchangeCoverage, returnsAndExchanges } from '@/features/returns/service';
import { CancelExchangeOrderButton } from '@/features/returns/components/cancel-exchange-order-button';
import { getOrderDetail, stockShortagesFor } from '@/features/orders/service';
import { DomainError } from '@/lib/errors';
import { formatMoney, dec, money } from '@/lib/money';
import { OrderLineEditor } from '@/features/orders/components/order-line-editor';
import { LineOutcomesPanel } from '@/features/orders/components/line-outcomes-panel';
import { ResolveAttentionButton } from '@/features/orders/components/resolve-attention-button';
import { OrderCustomerEditor } from '@/features/orders/components/order-customer-editor';
import { OrderLifecycleActions } from '@/features/orders/components/order-lifecycle-actions';
import { getCatalogueOptions } from '@/features/catalogue/queries';
import { payableAfterAdvance } from '@/features/orders/pricing';
import { formatDateTime } from '@/lib/dates';
import { CopyButton } from '@/components/shared/copy-button';
import { formatPhone } from '@/lib/validation/phone';
import { hasOrderStatusOverride } from '@/lib/permissions';
import { PRE_DISPATCH_STATUSES, RETURN_DELIVERY_STATUS_LABELS, type ReturnDeliveryStatus } from '@/features/orders/status-rules';
import type { OrderInternalStatus } from '@prisma/client';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const order = await prisma.order.findUnique({ where: { id }, select: { code: true } });
  return { title: order?.code ?? 'Order' };
}

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('orders.view');
  const { id } = await params;
  // Fetch first, then translate "missing" into a 404 outside the catch: calling
  // notFound() from inside .catch() renders the 404 UI but leaves the response a 200.
  let order: Awaited<ReturnType<typeof getOrderDetail>>;
  try {
    order = await getOrderDetail(id);
  } catch (error) {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const canChangeStatus =
    user.isAdministrator ||
    ['orders.confirm', 'orders.hold', 'orders.cancel', 'orders.dispatch'].some((permission) => user.permissions.has(permission as never));
  const canOverride = user.isAdministrator || hasOrderStatusOverride(user.permissions);
  const refunded = order.refundedAmount;
  const canManageCourier = user.isAdministrator || user.permissions.has('orders.courier');
  const can = (permission: string) => user.isAdministrator || user.permissions.has(permission as never);
  // Spec 7.7: orders.edit covers ordinary preparation. Once stock has left,
  // money is settled, or a courier parcel is live, details edits also need the
  // dedicated after-dispatch permission and an audited reason.
  const EDITABLE_STATUSES = ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'];
  const hasCourierStatus = order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment);
  const hasDispatchedHistory = hasCourierStatus || Boolean(order.dispatchedAt);
  const requiresEditReason = hasDispatchedHistory || order.settlementStatus === 'SETTLED';
  const requiresAfterDispatchPermission = requiresEditReason || !EDITABLE_STATUSES.includes(order.internalStatus);
  const canEditOrder = user.isAdministrator || (
    can('orders.edit') &&
    (!requiresAfterDispatchPermission || can('orders.edit_after_dispatch'))
  );
  // Courier-booked lines are administrator-only; manually dispatched orders can
  // also be corrected by staff who hold the explicit after-dispatch permission.
  const canEditLineItems = hasCourierStatus ? user.isAdministrator : canEditOrder;
  const canResolveAttention = user.isAdministrator || ['orders.dispatch', 'returns.manage', 'returns.inspect'].some((permission) => user.permissions.has(permission as never));
  const canRecordDelivery = user.isAdministrator || user.permissions.has('orders.dispatch');
  // Use the focused editor for booked orders; the full form is intentionally
  // hidden because it cannot preserve a live courier booking.
  const showFullOrderEdit = canEditOrder && !hasDispatchedHistory;

  // Independent reads: run together to cut order-detail latency without changing behavior.
  const [preOrderAvailable, catalogueOptions, returns, returnStores] = await Promise.all([
    order.internalStatus === 'PRE_ORDER'
      ? stockShortagesFor(order.id, user).then((shortages) => shortages.length === 0)
      : Promise.resolve(false),
    canEditLineItems ? getCatalogueOptions() : Promise.resolve({ categories: [], brands: [] }),
    getReturnContext(order.id),
    prisma.store.findMany({
      where: { isActive: true, ...(user.isAdministrator ? {} : { id: { in: user.storeIds } }) },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ]);

  const exchangeReceiptLinks = [...returns.order.exchangeLinks, ...returns.order.exchangeLinksAsNew];
  const outstandingExchangeGoods = exchangeReceiptLinks
    .filter((link) => link.status !== 'CANCELLED')
    .reduce((total, link) => total + Math.max(0, link.quantity - (link.goodsReceivedQuantity || (link.goodsReceivedAt ? link.quantity : 0))), 0);
  const exchangeGoodsAlreadyReceived = returns.order.exchangeLinksAsNew.some(
    (link) => link.status !== 'CANCELLED' && (link.goodsReceivedQuantity > 0 || Boolean(link.goodsReceivedAt)),
  );
  const internalStatusDisplay = order.internalStatus === 'PRE_ORDER' && preOrderAvailable
    ? 'Pre-order (Available)'
    : ['EXCHANGED', 'PARTIALLY_EXCHANGED'].includes(order.internalStatus) && outstandingExchangeGoods > 0
      ? 'Exchanged — Good Not Received'
      : undefined;
  const defaultReturnStoreId = returnStores.some((store) => store.id === order.store.id)
    ? order.store.id
    : returnStores[0]?.id ?? '';
  // The tabs below keep quantity outcome history, receipt, refunds, and direct exchange links in one place each.
  const returnsView = returnsAndExchanges(returns);
  const coverage = exchangeCoverage(returns);
  const refundPanelEntries = returns.order.refunds.map((refund) => ({
    id: refund.id,
    code: refund.code,
    amount: refund.amount.toFixed(2),
    method: refund.method,
    reasonKind: refund.reasonKind,
    refundDate: refund.refundDate.toISOString(),
    isOverride: refund.isOverride,
    note: refund.note,
    actorName: refund.actorName,
  }));
  const exchangeEligibleLines = returns.lines
    .filter((line) => line.status === 'DELIVERED' && line.returnable > 0)
    .map((line) => ({ id: line.id, productTitle: line.productTitle, variantLabel: line.variantLabel, sku: line.sku, eligible: line.returnable }));
  const skuByLineId = Object.fromEntries(order.lines.map((line) => [line.id, line.sku]));
  const returnDeliveryStatuses = new Set<string>(Object.keys(RETURN_DELIVERY_STATUS_LABELS));
  const orderLinesById = new Map(order.lines.map((line) => [line.id, line]));

  const historyForAllocation = (line: (typeof order.lines)[number]) => {
    const ownHistory = order.statusHistory.filter(
      (event) => event.scope === 'LINE' && event.orderLineId === line.id && returnDeliveryStatuses.has(event.toStatus),
    );
    const events = [...ownHistory];

    // Older split lines may predate inherited-history snapshots. Follow only the
    // parent history that existed when each child allocation was created.
    if (!ownHistory.some((event) => event.toStatus === 'DISPATCHED')) {
      let child = line;
      let parentId = line.sourceOrderLineId;
      const visited = new Set<string>();
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        const parent = orderLinesById.get(parentId);
        if (!parent) break;
        for (const event of order.statusHistory) {
          if (
            event.scope === 'LINE' &&
            event.orderLineId === parent.id &&
            returnDeliveryStatuses.has(event.toStatus) &&
            event.createdAt <= child.createdAt
          ) {
            events.push({ ...event, id: `inherited:${line.id}:${event.id}`, quantity: line.quantity });
          }
        }
        child = parent;
        parentId = parent.sourceOrderLineId;
      }
    }

    if (!events.some((event) => event.toStatus === 'DISPATCHED')) {
      const dispatched = order.statusHistory.find((event) => event.toStatus === 'DISPATCHED' && event.scope === 'ORDER');
      const firstOutcomeAt = events.reduce<Date | null>((first, event) => !first || event.createdAt < first ? event.createdAt : first, null);
      events.push({
        id: `dispatched:${line.id}`,
        fromStatus: null,
        toStatus: 'DISPATCHED',
        scope: 'LINE',
        orderLineId: line.id,
        quantity: line.quantity,
        reason: dispatched?.reason ?? 'Order dispatched',
        note: dispatched?.note ?? null,
        actorName: dispatched?.actorName ?? null,
        createdAt: dispatched?.createdAt ?? order.dispatchedAt ?? firstOutcomeAt ?? line.createdAt,
        isSystem: dispatched?.isSystem ?? true,
      });
    }

    return [...new Map(events.map((event) => [event.id, event])).values()]
      .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id))
      .map((event) => ({
        id: event.id,
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        quantity: event.quantity,
        reason: event.reason,
        note: event.note,
        actorName: event.actorName,
        createdAt: event.createdAt.toISOString(),
      }));
  };

  const lineOutcomeAllocations = order.lines
    .filter((line) => returnDeliveryStatuses.has(line.status))
    .map((line) => {
      const status = line.status as ReturnDeliveryStatus;
      const quantity = line.quantity;
      const availableByTarget: Partial<Record<ReturnDeliveryStatus, number>> = {};

      const activeReturns = returns.order.returnEntries.filter(
        (entry) => entry.orderLineId === line.id && entry.status !== 'CANCELLED',
      );
      const entryReceived = (entry: (typeof activeReturns)[number]) => {
        if (entry.receivedQuantity > 0) return Math.min(entry.quantity, entry.receivedQuantity);
        if (entry.receivedAt && ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED', 'INSPECTED', 'DAMAGED'].includes(entry.status)) {
          return entry.quantity;
        }
        return 0;
      };
      const isLegacyPending = (entry: (typeof activeReturns)[number]) => Boolean(
        entry.receivedAt && entry.receivedQuantity === 0 && ['PENDING_INSPECTION', 'PARTIALLY_INSPECTED'].includes(entry.status),
      );
      const receiveAvailable = activeReturns.reduce((sum, entry) => sum + (
        isLegacyPending(entry)
          ? Math.max(0, entry.quantity - entry.restockedQuantity - entry.damagedQuantity)
          : Math.max(0, entry.quantity - entryReceived(entry))
      ), 0);
      const unreceivedForReversal = activeReturns.reduce((sum, entry) => sum + (
        isLegacyPending(entry) ? 0 : Math.max(0, entry.quantity - entryReceived(entry))
      ), 0);

      switch (status) {
        case 'DISPATCHED':
          availableByTarget.DELIVERED = quantity;
          availableByTarget.RETURN_PROCESSING = quantity;
          availableByTarget.RETURNED = quantity;
          availableByTarget.DAMAGED = quantity;
          break;
        case 'DELIVERED':
          availableByTarget.RETURN_PROCESSING = quantity;
          availableByTarget.RETURNED = quantity;
          availableByTarget.DAMAGED = quantity;
          break;
        case 'RETURN_PROCESSING':
          if (activeReturns.length > 0) {
            availableByTarget.RETURNED = receiveAvailable;
            availableByTarget.DAMAGED = receiveAvailable;
            if (unreceivedForReversal === quantity) availableByTarget.DELIVERED = quantity;
          }
          break;
        case 'EXCHANGE_PROCESSING': {
          const activeLinks = returns.order.exchangeLinks.filter(
            (link) => link.originalLineId === line.id && link.status === 'PROCESSING',
          );
          const link = activeLinks.length === 1 ? activeLinks[0] : null;
          const received = link?.goodsReceivedAt && link.goodsReceivedQuantity === 0
            ? link.quantity
            : link?.goodsReceivedQuantity ?? 0;
          const outstanding = link ? Math.max(0, link.quantity - received) : 0;
          if (link && link.quantity === quantity && outstanding > 0) {
            availableByTarget.EXCHANGED = outstanding;
            availableByTarget.DAMAGED = outstanding;
            availableByTarget.DELIVERED = outstanding;
          }
          break;
        }
        case 'RETURNED':
        case 'EXCHANGED':
          availableByTarget.DELIVERED = Math.min(quantity, line.restockedQuantity);
          break;
      }

      const availableQuantity = Math.max(0, ...Object.values(availableByTarget).map((value) => value ?? 0));
      return {
        id: line.id,
        sku: line.sku,
        variantLabel: line.variantLabel,
        imageUrl: line.imageUrl,
        quantity,
        status,
        availableQuantity,
        availableByTarget,
        history: historyForAllocation(line),
      };
    });
  const previousOrderSnapshot = coverage?.originalOrder ?? returns.order.originalOrder;
  const previousExchangeOrder = previousOrderSnapshot ? {
    id: previousOrderSnapshot.id,
    code: previousOrderSnapshot.code,
    status: previousOrderSnapshot.internalStatus,
    lines: coverage ? coverage.lines.map((link) => {
      const received = link.goodsReceivedAt && link.goodsReceivedQuantity === 0 ? link.quantity : link.goodsReceivedQuantity;
      return {
        id: link.id,
        sku: link.originalLine.sku,
        quantity: link.quantity,
        linkStatus: link.status,
        sourceLineStatus: link.originalLine.status,
        received,
        restocked: link.goodsRestockedQuantity,
        damaged: link.goodsDamagedQuantity,
        outstanding: Math.max(0, link.quantity - received),
      };
    }) : [],
  } : null;
  const createdExchangeOrdersById = new Map<string, {
    id: string;
    code: string;
    status: string;
    lines: Array<{ id: string; sku: string; quantity: number; linkStatus: string; sourceLineStatus: string; received: number; restocked: number; damaged: number; outstanding: number }>;
  }>();
  for (const link of returnsView.exchanges) {
    if (!link.exchangeOrder) continue;
    const item = createdExchangeOrdersById.get(link.exchangeOrder.id) ?? {
      id: link.exchangeOrder.id,
      code: link.exchangeOrder.code,
      status: link.exchangeOrder.internalStatus,
      lines: [],
    };
    item.lines.push({
      id: link.id,
      sku: link.originalLine.sku,
      quantity: link.quantity,
      linkStatus: link.status,
      sourceLineStatus: link.originalLine.status,
      received: link.goodsReceivedQuantity,
      restocked: link.goodsRestockedQuantity,
      damaged: link.goodsDamagedQuantity,
      outstanding: link.goodsOutstandingQuantity,
    });
    createdExchangeOrdersById.set(item.id, item);
  }
  for (const child of order.exchangeOrders) {
    if (!createdExchangeOrdersById.has(child.id)) {
      createdExchangeOrdersById.set(child.id, { id: child.id, code: child.code, status: child.internalStatus, lines: [] });
    }
  }
  const createdExchangeOrders = [...createdExchangeOrdersById.values()];
  const courierOptions = canManageCourier
    ? (await courierConfigurationSummary())
        .filter((entry) => entry.provider.id !== 'manual' && entry.effective)
        .map((entry) => ({ id: entry.provider.id as string, name: entry.provider.name }))
    : [];
  const providerName = order.consignment
    ? ((await courierConfigurationSummary()).find((entry) => entry.provider.id === order.consignment!.provider)?.provider.name ??
      order.consignment.provider)
    : '';
  const defaultRecipientAddress = [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ');
  const editorLinesByStock = new Map<string, {
    id: string; stockItemId: string; sku: string; productTitle: string; variantLabel: string | null; imageUrl: string | null;
    quantity: number; unitPrice: string; listPrice: string; discountType: 'FIXED' | 'PERCENT' | null; discountValue: string | null;
  }>();
  for (const line of order.lines) {
    const existing = editorLinesByStock.get(line.stockItemId);
    const discountType = (line.discountType as 'FIXED' | 'PERCENT' | null) ?? null;
    const lineDiscountValue = line.discountValue?.toString() ?? null;
    if (!existing) {
      editorLinesByStock.set(line.stockItemId, {
        id: line.id, stockItemId: line.stockItemId, sku: line.sku, productTitle: line.productTitle,
        variantLabel: line.variantLabel, imageUrl: line.imageUrl ?? null, quantity: line.quantity,
        unitPrice: line.unitPrice.toString(), listPrice: (line.listPrice ?? line.unitPrice).toString(),
        discountType, discountValue: lineDiscountValue,
      });
    } else {
      existing.quantity += line.quantity;
      if (discountType === 'FIXED' && lineDiscountValue) {
        existing.discountValue = (Number(existing.discountValue ?? 0) + Number(lineDiscountValue)).toFixed(2);
      }
    }
  }
  const orderEditorLines = [...editorLinesByStock.values()];
  /*
   * Money actually kept. Collected is whatever has come in — the advance at
   * booking, or the full amount when the courier reports delivery — minus every
   * refund paid back out. It used to ignore refunds entirely, so an order that
   * had been partly refunded still read as fully collected.
   */
  const collectedGross = order.collectedAmount ?? order.amountPaid ?? (order.courierStatus === 'DELIVERED' ? order.customerCollectable : 0);
  const netCollected = money(dec(collectedGross ?? 0)).minus(dec(order.refundedAmount ?? 0));
  const codDue = payableAfterAdvance({ customerCollectable: order.customerCollectable, amountPaid: order.amountPaid });
  const relatedActivity = [
    ...order.statusHistory.map((entry) => ({
      id: `status:${entry.id}`,
      createdAt: entry.createdAt,
      title: `${entry.scope === 'ORDER' ? 'Order' : entry.scope.toLowerCase()} status${entry.fromStatus ? ` · ${humanize(entry.fromStatus)} →` : ' ·'} ${humanize(entry.toStatus)}`,
      detail: entry.orderLineId
        ? `${entry.quantity ?? '—'} unit(s) · ${skuByLineId[entry.orderLineId] ?? 'line history'}`
        : entry.quantity !== null ? `${entry.quantity} unit(s)` : null,
      reason: entry.reason,
      actorName: entry.actorName,
      isSystem: entry.isSystem,
      source: 'Status history',
    })),
    ...order.deliveries.map((entry) => ({
      id: `delivery:${entry.id}`,
      createdAt: entry.createdAt,
      title: humanize(entry.event),
      detail: entry.detail,
      reason: null,
      actorName: entry.actorName,
      isSystem: entry.isSystem,
      source: 'Delivery log',
    })),
    ...order.activityLogs.map((entry) => ({
      id: `activity:${entry.id}`,
      createdAt: entry.createdAt,
      title: `${humanize(entry.module)} · ${humanize(entry.action)}`,
      detail: [
        entry.entityRef ? `Reference ${entry.entityRef}` : null,
        entry.beforeData ? `Before ${auditSnapshot(entry.beforeData)}` : null,
        entry.afterData ? `After ${auditSnapshot(entry.afterData)}` : null,
      ].filter(Boolean).join(' · ') || null,
      reason: entry.reason,
      actorName: entry.actorName,
      isSystem: entry.isSystem,
      source: 'Activity log',
    })),
  ].sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());

  // The same alarms the list surfaces, spelled out for the detail view.
  const warnings: string[] = [];
  if (order.courierSyncStatus === 'REQUIRED') warnings.push('Courier Sync Required');
  if (order.courierStatus === 'UNKNOWN') warnings.push('Courier conflict');
  if (order.attentionNeeded) warnings.push('Courier delivery outcome needs review');
  // Flag linked exchange quantities whose original goods remain unreceived.
  if (
    order.isExchange &&
    returns.order.exchangeLinksAsNew.some((link) => {
      const received = link.goodsReceivedQuantity || (link.goodsReceivedAt ? link.quantity : 0);
      return link.status !== 'CANCELLED' && link.quantity > received;
    })
  ) warnings.push('Exchanged goods not received');
  if (order.lines.some((line) => line.pendingInspectionQuantity > 0))
    warnings.push('Legacy return disposition pending');

  return (
    <div className="space-y-5">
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
            <StatusBadge status={order.internalStatus} label={internalStatusDisplay} />
            <span className="text-muted-foreground">Courier</span>
            <StatusBadge status={order.courierStatus} />
            <span className="text-muted-foreground">Settlement</span>
            <StatusBadge status={order.settlementStatus} />
            <Badge variant="outline">{order.store.name}</Badge>
            {order.isExchange ? <Badge variant="info">Exchange order</Badge> : null}
            {order.internalStatus === 'PARTIALLY_EXCHANGED' ? <Badge variant="warning">Partially exchanged</Badge> : null}
            {order.internalStatus === 'EXCHANGED' ? <Badge variant="info">Exchanged</Badge> : null}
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
            {!order.isExchange ? (
              <OrderLifecycleActions
                orderId={order.id}
                code={order.code}
                status={order.internalStatus}
                canCancel={can('orders.cancel')}
                canRestore={can('orders.cancel')}
                canDelete={can('orders.delete')}
              />
            ) : null}
            {showFullOrderEdit ? (
              <Button asChild variant="outline" size="sm">
                <Link href={`/orders/${order.id}/edit`}>
                  <Pencil className="size-4" /> Edit order
                </Link>
              </Button>
            ) : null}
            {order.isExchange &&
            can('exchanges.manage') &&
            !exchangeGoodsAlreadyReceived &&
            PRE_DISPATCH_STATUSES.includes(order.internalStatus) ? (
              <CancelExchangeOrderButton exchangeOrderId={order.id} orderCode={order.code} />
            ) : null}
            <OrderStatusActions
              orderId={order.id}
              currentStatus={order.internalStatus}
              version={order.version}
              canOverride={canOverride}
              canChangeStatus={canChangeStatus}
              canOverrideStock={can('orders.stock_override')}
              isExchange={order.isExchange}
            />
            {order.attentionNeeded ? <ResolveAttentionButton orderId={order.id} canResolve={canResolveAttention} /> : null}
          </>
        }
      />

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


      {/*
        The order's dates, promoted to their own band above the tabs. They were
        only ever rendered as small print inside other cards, which is why the
        reported bug was "no date/time showing" — the values were on the page but
        nowhere a reader would look for them. Placed and Created always show;
        each milestone appears only once it happened.
      */}
      <div className="rounded-lg border bg-muted/40 px-3 py-2.5" aria-label="Order timeline">
        <dl className="flex flex-wrap items-start gap-x-6 gap-y-2 text-sm">
          {[
            { label: 'Placed', value: order.orderDate, icon: ShoppingBag },
            { label: 'Created', value: order.createdAt, icon: Clock },
            { label: 'Confirmed', value: order.confirmedAt, icon: BadgeCheck },
            { label: 'Dispatched', value: order.dispatchedAt, icon: Truck },
            { label: 'Delivered', value: order.deliveredAt, icon: PackageCheck },
            { label: 'Cancelled', value: order.cancelledAt, icon: Ban },
          ]
            .filter((entry) => entry.value)
            .map((entry) => {
              const Icon = entry.icon;
              // The most recent milestone is the one that says where the order is
              // now, so it carries the highlight rather than all six competing.
              const isLatest = entry.label === LATEST_STAGE[order.internalStatus];
              return (
                <div key={entry.label} className="flex min-w-0 items-start gap-1.5">
                  <Icon className={isLatest ? 'mt-0.5 size-3.5 shrink-0 text-primary' : 'mt-0.5 size-3.5 shrink-0 text-muted-foreground'} />
                  <div className="min-w-0">
                    <dt className={isLatest ? 'text-[11px] font-semibold uppercase tracking-wide text-primary' : 'text-[11px] uppercase tracking-wide text-muted-foreground'}>
                      {entry.label}
                    </dt>
                    <dd className={isLatest ? 'break-words font-semibold text-foreground' : 'break-words text-foreground/80'}>
                      {formatDateTime(entry.value)}
                    </dd>
                  </div>
                </div>
              );
            })}
        </dl>
      </div>

      <Tabs defaultValue="line-items" className="w-full space-y-4">
        <TabsList className="flex h-auto w-full flex-nowrap justify-start gap-1 overflow-x-auto scrollbar-thin [scrollbar-width:none] sm:flex-wrap sm:overflow-visible sm:[scrollbar-width:thin]">
          <TabsTrigger value="line-items" className="shrink-0 flex-none sm:flex-initial">Line Items</TabsTrigger>
          <TabsTrigger value="customer-courier" className="shrink-0 flex-none sm:flex-initial">Customer &amp; Courier</TabsTrigger>
          <TabsTrigger value="return-delivery" className="shrink-0 flex-none sm:flex-initial">Return &amp; Delivery</TabsTrigger>
          <TabsTrigger value="exchange" className="shrink-0 flex-none sm:flex-initial">Exchange</TabsTrigger>
          <TabsTrigger value="related-activity" className="shrink-0 flex-none sm:flex-initial">Related Activity</TabsTrigger>
          <TabsTrigger value="exchange-history" className="shrink-0 flex-none sm:flex-initial">Exchange History</TabsTrigger>
        </TabsList>

        <TabsContent value="line-items" className="space-y-4">
          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
              <div>
                <CardTitle className="text-base">Line Items</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">Each row is a persisted quantity split; status is shown from that line, not inferred from exchange counters.</p>
              </div>
              <OrderLineEditor
                orderId={order.id}
                version={order.version}
                canEdit={canEditLineItems}
                requiresReason={requiresEditReason}
                storeId={order.storeId}
                inStore={order.channel === 'IN_STORE'}
                deliveryCharge={order.deliveryCharge.toString()}
                orderDiscountType={(order.orderDiscountType as 'FIXED' | 'PERCENT' | null) ?? null}
                orderDiscountValue={order.orderDiscountValue?.toString() ?? null}
                amountPaid={order.amountPaid?.toString() ?? null}
                lines={orderEditorLines}
                categories={catalogueOptions.categories}
                brands={catalogueOptions.brands}
                customer={{
                  name: order.customerName,
                  phone: order.customerPhone ?? '',
                  altPhone: order.customerAltPhone ?? null,
                  address: order.deliveryAddress ?? '',
                  district: order.deliveryDistrict ?? '',
                  upazila: order.deliveryUpazila ?? null,
                  note: order.deliveryNote ?? null,
                }}
                notes={{ internal: order.internalNote ?? null, courier: order.courierNote ?? null }}
              />
            </CardHeader>
            <CardContent className="p-0">
              <ul className="mobile-data-card divide-y md:hidden">
                {order.lines.map((line) => (
                  <li key={line.id} className="flex items-center gap-3 p-3">
                    {line.imageUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={line.imageUrl} alt="" className="size-12 shrink-0 rounded border object-cover" />
                    ) : (
                      <span className="flex size-12 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                        <PackageSearch className="size-4" aria-hidden />
                      </span>
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="break-all font-mono text-sm font-medium">{line.sku}</p>
                      {line.variantLabel ? <p className="break-words text-xs text-muted-foreground">{line.variantLabel}</p> : null}
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <StatusBadge status={line.status} />
                        <Badge variant="outline">Qty {line.quantity}</Badge>
                        {line.splitFromPosition ? <Badge variant="muted">split from line {line.splitFromPosition}</Badge> : null}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableHead className="pl-6">Product image / SKU</TableHead>
                      <TableHead className="text-right">Quantity</TableHead>
                      <TableHead>Persisted line status</TableHead>
                      <TableHead className="pr-6">Quantity history</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {order.lines.map((line) => (
                      <TableRow key={line.id}>
                        <TableCell className="pl-6">
                          <div className="flex items-center gap-2">
                            {line.imageUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={line.imageUrl} alt="" className="size-10 shrink-0 rounded border object-cover" />
                            ) : (
                              <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground"><PackageSearch className="size-4" aria-hidden /></span>
                            )}
                            <div className="min-w-0">
                              <p className="break-all font-mono text-sm font-medium">{line.sku}</p>
                              {line.variantLabel ? <p className="text-xs text-muted-foreground">{line.variantLabel}</p> : null}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{line.quantity}</TableCell>
                        <TableCell><StatusBadge status={line.status} /></TableCell>
                        <TableCell className="pr-6 text-xs text-muted-foreground">
                          {line.splitFromPosition ? `Split from line ${line.splitFromPosition}` : 'Original quantity'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.8fr)]">
            <Card>
              <CardHeader><CardTitle className="text-base">Financial Summary</CardTitle></CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                {[
                  ['Goods at list price', formatMoney(order.grossAmount)],
                  ['Line discounts', `−${formatMoney(order.lineDiscountTotal)}`],
                  ['Order discount', `−${formatMoney(order.orderDiscountAmount)}`],
                  ['Delivery', `+${formatMoney(order.deliveryCharge)}`],
                ].map(([label, value]) => (
                  <div key={label} className="flex justify-between gap-3">
                    <span className="text-muted-foreground">{label}</span>
                    <span className="tabular-nums">{value}</span>
                  </div>
                ))}
                <div className="flex justify-between gap-3 border-t pt-1.5 font-semibold">
                  <span>Customer pays</span><span className="tabular-nums">{formatMoney(order.customerCollectable)}</span>
                </div>
                <div className="flex justify-between gap-3 text-muted-foreground">
                  <span>Paid so far</span><span className="tabular-nums">−{formatMoney(collectedGross)}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Still to collect</span>
                  <span className="tabular-nums font-medium">{formatMoney(order.customerCollectable.minus(collectedGross))}</span>
                </div>
                {dec(order.refundedAmount ?? 0).greaterThan(0) ? (
                  <div className="flex justify-between gap-3 text-warning-foreground dark:text-warning">
                    <span>Refunded</span><span className="tabular-nums">{formatMoney(order.refundedAmount)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between gap-3 border-t pt-1.5 font-semibold">
                  <span>Net collected</span><span className="tabular-nums">{formatMoney(netCollected)}</span>
                </div>
                <div className="mt-2 rounded-md bg-muted/40 p-2 text-xs">
                  <p>Delivery charge · {formatMoney(order.deliveryCharge)}</p>
                  <p>Order discount · {order.orderDiscountType === 'PERCENT'
                    ? `${order.orderDiscountValue?.toString() ?? '0'}% · ${formatMoney(order.orderDiscountAmount)}`
                    : formatMoney(order.orderDiscountAmount)}</p>
                  <p className="mt-1 text-muted-foreground">Change the delivery charge or order discount through Edit items; totals recalculate on save.</p>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-base">Payment &amp; settlement</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <Row label="Items gross" value={formatMoney(order.grossAmount)} />
                <Row label="Line discounts" value={`−${formatMoney(order.lineDiscountTotal)}`} />
                {order.orderDiscountAmount.greaterThan(0) ? <Row label="Order discount" value={`−${formatMoney(order.orderDiscountAmount)}`} /> : null}
                <Row label="Delivery charge" value={formatMoney(order.deliveryCharge)} />
                <Separator />
                <Row label="Customer pays" value={formatMoney(order.customerCollectable)} strong />
                <Row label="Collected" value={formatMoney(order.collectedAmount ?? order.amountPaid)} />
                <div className="rounded-md border border-primary/30 bg-primary/5 px-2.5 py-2">
                  <p className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Courier collects</span>
                    <span className="text-base font-semibold tabular-nums">{formatMoney(codDue)}</span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {dec(order.amountPaid ?? 0).greaterThan(0)
                      ? `Customer pays ${formatMoney(order.customerCollectable)} less the ${formatMoney(order.amountPaid)} advance already received.`
                      : 'The full customer payable amount, collected on delivery.'}
                    {order.courierStatus === 'NOT_BOOKED' ? ' Not yet booked with a courier.' : ''}
                  </p>
                </div>
                {refunded.greaterThan(0) ? <Row label="Refunded" value={`−${formatMoney(refunded)}`} /> : null}
                {showCosts && order.courierDeductionDelivery ? <Row label="Courier deducted delivery" value={formatMoney(order.courierDeductionDelivery)} /> : null}
                <p className="pt-1 text-[11px] text-muted-foreground">Refund records are managed once in Customer &amp; Courier. Refunds cannot exceed collected money without an audited override.</p>
                {order.paymentAssociations.length > 0 ? (
                  <div className="space-y-1 border-t pt-1.5">
                    {order.paymentAssociations.map((association) => (
                      <div key={association.id} className="text-[11px]">
                        <p className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-1">
                            <Link href={`/payments/${association.courierPayment.id}`} className="font-mono underline-offset-2 hover:underline">{association.courierPayment.paymentId}</Link>
                            <CopyButton value={association.courierPayment.paymentId} label="Courier payment ID" />
                          </span>
                          <span className="tabular-nums">{formatMoney(association.amount)}</span>
                        </p>
                        <p className="text-muted-foreground">
                          Payment {association.courierPayment.paymentId} · {Number(association.allocatedDeduction) > 0
                            ? `charges ${formatMoney(association.allocatedDeduction)} allocated`
                            : 'no allocated charges'}
                        </p>
                      </div>
                    ))}
                  </div>
                ) : order.settlementStatus !== 'NOT_APPLICABLE' ? (
                  <p className="border-t pt-1.5 text-[11px] text-muted-foreground">Not yet matched to a courier payment. Settlement stays UNSETTLED until it is.</p>
                ) : null}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="customer-courier" className="space-y-4">
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="space-y-2 rounded-lg border bg-card p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium uppercase text-muted-foreground">Customer</p>
                <OrderCustomerEditor
                  orderId={order.id}
                  version={order.version}
                  canEdit={canEditOrder}
                  customer={{
                    name: order.customerName,
                    phone: order.customerPhone ?? '',
                    altPhone: order.customerAltPhone ?? '',
                    address: order.deliveryAddress ?? '',
                    district: order.deliveryDistrict ?? '',
                    upazila: order.deliveryUpazila ?? '',
                    note: order.deliveryNote ?? '',
                  }}
                  notes={{ internal: order.internalNote ?? null, courier: order.courierNote ?? null }}
                  requiresReason={requiresEditReason}
                  deliveryCharge={order.deliveryCharge.toString()}
                  orderDiscountType={(order.orderDiscountType as 'FIXED' | 'PERCENT' | null) ?? null}
                  orderDiscountValue={order.orderDiscountValue?.toString() ?? null}
                  lines={orderEditorLines.map((line) => ({
                    stockItemId: line.stockItemId,
                    quantity: line.quantity,
                    unitPrice: line.unitPrice,
                    discountType: line.discountType,
                    discountValue: line.discountValue,
                  }))}
                />
              </div>
              <p className="font-medium">{order.customerName}</p>
              <p className="flex items-center gap-1.5 text-muted-foreground">
                <Phone className="size-3.5" /> {formatPhone(order.customerPhone)}
                {order.customerAltPhone ? <span className="text-xs">· alt {formatPhone(order.customerAltPhone)}</span> : null}
              </p>
              {order.customerId ? <Link href={`/customers/${order.customerId}`} className="text-xs underline">Open customer record</Link> : null}
            </div>
            <div className="space-y-2 rounded-lg border bg-card p-3 text-sm">
              <p className="text-xs font-medium uppercase text-muted-foreground">Delivery details</p>
              <p className="flex items-start gap-1.5">
                <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <span>{order.deliveryAddress}<br />{[order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ')}</span>
              </p>
              {order.deliveryNote ? <p className="text-xs text-muted-foreground">Note: {order.deliveryNote}</p> : null}
              {order.courierNote ? <p className="text-xs text-muted-foreground">Courier note: {order.courierNote}</p> : null}
              <p className="text-xs text-muted-foreground">Channel · {order.channel.replaceAll('_', ' ').toLowerCase()}</p>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            {[
              ['Internal', order.internalStatus, <ShoppingBag key="internal" className="size-3.5" />],
              ['Courier', order.courierStatus, <Truck key="courier" className="size-3.5" />],
              ['Settlement', order.settlementStatus, <Wallet key="settlement" className="size-3.5" />],
            ].map(([label, status, icon]) => (
              <div key={String(label)} className="flex items-center justify-between gap-2 rounded-lg border bg-card p-3 text-sm">
                <span className="flex items-center gap-1.5 text-muted-foreground">{icon}{label}</span>
                <StatusBadge status={String(status)} />
              </div>
            ))}
          </div>

          {!canManageCourier && order.consignment ? (
            <div className="space-y-2 rounded-lg border bg-card p-3 text-sm">
              <p className="flex items-center justify-between gap-2"><span className="font-medium">{order.consignment.provider}</span><StatusBadge status={order.consignment.status} /></p>
              <p className="flex flex-wrap items-center gap-1 font-mono text-xs text-muted-foreground">
                <span>{order.consignment.consignmentId ?? 'no id'}</span><CopyButton value={order.consignment.consignmentId} label="Consignment ID" />
                <span>·</span><span>{order.consignment.trackingCode ?? 'no tracking code'}</span><CopyButton value={order.consignment.trackingCode} label="Tracking code" />
              </p>
              <Row label="COD amount" value={formatMoney(order.consignment.codAmount)} />
              <Row label="Submitted" value={formatDateTime(order.consignment.submittedAt)} />
            </div>
          ) : null}

          {canManageCourier ? (
            <CourierPanel
              orderId={order.id}
              orderCode={order.code}
              orderConfirmed={order.internalStatus === 'CONFIRMED'}
              courierStatus={order.courierStatus}
              internalStatus={order.internalStatus}
              consignment={order.consignment ? {
                provider: order.consignment.provider,
                providerName,
                trackingCode: order.consignment.trackingCode,
                consignmentId: order.consignment.consignmentId,
                trackingUrl: order.consignment.trackingUrl,
                status: order.consignment.status,
                cancelledAt: order.consignment.cancelledAt?.toISOString() ?? null,
                submittedAt: order.consignment.submittedAt.toISOString(),
                note: order.consignment.note,
                codAmount: order.consignment.codAmount.toFixed(2),
              } : null}
              defaults={{ recipientName: order.customerName, recipientPhone: order.customerPhone ?? '', recipientAddress: defaultRecipientAddress, codAmount: codDue.toFixed(2) }}
              providerOptions={courierOptions}
              demoAllowed={isCourierDemoAllowed()}
              canBook={canManageCourier}
              canSync={canManageCourier}
            />
          ) : null}

          <RefundsPanel
            orderId={order.id}
            refunds={refundPanelEntries}
            paid={returns.paid.toFixed(2)}
            refunded={order.refundedAmount.toFixed(2)}
            refundable={returns.refundable.toFixed(2)}
            canRecordRefund={can('refunds.record')}
            canOverrideRefund={can('refunds.override')}
            canRefundOrder={returns.canRefund}
          />
        </TabsContent>

        <TabsContent value="return-delivery" className="space-y-4">
          <LineOutcomesPanel
            orderId={order.id}
            version={order.version}
            allocations={lineOutcomeAllocations}
            canRecordDelivery={canRecordDelivery}
            canManageReturns={can('returns.manage')}
            canManageExchanges={can('exchanges.manage')}
            stores={returnStores}
            defaultStoreId={defaultReturnStoreId}
          />
        </TabsContent>

        <TabsContent value="exchange" className="space-y-4">
          <ExchangePanel
            orderId={order.id}
            orderCode={order.code}
            lines={exchangeEligibleLines}
            canStartExchange={returns.canExchange && can('exchanges.manage') && can('orders.create')}
          />
        </TabsContent>

        <TabsContent value="related-activity" className="space-y-2">
          {relatedActivity.length === 0 ? (
            <p className="rounded-lg border bg-card p-6 text-center text-sm text-muted-foreground">No audited activity is recorded for this order yet.</p>
          ) : relatedActivity.map((event) => (
            <div key={event.id} className="rounded-md border bg-card px-3 py-2 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="font-medium">{event.title}</p>
                <p className="text-right text-muted-foreground">{event.actorName ?? 'System'} · {formatDateTime(event.createdAt)}</p>
              </div>
              {event.detail ? <p className="mt-1 break-words text-muted-foreground">{event.detail}</p> : null}
              {event.reason ? <p className="mt-1 break-words">Reason: {event.reason}</p> : null}
              <Badge variant="outline" className="mt-1 text-[10px]">{event.source}{event.isSystem ? ' · system' : ''}</Badge>
            </div>
          ))}
        </TabsContent>

        <TabsContent value="exchange-history" className="space-y-4">
          <ExchangeHistoryTab previousOrder={previousExchangeOrder} createdOrders={createdExchangeOrders} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/**
 * Which milestone the order's status says is the current one. Used only to pick
 * a single date to highlight in the timeline band — a list where every entry is
 * emphasised is the same as a list where none is.
 */
const LATEST_STAGE: Partial<Record<OrderInternalStatus, string>> = {
  PENDING: 'Placed',
  PRE_ORDER: 'Placed',
  ON_HOLD: 'Placed',
  CONFIRMED: 'Confirmed',
  READY_TO_DISPATCH: 'Confirmed',
  DISPATCHED: 'Dispatched',
  DELIVERED: 'Delivered',
  PARTIALLY_DELIVERED: 'Delivered',
  RETURN_PROCESSING: 'Delivered',
  RETURNED: 'Dispatched',
  DAMAGED: 'Dispatched',
  EXCHANGED: 'Delivered',
  PARTIALLY_EXCHANGED: 'Delivered',
  EXCHANGE_PROCESSING: 'Delivered',
  CANCELLED: 'Cancelled',
};

function humanize(status: string) {
  return status
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/(^|\s)\S/g, (char) => char.toUpperCase());
}

function auditSnapshot(value: unknown): string {
  try {
    const serialized = JSON.stringify(value);
    if (!serialized || serialized === '{}' || serialized === '[]') return '—';
    return serialized.length > 500 ? `${serialized.slice(0, 497)}…` : serialized;
  } catch {
    return '—';
  }
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? 'font-semibold' : ''}`}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
