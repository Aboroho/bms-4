import Link from 'next/link';
import { ChevronRight, MapPin, MessageSquare, PackageSearch, Store, Truck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/shared/status-badge';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status-rules';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/dates';
import type { OrderListRow } from '@/features/orders/service';

/**
 * What a row shows when it is opened in place.
 *
 * The list is where staff triage; the detail page is where they work. Between the
 * two there was nothing — checking "what was in this order?" meant a full page
 * load and a back button. This shows the lines (with photos), the courier state
 * and the last couple of events, and links onward for everything else.
 */
export function OrderExpandedRow({ order }: { order: OrderListRow }) {
  const activeLines = order.lines.length;
  const units = order.lines.reduce((total, line) => total + line.quantity, 0);
  const events = [
    ...order.statusHistory.map((entry) => ({
      id: `s-${entry.id}`,
      at: entry.createdAt,
      title: entry.fromStatus
        ? `${INTERNAL_STATUS_LABELS[entry.fromStatus as keyof typeof INTERNAL_STATUS_LABELS] ?? entry.fromStatus} → ${INTERNAL_STATUS_LABELS[entry.toStatus as keyof typeof INTERNAL_STATUS_LABELS] ?? entry.toStatus}`
        : `Order ${INTERNAL_STATUS_LABELS[entry.toStatus as keyof typeof INTERNAL_STATUS_LABELS] ?? entry.toStatus}`,
      by: entry.actorName,
    })),
    ...order.deliveries.map((entry) => ({
      id: `d-${entry.id}`,
      at: entry.createdAt,
      title: entry.detail ? `${entry.event.replaceAll('_', ' ')} — ${entry.detail}` : entry.event.replaceAll('_', ' '),
      by: entry.actorName,
    })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, 4);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[1fr_260px]">
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            {activeLines} {activeLines === 1 ? 'line' : 'lines'} · {units} {units === 1 ? 'unit' : 'units'}
          </p>
          <ul className="divide-y rounded-lg border bg-background">
            {order.lines.map((line) => (
              <li key={line.id} className="flex flex-wrap items-center gap-2.5 px-2.5 py-2">
                {line.stockItem?.imageUrl || line.stockItem?.product.primaryImage ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img loading="lazy" decoding="async"
                    src={line.stockItem.imageUrl ?? line.stockItem.product.primaryImage ?? ''}
                    alt=""
                    className="size-9 shrink-0 rounded border object-cover"
                  />
                ) : (
                  <span className="flex size-9 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                    <PackageSearch className="size-4" aria-hidden />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium">
                    {line.productTitle}
                    {line.variantLabel ? <span className="text-muted-foreground"> · {line.variantLabel}</span> : null}
                  </p>
                  <p className="break-all font-mono text-[11px] text-muted-foreground">{line.sku}</p>
                </div>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {line.quantity} × <span className="font-medium text-foreground">{formatMoney(line.unitPrice)}</span>
                </span>
                <span className="w-20 shrink-0 text-right text-sm font-semibold tabular-nums text-foreground">{formatMoney(line.lineTotal)}</span>
                <StatusBadge status={line.status} className="shrink-0" />
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-3">
          <div className="rounded-lg border bg-background p-2.5 text-xs">
            <p className="mb-1.5 flex items-center gap-1.5 font-medium">
              <Truck className="size-3.5 text-muted-foreground" aria-hidden /> Courier
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusBadge status={order.courierStatus} />
              <StatusBadge status={order.settlementStatus} />
            </div>
            {order.consignment ? (
              <p className="mt-1.5 break-words font-mono text-[11px] text-muted-foreground">
                {order.consignment.provider} · <span className="break-all">{order.consignment.trackingCode}</span>
              </p>
            ) : (
              <p className="mt-1.5 text-[11px] text-muted-foreground">Not booked with a courier yet.</p>
            )}
            {order.refunds.length > 0 ? <Badge variant="destructive" className="mt-1.5">{order.refunds.length} refund(s)</Badge> : null}
          </div>

          <div className="rounded-lg border bg-background p-2.5">
            <p className="mb-1.5 text-xs font-medium text-muted-foreground">Recent activity</p>
            {events.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">No events recorded yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {events.map((event) => (
                  <li key={event.id} className="text-[11px]">
                    <p className="font-medium capitalize">{event.title.toLowerCase()}</p>
                    <p className="text-muted-foreground">
                      {formatDateTime(event.at)}
                      {event.by ? ` · ${event.by}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      <Link
        href={`/orders/${order.id}`}
        className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
      >
        Open the full order <ChevronRight className="size-3.5" />
      </Link>
    </div>
  );
}

const CHANNEL_LABELS: Record<string, string> = { FACEBOOK: 'Facebook', IN_STORE: 'In-store', OTHER: 'Other', WEBSITE: 'Website' };

/**
 * Mobile expanded order details.
 *
 * Single compact info card + compact line-item cards. Desktop keeps using
 * OrderExpandedRow (which includes courier/recent-activity sections).
 */
export function OrderExpandedRowMobile({ order }: { order: OrderListRow }) {
  const address = [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ');

  return (
    <div className="space-y-3">
      <div className="rounded-lg border bg-background p-2.5">
        <div className="space-y-2">
          <div className="flex items-start gap-2">
            <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0">
              <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Address</p>
              <p className="break-words text-sm leading-snug text-foreground">{address || '—'}</p>
            </div>
          </div>
          <div className="flex items-start gap-2">
            <MessageSquare className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0">
              <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Sales channel</p>
              <p className="text-sm text-foreground">{CHANNEL_LABELS[order.channel] ?? order.channel}</p>
            </div>
          </div>
          <div className="flex items-start gap-2">
            <Store className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0">
              <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Outlet</p>
              <p className="break-words text-sm text-foreground">{order.store.name}</p>
            </div>
          </div>
        </div>
      </div>

      <div className="space-y-2">
        {order.lines.map((line) => (
          <div key={line.id} className="flex items-start gap-2.5 rounded-lg border bg-background p-2.5">
            {line.stockItem?.imageUrl || line.stockItem?.product.primaryImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                loading="lazy"
                decoding="async"
                src={line.stockItem.imageUrl ?? line.stockItem.product.primaryImage ?? ''}
                alt=""
                className="size-12 shrink-0 rounded-md border object-cover"
              />
            ) : (
              <span className="flex size-12 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
                <PackageSearch className="size-4" aria-hidden />
              </span>
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <p className="break-all font-mono text-[11px] text-muted-foreground">{line.sku}</p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>Qty <span className="font-semibold tabular-nums text-foreground">{line.quantity}</span></span>
                <span>Unit <span className="font-semibold tabular-nums text-foreground">{formatMoney(line.unitPrice)}</span></span>
                <span>Total <span className="font-semibold tabular-nums text-foreground">{formatMoney(line.lineTotal)}</span></span>
              </div>
              <StatusBadge status={line.status} className="text-[10px]" />
            </div>
          </div>
        ))}
      </div>

      <Link
        href={`/orders/${order.id}`}
        className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
      >
        Open the full order <ChevronRight className="size-3.5" />
      </Link>
    </div>
  );
}
