import Link from 'next/link';
import { ChevronRight, MapPin, PackageSearch, Store, Truck, Wallet } from 'lucide-react';
import { CopyButton } from '@/components/shared/copy-button';
import { Badge } from '@/components/ui/badge';
import { StatusBadge } from '@/components/shared/status-badge';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { formatPhone } from '@/lib/validation/phone';
import { INTERNAL_STATUS_LABELS } from '@/features/orders/status-rules';
import type { OrderListRow } from '@/features/orders/service';

const CHANNEL_LABELS: Record<string, string> = { FACEBOOK: 'Facebook', IN_STORE: 'In-store', OTHER: 'Other', WEBSITE: 'Website' };

/** Compact order lines and immutable order/customer snapshots for the list card. */
export function OrderExpandedRow({ order }: { order: OrderListRow }) {
  return <ExpandedOrderDetails order={order} compact={false} idPrefix="desktop" />;
}

/** Same information in the existing mobile-card disclosure. */
export function OrderExpandedRowMobile({ order }: { order: OrderListRow }) {
  return <ExpandedOrderDetails order={order} compact idPrefix="mobile" />;
}

function ExpandedOrderDetails({ order, compact, idPrefix }: { order: OrderListRow; compact: boolean; idPrefix: string }) {
  const units = order.lines.reduce((total, line) => total + line.quantity, 0);
  const address = [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict].filter(Boolean).join(', ');
  const orderStatusLabel = order.status === 'PRE_ORDER' && order.preOrderAvailability === 'AVAILABLE'
    ? 'Pre-order · Available'
    : INTERNAL_STATUS_LABELS[order.status];

  const linesHeadingId = `${idPrefix}-lines-${order.id}`;
  const snapshotHeadingId = `${idPrefix}-snapshot-${order.id}`;

  return (
    <div className="space-y-3">
      <section aria-labelledby={linesHeadingId} className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 id={linesHeadingId} className="text-xs font-semibold text-foreground">Order lines</h3>
          <p className="text-[10px] tabular-nums text-muted-foreground">
            {order.lines.length} {order.lines.length === 1 ? 'line' : 'lines'} · {units} {units === 1 ? 'unit' : 'units'}
          </p>
        </div>
        {order.lines.length === 0 ? (
          <p className="rounded-lg border bg-background px-3 py-2 text-xs text-muted-foreground">No line items</p>
        ) : (
          <ul className="divide-y rounded-lg border bg-background">
            {order.lines.map((line) => (
              <li key={line.id} className="flex min-w-0 items-start gap-2.5 px-2.5 py-2">
                {line.stockItem?.imageUrl || line.stockItem?.product.primaryImage ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    loading="lazy"
                    decoding="async"
                    src={line.stockItem.imageUrl ?? line.stockItem.product.primaryImage ?? ''}
                    alt=""
                    className={compact ? 'size-9 shrink-0 rounded border object-cover' : 'size-8 shrink-0 rounded border object-cover'}
                  />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                    <PackageSearch className="size-3.5" aria-hidden="true" />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <p className="break-words text-xs font-medium leading-snug text-foreground">
                    {line.productTitle}
                    {line.variantLabel ? <span className="font-normal text-muted-foreground"> · {line.variantLabel}</span> : null}
                  </p>
                  <p className="mt-0.5 break-all font-mono text-[10px] text-muted-foreground">{line.sku}</p>
                </div>
                <div className="shrink-0 text-right text-[10px] tabular-nums">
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

      <section aria-labelledby={snapshotHeadingId} className="space-y-2 rounded-lg border bg-background p-2.5">
        <h3 id={snapshotHeadingId} className="text-xs font-semibold text-foreground">Order & customer snapshot</h3>
        <dl className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-2 sm:grid-cols-2">
          <SnapshotField label="Customer">
            <span className="break-words">{order.customerName || 'Walk-in customer'}</span>
          </SnapshotField>
          <SnapshotField label="Phone">
            <span className="flex min-w-0 items-center gap-0.5">
              <span className="min-w-0 truncate tabular-nums">{order.customerPhone ? formatPhone(order.customerPhone) : '—'}</span>
              {order.customerPhone ? <CopyButton value={order.customerPhone} label="Phone number" className="size-5" /> : null}
            </span>
          </SnapshotField>
          {order.customerAltPhone ? (
            <SnapshotField label="Alt. phone">
              <span className="flex min-w-0 items-center gap-0.5">
                <span className="min-w-0 truncate tabular-nums">{formatPhone(order.customerAltPhone)}</span>
                <CopyButton value={order.customerAltPhone} label="Alternate phone number" className="size-5" />
              </span>
            </SnapshotField>
          ) : null}
          <SnapshotField label="Delivery address">
            <span className="flex min-w-0 items-start gap-1 break-words">
              <MapPin className="mt-0.5 size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              {address || '—'}
            </span>
          </SnapshotField>
          <SnapshotField label="Order date">{formatDate(order.orderDate)}</SnapshotField>
          <SnapshotField label="Sales channel">{CHANNEL_LABELS[order.channel] ?? order.channel}</SnapshotField>
          <SnapshotField label="Store">
            <span className="flex min-w-0 items-center gap-1 break-words">
              <Store className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              {order.store.name}
            </span>
          </SnapshotField>
        </dl>
      </section>

      <section aria-label="Order, courier, and settlement summary" className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-2 rounded-lg border bg-background p-2.5">
        <div className="min-w-0 space-y-1">
          <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">Order</p>
          <StatusBadge status={order.status} label={orderStatusLabel} className="text-[10px]" />
        </div>
        <div className="min-w-0 space-y-1">
          <p className="flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
            <Truck className="size-3" aria-hidden="true" /> Courier
          </p>
          <StatusBadge status={order.courierStatus} className="text-[10px]" />
        </div>
        <div className="min-w-0 space-y-1">
          <p className="flex items-center gap-1 text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
            <Wallet className="size-3" aria-hidden="true" /> Settlement
          </p>
          <StatusBadge status={order.settlementStatus} className="text-[10px]" />
        </div>
        <div className="min-w-0 space-y-1">
          <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">Customer pays</p>
          <p className="text-xs font-semibold tabular-nums text-foreground">{formatMoney(order.customerCollectable)}</p>
          <p className="text-[10px] tabular-nums text-muted-foreground">Collected {formatMoney(order.collectedAmount)}</p>
        </div>
        {order.consignment ? (
          <div className="min-w-0 flex-1 space-y-0.5 text-[10px]">
            <p className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">Courier reference · {order.consignment.provider}</p>
            {order.consignment.consignmentId ? (
              <CopyableReference label="Consignment" value={order.consignment.consignmentId} copyLabel="Consignment ID" />
            ) : null}
            {order.consignment.trackingCode ? (
              <CopyableReference label="Tracking" value={order.consignment.trackingCode} copyLabel="Tracking code" />
            ) : null}
            {!order.consignment.consignmentId && !order.consignment.trackingCode ? (
              <p className="text-muted-foreground">No reference available</p>
            ) : null}
          </div>
        ) : (
          <p className="text-[10px] text-muted-foreground">No courier booking reference</p>
        )}
        {order.refunds.length > 0 ? (
          <Badge variant="destructive" className="text-[10px]">
            {order.refunds.length} refund{order.refunds.length === 1 ? '' : 's'}
          </Badge>
        ) : null}
      </section>

      <Link
        href={`/orders/${order.id}`}
        className="inline-flex min-h-9 items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:underline"
      >
        Open full order <ChevronRight className="size-3.5" aria-hidden="true" />
      </Link>
    </div>
  );
}

function SnapshotField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-[11px] leading-snug text-foreground">{children}</dd>
    </div>
  );
}

function CopyableReference({ label, value, copyLabel }: { label: string; value: string; copyLabel: string }) {
  return (
    <p className="flex min-w-0 items-center gap-1">
      <span className="w-16 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-foreground" title={value}>{value}</span>
      <CopyButton value={value} label={copyLabel} className="size-5" />
    </p>
  );
}
