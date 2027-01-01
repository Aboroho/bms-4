import { PreviewableImage } from '@/components/shared/image-preview';
import type { OrderDetailTabProps } from './order-detail-tab-props';
import type { ExchangeRelationshipItem } from '@/features/orders/domain/exchange-relationship';
import Link from 'next/link';
import { ArrowRight, PackageSearch } from 'lucide-react';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { TabsContent } from '@/components/ui/tabs';
import { dec, formatMoney } from '@/lib/money';
import { OrderLineEditor } from '@/features/orders/ui/components//order-line-editor';
import { OrderActivityTimeline } from '@/features/orders/ui/components//order-activity-timeline';

/**
 * The SKU of an order item, linked to its base product when the relationship
 * is available and the viewer may open the catalogue. The link target is the
 * canonical `/products/<productId>` page — a variant SKU navigates to its
 * PARENT product, and every line of the same product lands on the same page.
 * The displayed text stays the historical SKU; the treatment is a subtle
 * hover underline plus the shared focus ring, keyboard-accessible as a real
 * link. Without the relationship or the permission the SKU stays plain text.
 */
function ItemSku({ sku, productHref, className }: { sku: string; productHref: string | null | undefined; className: string }) {
  const size = cn('break-all font-mono font-semibold text-foreground', className);
  if (!productHref) return <p className={size}>{sku}</p>;
  return (
    <Link
      href={productHref}
      className={cn(size, 'rounded-sm underline-offset-2 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring')}
    >
      {sku}
    </Link>
  );
}

/**
 * One item inside the Exchange relationship section, on either side. The SKU is
 * the item's primary identifier here — product titles and variant descriptions
 * are deliberately not shown for relationship line items. The status badge is
 * always this order line's own status; quantity, sold price and total come
 * from the historical snapshot. The underlying exchange links and their
 * lifecycle records are untouched — only this presentation is compact.
 */
