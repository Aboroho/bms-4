import type { OrderDetailTabProps } from './order-detail-tab-props';
import Link from 'next/link';
import { ArrowRight, PackageSearch } from 'lucide-react';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { TabsContent } from '@/components/ui/tabs';
import { dec, formatMoney } from '@/lib/money';
import { OrderLineEditor } from '@/features/orders/ui/components//order-line-editor';

export function OrderDetailLineItemsTab({
  order,
  requiresEditReason,
  canEditLineItems,
  catalogueOptions,
  orderEditorLines,
  exchangeRelationshipBlocks,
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
  );
}
