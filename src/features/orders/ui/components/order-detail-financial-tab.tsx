import type { OrderDetailTabProps } from './order-detail-tab-props';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { TabsContent } from '@/components/ui/tabs';
import { Separator } from '@/components/ui/separator';
import { RefundsPanel } from '@/features/returns/ui/components//refunds-panel';
import { formatMoney, dec, money } from '@/lib/money';
import { payableAfterAdvance } from '@/features/orders/shared';
import { Row } from './order-detail-tab-row';

export function OrderDetailFinancialTab({
  order,
  isCancelledExchange,
  showCosts,
  can,
  returns,
  refundPanelEntries,
  profitSnapshot,
  dispatchedCost,
}: OrderDetailTabProps) {
  return (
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
  );
}
