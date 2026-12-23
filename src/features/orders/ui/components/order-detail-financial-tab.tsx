import type { OrderDetailTabProps } from './order-detail-tab-props';
import Link from 'next/link';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { TabsContent } from '@/components/ui/tabs';
import { Separator } from '@/components/ui/separator';
import { RefundsPanel } from '@/features/returns/ui/components//refunds-panel';
import { formatMoney } from '@/lib/money';
import { Row } from './order-detail-tab-row';
import { can } from '@/lib/auth/authorize';

/**
 * Financial summary.
 *
 * Every figure comes from the shared order financial model: collections,
 * charges, refunds and immutable cost snapshots. The tab shows the records the
 * numbers were built from, so nothing here can drift from the ledger.
 */
export function OrderDetailFinancialTab({
  order,
  isCancelledExchange,
  showCosts,
  can,
  returns,
  refundPanelEntries,
  financials,
  dispatchedCost,
}: OrderDetailTabProps) {
  const collectable = financials.collectable;
  const formulaParts = [
    `collections ${formatMoney(financials.totalCollected)}`,
    `charges −${formatMoney(financials.totalCharges)}`,
    `refunds −${formatMoney(financials.totalRefunds)}`,
    `product cost −${formatMoney(financials.productCost)}`,
    ...(financials.originalExchangedCost.greaterThan(0) ? [`original exchange cost +${formatMoney(financials.originalExchangedCost)}`] : []),
  ];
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
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Discounts</p>
              <div className="space-y-1.5">
                <Row label="Line-level discounts" value={`−${formatMoney(order.lineDiscountTotal)}`} />
                <Row
                  label="Order-level discount"
                  value={order.orderDiscountType === 'PERCENT'
                    ? `−${formatMoney(order.orderDiscountAmount)} (${order.orderDiscountValue?.toString() ?? '0'}%)`
                    : `−${formatMoney(order.orderDiscountAmount)}`}
                />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">Order-level discount is kept separate and not distributed across product lines.</p>
            </div>
            <Row label="Delivery charge" value={`+${formatMoney(order.deliveryCharge)}`} />
            <Separator />
            <Row label="Collectable amount (authoritative)" value={collectable === null ? 'Not computed' : formatMoney(collectable)} strong />
            <div className="rounded-md border border-primary/30 bg-primary/5 px-3 py-2.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {order.channel === 'IN_STORE' ? 'Total due (counter sale)' : 'Still to collect'}
                </span>
                <span className="text-base font-semibold tabular-nums">{formatMoney(financials.outstanding)}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Collectable amount minus everything already received. In-store sales collect in full at the counter and never carry a delivery charge.
              </p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Collections, charges &amp; refunds</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {/*
              Settlement status is financial information: it lives here, behind
              the Financial summary permission gate, and nowhere else on the
              order detail page.
            */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Settlement status</span>
              <StatusBadge status={order.settlementStatus} />
            </div>
            <Row label="Total collected (every source)" value={formatMoney(financials.totalCollected)} />
            <Row label="Collected at the counter / manually" value={formatMoney(financials.manualCollected)} />
            {financials.onlineCollected.greaterThan(0) ? <Row label="Collected online" value={formatMoney(financials.onlineCollected)} /> : null}
            {order.channel !== 'IN_STORE' ? (
              <>
                <Row label="Collected by the courier" value={formatMoney(financials.courierCollected)} />
                <Row label="Courier delivery charge" value={formatMoney(financials.courierDeliveryCharge)} />
                <Row label="Courier COD charge" value={formatMoney(financials.courierCodCharge)} />
                {showCosts && financials.courierOtherCharges.greaterThan(0) ? <Row label="Other courier charges" value={formatMoney(financials.courierOtherCharges)} /> : null}
                {showCosts && financials.courierReturnCharges.greaterThan(0) ? <Row label="Courier return charges" value={formatMoney(financials.courierReturnCharges)} /> : null}
              </>
            ) : null}
            <Row label="Total charges" value={`−${formatMoney(financials.totalCharges)}`} />
            <Separator />
            <Row label="Net received" value={formatMoney(financials.netReceived)} strong />
            <Row label="Total refunded" value={`−${formatMoney(financials.totalRefunds)}`} />

            <div className="space-y-1.5 border-t pt-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Collection records</p>
              {order.collections.length === 0 ? (
                <p className="text-xs text-muted-foreground">No money has been recorded against this order yet.</p>
              ) : order.collections.map((collection) => (
                <p key={collection.id} className="flex items-center justify-between gap-2 text-xs">
                  <span>
                    {collection.source === 'COURIER' ? 'Courier' : collection.source === 'ONLINE' ? 'Online' : 'Manual'} · {collection.paymentMethod.replace('_', ' ').toLowerCase()}
                    {collection.recordedByName ? ` · ${collection.recordedByName}` : ''}
                  </span>
                  <span className="tabular-nums">{formatMoney(collection.amount)}</span>
                </p>
              ))}
            </div>

            {order.paymentAssociations.length > 0 ? (
              <div className="space-y-1.5 border-t pt-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Courier payment matches</p>
                {order.paymentAssociations.map((association) => (
                  <p key={association.id} className="flex items-center justify-between gap-2 text-xs">
                    <span>
                      {association.courierPayment ? (
                        <Link href={`/courier-payment/${association.courierPayment.id}`} className="font-mono underline-offset-2 hover:underline">
                          Courier · {association.courierPayment.paymentId}
                        </Link>
                      ) : 'Payment record'}
                    </span>
                    <span className="tabular-nums">{formatMoney(association.amount)}</span>
                  </p>
                ))}
              </div>
            ) : order.settlementStatus !== 'NOT_APPLICABLE' ? (
              <p className="border-t pt-2 text-xs text-muted-foreground">Not yet matched to a courier payment. Settlement stays unsettled until it is.</p>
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
            <Row label="Cost of delivered / exchanged quantities" value={formatMoney(financials.productCost)} />
            {financials.originalExchangedCost.greaterThan(0) ? (
              <Row label="Original exchanged item cost (captured at exchange creation)" value={`+${formatMoney(financials.originalExchangedCost)}`} />
            ) : null}
            <p className="text-xs text-muted-foreground">
              Uses the historical cost snapshot of Delivered, Exchanged, and Exchange Processing quantities only; returned, cancelled, damaged, and lost quantities are excluded.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Profit / loss</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className={`rounded-md border px-3 py-3 ${financials.profitLoss.greaterThanOrEqualTo(0) ? 'border-success/30 bg-success/5' : 'border-destructive/30 bg-destructive/5'}`}>
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Calculated profit / loss</p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{formatMoney(financials.profitLoss)}</p>
              {!financials.resolved ? (
                <p className="mt-1 text-xs text-muted-foreground">
                  Unresolved: {financials.unresolvedReasons.join(' ')} This order cannot be submitted to a payment batch until it resolves.
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5 rounded-md bg-muted/30 p-3 text-xs text-muted-foreground">
              <p className="font-medium text-foreground/80">Calculation</p>
              <p>Collections − charges − refunds − qualifying historical product cost + original exchanged item cost</p>
              <p className="tabular-nums text-foreground/80">{formulaParts.join(' · ')}</p>
            </div>
          </CardContent>
        </Card>
      </div>

      <RefundsPanel
        orderId={order.id}
        refunds={refundPanelEntries}
        paid={returns.paid.toFixed(2)}
        refunded={financials.totalRefunds.toFixed(2)}
        refundable={returns.refundable.toFixed(2)}
        canRecordRefund={!isCancelledExchange && can('refunds.record')}
        canOverrideRefund={!isCancelledExchange && can('refunds.override')}
        canRefundOrder={!isCancelledExchange && returns.canRefund}
      />
    </TabsContent>
  );
}
