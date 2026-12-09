import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { MapPin, Pencil, Phone, ShoppingBag, Truck, Wallet } from 'lucide-react';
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
import { getReturnContext } from '@/features/returns/service';
import { getOrderDetail } from '@/features/orders/service';
import { DomainError } from '@/lib/errors';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import { formatPhone } from '@/lib/validation/phone';
import { INTERNAL_STATUS_LABELS, COURIER_STATUS_LABELS, SETTLEMENT_STATUS_LABELS } from '@/features/orders/status';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const order = await prisma.order.findUnique({ where: { id }, select: { code: true } });
  return { title: order?.code ?? 'Order' };
}

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('orders.view');
  const { id } = await params;
  const order = await getOrderDetail(id).catch((error) => {
    if (error instanceof DomainError && error.code === 'NOT_FOUND') notFound();
    throw error;
  });
  const showCosts = user.isAdministrator || user.permissions.has('costs.view');
  const canChangeStatus =
    user.isAdministrator ||
    ['orders.confirm', 'orders.hold', 'orders.cancel', 'orders.dispatch'].some((permission) => user.permissions.has(permission as never));
  const canOverride = user.isAdministrator || user.permissions.has('orders.status_override');
  const refunded = order.refundedAmount;
  const canManageCourier = user.isAdministrator || user.permissions.has('orders.courier');
  const can = (permission: string) => user.isAdministrator || user.permissions.has(permission as never);
  // Spec 7.7: orders.edit covers everything up to "ready to dispatch". Later
  // statuses have already moved stock or money and need the separate
  // edit-after-dispatch permission.
  const EDITABLE_STATUSES = ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH'];
  const canEditOrder =
    user.isAdministrator ||
    (can('orders.edit') &&
      (EDITABLE_STATUSES.includes(order.internalStatus) || can('orders.edit_after_dispatch')));
  const returns = await getReturnContext(order.id);
  const courierOptions = canManageCourier
    ? (await courierConfigurationSummary())
        .filter((entry) => entry.provider.id !== 'manual' && entry.effective)
        .map((entry) => ({ id: entry.provider.id as string, name: entry.provider.name }))
    : [];
  const providerName = order.consignment
    ? (await courierConfigurationSummary()).find((entry) => entry.provider.id === order.consignment!.provider)?.provider.name ?? order.consignment.provider
    : '';
  const defaultRecipientAddress = [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ');
  const netCollected = (order.collectedAmount ?? order.amountPaid ?? (order.courierStatus === 'DELIVERED' ? order.customerCollectable : 0)) ?? 0;

  return (
    <div className="space-y-5">
      <PageHeader
        title={order.code}
        description={
          <span className="flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge status={order.internalStatus} />
            <span className="text-muted-foreground">Courier</span>
            <StatusBadge status={order.courierStatus} />
            <span className="text-muted-foreground">Settlement</span>
            <StatusBadge status={order.settlementStatus} />
            <Badge variant="outline">{order.store.name}</Badge>
            {order.isExchange ? <Badge variant="info">Exchange order</Badge> : null}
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
            {canEditOrder ? (
              <Button asChild variant="outline">
                <Link href={`/orders/${order.id}/edit`}>
                  <Pencil className="size-4" /> Edit order
                </Link>
              </Button>
            ) : null}
            <OrderStatusActions orderId={order.id} currentStatus={order.internalStatus} version={order.version} canOverride={canOverride} canChangeStatus={canChangeStatus} />
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <CardTitle className="text-base">Items</CardTitle>
              <span className="text-xs text-muted-foreground">Placed {formatDateTime(order.createdAt)}</span>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-muted/40 hover:bg-muted/40">
                      <TableHead className="pl-6">Item</TableHead>
                      <TableHead className="text-right">Qty</TableHead>
                      <TableHead className="text-right">Unit price</TableHead>
                      <TableHead className="text-right">Discount</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead>Line status</TableHead>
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
                              {line.returnedQuantity > 0 ? <Badge variant="muted">returned {line.returnedQuantity}</Badge> : null}
                              {line.exchangedQuantity > 0 ? <Badge variant="info">exchanged {line.exchangedQuantity}</Badge> : null}
                              {line.pendingInspectionQuantity > 0 ? <Badge variant="warning">inspection {line.pendingInspectionQuantity}</Badge> : null}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {line.quantity}
                          {line.isPriceOverridden ? <Badge variant="warning" className="ml-1">price</Badge> : null}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{formatMoney(line.unitPrice)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {line.discountType ? `${formatMoney(line.lineDiscount)}${line.discountType === 'PERCENT' ? ` (${line.discountValue?.toString()}%)` : ''}` : '—'}
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">{formatMoney(line.lineTotal)}</TableCell>
                        <TableCell>
                          <StatusBadge status={line.status} />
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

          <Tabs defaultValue="history">
            <TabsList>
              <TabsTrigger value="history">History ({order.statusHistory.length})</TabsTrigger>
              <TabsTrigger value="returns">Returns ({order.returnEntries.length})</TabsTrigger>
              <TabsTrigger value="refunds">Refunds ({order.refunds.length})</TabsTrigger>
              <TabsTrigger value="courier">Courier</TabsTrigger>
            </TabsList>
            <TabsContent value="history" className="mt-3">
              <div className="space-y-1.5">
                {order.statusHistory.map((entry) => (
                  <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-xs">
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
            <TabsContent value="returns" className="mt-3">
              {order.returnEntries.length === 0 ? (
                <p className="rounded-lg border bg-card p-6 text-center text-sm text-muted-foreground">No returns recorded for this order.</p>
              ) : (
                <div className="space-y-2">
                  {order.returnEntries.map((entry) => (
                    <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card p-3 text-sm">
                      <div>
                        <p className="font-mono text-xs font-medium">{entry.code}</p>
                        <p className="text-xs text-muted-foreground">
                          {entry.reasonKind.replaceAll('_', ' ').toLowerCase()} · qty {entry.quantity}
                        </p>
                      </div>
                      <Badge variant="warning">{humanize(entry.status)}</Badge>
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>
            <TabsContent value="refunds" className="mt-3">
              {order.refunds.length === 0 ? (
                <p className="rounded-lg border bg-card p-6 text-center text-sm text-muted-foreground">No refunds recorded for this order.</p>
              ) : (
                <div className="space-y-2">
                  {order.refunds.map((refund) => (
                    <div key={refund.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-card p-3 text-sm">
                      <div>
                        <p className="font-mono text-xs font-medium">{refund.code}</p>
                        <p className="text-xs text-muted-foreground">
                          {refund.method.replaceAll('_', ' ').toLowerCase()} · {formatDateTime(refund.refundDate)}
                        </p>
                      </div>
                      <span className="font-medium tabular-nums">{formatMoney(refund.amount)}</span>
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>
            <TabsContent value="courier" className="mt-3">
              {order.consignment ? (
                <div className="space-y-3 rounded-lg border bg-card p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-medium">{order.consignment.provider}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        {order.consignment.consignmentId ?? 'no id'} · {order.consignment.trackingCode ?? 'no tracking code'}
                      </p>
                    </div>
                    <StatusBadge status={order.consignment.status} />
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">COD amount</span>
                    <span className="tabular-nums">{formatMoney(order.consignment.codAmount)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Submitted</span>
                    <span>{formatDateTime(order.consignment.submittedAt)}</span>
                  </div>
                  {order.consignment.trackingUrl ? (
                    <Link href={order.consignment.trackingUrl} className="text-xs underline" target="_blank" rel="noreferrer">
                      Open tracking page
                    </Link>
                  ) : null}
                </div>
              ) : (
                <p className="rounded-lg border bg-card p-6 text-center text-sm text-muted-foreground">
                  Not booked with a courier yet. Courier booking becomes available once the order is confirmed.
                </p>
              )}
            </TabsContent>
          </Tabs>

          {canManageCourier ? (
            <CourierPanel
              orderId={order.id}
              orderCode={order.code}
              orderConfirmed={['CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED'].includes(order.internalStatus)}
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
                codAmount: order.customerCollectable.toFixed(2),
              }}
              providerOptions={courierOptions}
              demoAllowed={isCourierDemoAllowed()}
              canBook={canManageCourier}
              canSync={canManageCourier}
            />
          ) : null}

          {can('returns.manage') || can('returns.inspect') || can('refunds.record') || can('exchanges.manage') ? (
            <div className="space-y-4">
              <ReturnsPanel
                orderId={order.id}
                orderCode={order.code}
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
                  inspectionStatus: line.inspectionStatus,
                }))}
                entries={returns.order.returnEntries.map((entry) => ({
                  id: entry.id,
                  code: entry.code,
                  orderLineId: entry.orderLineId,
                  quantity: entry.quantity,
                  reasonKind: entry.reasonKind,
                  status: entry.status,
                  receivedAt: entry.receivedAt?.toISOString() ?? null,
                  inspectedAt: entry.inspectedAt?.toISOString() ?? null,
                  restockedQuantity: entry.restockedQuantity,
                  damagedQuantity: entry.damagedQuantity,
                  note: entry.note,
                  createdAt: entry.createdAt.toISOString(),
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
                canInspect={can('returns.inspect')}
                canRefund={can('refunds.record')}
                canOverrideRefund={can('refunds.override')}
                canStartReturn={returns.canStartReturn && can('returns.manage')}
                canRefundOrder={returns.canRefund}
              />
              <ExchangePanel
                orderId={order.id}
                orderCode={order.code}
                storeId={order.store.id}
                lines={returns.lines.map((line) => ({
                  id: line.id,
                  productTitle: line.productTitle,
                  variantLabel: line.variantLabel,
                  sku: line.sku,
                  unitPrice: line.unitPrice.toFixed(2),
                  returnable: line.returnable,
                }))}
                links={returns.order.exchangeLinks.map((link) => ({
                  id: link.id,
                  quantity: link.quantity,
                  status: link.status,
                  originalLineId: link.originalLineId,
                  goodsReceivedAt: link.goodsReceivedAt?.toISOString() ?? null,
                  exchangeOrder: link.exchangeOrder
                    ? {
                        id: link.exchangeOrder.id,
                        code: link.exchangeOrder.code,
                        internalStatus: link.exchangeOrder.internalStatus,
                        customerCollectable: link.exchangeOrder.customerCollectable.toFixed(2),
                      }
                    : null,
                }))}
                canExchange={returns.canExchange && can('exchanges.manage')}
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
              {order.orderDiscountAmount.greaterThan(0) ? <Row label="Order discount" value={`−${formatMoney(order.orderDiscountAmount)}`} /> : null}
              <Row label="Delivery charge" value={formatMoney(order.deliveryCharge)} />
              <Separator />
              <Row label="Customer pays" value={formatMoney(order.customerCollectable)} strong />
              <Row label="Collected" value={formatMoney(order.collectedAmount ?? order.amountPaid)} />
              {refunded.greaterThan(0) ? <Row label="Refunded" value={`−${formatMoney(refunded)}`} /> : null}
              {showCosts && order.courierDeductionDelivery ? <Row label="Courier deducted delivery" value={formatMoney(order.courierDeductionDelivery)} /> : null}
              <p className="pt-1 text-[11px] text-muted-foreground">Refunds can never exceed the amount collected.</p>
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
                  order.customerName
                )}
              </p>
              <p className="flex items-center gap-1.5 tabular-nums text-muted-foreground">
                <Phone className="size-3.5" /> {formatPhone(order.customerPhone)}
                {order.customerAltPhone ? <span>· {formatPhone(order.customerAltPhone)}</span> : null}
              </p>
              <p className="flex items-start gap-1.5 text-muted-foreground">
                <MapPin className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  {order.deliveryAddress}
                  {order.deliveryUpazila ? `, ${order.deliveryUpazila}` : ''}, {order.deliveryDistrict}
                </span>
              </p>
              {order.deliveryNote ? <p className="rounded bg-muted/40 p-2 text-xs">{order.deliveryNote}</p> : null}
              {order.internalNote ? <p className="rounded bg-muted/40 p-2 text-xs text-muted-foreground">Internal: {order.internalNote}</p> : null}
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
                <StatusBadge status={order.internalStatus} />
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
                {INTERNAL_STATUS_LABELS[order.internalStatus]} · {COURIER_STATUS_LABELS[order.courierStatus]} · {SETTLEMENT_STATUS_LABELS[order.settlementStatus]}. These move
                independently.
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
              {order.courierSyncStatus === 'REQUIRED' ? <p className="text-warning-foreground dark:text-warning">Courier reports a status that conflicts with the internal workflow.</p> : null}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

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