function ExchangeRelationshipItemRow({ item, productHref }: { item: ExchangeRelationshipItem; productHref?: string }) {
  return (
    <li className="rounded-md border bg-muted/20 px-2.5 py-2">
      <div className="flex items-start gap-2.5">
        <PreviewableImage
          src={item.imageUrl}
          alt={`${item.sku} image`}
          className="size-10 shrink-0 rounded-md"
          placeholder={<PackageSearch className="size-4" aria-hidden />}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
            <ItemSku sku={item.sku} productHref={productHref} className="text-xs" />
            <StatusBadge status={item.status} />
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
  canViewProducts,
  productHrefByLineId,
  requiresEditReason,
  canEditLineItems,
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
                  /*
                   * Desktop: one horizontal row per item — image+SKU, variant,
                   * line status, unit price, quantity, total, as flexible aligned
                   * columns with no horizontal scrolling. Below `lg` the proven
                   * stacked phone layout is preserved unchanged.
                   */
                  <div key={line.id} data-order-line-item className="rounded-xl border bg-background p-3 shadow-sm sm:p-4 lg:flex lg:min-w-0 lg:items-center lg:gap-2 xl:gap-4">
                    {/* (a) Product info: image beside SKU (and the split note).
                        Widths stay flexible at `lg` (a 1024 viewport with the
                        sidebar leaves ~640px of content) and widen at `xl`;
                        the SKU wraps, so nothing is ever clipped. */}
                    <div className="flex min-w-0 gap-3 sm:gap-4 lg:w-40 lg:shrink-0 xl:w-72">
                      <PreviewableImage
                        src={line.imageUrl}
                        alt={`${line.sku} image`}
                        className="size-16 shrink-0 rounded-lg sm:size-20 lg:size-12"
                        placeholder={<PackageSearch className="size-5" aria-hidden />}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <ItemSku sku={line.sku} productHref={canViewProducts ? productHrefByLineId?.[line.id] : null} className="text-sm" />
                            {line.variantLabel ? <p className="mt-0.5 break-words text-xs text-muted-foreground lg:hidden">{line.variantLabel}</p> : null}
                            {line.splitFromPosition ? <p className="mt-1 text-xs text-muted-foreground">Split from line {line.splitFromPosition}</p> : null}
                          </div>
                          <div className="lg:hidden">
                            <StatusBadge status={line.status} />
                          </div>
                        </div>
                      </div>
                    </div>
                    {/* (b) Variant column (desktop) — flexes and wraps. */}
                    <p data-line-variant-column className="hidden min-w-0 flex-1 break-words text-sm text-muted-foreground lg:block lg:min-w-24">
                      {line.variantLabel ?? '—'}
                    </p>
                    {/* (c) The status column (desktop) — the badge wraps inside
                        a bounded column rather than forcing the row wider. */}
                    <div data-line-status-column className="hidden shrink-0 lg:block lg:w-24 xl:w-auto">
                      <StatusBadge status={line.status} className="max-w-full whitespace-normal break-words" />
                    </div>
                    {/* (d) Values: one full-width row of three even columns on
                        mobile; three right-aligned figures inside the desktop row. */}
                    <dl className="mt-3 grid grid-cols-3 gap-x-3 gap-y-2 border-t border-dashed border-border/70 pt-3 lg:mt-0 lg:flex lg:w-64 lg:shrink-0 lg:items-center lg:justify-end lg:gap-2 lg:border-0 lg:pt-0 xl:w-80 xl:gap-4">
                      <div className="min-w-0 lg:w-[4.75rem] lg:text-right xl:w-24">
                        <dt className="break-words text-xs uppercase tracking-wide text-muted-foreground">Unit price</dt>
                        <dd className="mt-0.5 whitespace-nowrap font-medium tabular-nums text-foreground">{formatMoney(effectiveUnit)}</dd>
                      </div>
                      <div className="min-w-0 lg:w-10 lg:text-right xl:w-14">
                        <dt className="break-words text-xs uppercase tracking-wide text-muted-foreground">Quantity</dt>
                        <dd className="mt-0.5 whitespace-nowrap font-medium tabular-nums text-foreground">{line.quantity}</dd>
                      </div>
                      <div className="min-w-0 lg:w-[4.75rem] lg:text-right xl:w-24">
                        <dt className="break-words text-xs uppercase tracking-wide text-muted-foreground">Total</dt>
                        <dd className="mt-0.5 whitespace-nowrap font-medium tabular-nums text-foreground">{formatMoney(line.lineTotal)}</dd>
                      </div>
                    </dl>
                  </div>
                );
              })}

              {/*
                The one Order Notes section: directly below the line-item list,
                each note exactly once on the page. A note with no value creates
                no section at all.
              */}
              {order.internalNote || order.courierNote ? (
                <section aria-label="Order notes" data-order-notes className="min-w-0 space-y-1.5 border-t border-dashed border-border/70 pt-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Order notes</p>
                  {order.internalNote ? (
                    <p className="min-w-0 break-words text-sm leading-snug">
                      <span className="font-medium text-foreground">Internal note:</span>{' '}
                      <span className="text-muted-foreground">{order.internalNote}</span>
                    </p>
                  ) : null}
                  {order.courierNote ? (
                    <p className="min-w-0 break-words text-sm leading-snug">
                      <span className="font-medium text-foreground">Courier note:</span>{' '}
                      <span className="text-muted-foreground">{order.courierNote}</span>
                    </p>
                  ) : null}
                </section>
              ) : null}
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
                              {block.left.items.map((item) => <ExchangeRelationshipItemRow key={item.id} item={item} productHref={canViewProducts ? productHrefByLineId?.[item.id] : undefined} />)}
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
                              {block.right.items.map((item) => <ExchangeRelationshipItemRow key={item.id} item={item} productHref={canViewProducts ? productHrefByLineId?.[item.id] : undefined} />)}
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
