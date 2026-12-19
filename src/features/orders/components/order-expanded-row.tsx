import Link from 'next/link';
import { CalendarDays, ChevronRight, MapPin, PackageSearch, Phone, ShoppingBag, Store, UserRound } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { CopyButton } from '@/components/shared/copy-button';
import { cn } from '@/lib/utils';
import { LINE_STATUS_LABELS, LINE_STATUS_TONES, STATUS_TONE_CLASSES } from '@/features/orders/status-rules';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { formatPhone } from '@/lib/validation/phone';
import type { OrderListRow } from '@/features/orders/service';

const CHANNEL_LABELS: Record<string, string> = { FACEBOOK: 'Facebook', IN_STORE: 'In-store', OTHER: 'Other', WEBSITE: 'Website' };

/** Compact line items and the order's store/channel/customer snapshot. */
export function OrderExpandedRow({ order }: { order: OrderListRow }) {
  const units = order.lines.reduce((total, line) => total + line.quantity, 0);
  const address = [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ');
  const snapshotHeadingId = `order-snapshot-${order.id}`;
  const linesHeadingId = `order-lines-${order.id}`;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 xl:grid-cols-2">
      {/* Mobile reading order is Store/Channel then items; desktop reverses the columns. */}
      <section
        data-order-expanded-section="store-channel"
        aria-labelledby={snapshotHeadingId}
        className="order-1 min-w-0 space-y-2 rounded-lg border bg-background p-3 xl:order-2"
      >
        <h3 id={snapshotHeadingId} className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Store className="size-4 text-muted-foreground" aria-hidden="true" /> Store / Channel
        </h3>
        <dl className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2">
          <SnapshotField label="Store" icon={Store}>
            <span className="break-words">{order.store.name}</span>
          </SnapshotField>
          <SnapshotField label="Sales channel" icon={ShoppingBag}>
            {CHANNEL_LABELS[order.channel] ?? order.channel}
          </SnapshotField>
          <SnapshotField label="Order date" icon={CalendarDays}>{formatDate(order.orderDate)}</SnapshotField>
          <SnapshotField label="Order creator" icon={UserRound}>
            <span className="break-words">{order.createdByName || 'Not recorded'}</span>
          </SnapshotField>
          <SnapshotField label="Customer" icon={UserRound}>
            <span className="break-words">{order.customerName || 'Walk-in customer'}</span>
          </SnapshotField>
          <SnapshotField label="Phone" icon={Phone}>
            <span className="flex min-w-0 items-center gap-0.5">
              <span className="min-w-0 break-all tabular-nums">{order.customerPhone ? formatPhone(order.customerPhone) : '—'}</span>
              {order.customerPhone ? <CopyButton value={order.customerPhone} label="Phone number" className="size-5" /> : null}
            </span>
          </SnapshotField>
          {order.customerAltPhone ? (
            <SnapshotField label="Alt. phone" icon={Phone}>
              <span className="flex min-w-0 items-center gap-0.5">
                <span className="min-w-0 break-all tabular-nums">{formatPhone(order.customerAltPhone)}</span>
                <CopyButton value={order.customerAltPhone} label="Alternate phone number" className="size-5" />
              </span>
            </SnapshotField>
          ) : null}
          <SnapshotField label="Delivery address" icon={MapPin} className="sm:col-span-2">
            <span className="break-words">{address || '—'}</span>
          </SnapshotField>
          {order.refunds.length > 0 ? (
            <div className="min-w-0 space-y-0.5">
              <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Refunds</dt>
              <dd>
                <Badge variant="destructive" className="whitespace-normal text-[10px]">
                  {order.refunds.length} refund{order.refunds.length === 1 ? '' : 's'}
                </Badge>
              </dd>
            </div>
          ) : null}
        </dl>
        <Link
          href={`/orders/${order.id}`}
          className="inline-flex min-h-9 items-center gap-1.5 border-t border-border/70 pt-2 text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:underline"
        >
          Open full order <ChevronRight className="size-3.5" aria-hidden="true" />
        </Link>
      </section>

      <section
        data-order-expanded-section="line-items"
        aria-labelledby={linesHeadingId}
        className="order-2 min-w-0 space-y-2 rounded-lg border bg-background p-3 xl:order-1"
      >
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 id={linesHeadingId} className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <PackageSearch className="size-4 text-muted-foreground" aria-hidden="true" /> Line items
          </h3>
          <p className="text-xs tabular-nums text-muted-foreground">
            {order.lines.length} {order.lines.length === 1 ? 'line' : 'lines'} · {units} {units === 1 ? 'unit' : 'units'}
          </p>
        </div>
        {order.lines.length === 0 ? (
          <p className="rounded-lg border px-3 py-2 text-sm text-muted-foreground">No line items</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {order.lines.map((line) => (
              <li key={line.id} className="flex min-w-0 items-start gap-2 px-2 py-2 sm:gap-2.5 sm:px-2.5">
                {line.stockItem?.imageUrl || line.stockItem?.product.primaryImage ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    loading="lazy"
                    decoding="async"
                    src={line.stockItem.imageUrl ?? line.stockItem.product.primaryImage ?? ''}
                    alt=""
                    className="size-8 shrink-0 rounded border object-cover sm:size-9"
                  />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground sm:size-9">
                    <PackageSearch className="size-3.5" aria-hidden="true" />
                  </span>
                )}

                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium leading-snug text-foreground">
                    {line.productTitle}
                    {line.variantLabel ? <span className="font-normal text-muted-foreground"> · {line.variantLabel}</span> : null}
                  </p>
                  <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
                    <span className="min-w-0 break-all font-mono text-[10px] leading-snug text-muted-foreground">{line.sku}</span>
                    <Badge
                      variant="outline"
                      className={cn(
                        'max-w-full whitespace-normal break-words px-1.5 py-0.5 text-[10px] leading-tight',
                        STATUS_TONE_CLASSES[LINE_STATUS_TONES[line.status]],
                      )}
                    >
                      {LINE_STATUS_LABELS[line.status]}
                    </Badge>
                  </div>
                </div>

                <div className="shrink-0 text-right text-[10px] leading-snug tabular-nums sm:text-xs">
                  <p className="text-muted-foreground">
                    {line.quantity} × {formatMoney(line.unitPrice)}
                  </p>
                  <p className="font-semibold text-foreground">{formatMoney(line.lineTotal)}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function SnapshotField({
  label,
  children,
  icon: Icon,
  className,
}: {
  label: string;
  children: React.ReactNode;
  icon?: LucideIcon;
  className?: string;
}) {
  return (
    <div className={cn('min-w-0 space-y-0.5', className)}>
      <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {Icon ? <Icon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
        {label}
      </dt>
      <dd className="min-w-0 break-words text-sm leading-snug text-foreground">{children}</dd>
    </div>
  );
}
