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
import { ReturnsPanel } from '@/features/returns/components/returns-panel';
import { ExchangePanel } from '@/features/returns/components/exchange-panel';
import { ReturnsExchangesTab } from '@/features/returns/components/returns-exchanges-tab';
import { getReturnContext, exchangeCoverage, returnsAndExchanges } from '@/features/returns/service';
import { CancelExchangeOrderButton } from '@/features/returns/components/cancel-exchange-order-button';
import { getOrderDetail, stockShortagesFor } from '@/features/orders/service';
import { DomainError } from '@/lib/errors';
import { formatMoney, dec, money } from '@/lib/money';
import { OrderLineEditor } from '@/features/orders/components/order-line-editor';
import { DeliveryOutcomesPanel } from '@/features/orders/components/delivery-outcomes-panel';
import { ResolveAttentionButton } from '@/features/orders/components/resolve-attention-button';
import { OrderCustomerEditor } from '@/features/orders/components/order-customer-editor';
import { OrderLifecycleActions } from '@/features/orders/components/order-lifecycle-actions';
import { getCatalogueOptions } from '@/features/catalogue/queries';
import { payableAfterAdvance } from '@/features/orders/pricing';
import { formatDateTime } from '@/lib/dates';
import { CopyButton } from '@/components/shared/copy-button';
import { formatPhone } from '@/lib/validation/phone';
import { hasOrderStatusOverride } from '@/lib/permissions';
import { INTERNAL_STATUS_LABELS, COURIER_STATUS_LABELS, SETTLEMENT_STATUS_LABELS } from '@/features/orders/status';
import { PRE_DISPATCH_STATUSES } from '@/features/orders/status-rules';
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
  const preOrderAvailable = order.internalStatus === 'PRE_ORDER' ? (await stockShortagesFor(order.id, user)).length === 0 : false;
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
  const canStartReturn = user.isAdministrator || user.permissions.has('returns.manage');
  const showReturnDeliveryTab = Boolean(order.dispatchedAt || order.attentionNeeded) || ['DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'EXCHANGED', 'MIXED'].includes(order.internalStatus);
  // Use the focused editor for booked orders; the full form is intentionally
  // hidden because it cannot preserve a live courier booking.
  const showFullOrderEdit = canEditOrder && !hasDispatchedHistory;
  // The line editor's picker needs the same options the create form uses; only
  // fetch them when the current user is allowed to edit these lines.
  const catalogueOptions = canEditLineItems ? await getCatalogueOptions() : { categories: [], brands: [] };
  const returns = await getReturnContext(order.id);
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
  const returnStores = await prisma.store.findMany({
    where: { isActive: true, ...(user.isAdministrator ? {} : { id: { in: user.storeIds } }) },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  const defaultReturnStoreId = returnStores.some((store) => store.id === order.store.id)
    ? order.store.id
    : returnStores[0]?.id ?? '';
  // Spec 9.5 / 10.5: the tab tables and the exchange coverage on an exchange order.
  const returnsView = returnsAndExchanges(returns);
  const coverage = exchangeCoverage(returns);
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

  // The same alarms the list surfaces, spelled out for the detail view.
  const warnings: string[] = [];
  if (order.courierSyncStatus === 'REQUIRED') warnings.push('Courier Sync Required');
  if (order.courierStatus === 'UNKNOWN') warnings.push('Courier conflict');
  if (order.lineResolutionNeeded) warnings.push('Line Resolution Needed');
  if (order.attentionNeeded) warnings.push('Courier delivery outcome needs review');
  // Spec 10.3: the alarm is that the exchanged goods have not arrived yet — it
  // never blocks the exchange from completing.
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
              <Button asChild variant="outline">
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
              isAdministrator={user.isAdministrator}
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

      {order.lineResolutionNeeded ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-info/40 bg-info/5 px-3 py-2 text-sm">
          <span className="flex items-center gap-2">
            <AlertTriangle className="size-4 text-info" />
            Line Resolution Needed — a line&apos;s delivered, returned or exchanged quantity no longer adds up to what was sold.
          </span>
          <span className="flex gap-1.5">
            <Badge variant="info">Delivered</Badge>
            <Badge variant="muted">Return processing</Badge>
            <span className="text-xs text-muted-foreground">Resolve per line under Items.</span>
          </span>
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
                    <dd className={isLatest ? 'whitespace-nowrap font-semibold text-foreground' : 'whitespace-nowrap text-foreground/80'}>
                      {formatDateTime(entry.value)}
                    </dd>
                  </div>
                </div>
              );
            })}
        </dl>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
              <CardTitle className="text-base">Items</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">Placed {formatDateTime(order.createdAt)}</span>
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
              </div>
            </CardHeader>
            <CardContent className="p-0">
              {/*
               * Phones read the lines as cards. Seven columns including money
               * and two statuses do not survive a 320px viewport, and scrolling
               * the panel sideways hides the quantity of the line being priced.
               */}
              <ul className="divide-y md:hidden">
                {order.lines.map((line) => (
                  <li key={line.id} className="space-y-2 p-3">
                    <div className="flex items-start gap-2">
                      {line.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={line.imageUrl} alt="" className="size-9 shrink-0 rounded border object-cover" />
                      ) : (
                        <span className="flex size-9 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                          <PackageSearch className="size-3.5" aria-hidden />
                        </span>
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">
                          {line.productTitle}
                          {line.variantLabel ? <span className="text-muted-foreground"> · {line.variantLabel}</span> : null}
                        </p>
                        <p className="truncate font-mono text-xs text-muted-foreground">{line.sku}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={line.status} />
                      {line.returnedQuantity > 0 ? <Badge variant="muted">expected return {line.returnedQuantity}</Badge> : null}
                      {line.exchangedQuantity > 0 ? <Badge variant="info">exchanged {line.exchangedQuantity}</Badge> : null}
                      {line.pendingInspectionQuantity > 0 ? (
                        <Badge variant="warning">legacy disposition pending {line.pendingInspectionQuantity}</Badge>
                      ) : null}
                    </div>
                    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Qty</dt>
                        <dd className="tabular-nums">
                          {line.quantity}
                          {line.isPriceOverridden ? <Badge variant="warning" className="ml-1">price</Badge> : null}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Unit</dt>
                        <dd className="tabular-nums">{formatMoney(line.unitPrice)}</dd>
                      </div>
                      <div className="flex justify-between gap-2">
                        <dt className="text-muted-foreground">Discount</dt>
                        <dd className="tabular-nums">
                          {line.discountType
                            ? `${formatMoney(line.lineDiscount)}${line.discountType === 'PERCENT' ? ` (${line.discountValue?.toString()}%)` : ''}`
                            : '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-2 font-medium">
                        <dt>Total</dt>
                        <dd className="tabular-nums">{formatMoney(line.lineTotal)}</dd>
                      </div>
                      {showCosts ? (
                        <div className="flex justify-between gap-2 text-muted-foreground">
                          <dt>Cost at sale</dt>
                          <dd className="tabular-nums">{line.productCostSnapshot ? formatMoney(line.productCostSnapshot) : '—'}</dd>
                        </div>
                      ) : null}
                    </dl>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableHead className="pl-6">Item</TableHead>
                      <TableHead className="text-right">Qty</TableHead>
                      <TableHead className="text-right">Unit price</TableHead>
                      <TableHead className="text-right">Discount</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead>Delivery status</TableHead>
                      <TableHead>Legacy receipt</TableHead>
                      {showCosts ? <TableHead className="text-right">Unit cost at sale</TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {order.lines.map((line) => (
                      <TableRow key={line.id}>
                        <TableCell className="pl-6">
                          <p className="text-sm font-medium">
                            {line.productTitle}
                            {line.variantLabel ? <span className="text-muted-foreground"> · {line.variantLabel}</span> : null}
                          </p>
                          <p className="font-mono text-xs text-muted-foreground">{line.sku}</p>
                          {line.returnedQuantity > 0 || line.exchangedQuantity > 0 || line.pendingInspectionQuantity > 0 ? (
                            <p className="mt-0.5 flex flex-wrap gap-1">
                              {line.returnedQuantity > 0 ? <Badge variant="muted">expected return {line.returnedQuantity}</Badge> : null}
                              {line.exchangedQuantity > 0 ? <Badge variant="info">exchanged {line.exchangedQuantity}</Badge> : null}
                              {line.pendingInspectionQuantity > 0 ? (
                                <Badge variant="warning">legacy disposition pending {line.pendingInspectionQuantity}</Badge>
                              ) : null}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {line.quantity}
                          {line.isPriceOverridden ? (
                            <Badge variant="warning" className="ml-1">
                              price
                            </Badge>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatMoney(line.unitPrice)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {line.discountType
                            ? `${formatMoney(line.lineDiscount)}${line.discountType === 'PERCENT' ? ` (${line.discountValue?.toString()}%)` : ''}`
                            : '—'}
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">{formatMoney(line.lineTotal)}</TableCell>
                        <TableCell>
                          <StatusBadge status={line.status} />
                        </TableCell>
                        <TableCell>
                          {line.pendingInspectionQuantity > 0 ? (
                            <Badge variant="warning">Legacy pending · {line.pendingInspectionQuantity}</Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        {showCosts ? (
                          <TableCell className="text-right tabular-nums text-muted-foreground">
                            {line.productCostSnapshot ? `${formatMoney(line.productCostSnapshot)}` : '—'}
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>

          {/*
            Spec 7.5. Items stays a card above (it is the primary artefact);
            everything else lives in these tabs, in the spec's order.
          */}
          <Tabs defaultValue="customer">
            <TabsList className="flex w-full flex-wrap justify-start">
              <TabsTrigger value="customer">Customer &amp; Delivery</TabsTrigger>
              <TabsTrigger value="financial">Financial Summary</TabsTrigger>
              {showReturnDeliveryTab ? <TabsTrigger value="delivery">Return &amp; Delivery</TabsTrigger> : null}
              <TabsTrigger value="returns">Returns &amp; Exchanges</TabsTrigger>
              <TabsTrigger value="related">Related Orders</TabsTrigger>
              <TabsTrigger value="history">Activity History ({order.statusHistory.length})</TabsTrigger>
              <TabsTrigger value="courier">Courier</TabsTrigger>
            </TabsList>

            <TabsContent value="customer" className="mt-3">
              <div className="grid gap-3 sm:grid-cols-2">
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
                  {order.customerId ? (
                    <Link href={`/customers/${order.customerId}`} className="text-xs underline">
                      Open customer record
                    </Link>
                  ) : null}
                </div>
                <div className="space-y-2 rounded-lg border bg-card p-3 text-sm">
                  <p className="text-xs font-medium uppercase text-muted-foreground">Delivery</p>
                  <p className="flex items-start gap-1.5">
                    <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    <span>
                      {order.deliveryAddress}
                      <br />
                      {[order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ')}
                    </span>
                  </p>
                  {order.deliveryNote ? <p className="text-xs text-muted-foreground">Note: {order.deliveryNote}</p> : null}
                  {order.courierNote ? <p className="text-xs text-muted-foreground">Courier note: {order.courierNote}</p> : null}
                  <p className="text-xs text-muted-foreground">Channel · {order.channel.replaceAll('_', ' ').toLowerCase()}</p>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="financial" className="mt-3">
              {/*
                Why each number is what it is. The old list was a flat run of
                labels: correct, but it made people re-derive the arithmetic to
                answer the only question that matters — how much is still owed.
              */}
              <div className="space-y-1.5 rounded-lg border bg-card p-3 text-sm">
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
                  <span>Customer pays</span>
                  <span className="tabular-nums">{formatMoney(order.customerCollectable)}</span>
                </div>
                <div className="flex justify-between gap-3 text-muted-foreground">
                  <span>Paid so far</span>
                  <span className="tabular-nums">−{formatMoney(collectedGross)}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Still to collect</span>
                  <span className="tabular-nums font-medium">{formatMoney(order.customerCollectable.minus(collectedGross))}</span>
                </div>
                {dec(order.refundedAmount ?? 0).greaterThan(0) ? (
                  <div className="flex justify-between gap-3 text-warning-foreground dark:text-warning">
                    <span>Refunded to customer</span>
                    <span className="tabular-nums">{formatMoney(order.refundedAmount)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between gap-3 border-t pt-1.5 font-semibold">
                  <span>Net collected</span>
                  <span className="tabular-nums">{formatMoney(netCollected)}</span>
                  <span className="sr-only">
                    Customer paid {formatMoney(collectedGross)}, refunded {formatMoney(order.refundedAmount)}, so the business kept{' '}
                    {formatMoney(netCollected)}.
                  </span>
                </div>
                {/*
                  These two are the fields that actually change the money, so they
                  live together with a one-line statement of what changing them does.
                */}
                <div className="mt-2 grid gap-1.5 rounded-md bg-muted/40 p-2 text-xs">
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">Delivery charge</span>
                    <span className="tabular-nums">{formatMoney(order.deliveryCharge)}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span className="text-muted-foreground">Order discount</span>
                    <span className="tabular-nums">
                      {order.orderDiscountType === 'PERCENT'
                        ? `${order.orderDiscountValue?.toString() ?? '0'}% · ${formatMoney(order.orderDiscountAmount)}`
                        : formatMoney(order.orderDiscountAmount)}
                    </span>
                  </div>
                  <p className="text-muted-foreground">
                    Change either one through <span className="font-medium">Edit items</span> — the totals above are recalculated on save,
                    so nothing here is edited directly.
                  </p>
                </div>
              </div>
            </TabsContent>

            {showReturnDeliveryTab ? (
              <TabsContent value="delivery" className="mt-3 space-y-4">
                <DeliveryOutcomesPanel
                  orderId={order.id}
                  version={order.version}
                  canRecordDelivery={canRecordDelivery}
                  canStartReturn={canStartReturn}
                  lines={order.lines.map((line) => ({
                    id: line.id,
                    productTitle: line.productTitle,
                    variantLabel: line.variantLabel,
                    sku: line.sku,
                    quantity: line.quantity,
                    status: line.status,
                    returnedQuantity: line.returnedQuantity,
                    restockedQuantity: line.restockedQuantity,
                    damagedQuantity: line.damagedQuantity,
                  }))}
                />
                {can('returns.manage') || can('refunds.record') ? (
                  <ReturnsPanel
                    orderId={order.id}
                    orderCode={order.code}
                    defaultStoreId={defaultReturnStoreId}
                    stores={returnStores}
                    lines={returns.lines.map((line) => ({
                      id: line.id,
                      productTitle: line.productTitle,
                      variantLabel: line.variantLabel,
                      sku: line.sku,
                      quantity: line.quantity,
                      unitPrice: line.unitPrice.toFixed(2),
                      returnedQuantity: line.returnedQuantity,
                      restockedQuantity: line.restockedQuantity,
                      damagedQuantity: line.damagedQuantity,
                      exchangedQuantity: line.exchangedQuantity,
                      returnable: line.returnable,
                      splitFromPosition: line.splitFromPosition,
                    }))}
                    entries={returns.order.returnEntries.map((entry) => ({
                      id: entry.id,
                      code: entry.code,
                      orderLineId: entry.orderLineId,
                      quantity: entry.quantity,
                      reasonKind: entry.reasonKind,
                      status: entry.status,
                      receivedAt: entry.receivedAt?.toISOString() ?? null,
                      receivedQuantity: entry.receivedQuantity,
                      restockedQuantity: entry.restockedQuantity,
                      damagedQuantity: entry.damagedQuantity,
                      note: entry.note,
                      createdAt: entry.createdAt.toISOString(),
                      actorName: entry.actorName,
                    }))}
                    refunds={returns.order.refunds.map((refund) => ({
                      id: refund.id,
                      code: refund.code,
                      amount: refund.amount.toFixed(2),
                      method: refund.method,
                      reasonKind: refund.reasonKind,
                      refundDate: refund.refundDate.toISOString(),
                      isOverride: refund.isOverride,
                      note: refund.note,
                      actorName: refund.actorName,
                    }))}
                    paid={returns.paid.toFixed(2)}
                    refunded={order.refundedAmount.toFixed(2)}
                    refundable={returns.refundable.toFixed(2)}
                    canManageReturns={can('returns.manage')}
                    canRefund={can('refunds.record')}
                    canOverrideRefund={can('refunds.override')}
                    canStartReturn={returns.canStartReturn && can('returns.manage')}
                    canRefundOrder={returns.canRefund}
                  />
                ) : null}
              </TabsContent>
            ) : null}

            <TabsContent value="returns" className="mt-3">
              <ReturnsExchangesTab
                returns={returnsView.returns.map((entry) => ({
                  id: entry.id,
                  code: entry.code,
                  productTitle: entry.productTitle,
                  variantLabel: entry.variantLabel,
                  sku: entry.sku,
                  quantity: entry.quantity,
                  received: entry.received,
                  restocked: entry.restockedQuantity,
                  damaged: entry.damagedQuantity,
                  outstanding: entry.outstanding,
                  dispositionOutstanding: entry.dispositionOutstanding,
                  reasonKind: entry.reasonKind,
                  note: entry.note,
                  startedByName: entry.actorName,
                  startedAt: entry.createdAt.toISOString(),
                  receivedAt: entry.receivedAt?.toISOString() ?? null,
                  outcome: entry.outcome,
                }))}
                exchanges={returnsView.exchanges.map((link) => ({
                  id: link.id,
                  quantity: link.quantity,
                  received: link.goodsReceivedQuantity,
                  restocked: link.goodsRestockedQuantity,
                  damaged: link.goodsDamagedQuantity,
                  outstanding: link.goodsOutstandingQuantity,
                  status: link.status,
                  productTitle: link.originalLine.productTitle,
                  variantLabel: link.originalLine.variantLabel,
                  sku: link.originalLine.sku,
                  startedByName: link.actorName,
                  goodsReceivedAt: link.goodsReceivedAt?.toISOString() ?? null,
                  exchangeOrder: link.exchangeOrder
                    ? { id: link.exchangeOrder.id, code: link.exchangeOrder.code, internalStatus: link.exchangeOrder.internalStatus }
                    : null,
                }))}
              />

              {/*
                The operations live in this tab, next to the history they act on.
                They used to sit below the tab strip in the page body: starting a
                return meant scrolling past every other card, and the tab that
                summarised returns had no way to do anything with them.
              */}
              {can('returns.manage') || can('refunds.record') || can('exchanges.manage') ? (
                <div className="space-y-4">
                  <ExchangePanel
                    orderId={order.id}
                    orderCode={order.code}
                    defaultStoreId={defaultReturnStoreId}
                    stores={returnStores}
                    lines={returns.lines
                      // Spec 10.1: only Delivered units not already in an exchange qualify.
                      .filter((line) => line.status === 'DELIVERED' && line.returnable > 0)
                      .map((line) => ({
                        id: line.id,
                        productTitle: line.productTitle,
                        variantLabel: line.variantLabel,
                        sku: line.sku,
                        eligible: line.returnable,
                      }))}
                    links={returnsView.exchanges.map((link) => ({
                      id: link.id,
                      quantity: link.quantity,
                      status: link.status,
                      originalLineId: link.originalLineId,
                      productTitle: link.originalLine.productTitle,
                      sku: link.originalLine.sku,
                      goodsReceivedQuantity: link.goodsReceivedQuantity,
                      goodsRestockedQuantity: link.goodsRestockedQuantity,
                      goodsDamagedQuantity: link.goodsDamagedQuantity,
                      outstanding: link.goodsOutstandingQuantity,
                      goodsReceivedAt: link.goodsReceivedAt?.toISOString() ?? null,
                      exchangeOrder: link.exchangeOrder
                        ? {
                            id: link.exchangeOrder.id,
                            code: link.exchangeOrder.code,
                            internalStatus: link.exchangeOrder.internalStatus,
                          }
                        : null,
                    }))}
                    canManageExchanges={can('exchanges.manage')}
                    canStartExchange={returns.canExchange && can('exchanges.manage')}
                  />
                </div>
              ) : null}
            </TabsContent>

            <TabsContent value="related" className="mt-3">
              {order.originalOrder || order.exchangeOrders.length > 0 ? (
                <div className="space-y-2">
                  {order.originalOrder ? (
                    <Link
                      href={`/orders/${order.originalOrder.id}`}
                      className="flex items-center justify-between rounded-md border bg-card p-3 text-sm hover:bg-accent"
                    >
                      <span>
                        <Badge variant="muted" className="mr-1.5">
                          Original
                        </Badge>
                        {order.originalOrder.code}
                      </span>
                      <span className="text-xs text-muted-foreground">This order was raised from it</span>
                    </Link>
                  ) : null}
                  {order.exchangeOrders.map((entry) => (
                    <Link
                      key={entry.id}
                      href={`/orders/${entry.id}`}
                      className="flex items-center justify-between rounded-md border bg-card p-3 text-sm hover:bg-accent"
                    >
                      <span>
                        <Badge variant="info" className="mr-1.5">
                          Exchange
                        </Badge>
                        {entry.code}
                      </span>
                      <span className="flex items-center gap-2 text-xs text-muted-foreground">
                        <StatusBadge status={entry.internalStatus} />
                        {formatMoney(entry.customerCollectable)}
                      </span>
                    </Link>
                  ))}
                  {/* Spec 10.5: an exchange order names the original lines it covers. */}
                  {coverage ? (
                    <div className="rounded-md border bg-card p-3 text-xs">
                      <p className="mb-1.5 font-medium">
                        Covers {coverage.units} unit(s) from{' '}
                        <Link href={`/orders/${coverage.originalOrder.id}`} className="underline underline-offset-2">
                          {coverage.originalOrder.code}
                        </Link>
                      </p>
                      <ul className="space-y-0.5 text-muted-foreground">
                        {coverage.lines.map((line) => (
                          <li key={line.id} className="flex justify-between gap-3">
                            <span>
                              {line.originalLine.productTitle}
                              {line.originalLine.variantLabel ? ` · ${line.originalLine.variantLabel}` : ''}
                            </span>
                            <span className="tabular-nums">
                              ×{line.quantity} · {humanize(line.status)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="rounded-lg border bg-card p-6 text-center text-sm text-muted-foreground">
                  No related orders — this order stands alone.
                </p>
              )}
            </TabsContent>

            <TabsContent value="history" className="mt-3">
              <div className="space-y-1.5">
                {order.statusHistory.map((entry) => (
                  <div
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-xs"
                  >
                    <span className="font-medium">
                      <Badge variant="outline" className="mr-1.5 text-[10px] uppercase">
                        {entry.scope === 'ORDER' ? 'internal' : entry.scope.toLowerCase()}
                      </Badge>
                      {entry.fromStatus ? `${humanize(entry.fromStatus)} → ` : ''}
                      {humanize(entry.toStatus)}
                    </span>
                    <span className="text-muted-foreground">
                      {entry.actorName ?? 'System'} · {formatDateTime(entry.createdAt)}
                      {entry.reason ? ` · ${entry.reason}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            </TabsContent>

            <TabsContent value="courier" className="mt-3">
              {!canManageCourier && order.consignment ? (
                <div className="space-y-2 rounded-lg border bg-card p-3 text-sm">
                  <p className="flex items-center justify-between gap-2">
                    <span className="font-medium">{order.consignment.provider}</span>
                    <StatusBadge status={order.consignment.status} />
                  </p>
                  {/* Each identifier carries its own copy control so neither has to
                      be picked out of the middle of a combined string. */}
                  <p className="flex flex-wrap items-center gap-1 font-mono text-xs text-muted-foreground">
                    <span>{order.consignment.consignmentId ?? 'no id'}</span>
                    <CopyButton value={order.consignment.consignmentId} label="Consignment ID" />
                    <span>·</span>
                    <span>{order.consignment.trackingCode ?? 'no tracking code'}</span>
                    <CopyButton value={order.consignment.trackingCode} label="Tracking code" />
                  </p>
                  <p className="flex justify-between">
                    <span className="text-muted-foreground">COD amount</span>
                    <span className="tabular-nums">{formatMoney(order.consignment.codAmount)}</span>
                  </p>
                  <p className="flex justify-between">
                    <span className="text-muted-foreground">Submitted</span>
                    <span>{formatDateTime(order.consignment.submittedAt)}</span>
                  </p>
                </div>
              ) : null}

              {canManageCourier ? (
                <CourierPanel
                  orderId={order.id}
                  orderCode={order.code}
                  orderConfirmed={order.internalStatus === 'CONFIRMED'}
                  courierStatus={order.courierStatus}
                  internalStatus={order.internalStatus}
                  consignment={
                    order.consignment
                      ? {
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
                        }
                      : null
                  }
                  defaults={{
                    recipientName: order.customerName,
                    recipientPhone: order.customerPhone ?? '',
                    recipientAddress: defaultRecipientAddress,
                    codAmount: codDue.toFixed(2),
                  }}
                  providerOptions={courierOptions}
                  demoAllowed={isCourierDemoAllowed()}
                  canBook={canManageCourier}
                  canSync={canManageCourier}
                />
              ) : null}
            </TabsContent>
          </Tabs>

          {can('returns.manage') || can('refunds.record') || can('exchanges.manage') ? (
            <div className="space-y-4">
              <ReturnsPanel
                orderId={order.id}
                orderCode={order.code}
                defaultStoreId={defaultReturnStoreId}
                stores={returnStores}
                lines={returns.lines.map((line) => ({
                  id: line.id,
                  productTitle: line.productTitle,
                  variantLabel: line.variantLabel,
                  sku: line.sku,
                  quantity: line.quantity,
                  unitPrice: line.unitPrice.toFixed(2),
                  returnedQuantity: line.returnedQuantity,
                  restockedQuantity: line.restockedQuantity,
                  damagedQuantity: line.damagedQuantity,
                  exchangedQuantity: line.exchangedQuantity,
                  returnable: line.returnable,
                  splitFromPosition: line.splitFromPosition,
                }))}
                entries={returns.order.returnEntries.map((entry) => ({
                  id: entry.id,
                  code: entry.code,
                  orderLineId: entry.orderLineId,
                  quantity: entry.quantity,
                  reasonKind: entry.reasonKind,
                  status: entry.status,
                  receivedAt: entry.receivedAt?.toISOString() ?? null,
                  receivedQuantity: entry.receivedQuantity,
                  restockedQuantity: entry.restockedQuantity,
                  damagedQuantity: entry.damagedQuantity,
                  note: entry.note,
                  createdAt: entry.createdAt.toISOString(),
                  actorName: entry.actorName,
                }))}
                refunds={returns.order.refunds.map((refund) => ({
                  id: refund.id,
                  code: refund.code,
                  amount: refund.amount.toFixed(2),
                  method: refund.method,
                  reasonKind: refund.reasonKind,
                  refundDate: refund.refundDate.toISOString(),
                  isOverride: refund.isOverride,
                  note: refund.note,
                  actorName: refund.actorName,
                }))}
                paid={returns.paid.toFixed(2)}
                refunded={order.refundedAmount.toFixed(2)}
                refundable={returns.refundable.toFixed(2)}
                canManageReturns={can('returns.manage')}
                canRefund={can('refunds.record')}
                canOverrideRefund={can('refunds.override')}
                canStartReturn={returns.canStartReturn && can('returns.manage')}
                canRefundOrder={returns.canRefund}
              />
              <ExchangePanel
                orderId={order.id}
                orderCode={order.code}
                defaultStoreId={defaultReturnStoreId}
                stores={returnStores}
                lines={returns.lines
                  // Spec 10.1: only Delivered units not already in an exchange qualify.
                  .filter((line) => line.status === 'DELIVERED' && line.returnable > 0)
                  .map((line) => ({
                    id: line.id,
                    productTitle: line.productTitle,
                    variantLabel: line.variantLabel,
                    sku: line.sku,
                    eligible: line.returnable,
                  }))}
                links={returnsView.exchanges.map((link) => ({
                  id: link.id,
                  quantity: link.quantity,
                  status: link.status,
                  originalLineId: link.originalLineId,
                  productTitle: link.originalLine.productTitle,
                  sku: link.originalLine.sku,
                  goodsReceivedQuantity: link.goodsReceivedQuantity,
                  goodsRestockedQuantity: link.goodsRestockedQuantity,
                  goodsDamagedQuantity: link.goodsDamagedQuantity,
                  outstanding: link.goodsOutstandingQuantity,
                  goodsReceivedAt: link.goodsReceivedAt?.toISOString() ?? null,
                  exchangeOrder: link.exchangeOrder
                    ? {
                        id: link.exchangeOrder.id,
                        code: link.exchangeOrder.code,
                        internalStatus: link.exchangeOrder.internalStatus,
                      }
                    : null,
                }))}
                canManageExchanges={can('exchanges.manage')}
                canStartExchange={returns.canExchange && can('exchanges.manage')}
              />
            </div>
          ) : null}
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Payment</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label="Items gross" value={formatMoney(order.grossAmount)} />
              <Row label="Line discounts" value={`−${formatMoney(order.lineDiscountTotal)}`} />
              {order.orderDiscountAmount.greaterThan(0) ? (
                <Row label="Order discount" value={`−${formatMoney(order.orderDiscountAmount)}`} />
              ) : null}
              <Row label="Delivery charge" value={formatMoney(order.deliveryCharge)} />
              <Separator />
              <Row label="Customer pays" value={formatMoney(order.customerCollectable)} strong />
              <Row label="Collected" value={formatMoney(order.collectedAmount ?? order.amountPaid)} />
              {/*
                What the courier is instructed to collect. This is the number that
                decides whether the parcel is handed over, so it gets a block of its
                own rather than a line among the arithmetic.
              */}
              <div className="my-1 rounded-md border border-primary/30 bg-primary/5 px-2.5 py-2">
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
              {showCosts && order.courierDeductionDelivery ? (
                <Row label="Courier deducted delivery" value={formatMoney(order.courierDeductionDelivery)} />
              ) : null}
              <p className="pt-1 text-[11px] text-muted-foreground">Refunds can never exceed the amount collected.</p>

              {/* Spec 12.6: the courier payment this order was matched into. */}
              {order.paymentAssociations.length > 0 ? (
                <div className="space-y-1 border-t pt-1.5">
                  {order.paymentAssociations.map((association) => (
                    <div key={association.id} className="text-[11px]">
                      <p className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1">
                          <Link href={`/payments/${association.courierPayment.id}`} className="font-mono underline-offset-2 hover:underline">
                            {association.courierPayment.paymentId}
                          </Link>
                          <CopyButton value={association.courierPayment.paymentId} label="Courier payment ID" />
                        </span>
                        <span className="tabular-nums">{formatMoney(association.amount)}</span>
                      </p>
                      <p className="text-muted-foreground">
                        Payment {association.courierPayment.paymentId} ·{' '}
                        {Number(association.allocatedDeduction) > 0
                          ? `charges ${formatMoney(association.allocatedDeduction)} allocated`
                          : 'no allocated charges'}
                      </p>
                    </div>
                  ))}
                </div>
              ) : order.settlementStatus !== 'NOT_APPLICABLE' ? (
                <p className="border-t pt-1.5 text-[11px] text-muted-foreground">
                  Not yet matched to a courier payment. Settlement stays UNSETTLED until it is.
                </p>
              ) : null}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Customer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p className="font-medium">
                {order.customerId ? (
                  <Link href={`/customers/${order.customerId}`} className="underline-offset-2 hover:underline">
                    {order.customerName}
                  </Link>
                ) : (
                  <span className="flex items-center gap-1">
                    {order.customerName}
                    <CopyButton value={order.customerName} label="Customer name" />
                  </span>
                )}
              </p>
              <p className="flex flex-wrap items-center gap-1.5 tabular-nums text-muted-foreground">
                <Phone className="size-3.5" /> {formatPhone(order.customerPhone)}
                <CopyButton value={formatPhone(order.customerPhone)} label="Phone number" />
                {order.customerAltPhone ? (
                  <>
                    <span>· {formatPhone(order.customerAltPhone)}</span>
                    <CopyButton value={formatPhone(order.customerAltPhone)} label="Alternate phone" />
                  </>
                ) : null}
              </p>
              <p className="flex items-start gap-1.5 text-muted-foreground">
                <MapPin className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  {order.deliveryAddress}
                  {order.deliveryUpazila ? `, ${order.deliveryUpazila}` : ''}, {order.deliveryDistrict}
                </span>
                <CopyButton
                  value={[order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ')}
                  label="Delivery address"
                />
              </p>
              {order.deliveryNote ? <p className="rounded bg-muted/40 p-2 text-xs">{order.deliveryNote}</p> : null}
              {order.internalNote ? (
                <p className="rounded bg-muted/40 p-2 text-xs text-muted-foreground">Internal: {order.internalNote}</p>
              ) : null}
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                <ShoppingBag className="size-3" /> Channel: {order.channel.replaceAll('_', ' ').toLowerCase()}
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Dimensions</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <ShoppingBag className="size-3.5" /> Internal
                </span>
                <StatusBadge status={order.internalStatus} label={internalStatusDisplay} />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <Truck className="size-3.5" /> Courier
                </span>
                <StatusBadge status={order.courierStatus} />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <Wallet className="size-3.5" /> Settlement
                </span>
                <StatusBadge status={order.settlementStatus} />
              </div>
              <p className="text-[11px] text-muted-foreground">
                {INTERNAL_STATUS_LABELS[order.internalStatus]} · {COURIER_STATUS_LABELS[order.courierStatus]} ·{' '}
                {SETTLEMENT_STATUS_LABELS[order.settlementStatus]}. These move independently.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Summary</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-xs text-muted-foreground">
              <Row label="Lines" value={String(order.lines.length)} />
              <Row label="Net collected" value={formatMoney(netCollected)} />
              {order.isExchange ? <p>This is an exchange order linked to an original order. Prices are settled independently.</p> : null}
              {order.courierSyncStatus === 'REQUIRED' ? (
                <p className="text-warning-foreground dark:text-warning">
                  Courier reports a status that conflicts with the internal workflow.
                </p>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>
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

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? 'font-semibold' : ''}`}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}
