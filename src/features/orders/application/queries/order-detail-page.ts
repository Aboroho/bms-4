import 'server-only';

import { notFound } from 'next/navigation';

import { prisma } from '@/lib/db';
import { canResolveDeliveryAttention } from '@/features/orders/shared';
import { courierConfigurationSummary } from '@/integrations/courier';
import { buildReturnContext, getReturnContext, exchangeCoverage, returnsAndExchanges, type ReturnContextOrder } from '@/features/returns/server';
import { getOrderDetail, stockShortagesForLines } from '@/features/orders/server';
import { getAvailabilityForStores } from '@/features/inventory/server';
import { DomainError } from '@/lib/errors';
import { dec } from '@/lib/money';
import {
  effectiveUnitSellingPrice,
  relationshipItemFromHistoricalLine,
  type HistoricalExchangeLine,
} from '@/features/orders/domain/exchange-relationship';
import { computeOrderFinancials, outstandingAfterCollections } from '@/features/financials/shared';
import { fromPrismaOrderLabelType } from '@/features/orders/server';
import type { OrderLabelDisplay } from '@/features/orders/ui/components//order-label-badges';
import { RETURN_DELIVERY_STATUS_LABELS, type ReturnDeliveryStatus } from '@/features/orders/shared';
import { COURIER_STATUS_LABELS, ORDER_STATUS_LABELS } from '@/features/orders/domain/policies/order-status.policy';
import { permissionForTransition } from '@/features/orders/domain/status';
import { applyOrderLineImageFallback, stockItemIdsNeedingImageFallback } from '@/features/orders/domain/line-image-fallback';
import type { OrderStatus } from '@prisma/client';
import { can, canAny, canInStore, hasStoreAccess, requirePermission } from '@/lib/auth/authorize';
import { canEditOrderWithPermissions, orderEditRestrictions } from '@/features/orders/domain/order-editability';
import { buildOrderEditorLines } from '@/features/orders/application/queries/order-editor-lines';
import { collapseDuplicateStatusEvents } from '@/features/orders/domain/activity-dedup';
import { normalizeOrderActivityEvents, type RawActivityEvent } from '@/features/orders/domain/activity-events';
import type { PermissionKey } from '@/lib/permissions';

/**
 * A replacement item on the linked exchange order, with the price it was sold
 * for. This is the exchange item's own money — never the returned item's price
 * and never either item's cost. The unit price is the historical effective
 * selling price (line discounts included); order-level discounts are never
 * allocated across exchange items.
 */
export type ExchangeItem = {
  id: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  imageUrl: string | null;
  quantity: number;
  /** The item's own OrderLine.status. */
  status: string;
  /** Historical effective unit selling price: lineTotal ÷ quantity. */
  unitPrice: string;
  /** The line's own historical sell total (effective unit price × quantity). */
  lineTotal: string;
};

function exchangeItemsFromOrderLines(lines: ReadonlyArray<HistoricalExchangeLine>): ExchangeItem[] {
  return lines.map((line) => ({
    id: line.id,
    sku: line.sku,
    productTitle: line.productTitle,
    variantLabel: line.variantLabel,
    imageUrl: line.imageUrl ?? null,
    quantity: line.quantity,
    status: line.status,
    unitPrice: effectiveUnitSellingPrice(line).toFixed(2),
    lineTotal: dec(line.lineTotal).toFixed(2),
  }));
}

function humanize(status: string) {
  return status
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/(^|\s)\S/g, (char) => char.toUpperCase());
}

/**
 * Data loading for the order detail page: authorization, the cached order
 * projection, exchange/return context, courier summary, labels and profit.
 * Kept out of the page so the route component stays a thin renderer.
 */

