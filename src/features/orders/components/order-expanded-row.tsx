import Link from 'next/link';
import { ChevronRight, MapPin, Store, Truck } from 'lucide-react';
import { StatusBadge } from '@/components/shared/status-badge';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import { ORDER_STATUS_LABELS, type DerivedOrderStatus } from '@/features/orders/order-derivation';
import { LINE_STATUS_LABELS, type LineStatus } from '@/features/orders/line-policy';
import type { OrderListRow } from '@/features/orders/order-service';

const CHANNEL_LABELS: Record<string, string> = {
  MANUAL: 'Manual',
  WEBSITE: 'Website',
  FACEBOOK: 'Facebook',
  PHONE: 'Phone',
  WHATSAPP: 'WhatsApp',
};

/**
 * What a row shows when it is opened in place.
 *
 * The list is where staff triage; the detail page is where they work. Between the
 * two there was nothing — checking "what was in this order?" meant a full page
 * load and a back button. This shows the lines with their own statuses, the
 * courier state and the last couple of transitions, and links onward.
 */
export function OrderExpandedRow({ order }: { order: OrderListRow }) {
  const units = order.lines.reduce((total, line) => total + line.quantity, 0);
  const address = [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ');
  const activeBooking = order.courierBookings[0] ?? null;

  return (
    <div className="grid gap-4 bg-muted/20 p-4 text-sm md:grid-cols-[1.4fr_1fr_1fr]">
      <div className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Lines · {units} units</p>
        <ul className="space-y-1.5">
          {order.lines.map((line) => (
            <li key={line.id} className="flex items-start justify-between gap-3 rounded-md border bg-card px-2.5 py-1.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{line.productTitle}</p>
                <p className="truncate font-mono text-[11px] text-muted-foreground">
                  {line.sku}
                  {line.variantLabel ? ` · ${line.variantLabel}` : ''}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className="tabular-nums">×{line.quantity}</p>
                <StatusBadge status={line.status} label={LINE_STATUS_LABELS[line.status as LineStatus]} className="mt-0.5" />
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-3">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Delivery</p>
          {address ? (
            <p className="mt-1 flex items-start gap-1.5 text-xs">
              <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span className="break-words">{address}</span>
            </p>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">No address recorded</p>
          )}
        </div>
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Store & channel</p>
          <p className="mt-1 flex items-center gap-1.5 text-xs">
            <Store className="size-3.5 shrink-0 text-muted-foreground" />
            {order.store.name} · {CHANNEL_LABELS[order.channel] ?? order.channel}
          </p>
        </div>
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Courier</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
            <Truck className="size-3.5 shrink-0 text-muted-foreground" />
            <StatusBadge status={order.courierStatus} />
            {activeBooking ? (
              <span className="break-all font-mono text-[11px]">{activeBooking.trackingCode ?? 'awaiting code'}</span>
            ) : (
              <span className="text-muted-foreground">Not booked</span>
            )}
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Recent activity</p>
        <ul className="space-y-1.5">
          {order.statusHistory.length === 0 ? (
            <li className="text-xs text-muted-foreground">No transitions yet</li>
          ) : (
            order.statusHistory.map((entry) => (
              <li key={entry.id} className="text-xs">
                <p className="text-foreground">
                  {entry.fromStatus
                    ? `${ORDER_STATUS_LABELS[entry.fromStatus as DerivedOrderStatus] ?? entry.fromStatus} → ${ORDER_STATUS_LABELS[entry.toStatus as DerivedOrderStatus] ?? entry.toStatus}`
                    : `Order ${ORDER_STATUS_LABELS[entry.toStatus as DerivedOrderStatus] ?? entry.toStatus}`}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {formatDateTime(entry.createdAt)}
                  {entry.actorName ? ` · ${entry.actorName}` : ''}
                </p>
              </li>
            ))
          )}
        </ul>
        <div className="flex items-center justify-between border-t pt-2 text-xs">
          <span className="text-muted-foreground">Collectable</span>
          <span className="font-medium tabular-nums">{formatMoney(order.customerCollectable)}</span>
        </div>
        <Link href={`/orders/${order.id}`} className="flex items-center gap-1 text-xs font-medium text-primary hover:underline">
          Open order <ChevronRight className="size-3" />
        </Link>
      </div>
    </div>
  );
}
