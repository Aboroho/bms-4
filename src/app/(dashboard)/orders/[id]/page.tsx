import type { Metadata } from 'next';
import type { OrderLineStatus } from '@prisma/client';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AlertTriangle, ArrowRight, BadgeCheck, Ban, CalendarDays, Clock, MapPin, PackageCheck, PackageSearch, Pencil, Phone, ShoppingBag, Truck } from 'lucide-react';
import { canAccessStore, requirePermission } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { PageHeader } from '@/components/shared/page-header';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Separator } from '@/components/ui/separator';
import { OrderStatusActions } from '@/features/orders/components/status-actions';
import { canResolveDeliveryAttention } from '@/features/orders/permissions';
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
import { computeOrderProfitSnapshot } from '@/features/orders/profit';
import { OrderLineEditor } from '@/features/orders/components/order-line-editor';
import { LineOutcomesPanel } from '@/features/orders/components/line-outcomes-panel';
import { ResolveAttentionButton } from '@/features/orders/components/resolve-attention-button';
import { OrderCustomerEditor } from '@/features/orders/components/order-customer-editor';
import { OrderLifecycleActions } from '@/features/orders/components/order-lifecycle-actions';
import { OrderLabelManager } from '@/features/orders/components/order-label-manager';
import { CourierDeliveryChargeEditor } from '@/features/payments/components/courier-delivery-charge-editor';
import { fromPrismaOrderLabelType } from '@/features/orders/order-labels';
import type { OrderLabelDisplay } from '@/features/orders/components/order-label-badges';
import { getCatalogueOptions } from '@/features/catalogue/queries';
import { payableAfterAdvance } from '@/features/orders/pricing';
import { formatDate, formatDateTime } from '@/lib/dates';
import { CopyButton } from '@/components/shared/copy-button';
import { formatPhone } from '@/lib/validation/phone';
import { hasOrderStatusOverride } from '@/lib/permissions';
import { InvoicePrintButton } from '@/features/pos/components/invoice-print-button';
import { POST_DISPATCH_ORDER_STATUSES, PRE_DISPATCH_STATUSES, RETURN_DELIVERY_STATUS_LABELS, type ReturnDeliveryStatus } from '@/features/orders/status-rules';
import type { OrderStatus } from '@prisma/client';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const order = await prisma.order.findUnique({ where: { id }, select: { code: true } });
  return { title: order?.code ?? 'Order' };
}

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('orders.view');
  const { id } = await params;
  // Store access is checked from PostgreSQL before the cache-backed projection,
  // so a cached order can never become an authorization source.
  const access = await prisma.order.findUnique({ where: { id }, select: { storeId: true } });
  if (!access || !canAccessStore(user, access.storeId)) notFound();
  // Fetch first, then translate "missing" into a 404 outside the catch: calling
  // notFound() from inside .catch() renders the 404 UI but leaves the response a 200.
  let order: Awaited<ReturnType<typeof getOrderDetail>>;
  try {
    order = await getOrderDetail(id);
  } catch (error) {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
  const isCancelledExchange = order.isExchange && order.status === 'CANCELLED';
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const canChangeStatus =
    !isCancelledExchange && (
      user.isAdministrator ||
      ['orders.confirm', 'orders.hold', 'orders.cancel', 'orders.mark_dispatched', 'orders.book_courier'].some((permission) => user.permissions.has(permission as never))
    );
  const canOverride = user.isAdministrator || hasOrderStatusOverride(user.permissions);
  const canManageCourier = !isCancelledExchange && (user.isAdministrator || user.permissions.has('orders.courier'));
  const canPrintInvoice = user.isAdministrator || user.permissions.has('invoices.print');
  const courierLabelUnavailableReason = order.cancelledAt || order.status === 'CANCELLED'
    ? 'Cancelled orders cannot be printed as courier labels.'
    : !['READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED'].includes(order.status)
      ? 'Courier labels are available only for Ready to dispatch, Packaged, or Dispatched orders.'
      : !order.consignment
        ? 'Book the courier and save a consignment ID before printing a label.'
        : order.consignment.cancelledAt || order.courierStatus === 'CANCELLED'
          ? 'This courier consignment was cancelled; book an active consignment before printing.'
          : !order.consignment.consignmentId?.trim()
            ? 'This order has no saved consignment ID. Save one before printing a label.'
            : null;
  const can = (permission: string) => user.isAdministrator || user.permissions.has(permission as never);
  const canManageOrderLabels = can('orders.labels.manage');
  const canEditCourierDeliveryCharge = order.channel !== 'IN_STORE'
    && can('payments.match')
    && order.paymentAssociations.every((association) =>
      association.courierPayment?.accountingStatus !== 'ACCOUNTED' && association.inStorePayment?.accountingStatus !== 'ACCOUNTED',
    );
  const orderLabels: OrderLabelDisplay[] = order.labels.map((label) => ({
    id: label.id,
    text: label.text,
    type: fromPrismaOrderLabelType(label.type),
    source: label.source,
  }));
  // Spec 7.7: orders.edit covers ordinary preparation. Once stock has left,
  // money is settled, or a courier parcel is live, details edits also need the
  // dedicated after-dispatch permission and an audited reason.
  const EDITABLE_STATUSES = ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'];
  const hasCourierStatus = order.courierStatus !== 'NOT_BOOKED' || Boolean(order.consignment);
  const hasDispatchedHistory = hasCourierStatus || Boolean(order.dispatchedAt);
  const requiresEditReason =
    hasDispatchedHistory || order.settlementStatus === 'SETTLED' || !EDITABLE_STATUSES.includes(order.status);
  const requiresAfterDispatchPermission = requiresEditReason;
  const canEditOrder = !isCancelledExchange && (user.isAdministrator || (
    can('orders.edit') &&
    (!requiresAfterDispatchPermission || can('orders.edit_after_dispatch'))
  ));
  // Courier-booked lines are administrator-only; manually dispatched orders can
  // also be corrected by staff who hold the explicit after-dispatch permission.
  const canEditLineItems = !isCancelledExchange && (hasCourierStatus ? user.isAdministrator : canEditOrder);
  const canResolveAttention = !isCancelledExchange && (user.isAdministrator || canResolveDeliveryAttention(user.permissions));
  const canRecordDelivery = !isCancelledExchange && (user.isAdministrator || user.permissions.has('returns.delivery_result'));
  // Use the focused editor for booked orders; the full form is intentionally
  // hidden because it cannot preserve a live courier booking.
  const showFullOrderEdit = canEditOrder && !hasDispatchedHistory;

  // Independent reads: run together to cut order-detail latency without changing behavior.
  const [preOrderAvailable, catalogueOptions, returns] = await Promise.all([
    order.status === 'PRE_ORDER'
      ? stockShortagesFor(order.id, user).then((shortages) => shortages.length === 0)
      : Promise.resolve(false),
    canEditLineItems ? getCatalogueOptions() : Promise.resolve({ categories: [], brands: [] }),
    getReturnContext(order.id, user),
  ]);
  const returnStores = [{ id: order.store.id, name: order.store.name }];

  // Exchange goods can be routed to a different receiving store than the
  // original order's store, so show the name for each link's actual transit store.
  const pendingExchangeLinks = returns.order.exchangeLinks.filter((link) => link.status === 'PROCESSING');
  const pendingReceiptStoreIds = [...new Set(
    pendingExchangeLinks.map((link) => link.transitStoreId ?? order.store.id),
  )];
  const pendingReceiptStores = pendingReceiptStoreIds.length > 0
    ? await prisma.store.findMany({ where: { id: { in: pendingReceiptStoreIds } }, select: { id: true, name: true } })
    : [];
  const pendingReceiptStoreNames = new Map(pendingReceiptStores.map((store) => [store.id, store.name]));

  // Under the current policy a link's status alone says whether the goods landed:
  // PROCESSING means the units are still owed, EXCHANGED means they were received.
  const exchangeReceiptLinks = [...returns.order.exchangeLinks, ...returns.order.exchangeLinksAsNew];
  const outstandingExchangeGoods = exchangeReceiptLinks
    .filter((link) => link.status !== 'CANCELLED')
    .reduce((total, link) => total + (link.status === 'EXCHANGED' ? 0 : link.quantity), 0);
  const exchangeGoodsAlreadyReceived = returns.order.exchangeLinksAsNew.some(
    (link) => link.status === 'EXCHANGED',
  );
  const hasPendingExchangeLinksAsNew = returns.order.exchangeLinksAsNew.some((link) => link.status === 'PROCESSING');
  const pendingExchangeReceipts = pendingExchangeLinks.map((link) => {
    const storeId = link.transitStoreId ?? order.store.id;
    const canReceive = Boolean(
      !isCancelledExchange &&
      link.exchangeOrder &&
      can('exchanges.manage') &&
      (user.isAdministrator || (user.storeIds.includes(storeId) && user.storeIds.includes(link.exchangeOrder.storeId)))
    );
    return {
      id: link.id,
      originalLineId: link.originalLineId,
      exchangeOrderCode: link.exchangeOrder?.code ?? 'Replacement order',
      productTitle: link.originalLine?.productTitle ?? 'Original item',
      variantLabel: link.originalLine?.variantLabel ?? null,
      sku: link.originalLine?.sku ?? 'SKU unavailable',
      quantity: link.quantity,
      storeId,
      storeName: pendingReceiptStoreNames.get(storeId) ?? order.store.name,
      canReceive,
    };
  });
  const internalStatusDisplay = order.status === 'PRE_ORDER' && preOrderAvailable
    ? 'Pre-order (Available)'
    : ['EXCHANGED', 'PARTIALLY_EXCHANGED'].includes(order.status) && outstandingExchangeGoods > 0
      ? 'Exchanged — Good Not Received'
      : undefined;
  const defaultReturnStoreId = order.store.id;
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

  /*
   * Dispatch is recorded on the order, not on each line, so the return/delivery
   * panel treats the lines of a dispatched parcel as shipped-but-unsettled. A
   * directly recorded courier return is final only after receipt and inspection
   * are confirmed in the action dialog and the service posts the stock movement.
   */
  const undeliveredLineStatuses: OrderLineStatus[] = ['PENDING', 'CONFIRMED', 'READY_TO_DISPATCH'];
  // Any order that has been dispatched still carries at least one parcel fact
  // that the lines have not settled (a header of DISPATCHED, MIXED, PD processing…).
  const orderIsDispatched = POST_DISPATCH_ORDER_STATUSES.includes(order.status);
  const lineOutcomeAllocations = order.lines
    .filter((line) => returnDeliveryStatuses.has(line.status) || (orderIsDispatched && undeliveredLineStatuses.includes(line.status)))
    .map((line) => {
      const status = (orderIsDispatched && undeliveredLineStatuses.includes(line.status) ? 'DISPATCHED' : line.status) as ReturnDeliveryStatus;
      const quantity = line.quantity;
      const availableByTarget: Partial<Record<ReturnDeliveryStatus, number>> = {};
      void undeliveredLineStatuses;

      // Return receipt is one step now: an entry is either still expected
      // (RETURN_PROCESSING) or already received into stock. There is no
      // inspection stage, so the outstanding units are simply the in-transit ones.
      const activeReturns = returns.order.returnEntries.filter(
        (entry) => entry.orderLineId === line.id && entry.status !== 'CANCELLED',
      );
      const receiveAvailable = activeReturns
        .filter((entry) => entry.status === 'RETURN_PROCESSING')
        .reduce((sum, entry) => sum + entry.quantity, 0);
      const unreceivedForReversal = receiveAvailable;
      let exchangeReceipt: {
        exchangeLinkId: string;
        exchangeOrderCode: string;
        productTitle: string;
        variantLabel: string | null;
        sku: string;
        quantity: number;
        storeId: string;
        storeName: string;
        canReceive: boolean;
      } | null = null;

      switch (status) {
        case 'DISPATCHED':
          availableByTarget.DELIVERED = quantity;
          availableByTarget.RETURN_PROCESSING = quantity;
          availableByTarget.RETURNED = quantity;
          break;
        case 'DELIVERED':
          availableByTarget.RETURN_PROCESSING = quantity;
          break;
        case 'RETURN_PROCESSING':
          if (activeReturns.length > 0) {
            availableByTarget.RETURNED = receiveAvailable;
            availableByTarget.DAMAGED = receiveAvailable;
            availableByTarget.LOST = receiveAvailable;
            if (unreceivedForReversal === quantity) availableByTarget.DELIVERED = quantity;
          }
          break;
        case 'EXCHANGE_PROCESSING': {
          const activeLinks = returns.order.exchangeLinks.filter(
            (link) => link.originalLineId === line.id && link.status === 'PROCESSING',
          );
          const link = activeLinks.length === 1 ? activeLinks[0] : null;
          // A PROCESSING link still owes its units; there is no partial receipt field.
          const outstanding = link?.quantity ?? 0;
          if (link && link.quantity === quantity && outstanding > 0) {
            availableByTarget.EXCHANGED = outstanding;
            const receipt = pendingExchangeReceipts.find((candidate) => candidate.id === link.id);
            if (receipt) {
              exchangeReceipt = {
                exchangeLinkId: receipt.id,
                exchangeOrderCode: receipt.exchangeOrderCode,
                productTitle: receipt.productTitle,
                variantLabel: receipt.variantLabel,
                sku: receipt.sku,
                quantity: receipt.quantity,
                storeId: receipt.storeId,
                storeName: receipt.storeName,
                canReceive: receipt.canReceive,
              };
            }
          }
          break;
        }
        case 'RETURNED':
        case 'EXCHANGED':
          // Every unit on a returned line has already been put back into stock,
          // so all of it can be reversed back to delivered if the outcome was wrong.
          availableByTarget.DELIVERED = quantity;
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
        exchangeReceipt,
      };
    });
  const previousOrderSnapshot = coverage?.originalOrder ?? returns.order.originalOrder;
  const previousExchangeOrder = previousOrderSnapshot ? {
    id: previousOrderSnapshot.id,
    code: previousOrderSnapshot.code,
    status: previousOrderSnapshot.status,
    lines: coverage ? coverage.lines.map((link) => {
      const received = link.status === 'EXCHANGED' ? link.quantity : 0;
      return {
        id: link.id,
        sku: link.originalLine.sku,
        quantity: link.quantity,
        linkStatus: link.status,
        sourceLineStatus: link.originalLine.status,
        received,
        restocked: received,
        damaged: 0,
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
      status: link.exchangeOrder.status,
      lines: [],
    };
    item.lines.push({
      id: link.id,
      sku: link.originalLine.sku,
      quantity: link.quantity,
      linkStatus: link.status,
      sourceLineStatus: link.originalLine.status,
      received: link.goodsReceivedQuantity,
      restocked: link.goodsReceivedQuantity,
      damaged: 0,
      outstanding: link.goodsOutstandingQuantity,
    });
    createdExchangeOrdersById.set(item.id, item);
  }
  for (const child of order.exchangeOrders) {
    if (!createdExchangeOrdersById.has(child.id)) {
      createdExchangeOrdersById.set(child.id, { id: child.id, code: child.code, status: child.status, lines: [] });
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
  const codDue = payableAfterAdvance({ customerCollectable: order.customerCollectable, amountPaid: order.amountPaid });
  const profitSnapshot = computeOrderProfitSnapshot({
    channel: order.channel,
    isExchange: order.isExchange,
    originalOrderId: order.originalOrderId,
    collectedAmount: order.collectedAmount,
    amountPaid: order.amountPaid,
    courierDeductionDelivery: order.courierDeductionDelivery,
    courierDeductionCod: order.courierDeductionCod,
    refundedAmount: order.refundedAmount,
    exchangeLinksAsNew: order.exchangeLinksAsNew,
    lines: order.lines.map((l) => ({ quantity: l.quantity, status: l.status, productCostSnapshot: l.productCostSnapshot })),
  });
  const canViewFinancialSummary = user.isAdministrator || user.permissions.has('audit.accounting');
  // Persist the profit/loss snapshot at order level (spec: not UI-only). Service mutations also
  // recompute it; this keeps existing orders consistent when opened without a triggering mutation.
  const storedProfit = order.profitLossAmount?.toString() ?? null;
  const storedResolvedCost = order.resolvedLineItemCost?.toString() ?? null;
  const nextProfit = profitSnapshot.profitLossAmount?.toString() ?? null;
  const nextResolvedCost = profitSnapshot.resolvedLineItemCost.toString();
  const profitChanged =
    order.profitLossResolved !== profitSnapshot.resolved ||
    storedProfit !== nextProfit ||
    storedResolvedCost !== nextResolvedCost;
  if (profitChanged) {
    await prisma.order.update({
      where: { id: order.id },
      data: {
        profitLossAmount: profitSnapshot.profitLossAmount,
        profitLossResolved: profitSnapshot.resolved,
        resolvedLineItemCost: profitSnapshot.resolvedLineItemCost,
      },
    });
  }
  const dispatchedCost = order.lines
    .filter((line) => ['DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'EXCHANGED'].includes(line.status))
    .reduce((sum, line) => sum.plus(dec(line.productCostSnapshot ?? 0).mul(line.quantity)), dec(0));
  const exchangeRelationshipBlocks = [
    ...(previousExchangeOrder ? [{
      key: `prev-${previousExchangeOrder.id}`,
      left: {
        code: previousExchangeOrder.code,
        href: `/orders/${previousExchangeOrder.id}`,
        status: previousExchangeOrder.status,
        isCurrent: false,
        roleLabel: 'Original order',
        itemLabel: 'Items selected for exchange',
        items: previousExchangeOrder.lines.map((line) => ({ sku: line.sku, quantity: line.quantity })),
      },
      right: {
        code: order.code,
        href: `/orders/${order.id}`,
        status: order.status,
        isCurrent: true,
        roleLabel: 'Current order (replacement)',
        itemLabel: 'Exchange counterpart items',
        items: order.lines.map((line) => ({ sku: line.sku, quantity: line.quantity })),
      },
    }] : []),
    ...createdExchangeOrders.map((created) => {
      const replacement = order.exchangeOrders.find((child) => child.id === created.id);
      return {
        key: `created-${created.id}`,
        left: {
          code: order.code,
          href: `/orders/${order.id}`,
          status: order.status,
          isCurrent: true,
          roleLabel: 'Current order (original)',
          itemLabel: 'Items selected for exchange',
          items: created.lines.map((line) => ({ sku: line.sku, quantity: line.quantity })),
        },
        right: {
          code: created.code,
          href: `/orders/${created.id}`,
          status: created.status,
          isCurrent: false,
          roleLabel: 'Replacement order',
          itemLabel: 'Exchange counterpart items',
          items: (replacement?.lines ?? []).map((line) => ({ sku: line.sku, quantity: line.quantity })),
        },
      };
    }),
  ];
  const relatedActivity = [
    ...order.statusHistory.map((entry) => ({
      id: `status:${entry.id}`,
      createdAt: entry.createdAt,
      title: `${entry.scope === 'ORDER' ? 'Order' : humanize(entry.scope)} status${entry.fromStatus ? `: ${humanize(entry.fromStatus)} → ${humanize(entry.toStatus)}` : `: ${humanize(entry.toStatus)}`}`,
      detail: entry.orderLineId
        ? `${entry.quantity ?? '—'} unit(s) · ${skuByLineId[entry.orderLineId] ?? 'Line history'}`
        : entry.quantity !== null ? `${entry.quantity} unit(s)` : null,
      reason: entry.reason ?? null,
      actorName: entry.actorName,
      isSystem: entry.isSystem,
      source: 'Status history',
      beforeData: null as unknown,
      afterData: null as unknown,
      reference: null as string | null,
    })),
    ...order.deliveries.map((entry) => ({
      id: `delivery:${entry.id}`,
      createdAt: entry.createdAt,
      title: humanize(entry.event),
      detail: entry.detail ?? null,
      reason: null as string | null,
      actorName: entry.actorName,
      isSystem: entry.isSystem,
      source: 'Delivery log',
      beforeData: null as unknown,
      afterData: null as unknown,
      reference: null as string | null,
    })),
    ...order.activityLogs.map((entry) => ({
      id: `activity:${entry.id}`,
      createdAt: entry.createdAt,
      title: `${humanize(entry.module)} · ${humanize(entry.action)}`,
      detail: null as string | null,
      reason: entry.reason ?? null,
      actorName: entry.actorName,
      isSystem: entry.isSystem,
      source: 'Activity log',
      beforeData: entry.beforeData ?? null,
      afterData: entry.afterData ?? null,
      reference: entry.entityRef ?? null,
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
    returns.order.exchangeLinksAsNew.some((link) => link.status !== 'CANCELLED' && link.status !== 'EXCHANGED')
  ) warnings.push('Exchanged goods not received');
  if (
    order.isExchange &&
    order.status === 'CANCELLED' &&
    order.consignment &&
    !order.consignment.cancelledAt &&
    order.courierStatus !== 'CANCELLED'
  ) warnings.push('Cancelled exchange has an active courier booking');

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
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Total collected</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{formatMoney(order.collectedAmount ?? order.amountPaid ?? 0)}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Courier-reported collection: {order.courierCollectedAmount === null ? 'Not reported' : formatMoney(order.courierCollectedAmount)}.
              </p>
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



      <Tabs defaultValue="line-items" className="w-full space-y-4">
        <TabsList className="flex h-auto w-full flex-nowrap justify-start gap-1 overflow-x-auto scrollbar-thin [scrollbar-width:none] sm:flex-wrap sm:overflow-visible sm:[scrollbar-width:thin]">
          <TabsTrigger value="line-items" className="shrink-0 flex-none sm:flex-initial">Line Items</TabsTrigger>
          <TabsTrigger value="customer-courier" className="shrink-0 flex-none sm:flex-initial">Customer &amp; Courier</TabsTrigger>
          <TabsTrigger value="return-delivery" className="shrink-0 flex-none sm:flex-initial">Return &amp; Delivery</TabsTrigger>
          <TabsTrigger value="exchange" className="shrink-0 flex-none sm:flex-initial">Exchange</TabsTrigger>
          {canViewFinancialSummary ? <TabsTrigger value="financial-summary" className="shrink-0 flex-none sm:flex-initial">Financial Summary</TabsTrigger> : null}
          <TabsTrigger value="related-activity" className="shrink-0 flex-none sm:flex-initial">Related Activity</TabsTrigger>
          <TabsTrigger value="exchange-history" className="shrink-0 flex-none sm:flex-initial">Exchange History</TabsTrigger>
        </TabsList>

        <TabsContent value="line-items" className="space-y-4">
          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
              <div>
                <CardTitle className="text-base">Line Items</CardTitle>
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
            <CardContent className="space-y-3">
              {order.lines.map((line) => {
                const effectiveUnit = line.quantity > 0 ? dec(line.lineTotal).div(line.quantity) : dec(line.unitPrice);
                return (
                  <div key={line.id} className="rounded-xl border bg-background p-3 shadow-sm sm:p-4">
                    <div className="flex gap-3 sm:gap-4">
                      {line.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={line.imageUrl} alt="" className="size-16 shrink-0 rounded-lg border object-cover sm:size-20" />
                      ) : (
                        <span className="flex size-16 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground sm:size-20">
                          <PackageSearch className="size-5" aria-hidden />
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="break-all font-mono text-sm font-semibold text-foreground">{line.sku}</p>
                            {line.variantLabel ? <p className="mt-0.5 break-words text-xs text-muted-foreground">{line.variantLabel}</p> : null}
                          </div>
                          <StatusBadge status={line.status} />
                        </div>

                        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
                          <div>
                            <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Unit price (after line discount)</dt>
                            <dd className="mt-0.5 font-medium tabular-nums text-foreground">{formatMoney(effectiveUnit)}</dd>
                          </div>
                          <div>
                            <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Quantity</dt>
                            <dd className="mt-0.5 font-medium tabular-nums text-foreground">{line.quantity}</dd>
                          </div>
                          <div>
                            <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Total (after line discount)</dt>
                            <dd className="mt-0.5 font-medium tabular-nums text-foreground">{formatMoney(line.lineTotal)}</dd>
                          </div>
                          <div>
                            <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Line status</dt>
                            <dd className="mt-1"><StatusBadge status={line.status} /></dd>
                          </div>
                        </dl>
                        {line.splitFromPosition ? <p className="mt-2 text-[11px] text-muted-foreground">Split from line {line.splitFromPosition}</p> : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>

          {exchangeRelationshipBlocks.length > 0 ? (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Exchange relationship</CardTitle>
                <p className="text-xs text-muted-foreground">Linked exchange transactions. Items selected for exchange and counterpart items are shown separately.</p>
              </CardHeader>
              <CardContent className="space-y-4">
                {exchangeRelationshipBlocks.map((block) => (
                  <div key={block.key} className="rounded-xl border bg-muted/10 p-3 sm:p-4">
                    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] lg:items-stretch">
                      <div className="min-w-0 rounded-lg border bg-card p-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{block.left.roleLabel}</p>
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <Link href={block.left.href} className="font-mono text-sm font-semibold underline-offset-4 hover:underline">{block.left.code}</Link>
                              {block.left.isCurrent ? <Badge variant="info">Current order</Badge> : null}
                            </div>
                          </div>
                          <StatusBadge status={block.left.status} />
                        </div>
                        <div className="mt-3">
                          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{block.left.itemLabel}</p>
                          {block.left.items.length === 0 ? (
                            <p className="mt-1.5 text-xs text-muted-foreground">No line items.</p>
                          ) : (
                            <ul className="mt-1.5 space-y-1.5">
                              {block.left.items.map((item, idx) => (
                                <li key={`${item.sku}-${idx}`} className="flex items-center justify-between gap-3 rounded-md border bg-muted/20 px-2.5 py-2 text-xs">
                                  <span className="min-w-0 break-all font-mono text-foreground">{item.sku}</span>
                                  <span className="shrink-0 tabular-nums text-muted-foreground">Qty {item.quantity}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-center py-1 lg:py-0">
                        <div className="flex items-center gap-2 rounded-full border bg-background px-3 py-1.5 text-xs font-medium text-muted-foreground">
                          <span className="hidden lg:inline">Exchange</span>
                          <ArrowRight className="size-4 rotate-90 lg:rotate-0" aria-hidden />
                        </div>
                      </div>

                      <div className="min-w-0 rounded-lg border bg-card p-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{block.right.roleLabel}</p>
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <Link href={block.right.href} className="font-mono text-sm font-semibold underline-offset-4 hover:underline">{block.right.code}</Link>
                              {block.right.isCurrent ? <Badge variant="info">Current order</Badge> : null}
                            </div>
                          </div>
                          <StatusBadge status={block.right.status} />
                        </div>
                        <div className="mt-3">
                          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{block.right.itemLabel}</p>
                          {block.right.items.length === 0 ? (
                            <p className="mt-1.5 text-xs text-muted-foreground">No line items.</p>
                          ) : (
                            <ul className="mt-1.5 space-y-1.5">
                              {block.right.items.map((item, idx) => (
                                <li key={`${item.sku}-${idx}`} className="flex items-center justify-between gap-3 rounded-md border bg-muted/20 px-2.5 py-2 text-xs">
                                  <span className="min-w-0 break-all font-mono text-foreground">{item.sku}</span>
                                  <span className="shrink-0 tabular-nums text-muted-foreground">Qty {item.quantity}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}
        </TabsContent>

        <TabsContent value="customer-courier" className="space-y-4">
          <Card>
            <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
              <div>
                <CardTitle className="text-base">Customer &amp; delivery details</CardTitle>
                <p className="mt-1 text-xs text-muted-foreground">Customer contact and delivery information for this order.</p>
              </div>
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
            </CardHeader>
            <CardContent className="grid gap-5 md:grid-cols-2">
              <div className="space-y-4 text-sm">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Customer</p>
                  <p className="mt-1 font-medium text-foreground">{order.customerName || 'Walk-in customer'}</p>
                  <p className="mt-1 flex items-center gap-1.5 text-muted-foreground">
                    <Phone className="size-3.5 shrink-0" aria-hidden />
                    <span className="tabular-nums">{order.customerPhone ? formatPhone(order.customerPhone) : 'No phone'}</span>
                    {order.customerPhone ? <CopyButton value={order.customerPhone} label="Phone number" /> : null}
                  </p>
                  {order.customerAltPhone ? (
                    <p className="mt-1 text-xs text-muted-foreground">Alt phone: <span className="tabular-nums">{formatPhone(order.customerAltPhone)}</span></p>
                  ) : null}
                  {order.customerId ? <Link href={`/customers/${order.customerId}`} className="mt-2 inline-block text-xs underline underline-offset-4">Open customer record</Link> : null}
                </div>
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Sales channel</p>
                  <p className="mt-1 text-foreground">{order.channel.replaceAll('_', ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())}</p>
                </div>
              </div>
              <div className="space-y-4 text-sm">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Delivery address</p>
                  <p className="mt-1 flex items-start gap-1.5 text-foreground">
                    <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 break-words">
                      {order.deliveryAddress || '—'}
                      {(order.deliveryUpazila || order.deliveryDistrict) ? <><br />{[order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ')}</> : null}
                    </span>
                    {order.deliveryAddress ? (
                      <CopyButton
                        value={[order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ')}
                        label="Delivery address"
                      />
                    ) : null}
                  </p>
                </div>
                {order.deliveryNote ? (
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Delivery note</p>
                    <p className="mt-1 break-words text-foreground">{order.deliveryNote}</p>
                  </div>
                ) : null}
                {order.courierNote ? (
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Courier note</p>
                    <p className="mt-1 break-words text-foreground">{order.courierNote}</p>
                  </div>
                ) : null}
              </div>
            </CardContent>
          </Card>

          {!canManageCourier && order.consignment ? (
            <div className="space-y-2 rounded-lg border bg-card p-3 text-sm">
              <p className="flex items-center justify-between gap-2"><span className="font-medium">{order.consignment.provider}</span><StatusBadge status={order.consignment.status} /></p>
              <p className="flex flex-wrap items-center gap-1 font-mono text-xs text-muted-foreground">
                <span>{order.consignment.consignmentId ?? 'no id'}</span><CopyButton value={order.consignment.consignmentId} label="Consignment ID" />
                <span>·</span><span>{order.consignment.trackingCode ?? 'no tracking code'}</span><CopyButton value={order.consignment.trackingCode} label="Tracking code" />
              </p>
              <Row label="COD due on booking" value={formatMoney(order.consignment.codAmount)} />
              {order.courierCollectedAmount !== null ? <Row label="Courier-reported collection" value={formatMoney(order.courierCollectedAmount)} /> : null}
              {order.consignment.trackingMessage ? <Row label="Latest tracking message" value={order.consignment.trackingMessage} /> : null}
              {order.consignment.webhookUpdatedAt ? <Row label="Latest webhook update" value={formatDateTime(order.consignment.webhookUpdatedAt)} /> : null}
              <Row label="Submitted" value={formatDateTime(order.consignment.submittedAt)} />
            </div>
          ) : null}

          {canManageCourier ? (
            <CourierPanel
              orderId={order.id}
              orderCode={order.code}
              orderConfirmed={order.status === 'CONFIRMED'}
              courierStatus={order.courierStatus}
              status={order.status}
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
                trackingMessage: order.consignment.trackingMessage,
                webhookUpdatedAt: order.consignment.webhookUpdatedAt?.toISOString() ?? null,
                codAmount: order.consignment.codAmount.toFixed(2),
              } : null}
              defaults={{ recipientName: order.customerName, recipientPhone: order.customerPhone ?? '', recipientAddress: defaultRecipientAddress, codAmount: codDue.toFixed(2) }}
              providerOptions={courierOptions}
              demoAllowed={isCourierDemoAllowed()}
              canBook={canManageCourier}
              canDispatch={user.isAdministrator || user.permissions.has('orders.mark_dispatched')}
              canSync={canManageCourier}
            />
          ) : null}
        </TabsContent>

        <TabsContent value="return-delivery" className="space-y-4">
          <LineOutcomesPanel
            orderId={order.id}
            version={order.version}
            allocations={lineOutcomeAllocations}
            canRecordDelivery={canRecordDelivery}
            canStartReturn={!isCancelledExchange && can('returns.process')}
            canReceiveReturn={!isCancelledExchange && can('returns.outcome')}
            stores={returnStores}
            defaultStoreId={defaultReturnStoreId}
          />
        </TabsContent>

        <TabsContent value="exchange" className="space-y-4">
          <ExchangePanel
            orderId={order.id}
            orderCode={order.code}
            lines={exchangeEligibleLines}
            canStartExchange={!isCancelledExchange && can('exchanges.manage') && can('orders.create')}
            pendingReceipts={pendingExchangeReceipts}
          />
        </TabsContent>

        {canViewFinancialSummary ? (
          <TabsContent value="financial-summary" className="space-y-4">
            <div className="grid gap-4 xl:grid-cols-2">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Order economics</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-sm">
                  <Row label="Total line-item price" value={formatMoney(order.grossAmount)} />
                  <div className="rounded-md border bg-muted/20 p-3">
                    <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Discounts</p>
                    <div className="space-y-1.5">
                      <Row label="Line-level discounts" value={`−${formatMoney(order.lineDiscountTotal)}`} />
                      <Row
                        label="Order-level discount"
                        value={order.orderDiscountType === 'PERCENT'
                          ? `−${formatMoney(order.orderDiscountAmount)} (${order.orderDiscountValue?.toString() ?? '0'}%)`
                          : `−${formatMoney(order.orderDiscountAmount)}`}
                      />
                    </div>
                    <p className="mt-2 text-[11px] text-muted-foreground">Order-level discount is kept separate and not distributed across product lines.</p>
                  </div>
                  <Row label="Delivery charge" value={`+${formatMoney(order.deliveryCharge)}`} />
                  <Separator />
                  <Row label="Total amount the customer should pay" value={formatMoney(order.customerCollectable)} strong />
                  <Row label="Total amount paid so far" value={formatMoney(order.amountPaid ?? 0)} />
                  <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                        {order.channel === 'IN_STORE' ? 'Total due (expected collection)' : 'Courier collectable amount (expected COD)'}
                      </span>
                      <span className="text-base font-semibold tabular-nums">{formatMoney(order.customerCollectable)}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Total product price after discounts + delivery charge ({formatMoney(order.grossAmount.minus(order.lineDiscountTotal).minus(order.orderDiscountAmount))} + {formatMoney(order.deliveryCharge)}).
                    </p>
                    {dec(order.amountPaid ?? 0).greaterThan(0) ? (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        Minus amount paid so far: remaining to collect {formatMoney(payableAfterAdvance({ customerCollectable: order.customerCollectable, amountPaid: order.amountPaid }))}.
                      </p>
                    ) : null}
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Collection &amp; refunds</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-sm">
                  <Row
                    label={order.channel === 'IN_STORE' ? 'Actual amount collected (in-store)' : 'Total collected (including amount paid)'}
                    value={formatMoney(order.collectedAmount ?? (order.channel === 'IN_STORE' ? (order.amountPaid ?? 0) : order.amountPaid ?? 0))}
                  />
                  {order.channel !== 'IN_STORE' ? (
                    <Row
                      label="Courier-reported collection"
                      value={order.courierCollectedAmount === null ? 'Not reported' : formatMoney(order.courierCollectedAmount)}
                    />
                  ) : null}
                  <Row label="Total refunded amount" value={`−${formatMoney(order.refundedAmount ?? 0)}`} />
                  {order.channel !== 'IN_STORE' ? (
                    <>
                      <div className="flex items-center justify-between gap-3">
                        <Row label="Courier delivery charge" value={order.courierDeductionDelivery === null ? 'Missing' : formatMoney(order.courierDeductionDelivery)} />
                        <CourierDeliveryChargeEditor
                          orderId={order.id}
                          orderCode={order.code}
                          value={order.courierDeductionDelivery?.toString() ?? null}
                          disabled={!canEditCourierDeliveryCharge}
                        />
                      </div>
                      <Row label="Courier COD charge (excluded from order P/L)" value={formatMoney(order.courierDeductionCod ?? 0)} />
                      {showCosts && order.courierDeductionOther ? <Row label="Other courier deduction" value={formatMoney(order.courierDeductionOther)} /> : null}
                      {showCosts && order.courierDeductionReturn ? <Row label="Courier return deduction" value={formatMoney(order.courierDeductionReturn)} /> : null}
                    </>
                  ) : null}
                  {order.paymentAssociations.length > 0 ? (
                    <div className="space-y-1.5 border-t pt-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Payment records</p>
                      {order.paymentAssociations.map((association) => {
                        const courierReportedReceived = association.courierCollectedAmount === null
                          || association.courierCollectedAmount === undefined
                          || association.allocatedDelivery === null
                          || association.allocatedDelivery === undefined
                          || association.allocatedCod === null
                          || association.allocatedCod === undefined
                          ? null
                          : money(dec(association.courierCollectedAmount).minus(association.allocatedDelivery).minus(association.allocatedCod));
                        const receivedFromCourier = courierReportedReceived;
                        const receivedSource = courierReportedReceived === null ? 'Not reported by payment API' : 'Payment ID API';
                        return (
                          <div key={association.id} className="text-[11px]">
                            <p className="flex items-center justify-between gap-2">
                              <span>
                                {association.courierPayment ? (
                                  <Link href={`/payments/${association.courierPayment.id}`} className="font-mono underline-offset-2 hover:underline">
                                    Courier · {association.courierPayment.paymentId}
                                  </Link>
                                ) : association.inStorePayment ? (
                                  <Link href={`/in-store-payments/${association.inStorePayment.id}`} className="font-mono underline-offset-2 hover:underline">
                                    In-store · {association.inStorePayment.reference}
                                  </Link>
                                ) : 'Payment record'}
                              </span>
                              <span className="tabular-nums">{formatMoney(association.amount)}</span>
                            </p>
                            {association.courierPayment ? (
                              <p className="text-muted-foreground">
                                Received from payment row: {receivedFromCourier === null ? 'Not reported' : formatMoney(receivedFromCourier)} · {receivedSource}
                              </p>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : order.settlementStatus !== 'NOT_APPLICABLE' ? (
                    <p className="border-t pt-2 text-[11px] text-muted-foreground">Not yet matched to a courier payment. Settlement stays unsettled until it is.</p>
                  ) : null}
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-4 xl:grid-cols-2">
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Inventory cost</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-sm">
                  <Row label="Total product cost of quantities dispatched from the store" value={formatMoney(dispatchedCost)} />
                  <Row label="Qualifying delivered/exchange item cost" value={formatMoney(profitSnapshot.resolvedLineItemCost)} />
                  <p className="text-[11px] text-muted-foreground">
                    Uses historical cost for Delivered, Exchanged, and Exchange Processing quantities only; returned, cancelled, damaged, and lost quantities are excluded.
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">Profit / loss</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-sm">
                  <div className={`rounded-md border px-3 py-3 ${profitSnapshot.profitLossAmount.greaterThanOrEqualTo(0) ? 'border-success/30 bg-success/5' : 'border-destructive/30 bg-destructive/5'}`}>
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Calculated profit / loss</p>
                    <p className="mt-1 text-2xl font-semibold tabular-nums">{formatMoney(profitSnapshot.profitLossAmount)}</p>
                    {!profitSnapshot.resolved ? <p className="mt-1 text-[11px] text-muted-foreground">Current contribution from recorded collections and qualifying delivered/exchange quantities; open quantities are not costed yet.</p> : null}
                  </div>
                  <div className="space-y-1.5 rounded-md bg-muted/30 p-3 text-xs text-muted-foreground">
                    <p className="font-medium text-foreground/80">Calculation</p>
                    <p>Total collected + linked original exchange-item cost − actual courier delivery charge − qualifying historical item cost. COD charge is excluded.</p>
                    <p className="tabular-nums text-foreground/80">
                      {formatMoney(profitSnapshot.totalCollected)} + {formatMoney(profitSnapshot.exchangeItemCost)} − {formatMoney(profitSnapshot.courierDeliveryCharge)} − {formatMoney(profitSnapshot.resolvedLineItemCost)}
                    </p>
                    {profitSnapshot.refundedAmount.greaterThan(0) ? (
                      <p className="text-[11px]">Recorded refunds are tracked separately and are not included in this order P/L formula.</p>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            </div>

            <RefundsPanel
              orderId={order.id}
              refunds={refundPanelEntries}
              paid={returns.paid.toFixed(2)}
              refunded={order.refundedAmount.toFixed(2)}
              refundable={returns.refundable.toFixed(2)}
              canRecordRefund={!isCancelledExchange && can('refunds.record')}
              canOverrideRefund={!isCancelledExchange && can('refunds.override')}
              canRefundOrder={!isCancelledExchange && returns.canRefund}
            />
          </TabsContent>
        ) : null}

        <TabsContent value="related-activity" className="space-y-4">
          {/* Timeline moved here from above the tabs (order header now shows Created/Dispatched). */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Order timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <dl className="flex flex-wrap items-start gap-x-6 gap-y-3 text-sm">
                {[
                  { label: 'Placed', value: order.orderDate, icon: ShoppingBag },
                  { label: 'Created', value: order.createdAt, icon: Clock },
                  { label: 'Confirmed', value: order.confirmedAt, icon: BadgeCheck },
                  { label: 'Packaged', value: order.packagedAt, icon: PackageCheck },
                  { label: 'Dispatched', value: order.dispatchedAt, icon: Truck },
                  { label: 'Delivered', value: order.deliveredAt, icon: PackageCheck },
                  { label: 'Cancelled', value: order.cancelledAt, icon: Ban },
                ]
                  .filter((entry) => entry.value)
                  .map((entry) => {
                    const Icon = entry.icon;
                    const isLatest = entry.label === LATEST_STAGE[order.status];
                    return (
                      <div key={entry.label} className="flex min-w-0 items-start gap-1.5">
                        <Icon className={isLatest ? 'mt-0.5 size-3.5 shrink-0 text-primary' : 'mt-0.5 size-3.5 shrink-0 text-muted-foreground'} aria-hidden />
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
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Activity history</CardTitle>
              <p className="text-xs text-muted-foreground">Status changes, delivery events, and audited actions in readable form.</p>
            </CardHeader>
            <CardContent className="space-y-2">
              {relatedActivity.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No audited activity is recorded for this order yet.</p>
              ) : relatedActivity.map((event) => (
                <div key={event.id} className="rounded-md border bg-card px-3 py-3 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-medium text-foreground">{event.title}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">{event.actorName ?? 'System'} · {formatDateTime(event.createdAt)}</p>
                    </div>
                    <Badge variant="outline" className="shrink-0 text-[10px]">{event.source}{event.isSystem ? ' · System' : ''}</Badge>
                  </div>
                  {event.reference ? <p className="mt-2 text-xs text-muted-foreground"><span className="font-medium text-foreground/80">Reference:</span> {event.reference}</p> : null}
                  {event.detail ? <p className="mt-2 break-words text-xs text-muted-foreground">{event.detail}</p> : null}
                  {event.reason ? <p className="mt-2 break-words text-xs"><span className="font-medium text-foreground/80">Reason:</span> <span className="text-muted-foreground">{event.reason}</span></p> : null}
                  {event.beforeData ? <div className="mt-2 rounded-md bg-muted/40 p-2"><AuditDetails label="Before" value={event.beforeData} /></div> : null}
                  {event.afterData ? <div className="mt-2 rounded-md bg-muted/40 p-2"><AuditDetails label="After" value={event.afterData} /></div> : null}
                </div>
              ))}
            </CardContent>
          </Card>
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
const LATEST_STAGE: Partial<Record<OrderStatus, string>> = {
  PENDING: 'Placed',
  PRE_ORDER: 'Placed',
  ON_HOLD: 'Placed',
  CONFIRMED: 'Confirmed',
  READY_TO_DISPATCH: 'Confirmed',
  PACKAGED: 'Packaged',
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

function humanizeKey(key: string) {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/(^|\s)\S/g, (char) => char.toUpperCase());
}

function formatAuditValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '—';
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) return formatDateTime(date);
    }
    if (value.length > 160) return `${value.slice(0, 157)}…`;
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None';
    return value.map((item) => formatAuditValue(item)).join(', ');
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== null);
    if (entries.length === 0) return '—';
    return entries.map(([k, v]) => `${humanizeKey(k)}: ${formatAuditValue(v)}`).join(' · ');
  }
  return String(value);
}

function AuditDetails({ label, value }: { label: string; value: unknown }) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    const text = formatAuditValue(value);
    if (text === '—') return null;
    return <p className="text-xs text-muted-foreground"><span className="font-medium text-foreground/80">{label}:</span> {text}</p>;
  }
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-foreground/80">{label}</p>
      <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
        {entries.map(([key, val]) => (
          <div key={key} className="flex min-w-0 gap-1.5">
            <dt className="shrink-0 text-muted-foreground">{humanizeKey(key)}</dt>
            <dd className="min-w-0 break-words text-foreground/80">{formatAuditValue(val)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? 'font-semibold' : ''}`}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