/*
 * The return/exchange context WITHOUT a second order read.
 *
 * `getReturnContext()` re-reads this same order — lines, collections, refunds,
 * return entries, exchange links and exchange orders — with its own projection.
 * On this page that duplicated 18 database statements on top of the aggregate
 * the page had just loaded (measured: the aggregate 28 and the return context
 * 18 of the page's 54 queries), and it did so even when the aggregate came from
 * the order cache. The aggregate projection is a superset of the return-context
 * projection, so the context is now assembled from it by `buildReturnContext()`
 * — the very function `getReturnContext()` itself uses after its read, with its
 * permission checks intact.
 *
 * Derivation is only used when it is provably identical to the dedicated read.
 * It returns null — and the caller falls back to `getReturnContext()` — when:
 *
 *   - a bounded aggregate collection sits AT its cap (the aggregate takes the
 *     newest 250 refunds/return entries/exchange links, 100 exchange orders,
 *     while the dedicated read is unbounded), so the aggregate might be missing
 *     rows the dedicated read would have summed or listed;
 *   - the order has incoming exchange links the viewer may see: their
 *     `originalLine` belongs to the ORIGINAL order, which this aggregate does
 *     not carry. (Without `exchanges.view` those links are stripped by
 *     `buildReturnContext` anyway, so an empty derivation is exact.)
 *   - an exchange link's original line or exchange order is not present in the
 *     aggregate (defensive; referential integrity says it always is);
 *   - a field the derivation needs is absent, which is how aggregate snapshots
 *     written before those fields joined the projection present. Older cache
 *     entries therefore degrade to the dedicated read instead of producing a
 *     context with undefined values.
 *
 * The only ordering differences versus the dedicated read are tie-breakers the
 * dedicated read leaves unspecified (it orders refunds/return entries by
 * `createdAt` alone; the aggregate adds `id`) and the exchange-orders list,
 * which the dedicated read leaves unordered and the aggregate returns newest
 * first. No rule depends on those orders.
 */
function returnContextFromAggregate(
  order: Awaited<ReturnType<typeof getOrderDetail>>,
  user: Parameters<typeof buildReturnContext>[1],
): ReturnType<typeof buildReturnContext> | null {
  const BOUNDED_CAPS = [
    [order.returnEntries, 250],
    [order.refunds, 250],
    [order.exchangeLinks, 250],
    [order.exchangeLinksAsNew, 250],
    [order.exchangeOrders, 100],
  ] as const;
  if (BOUNDED_CAPS.some(([rows, cap]) => rows.length >= cap)) return null;

  const carries = (row: object, ...fields: string[]) => fields.every((field) => field in row);
  if (!order.lines.every((line) => carries(line, 'position', 'metadata'))) return null;
  if (!order.returnEntries.every((entry) => carries(entry, 'orderLineId', 'transitStoreId', 'actorName'))) return null;
  if (!order.refunds.every((refund) => carries(refund, 'isOverride'))) return null;
  if (!order.exchangeLinks.every((link) => carries(link, 'transitStoreId', 'actorName'))) return null;
  if (!order.exchangeOrders.every((exchangeOrder) => carries(exchangeOrder, 'storeId', 'orderDate'))) return null;
  if (order.originalOrder && !carries(order.originalOrder, 'status')) return null;

  const canViewExchanges = canInStore(user, order.storeId, 'exchanges.view');
  if (canViewExchanges && order.exchangeLinksAsNew.length > 0) return null;

  const lineById = new Map(order.lines.map((line) => [line.id, line]));
  const exchangeOrderById = new Map(order.exchangeOrders.map((exchangeOrder) => [exchangeOrder.id, exchangeOrder]));

  const exchangeLinks: ReturnContextOrder['exchangeLinks'] = [];
  if (canViewExchanges) {
    for (const link of order.exchangeLinks) {
      const originalLine = lineById.get(link.originalLineId);
      if (!originalLine) return null;
      const exchangeOrder = link.exchangeOrderId ? exchangeOrderById.get(link.exchangeOrderId) : null;
      if (link.exchangeOrderId && !exchangeOrder) return null;
      exchangeLinks.push({
        id: link.id,
        quantity: link.quantity,
        status: link.status,
        originalLineId: link.originalLineId,
        exchangeOrderId: link.exchangeOrderId,
        transitStoreId: link.transitStoreId,
        acceptedAt: link.acceptedAt,
        acceptedByName: link.acceptedByName,
        actorName: link.actorName,
        originalLine: {
          id: originalLine.id,
          productTitle: originalLine.productTitle,
          variantLabel: originalLine.variantLabel,
          sku: originalLine.sku,
          position: originalLine.position,
          status: originalLine.status,
          imageUrl: originalLine.imageUrl,
          quantity: originalLine.quantity,
          unitPrice: originalLine.unitPrice,
          lineTotal: originalLine.lineTotal,
        },
        exchangeOrder: exchangeOrder
          ? {
              id: exchangeOrder.id,
              code: exchangeOrder.code,
              status: exchangeOrder.status,
              storeId: exchangeOrder.storeId,
              collectable: exchangeOrder.collectable,
              orderDate: exchangeOrder.orderDate,
              lines: exchangeOrder.lines,
            }
          : null,
      });
    }
  }

  const contextOrder: ReturnContextOrder = {
    id: order.id,
    code: order.code,
    storeId: order.storeId,
    status: order.status,
    collectable: order.collectable,
    collections: order.collections,
    lines: order.lines,
    returnEntries: order.returnEntries,
    refunds: order.refunds,
    exchangeLinks,
    exchangeOrders: order.exchangeOrders,
    originalOrder: order.originalOrder,
    // Exact: with `exchanges.view` this is only reached when the order has no
    // incoming exchange links, and without it `buildReturnContext` strips the
    // links regardless.
    exchangeLinksAsNew: [],
  };
  return buildReturnContext(contextOrder, user);
}

