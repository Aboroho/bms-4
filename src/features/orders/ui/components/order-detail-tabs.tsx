import Link from 'next/link';
import { ArrowRight, BadgeCheck, Ban, Clock, MapPin, PackageCheck, PackageSearch, Phone, ShoppingBag, Truck } from 'lucide-react';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Separator } from '@/components/ui/separator';
import { CourierPanel } from '@/features/courier/ui/components//courier-panel';
import { isCourierDemoAllowed } from '@/integrations/courier';
import { ExchangePanel } from '@/features/returns/ui/components//exchange-panel';
import { RefundsPanel } from '@/features/returns/ui/components//refunds-panel';
import { ExchangeHistoryTab } from '@/features/returns/ui/components//exchange-history-tab';
import { formatMoney, dec, money } from '@/lib/money';
import { OrderLineEditor } from '@/features/orders/ui/components//order-line-editor';
import { LineOutcomesPanel } from '@/features/orders/ui/components//line-outcomes-panel';
import { OrderCustomerEditor } from '@/features/orders/ui/components//order-customer-editor';
import { payableAfterAdvance } from '@/features/orders/shared';
import { formatDateTime } from '@/lib/dates';
import { CopyButton } from '@/components/shared/copy-button';
import { formatPhone } from '@/lib/validation/phone';
import type { OrderStatus } from '@prisma/client';
import type { loadOrderDetailPage } from '@/features/orders/server';

type Loader = Awaited<ReturnType<typeof loadOrderDetailPage>>;

/**
 * Order detail tab panels: line items, customer/courier, returns, delivery, audit.
 */
export function OrderDetailTabs({
  user,
  order,
  isCancelledExchange,
  showCosts,
  canManageCourier,
  can,
  requiresEditReason,
  canEditOrder,
  canEditLineItems,
  canRecordDelivery,
  catalogueOptions,
  returns,
  returnStores,
  pendingExchangeReceipts,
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
}: Pick<Loader, 'user' | 'order' | 'isCancelledExchange' | 'showCosts' | 'canManageCourier' | 'can' | 'requiresEditReason' | 'canEditOrder' | 'canEditLineItems' | 'canRecordDelivery' | 'catalogueOptions' | 'returns' | 'returnStores' | 'pendingExchangeReceipts' | 'defaultReturnStoreId' | 'refundPanelEntries' | 'exchangeEligibleLines' | 'lineOutcomeAllocations' | 'previousExchangeOrder' | 'createdExchangeOrders' | 'courierOptions' | 'providerName' | 'defaultRecipientAddress' | 'orderEditorLines' | 'codDue' | 'profitSnapshot' | 'canViewFinancialSummary' | 'dispatchedCost' | 'exchangeRelationshipBlocks' | 'relatedActivity'>) {
  return (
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
              <Row label="COD amount" value={formatMoney(order.consignment.codAmount)} />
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
                    label={order.channel === 'IN_STORE' ? 'Actual amount collected (in-store)' : 'Actual amount collected by the courier'}
                    value={formatMoney(order.collectedAmount ?? (order.channel === 'IN_STORE' ? (order.amountPaid ?? 0) : 0))}
                  />
                  <Row label="Total refunded amount" value={`−${formatMoney(order.refundedAmount ?? 0)}`} />
                  {order.channel !== 'IN_STORE' ? (
                    <>
                      <Row label="Courier delivery charge" value={formatMoney(order.courierDeductionDelivery ?? 0)} />
                      <Row label="Courier COD charge" value={formatMoney(order.courierDeductionCod ?? 0)} />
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
                        const receivedFromCourier = courierReportedReceived
                          ?? money(profitSnapshot.courierCollected.minus(profitSnapshot.courierDeliveryCharge).minus(profitSnapshot.codCharge));
                        const receivedSource = courierReportedReceived === null ? 'Matched order projection' : 'Courier API';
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
                                Received from courier: {formatMoney(receivedFromCourier)} · {receivedSource}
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
                    <p>Total collected + linked exchange item cost − COD charge − Courier delivery charge − qualifying historical item cost</p>
                    <p className="tabular-nums text-foreground/80">
                      {formatMoney(profitSnapshot.totalCollected)} + {formatMoney(profitSnapshot.exchangeItemCost)} − {formatMoney(profitSnapshot.codCharge)} − {formatMoney(profitSnapshot.courierDeliveryCharge)} − {formatMoney(profitSnapshot.resolvedLineItemCost)}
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
