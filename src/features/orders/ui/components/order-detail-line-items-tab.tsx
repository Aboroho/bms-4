import type { OrderDetailTabProps } from './order-detail-tab-props';
import type { ExchangeRelationshipItem } from '@/features/orders/domain/exchange-relationship';
import Link from 'next/link';
import { ArrowRight, PackageSearch } from 'lucide-react';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { TabsContent } from '@/components/ui/tabs';
import { dec, formatMoney } from '@/lib/money';
import { OrderLineEditor } from '@/features/orders/ui/components//order-line-editor';
import { OrderActivityTimeline } from '@/features/orders/ui/components//order-activity-timeline';

function linkLifecycleLabel(status: string) {
  return status.replaceAll('_', ' ').toLowerCase().replace(/^./, (char) => char.toUpperCase());
}

/**
 * One item inside the Exchange relationship section, on either side. Compact
 * stacked layout: the item's own historical snapshot (image, title, variant,
 * SKU), its own historical effective selling price, the displayed quantity and
 * the price × quantity total. The status badge is always this order line's own
 * status; when the row represents an exchange link, the link lifecycle shows
 * separately and is never used as the item's status.
 */
function ExchangeRelationshipItemRow({ item }: { item: ExchangeRelationshipItem }) {
  return (
    <li className="rounded-md border bg-muted/20 px-2.5 py-2">
      <div className="flex items-start gap-2.5">
        {item.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.imageUrl} alt="" className="size-10 shrink-0 rounded-md border object-cover" />
        ) : (
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
            <PackageSearch className="size-4" aria-hidden />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
            <div className="min-w-0">
              <p className="break-words text-xs font-medium text-foreground">{item.productTitle}</p>
              {item.variantLabel ? <p className="break-words text-[11px] text-muted-foreground">{item.variantLabel}</p> : null}
              <p className="break-all font-mono text-[11px] text-muted-foreground">{item.sku}</p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <StatusBadge status={item.status} />
              {item.linkStatus ? (
                <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-medium">
                  Link: {linkLifecycleLabel(item.linkStatus)}
                </Badge>
              ) : null}
            </div>
          </div>
          <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-muted-foreground">
            <div className="flex items-baseline gap-1">
              <dt>Sold price</dt>
              <dd className="font-medium tabular-nums text-foreground">{formatMoney(item.unitPrice)}</dd>
            </div>
            <div className="flex items-baseline gap-1">
              <dt>Qty</dt>
              <dd className="font-medium tabular-nums text-foreground">{item.quantity}</dd>
            </div>
            <div className="flex items-baseline gap-1">
              <dt>Total</dt>
              <dd className="font-medium tabular-nums text-foreground">{formatMoney(item.lineTotal)}</dd>
            </div>
          </dl>
        </div>
      </div>
    </li>
  );
}

export function OrderDetailLineItemsTab({
  order,
  requiresEditReason,
  canEditLineItems,
  catalogueOptions,
  orderEditorLines,
  exchangeRelationshipBlocks,
  activityTimeline,
}: OrderDetailTabProps) {
  return (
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
                // What has already come in reduces the amount due on the edited order.
                amountPaid={order.collections.reduce((total, collection) => total.plus(collection.amount), dec(0)).toString()}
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
                    {/* (a) Product info: image beside SKU, variant, and line status. */}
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
                            {line.splitFromPosition ? <p className="mt-1 text-xs text-muted-foreground">Split from line {line.splitFromPosition}</p> : null}
                          </div>
                          <StatusBadge status={line.status} />
                        </div>
                      </div>
                    </div>
                    {/* (b) Values: one full-width row of three even columns. */}
                    <dl className="mt-3 grid grid-cols-3 gap-x-3 gap-y-2 border-t border-dashed border-border/70 pt-3">
                      <div className="min-w-0">
                        <dt className="break-words text-xs uppercase tracking-wide text-muted-foreground">Unit price</dt>
                        <dd className="mt-0.5 whitespace-nowrap font-medium tabular-nums text-foreground">{formatMoney(effectiveUnit)}</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="break-words text-xs uppercase tracking-wide text-muted-foreground">Quantity</dt>
                        <dd className="mt-0.5 whitespace-nowrap font-medium tabular-nums text-foreground">{line.quantity}</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="break-words text-xs uppercase tracking-wide text-muted-foreground">Total</dt>
                        <dd className="mt-0.5 whitespace-nowrap font-medium tabular-nums text-foreground">{formatMoney(line.lineTotal)}</dd>
                      </div>
                    </dl>
                  </div>
                );
              })}
            </CardContent>
          </Card>

          <OrderActivityTimeline entries={activityTimeline} />

          {exchangeRelationshipBlocks.length > 0 ? (
            <Card data-testid="exchange-relationship">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Exchange relationship</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {exchangeRelationshipBlocks.map((block) => (
                  <div key={block.key} className="rounded-xl border bg-muted/10 p-3 sm:p-4">
                    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] lg:items-stretch">
                      <div className="min-w-0 rounded-lg border bg-card p-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{block.left.roleLabel}</p>
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <Link href={block.left.href} className="font-mono text-sm font-semibold underline-offset-4 hover:underline">{block.left.code}</Link>
                              {block.left.isCurrent ? <Badge variant="info">Current order</Badge> : null}
                            </div>
                          </div>
                          <StatusBadge status={block.left.status} />
                        </div>
                        <div className="mt-3">
                          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{block.left.itemLabel}</p>
                          {block.left.items.length === 0 ? (
                            <p className="mt-1.5 text-xs text-muted-foreground">No line items.</p>
                          ) : (
                            <ul className="mt-1.5 space-y-1.5">
                              {block.left.items.map((item) => <ExchangeRelationshipItemRow key={item.id} item={item} />)}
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
                            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{block.right.roleLabel}</p>
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              <Link href={block.right.href} className="font-mono text-sm font-semibold underline-offset-4 hover:underline">{block.right.code}</Link>
                              {block.right.isCurrent ? <Badge variant="info">Current order</Badge> : null}
                            </div>
                          </div>
                          <StatusBadge status={block.right.status} />
                        </div>
                        <div className="mt-3">
                          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{block.right.itemLabel}</p>
                          {block.right.items.length === 0 ? (
                            <p className="mt-1.5 text-xs text-muted-foreground">No line items.</p>
                          ) : (
                            <ul className="mt-1.5 space-y-1.5">
                              {block.right.items.map((item) => <ExchangeRelationshipItemRow key={item.id} item={item} />)}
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
  );
}