export async function loadOrderDetailPage(id: string) {
  const user = await requirePermission('orders.view');
  // Store access is checked from PostgreSQL before the cache-backed projection,
  // so a cached order can never become an authorization source.
  const access = await prisma.order.findUnique({ where: { id }, select: { storeId: true } });
  if (!access || !hasStoreAccess(user, access.storeId)) notFound();
  // Fetch first, then translate "missing" into a 404 outside the catch: calling
  // notFound() from inside .catch() renders the 404 UI but leaves the response a 200.
  let order: Awaited<ReturnType<typeof getOrderDetail>>;
  try {
    order = await getOrderDetail(id);
  } catch (error) {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
  /*
   * Line-image fallback (presentation only, outside the cached aggregate):
   * a line whose HISTORICAL image snapshot is missing shows the product's
   * CURRENT StockItem.imageUrl — the projection that already carries variant
   * and attribute image inheritance. One batched read over the deduped
   * stock-item ids, skipped entirely when every line has a snapshot, so the
   * common order pays nothing. The result is applied to this response copy;
   * the Redis-cached payload is neither expanded nor invalidated, and a valid
   * historical image is never replaced.
   */
  const fallbackStockItemIds = stockItemIdsNeedingImageFallback(order.lines);
  if (fallbackStockItemIds.length > 0) {
    const stockItems = await prisma.stockItem.findMany({
      where: { id: { in: fallbackStockItemIds } },
      select: { id: true, imageUrl: true },
    });
    const liveImageByStockItemId = new Map(
      stockItems
        .filter((item): item is { id: string; imageUrl: string } => Boolean(item.imageUrl && item.imageUrl.trim().length > 0))
        .map((item) => [item.id, item.imageUrl] as const),
    );
    if (liveImageByStockItemId.size > 0) {
      order = { ...order, lines: applyOrderLineImageFallback(order.lines, liveImageByStockItemId) };
    }
  }
  /*
   * One logical status event can be persisted twice by two writer paths (for
   * example a user-attributed record next to its system-stamped twin). Only
   * provably identical records are collapsed before display — see
   * `collapseDuplicateStatusEvents` — so genuine system events, courier/webhook
   * history, repeated transitions and distinct line-level transitions all stay.
   */
  const statusHistoryForDisplay = collapseDuplicateStatusEvents(order.statusHistory);
  const isCancelledExchange = order.isExchange && order.status === 'CANCELLED';
  const showCosts = user.isSuperAdmin || can(user, 'costs.view');
  // The order's own store decides every store-scoped capability here — never
  // the store selected in the header (see the userCan note below). The same
  // basis the status command enforces (`requireResourceStorePermission` on
  // `order.storeId`), so the menu can never offer an action the server would
  // refuse.
  const detailOrderStoreId = order.store.id;
  const canChangeStatus =
    !isCancelledExchange && (
      user.isSuperAdmin ||
      ['orders.confirm', 'orders.hold', 'orders.cancel', 'orders.mark_dispatched', 'courier.booking.create'].some((permission) => canInStore(user, detailOrderStoreId, permission as PermissionKey))
    );
  /*
   * Per-target visibility reuses the SAME mapping the backend enforces:
   * `permissionForTransition` (CONFIRMED → `orders.confirm`, and so on)
   * resolved in the order's store. A user who may cancel but not confirm
   * sees Cancel only — "Confirm order" is hidden entirely instead of
   * failing server-side. Override targets are unaffected: forcing a status
   * is gated separately by `orders.status.override`.
   */
  const permittedStatusTargets: OrderStatus[] = user.isSuperAdmin
    ? (Object.keys(ORDER_STATUS_LABELS) as OrderStatus[])
    : (Object.keys(ORDER_STATUS_LABELS) as OrderStatus[]).filter(
        (status) => canInStore(user, detailOrderStoreId, permissionForTransition(status) as PermissionKey),
      );
  const canOverride = user.isSuperAdmin || can(user, 'orders.status.override');
  const canManageCourier = !isCancelledExchange && (user.isSuperAdmin || canAny(user, 'courier.booking.create', 'courier.booking.manual', 'courier.booking.cancel', 'courier.booking.resume'));
  // Dispatch is store-scoped (`orders.mark_dispatched` held in this order's own
  // store) and the backend re-checks it inside the dispatch transaction.
  const canDispatch = !isCancelledExchange && canInStore(user, order.store.id, 'orders.mark_dispatched');
  const canPrintInvoice = user.isSuperAdmin || can(user, 'invoices.print');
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
  /*
   * UI visibility is never the authorization — every command re-checks — but it
   * must still mirror the rule the server enforces. The order's own store
   * decides every store-scoped capability here, not the store selected in the
   * header, so an order opened from another permitted store still shows exactly
   * the actions this user may actually take on it.
   */
  const orderStoreId = order.store.id;
  const userCan = (permission: PermissionKey) => canInStore(user, orderStoreId, permission);
  const canManageOrderLabels = userCan('orders.labels.manage');
  /*
   * SKU → base-product navigation. The cached aggregate already carries the
   * catalogue identity behind each line's stock item (`stockItem.productId`,
   * read batched with the line — no per-line query). The canonical product
   * route is `/products/<productId>`: a variant SKU navigates to its PARENT
   * product, and every line of the same product lands on the same page.
   * Old cache entries written before the additive select simply lack the
   * relationship and degrade to plain-text SKUs, exactly like the editor.
   * Links render only for users who may actually open the catalogue
   * (`products.view` is GLOBAL — the catalogue is not store-scoped).
   */
  const productHrefByLineId: Record<string, string> = {};
  for (const line of order.lines) {
    const productId = (line as { stockItem?: { productId?: string | null } | null }).stockItem?.productId;
    if (productId) productHrefByLineId[line.id] = `/products/${productId}`;
  }
  const canViewProducts = user.isSuperAdmin || can(user, 'products.view');
  const orderLabels: OrderLabelDisplay[] = order.labels.map((label) => ({
    id: label.id,
    text: label.text,
    type: fromPrismaOrderLabelType(label.type),
    source: label.source,
  }));
  /*
   * Spec 7.7: orders.edit covers ordinary preparation. Once stock has left,
   * money is settled, or a courier parcel is live, an edit also needs the
   * dedicated after-dispatch permission and an audited reason.
   *
   * The decision itself lives in `order-editability` so the control shown here,
   * the server action and the command that writes the row all answer the same
   * question the same way — and every store-scoped permission is resolved
   * against the order's OWN store, never the store selected in the header.
   */
  const restrictions = orderEditRestrictions({
    status: order.status,
    courierStatus: order.courierStatus,
    hasConsignment: Boolean(order.consignment),
    settlementStatus: order.settlementStatus,
    dispatchedAt: order.dispatchedAt,
    isExchange: order.isExchange,
  });
  const hasDispatchedHistory = restrictions.courierBooked || Boolean(order.dispatchedAt);
  const requiresEditReason = restrictions.requiresReason;
  const canEditThisOrder = canEditOrderWithPermissions({
    restrictions,
    canEdit: userCan('orders.edit'),
    canEditAfterDispatch: userCan('orders.edit_after_dispatch'),
  });
  // Cancellation is decided inside `canEditOrderWithPermissions` (a cancelled
  // order — normal or exchange — is never editable, by anyone), so both edit
  // surfaces simply follow it; the server action and command re-check the
  // same rule, so hiding these controls is a courtesy, not the protection.
  const canEditOrder = canEditThisOrder;
  /*
   * Line editing follows exactly the same rule as any other order edit. It used
   * to be super-admin-only the moment a courier booking existed, even though
   * `orders.edit_after_dispatch` is the permission that exists for precisely
   * that case, so a fully permitted user was shown no Edit items button and had
   * no way to correct a booked order's lines.
   */
  const canEditLineItems = canEditThisOrder;
  const canResolveAttention = !isCancelledExchange && (user.isSuperAdmin || canResolveDeliveryAttention((key) => can(user, key)));
  // Line-item outcomes each carry their own permission, checked in the order's
  // own store. `canRecordDelivery` also covers the one authorised correction
  // that sends a return commitment back to Delivered.
  const canRecordDelivery = !isCancelledExchange && userCan('orders.lines.mark_delivered');
  const canStartReturn = !isCancelledExchange && userCan('returns.lines.start_processing');
  const canReceiveReturn = !isCancelledExchange && (
    userCan('returns.lines.mark_returned') || userCan('returns.lines.mark_damaged') || userCan('returns.lines.mark_lost')
  );
  const lineOutcomePermissions = {
    markDelivered: !isCancelledExchange && userCan('orders.lines.mark_delivered'),
    startReturnProcessing: !isCancelledExchange && userCan('returns.lines.start_processing'),
    markReturned: !isCancelledExchange && userCan('returns.lines.mark_returned'),
    markDamaged: !isCancelledExchange && userCan('returns.lines.mark_damaged'),
    markLost: !isCancelledExchange && userCan('returns.lines.mark_lost'),
  };
  // Exchange history, relationships and pending receipts are a read capability
  // of their own (`exchanges.view`), so a clerk who may open the order but not
  // read exchanges never sees them.
  const canViewExchanges = !isCancelledExchange && userCan('exchanges.view');
  // Sending an exchange-processing line back to Delivered cancels the linked
  // replacement order, which needs both exchange cancellation and order
  // cancelling — in the stores those orders belong to.
  const canCancelExchange = !isCancelledExchange && userCan('exchanges.cancel') && userCan('orders.cancel');
  const canStartExchange = !isCancelledExchange && canViewExchanges && userCan('exchanges.create') && userCan('orders.create');
  // Use the focused editor for booked orders; the full form is intentionally
  // hidden because it cannot preserve a live courier booking.
  const showFullOrderEdit = canEditOrder && !hasDispatchedHistory;

  // Independent reads: run together to cut order-detail latency without changing
  // behavior. Pre-order availability reuses the already-loaded order (cached
  // aggregate) and one batched balance read instead of re-reading the order.
  const shortageLines = order.lines
    .filter((line) => ['PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH'].includes(line.status))
    .map((line) => ({ id: line.id, stockItemId: line.stockItemId, sku: line.sku, productTitle: line.productTitle, quantity: line.quantity, status: line.status }));
  const [preOrderAvailable, returns] = await Promise.all([
    order.status === 'PRE_ORDER'
      ? getAvailabilityForStores([order.store.id], shortageLines.map((line) => line.stockItemId))
          .then((availability) => stockShortagesForLines(shortageLines, availability, order.store.id).length === 0)
      : Promise.resolve(false),
    // The return/exchange context derived from the aggregate loaded above —
    // no second read of the same order. `returnContextFromAggregate` returns
    // null when derivation could differ from the dedicated read (a bounded
    // collection at its cap, incoming exchange links, a pre-projection cache
    // snapshot), and only then is `getReturnContext()` issued.
    Promise.resolve(returnContextFromAggregate(order, user)).then((derived) => derived ?? getReturnContext(order.id, user)),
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
    /*
     * Confirming receipt of the original goods needs `exchanges.receive` in
     * every store the receipt touches: the receiving store, the original order's
     * store and the replacement order's store.
     */
    const canReceive = Boolean(
      !isCancelledExchange &&
      link.exchangeOrder &&
      canViewExchanges &&
      canInStore(user, storeId, 'exchanges.receive') &&
      canInStore(user, order.store.id, 'exchanges.receive') &&
      canInStore(user, link.exchangeOrder.storeId, 'exchanges.receive')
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
  // The selector identifies items by image + SKU; the image URL travels in the
  // existing read model (no extra query, no schema change).
  const orderLineById = new Map(order.lines.map((line) => [line.id, line]));
  const exchangeEligibleLines = returns.lines
    .filter((line) => line.status === 'DELIVERED' && line.returnable > 0)
    .map((line) => ({
      id: line.id,
      productTitle: line.productTitle,
      variantLabel: line.variantLabel,
      sku: line.sku,
      // The line's stored image URL, read from the already-loaded order lines —
      // no extra query, no schema change.
      imageUrl: (orderLineById.get(line.id)?.imageUrl ?? null) as string | null,
      eligible: line.returnable,
    }));
  const skuByLineId = Object.fromEntries(order.lines.map((line) => [line.id, line.sku]));
  const returnDeliveryStatuses = new Set<string>(Object.keys(RETURN_DELIVERY_STATUS_LABELS));
  const orderLinesById = new Map(order.lines.map((line) => [line.id, line]));

  const historyForAllocation = (line: (typeof order.lines)[number]) => {
    const ownHistory = statusHistoryForDisplay.filter(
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
        for (const event of statusHistoryForDisplay) {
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

    /*
     * A line's dispatch history is only ever the transitions actually recorded
     * against it (or inherited from a split parent). Order-level dispatch is not
     * proof that any particular line shipped — a line whose own history has no
     * Dispatched event was never dispatched and must not display one.
     */
    return [...new Map(events.map((event) => [event.id, event])).values()]
      // Newest first, with the id as a stable tiebreak so two events recorded
      // inside the same transaction never swap places between renders.
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id))
      .map((event) => ({
        id: event.id,
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        quantity: event.quantity,
        reason: event.reason,
        note: event.note,
        actorName: event.actorName,
        // The isSystem flag travels in the read model so the transition history
        // can hide system-generated reasons without guessing from the text.
        isSystem: event.isSystem,
        createdAt: event.createdAt.toISOString(),
      }));
  };

  /*
   * Order status is not line status. Only a genuinely Dispatched line (its own
   * recorded transition) may take delivery/return outcomes — a Pending,
   * Confirmed or Ready line of a dispatched order stays listed under its real
   * status and gets no actions that require physical dispatch. A directly
   * recorded courier return is final only after receipt and inspection are
   * confirmed in the action dialog and the service posts the stock movement.
   */
  const lineOutcomeAllocations = order.lines
    .filter((line) => returnDeliveryStatuses.has(line.status))
    .map((line) => {
      const status = line.status as ReturnDeliveryStatus;
      const quantity = line.quantity;
      const availableByTarget: Partial<Record<ReturnDeliveryStatus, number>> = {};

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
        /** The replacement items and what each was sold for on the exchange order. */
        exchangeItems: ExchangeItem[];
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
              const exchangeOrderLines = returns.order.exchangeLinks
                .find((candidate) => candidate.id === link.id)?.exchangeOrder?.lines ?? [];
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
                exchangeItems: exchangeItemsFromOrderLines(exchangeOrderLines),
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
    exchangeItems: ExchangeItem[];
  }>();
  for (const link of returnsView.exchanges) {
    if (!link.exchangeOrder) continue;
    const item = createdExchangeOrdersById.get(link.exchangeOrder.id) ?? {
      id: link.exchangeOrder.id,
      code: link.exchangeOrder.code,
      status: link.exchangeOrder.status,
      lines: [],
      exchangeItems: exchangeItemsFromOrderLines(link.exchangeOrder.lines),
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
      /*
       * A replacement order with no surviving exchange link has no priced source
       * for its items in the cached order projection, so it stays a historical
       * header. Reading those prices would mean another query on every order
       * detail view for a case that links have already covered.
       */
      createdExchangeOrdersById.set(child.id, {
        id: child.id,
        code: child.code,
        status: child.status,
        lines: [],
        exchangeItems: [],
      });
    }
  }
  const createdExchangeOrders = [...createdExchangeOrdersById.values()];
  // One provider-configuration read feeds both the booking options and the
  // consignment's provider label.
  const courierConfiguration = canManageCourier || order.consignment ? await courierConfigurationSummary() : [];
  const courierOptions = canManageCourier
    ? courierConfiguration
        .filter((entry) => entry.provider.id !== 'manual' && entry.effective)
        .map((entry) => ({ id: entry.provider.id as string, name: entry.provider.name }))
    : [];
  const providerName = order.consignment
    ? (courierConfiguration.find((entry) => entry.provider.id === order.consignment!.provider)?.provider.name ??
      order.consignment.provider)
    : '';
  const defaultRecipientAddress = [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ');
  // The editor's editable collection excludes cancelled lines (history only);
  // the full `order.lines` collection stays untouched for display/history.
  const orderEditorLines = buildOrderEditorLines(order.lines);
  /*
   * One shared financial model drives every order-money figure on this page. It
   * is computed from the authoritative collection/charge/refund records and the
   * immutable cost snapshots; nothing is read from a cached Order column.
   */
  const financials = computeOrderFinancials({
    id: order.id,
    channel: order.channel,
    isExchange: order.isExchange,
    originalOrderId: order.originalOrderId,
    collectable: order.collectable?.amount ?? null,
    collections: order.collections,
    charges: order.charges,
    refunds: order.refunds,
    lines: order.lines.map((line) => ({
      id: line.id,
      status: line.status,
      quantity: line.quantity,
      productCostSnapshot: line.productCostSnapshot,
      lineTotal: line.lineTotal,
      productTitle: line.productTitle,
      sku: line.sku,
    })),
    exchangeLinks: order.exchangeLinksAsNew.map((link) => ({
      id: link.id,
      quantity: link.quantity,
      status: link.status,
      originalUnitCostSnapshot: link.originalUnitCostSnapshot,
      originalCostSnapshot: link.originalCostSnapshot,
    })),
  });
  const codDue = outstandingAfterCollections(order.collectable?.amount ?? null, financials.totalCollected);
  const canViewFinancialSummary = user.isSuperAdmin || can(user, 'audit.accounting');
  const dispatchedCost = order.lines
    .filter((line) => ['DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'EXCHANGED'].includes(line.status))
    .reduce((sum, line) => sum.plus(dec(line.productCostSnapshot ?? 0).mul(line.quantity)), dec(0));
  /*
   * The Exchange relationship blocks, both directions. Every item row is built
   * from historical order-line snapshots: the original side from the exchange
   * links' own line snapshots (with each link's selected quantity, one row per
   * link so multiple links to the same line stay separate), the replacement
   * side from the replacement order's own lines. Item status is always the
   * line's own status; the link lifecycle travels separately in `linkStatus`.
   * No query runs per item — the lines arrive with the order projection and
   * the single returns read above.
   */
  const exchangeRelationshipBlocks = !canViewExchanges ? [] : [
    ...(previousExchangeOrder ? [{
      key: `prev-${previousExchangeOrder.id}`,
      left: {
        code: previousExchangeOrder.code,
        href: `/orders/${previousExchangeOrder.id}`,
        status: previousExchangeOrder.status,
        isCurrent: false,
        roleLabel: 'Original order',
        itemLabel: 'Items selected for exchange',
        items: coverage
          ? coverage.lines.map((link) => relationshipItemFromHistoricalLine(link.originalLine, link.quantity, link.status, `prev-link-${link.id}`))
          : [],
      },
      right: {
        code: order.code,
        href: `/orders/${order.id}`,
        status: order.status,
        isCurrent: true,
        roleLabel: 'Current order (replacement)',
        itemLabel: 'Exchange counterpart items',
        items: order.lines.map((line) => relationshipItemFromHistoricalLine(line, line.quantity, null, `prev-line-${line.id}`)),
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
          items: returnsView.exchanges
            .filter((link) => link.exchangeOrderId === created.id)
            .map((link) => relationshipItemFromHistoricalLine(link.originalLine, link.quantity, link.status, `created-link-${link.id}`)),
        },
        right: {
          code: created.code,
          href: `/orders/${created.id}`,
          status: created.status,
          isCurrent: false,
          roleLabel: 'Replacement order',
          itemLabel: 'Exchange counterpart items',
          // Always the replacement order's own lines — including historical
          // links whose line detail predates the cached snapshot.
          items: (replacement?.lines ?? []).map((line) => relationshipItemFromHistoricalLine(line, line.quantity, null, `created-line-${line.id}`)),
        },
      };
    }),
  ];
  /*
   * Activity History: the three audit sources are first normalized into raw
   * events with their identity evidence (event type, order/line reference,
   * transition, quantity, actor, exact transaction timestamp) and then run
   * through the unified deduplication layer — one displayed entry per logical
   * event, supporting info (references, before/after, delivery details, user
   * and system reasons) merged in. Pure in-memory work over rows already
   * loaded: no additional database reads, no changes to the audit records.
   */
  const rawActivityEvents: RawActivityEvent[] = [
    ...statusHistoryForDisplay.map((entry) => ({
      id: `status:${entry.id}`,
      sourceKind: 'status' as const,
      createdAt: entry.createdAt,
      actorId: entry.actorId ?? null,
      actorName: entry.actorName,
      isSystem: entry.isSystem,
      scope: entry.scope,
      orderLineId: entry.orderLineId,
      fromStatus: entry.fromStatus,
      toStatus: entry.toStatus,
      quantity: entry.quantity,
      title: `${entry.scope === 'ORDER' ? 'Order' : humanize(entry.scope)} status${entry.fromStatus ? `: ${humanize(entry.fromStatus)} → ${humanize(entry.toStatus)}` : `: ${humanize(entry.toStatus)}`}`,
      detail: entry.orderLineId
        ? `${entry.quantity ?? '—'} unit(s) · ${skuByLineId[entry.orderLineId] ?? 'Line history'}`
        : entry.quantity !== null ? `${entry.quantity} unit(s)` : null,
      reason: entry.reason ?? null,
      reference: null,
      beforeData: null,
      afterData: null,
    })),
    ...order.deliveries.map((entry) => ({
      id: `delivery:${entry.id}`,
      sourceKind: 'delivery' as const,
      createdAt: entry.createdAt,
      actorId: entry.actorId ?? null,
      actorName: entry.actorName,
      isSystem: entry.isSystem,
      event: entry.event,
      title: humanize(entry.event),
      detail: entry.detail ?? null,
      reason: null,
      reference: null,
      beforeData: null,
      afterData: null,
    })),
    ...order.activityLogs.map((entry) => ({
      id: `activity:${entry.id}`,
      sourceKind: 'activity' as const,
      createdAt: entry.createdAt,
      actorId: entry.actorId ?? null,
      actorName: entry.actorName,
      isSystem: entry.isSystem,
      module: entry.module,
      action: entry.action,
      title: `${humanize(entry.module)} · ${humanize(entry.action)}`,
      detail: null,
      reason: entry.reason ?? null,
      reference: entry.entityRef ?? null,
      beforeData: entry.beforeData ?? null,
      afterData: entry.afterData ?? null,
    })),
  ];
  const relatedActivity = normalizeOrderActivityEvents(rawActivityEvents);

  /*
   * One combined timeline for the Overview and Items tab (spec 7.2): order-level
   * status moves and the courier's own status updates, both read straight from
   * the persisted status history. Line-level quantity outcomes belong to the
   * Return & delivery panel and are deliberately not mixed in here, and nothing
   * is invented — a row that has no previous status simply shows the new one.
   */
  const webhookLogKeys = new Set(
    (
      await prisma.orderDeliveryLog.findMany({
        where: { orderId: id, courierEventId: { not: null } },
        select: { event: true, createdAt: true },
      })
    ).map((entry) => `${entry.event}|${entry.createdAt.toISOString()}`),
  );
  const activityTimeline = statusHistoryForDisplay
    .filter((entry) => entry.scope === 'ORDER' || entry.scope === 'COURIER')
    .map((entry) => {
      const isCourier = entry.scope === 'COURIER';
      return {
        id: entry.id,
        kind: (isCourier ? 'courier' : 'order') as 'courier' | 'order',
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        fromLabel: entry.fromStatus
          ? (isCourier ? COURIER_STATUS_LABELS[entry.fromStatus as keyof typeof COURIER_STATUS_LABELS] ?? humanize(entry.fromStatus) : ORDER_STATUS_LABELS[entry.fromStatus as keyof typeof ORDER_STATUS_LABELS] ?? humanize(entry.fromStatus))
          : null,
        toLabel: isCourier
          ? COURIER_STATUS_LABELS[entry.toStatus as keyof typeof COURIER_STATUS_LABELS] ?? humanize(entry.toStatus)
          : ORDER_STATUS_LABELS[entry.toStatus as keyof typeof ORDER_STATUS_LABELS] ?? humanize(entry.toStatus),
        reason: entry.reason,
        actorName: entry.actorName,
        source: isCourier
          ? `${entry.actorName ?? 'Courier'} · ${webhookLogKeys.has(`COURIER_${entry.toStatus}|${entry.createdAt.toISOString()}`) ? 'Webhook' : 'API'}`
          : (entry.actorName ?? 'System'),
        isSystem: entry.isSystem,
        createdAt: entry.createdAt,
      };
    })
    // Newest first, id as a stable tiebreak so same-transaction rows never swap.
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id));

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

  return {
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
    can: userCan,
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
    pendingExchangeReceipts: canViewExchanges ? pendingExchangeReceipts : [],
    internalStatusDisplay,
    defaultReturnStoreId,
    refundPanelEntries,
    exchangeEligibleLines,
    lineOutcomeAllocations,
    previousExchangeOrder: canViewExchanges ? previousExchangeOrder : null,
    createdExchangeOrders: canViewExchanges ? createdExchangeOrders : [],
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
  };
}
