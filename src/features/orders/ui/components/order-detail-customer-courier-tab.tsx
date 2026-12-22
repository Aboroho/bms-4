import type { OrderDetailTabProps } from './order-detail-tab-props';
import Link from 'next/link';
import { MapPin, Phone } from 'lucide-react';
import { StatusBadge } from '@/components/shared/status-badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { TabsContent } from '@/components/ui/tabs';
import { CourierPanel } from '@/features/courier/ui/components//courier-panel';
import { isCourierDemoAllowed } from '@/integrations/courier';
import { formatMoney } from '@/lib/money';
import { OrderCustomerEditor } from '@/features/orders/ui/components//order-customer-editor';
import { formatDateTime } from '@/lib/dates';
import { CopyButton } from '@/components/shared/copy-button';
import { formatPhone } from '@/lib/validation/phone';
import { Row } from './order-detail-tab-row';
import { OrderCourierTracking } from '@/features/courier/ui/components/order-courier-tracking';
import { can } from '@/lib/auth/authorize';

export function OrderDetailCustomerCourierTab({
  user,
  order,
  canManageCourier,
  requiresEditReason,
  canEditOrder,
  courierOptions,
  providerName,
  defaultRecipientAddress,
  orderEditorLines,
  codDue,
}: OrderDetailTabProps) {
  return (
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
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Customer</p>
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
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Sales channel</p>
                  <p className="mt-1 text-foreground">{order.channel.replaceAll('_', ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())}</p>
                </div>
              </div>
              <div className="space-y-4 text-sm">
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Delivery address</p>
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
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Delivery note</p>
                    <p className="mt-1 break-words text-foreground">{order.deliveryNote}</p>
                  </div>
                ) : null}
                {order.courierNote ? (
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Courier note</p>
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
              canDispatch={user.isSuperAdmin || can(user, 'orders.mark_dispatched')}
              canSync={canManageCourier}
            />
          ) : null}

          {/* Loaded on demand: the courier timeline is not part of the initial
              order payload, so this section stays fast on a phone. */}
          {order.courierStatus !== 'NOT_BOOKED' || order.consignment ? (
            <OrderCourierTracking orderId={order.id} />
          ) : null}
        </TabsContent>
  );
}
