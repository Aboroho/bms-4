import Link from 'next/link';
import { CalendarDays, ChevronRight, MapPin, PackageSearch, Phone, ShoppingBag, Store, Truck, UserRound } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { CopyButton } from '@/components/shared/copy-button';
import { StatusBadge } from '@/components/shared/status-badge';
import { cn } from '@/lib/utils';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status-rules';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { formatPhone } from '@/lib/validation/phone';
import type { OrderListRow } from '@/features/orders/service';

const CHANNEL_LABELS: Record<string, string> = { FACEBOOK: 'Facebook', IN_STORE: 'In-store', OTHER: 'Other', WEBSITE: 'Website' };

/** Compact order lines and immutable order/customer snapshots for the list card. */
export function OrderExpandedRow({ order }: { order: OrderListRow }) {
  return <ExpandedOrderDetails order={order} />;
}

function ExpandedOrderDetails({ order }: { order: OrderListRow }) {
  const units = order.lines.reduce((total, line) => total + line.quantity, 0);
  const address = [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ');
  const orderStatusLabel = order.status === 'PRE_ORDER' && order.preOrderAvailability === 'AVAILABLE'
    ? 'Pre-order · Available'
    : INTERNAL_STATUS_LABELS[order.status];

  const linesHeadingId = `order-lines-${order.id}`;
  const snapshotHeadingId = `order-snapshot-${order.id}`;

  return (
    <div className="grid min-w-0 gap-3 lg:grid-cols-2">
      <section aria-labelledby={linesHeadingId} className="min-w-0 space-y-2 rounded-lg border bg-background p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 id={linesHeadingId} className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <PackageSearch className="size-4 text-muted-foreground" aria-hidden="true" /> Order Details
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
              <li key={line.id} className="flex min-w-0 items-start gap-2.5 px-2.5 py-2">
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
                  <span className="flex size-8 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                    <PackageSearch className="size-3.5" aria-hidden="true" />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-medium leading-snug text-foreground">
                    {line.productTitle}
                    {line.variantLabel ? <span className="font-normal text-muted-foreground"> · {line.variantLabel}</span> : null}
                  </p>
                  <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{line.sku}</p>
                </div>
                <div className="shrink-0 text-right text-xs tabular-nums">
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

      <section aria-labelledby={snapshotHeadingId} className="min-w-0 space-y-2 rounded-lg border bg-background p-3">
        <h3 id={snapshotHeadingId} className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <UserRound className="size-4 text-muted-foreground" aria-hidden="true" /> Order and Customer
        </h3>
        <dl className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2">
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
          <SnapshotField label="Order creator" icon={UserRound}>
            {order.createdByName || 'Not recorded'}
          </SnapshotField>
          <SnapshotField label="Delivery address" icon={MapPin} className="sm:col-span-2">
            <span className="break-words">{address || '—'}</span>
          </SnapshotField>
          <SnapshotField label="Order date" icon={CalendarDays}>{formatDate(order.orderDate)}</SnapshotField>
          <SnapshotField label="Sales channel" icon={ShoppingBag}>{CHANNEL_LABELS[order.channel] ?? order.channel}</SnapshotField>
          <SnapshotField label="Store" icon={Store}>
            <span className="break-words">{order.store.name}</span>
          </SnapshotField>
        </dl>
      </section>

      <section aria-label="Order and courier summary" className="grid min-w-0 grid-cols-2 items-start gap-x-4 gap-y-2 rounded-lg border bg-background p-3 lg:col-span-2">
        <div className="min-w-0 space-y-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Order</p>
          <StatusBadge status={order.status} label={orderStatusLabel} className="text-[11px]" />
        </div>
        <div className="min-w-0 space-y-1">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            <Truck className="size-3" aria-hidden="true" /> Courier
          </p>
          <StatusBadge status={order.courierStatus} className="text-[11px]" />
        </div>
        <div className="min-w-0 space-y-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Customer pays</p>
          <p className="text-sm font-bold tabular-nums text-foreground">{formatMoney(order.customerCollectable)}</p>
        </div>
        {order.consignment ? (
          <div className="col-span-2 min-w-0 space-y-1 text-xs">
            <p className="break-words text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Courier reference · {order.consignment.provider}</p>
            {order.consignment.consignmentId ? (
              <CopyableReference label="Consignment" value={order.consignment.consignmentId} copyLabel="Consignment ID" />
            ) : null}
            {order.consignment.trackingCode ? (
              <CopyableReference label="Tracking" value={order.consignment.trackingCode} copyLabel="Tracking code" />
            ) : null}
            {!order.consignment.consignmentId && !order.consignment.trackingCode ? (
              <p className="text-xs text-muted-foreground">No reference available</p>
            ) : null}
          </div>
        ) : (
          <p className="col-span-2 min-w-0 text-xs text-muted-foreground">No courier booking reference</p>
        )}
        {order.refunds.length > 0 ? (
          <Badge variant="destructive" className="text-xs">
            {order.refunds.length} refund{order.refunds.length === 1 ? '' : 's'}
          </Badge>
        ) : null}
      </section>

      <Link
        href={`/orders/${order.id}`}
        className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:underline lg:col-span-2"
      >
        Open full order <ChevronRight className="size-3.5" aria-hidden="true" />
      </Link>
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

function CopyableReference({ label, value, copyLabel }: { label: string; value: string; copyLabel: string }) {
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span className="shrink-0 font-medium text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-all font-mono text-foreground">{value}</span>
      <CopyButton value={value} label={copyLabel} className="size-6" />
    </p>
  );
}
