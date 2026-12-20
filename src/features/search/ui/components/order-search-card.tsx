import Link from 'next/link';
import { CalendarDays, ChevronDown, MapPin, Store, Truck, Wallet } from 'lucide-react';
import { StatusBadge } from '@/components/shared/status-badge';
import { CopyButton } from '@/components/shared/copy-button';
import { OrderListCard, lineStatusSummary, rowTargets, rowWarnings } from '@/features/orders/ui/components//order-list-card';
import { OrderRowActions } from '@/features/orders/ui/components//order-row-actions';
import { formatDate } from '@/lib/dates';
import { formatMoney, sum } from '@/lib/money';
import { formatPhone } from '@/lib/validation/phone';
import { cn } from '@/lib/utils';
import type { OrderListRow } from '@/features/orders/server';

const CHANNELS: Record<string, string> = { FACEBOOK: 'Facebook', IN_STORE: 'In-store', OTHER: 'Other', WEBSITE: 'Website' };

export function OrderSearchCard({ row }: { row: OrderListRow }) {
  const location = [row.deliveryUpazila, row.deliveryDistrict].filter(Boolean).join(', ');
  const bookingDate = row.consignment?.submittedAt ? formatDate(row.consignment.submittedAt) : null;
  const lineStatuses = lineStatusSummary(row);

  return (
    <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
      {/* Mobile: existing order card design */}
      <div className="p-3 md:hidden">
        <OrderListCard row={row} showBookingDate={false} />
      </div>

      {/* Desktop: comparable card-like view with more data */}
      <div className="hidden p-4 md:block">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] xl:items-start">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Link href={`/orders/${row.id}`} className="font-mono text-sm font-semibold underline-offset-4 hover:underline">
                {row.code}
              </Link>
              <CopyButton value={row.code} label="Order code" />
              {row.isExchange ? (
                row.originalOrderId ? (
                  <Link href={`/orders/${row.originalOrderId}`} className="inline-flex rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-[10px] font-semibold text-info hover:underline">
                    Exchange
                  </Link>
                ) : (
                  <span className="inline-flex rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-[10px] font-semibold text-info">Exchange</span>
                )
              ) : (
                <span className="inline-flex rounded-full border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">Regular</span>
              )}
              <StatusBadge
                status={row.status}
                label={row.status === 'PRE_ORDER' && row.preOrderAvailability === 'AVAILABLE' ? 'Pre-order (Available)' : undefined}
              />
            </div>

            <div className="space-y-1">
              <p className="truncate text-sm font-medium text-foreground">{row.customerName || 'Walk-in customer'}</p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <span className="font-medium tabular-nums text-foreground">{row.customerPhone ? formatPhone(row.customerPhone) : 'No phone'}</span>
                  {row.customerPhone ? <CopyButton value={row.customerPhone} label="Phone number" /> : null}
                </span>
                {row.customerAltPhone ? <span className="tabular-nums">Alt: {formatPhone(row.customerAltPhone)}</span> : null}
              </div>
              {location || row.deliveryAddress ? (
                <p className="flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground">
                  <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  <span className="min-w-0 break-words">
                    {[location, row.deliveryAddress].filter(Boolean).join(' · ')}
                  </span>
                </p>
              ) : null}
            </div>

            {lineStatuses.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {lineStatuses.map((entry) => (
                  <span key={entry.status} className="inline-flex items-center rounded-full border bg-muted/30 px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                    <span className="text-muted-foreground">{entry.label}</span>
                    <span className="ml-1 tabular-nums">{entry.quantity}</span>
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <div className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-1">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Store className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{row.store.name}</span>
                <span className="text-muted-foreground/60">·</span>
                <span>{CHANNELS[row.channel] ?? row.channel}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <Truck className="size-3.5 shrink-0" aria-hidden />
                  <StatusBadge status={row.courierStatus} />
                </span>
                {row.consignment?.provider ? <span className="text-muted-foreground">{row.consignment.provider}</span> : null}
                {row.consignment?.trackingCode ? (
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] text-foreground">
                    {row.consignment.trackingCode}
                    <CopyButton value={row.consignment.trackingCode} label="Tracking code" />
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                  <Wallet className="size-3.5 shrink-0" aria-hidden />
                  <StatusBadge status={row.settlementStatus} />
                </span>
                <span className="text-muted-foreground">Collected {formatMoney(sum(row.collections.map((collection) => collection.amount)))}</span>
              </div>
            </div>

            <div className="space-y-1 text-xs text-muted-foreground">
              <p className="flex items-center gap-1.5">
                <CalendarDays className="size-3.5 shrink-0" aria-hidden />
                <span>Created {formatDate(row.createdAt)}</span>
              </p>
              <p className="flex items-center gap-1.5">
                <CalendarDays className="size-3.5 shrink-0" aria-hidden />
                <span>{bookingDate ? `Booked ${bookingDate}` : 'Not booked'}</span>
              </p>
              <p className="flex items-center gap-1.5">
                <Truck className="size-3.5 shrink-0" aria-hidden />
                <span>{row.dispatchedAt ? `Dispatched ${formatDate(row.dispatchedAt)}` : 'Not dispatched'}</span>
              </p>
            </div>
          </div>

          <div className="flex flex-col items-start gap-2 xl:items-end">
            <div className="xl:text-right">
              <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">COD</p>
              <p className="text-lg font-semibold tabular-nums text-foreground">{formatMoney(row.collectable?.amount ?? 0)}</p>
            </div>
            <OrderRowActions
              orderId={row.id}
              code={row.code}
              status={row.status}
              total={(row.collectable?.amount ?? 0).toString()}
              targets={rowTargets(row)}
              warnings={rowWarnings(row)}
            />
          </div>
        </div>
      </div>

      {/* Secondary info (hidden by default, revealed on expansion) */}
      <details className="group border-t">
        <summary className="flex cursor-pointer list-none items-center justify-center gap-1.5 bg-muted/20 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" aria-hidden />
          <span className="group-open:hidden">Show details</span>
          <span className="hidden group-open:inline">Hide details</span>
        </summary>

        <div className="space-y-3 border-t bg-muted/10 px-3 py-3 sm:px-4">
          <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <Detail label="Store" value={row.store.name} />
            <Detail label="Sales channel" value={CHANNELS[row.channel] ?? row.channel} />
            <Detail label="Order date" value={formatDate(row.orderDate)} />
            <Detail label="Created" value={formatDate(row.createdAt)} />
            <Detail label="Booking date" value={bookingDate ?? 'Not booked'} />
            <Detail label="Dispatched" value={row.dispatchedAt ? formatDate(row.dispatchedAt) : 'Not dispatched'} />
            <Detail label="Courier" value={row.consignment?.provider ?? '—'} />
            <Detail label="Tracking code" value={row.consignment?.trackingCode ?? '—'} mono copyable />
            <Detail label="Consignment" value={row.consignment?.consignmentId ?? '—'} mono copyable />
            <Detail label="Payment / settlement" value={row.settlementStatus.replaceAll('_', ' ').toLowerCase()} />
            <Detail label="Collected" value={formatMoney(sum(row.collections.map((collection) => collection.amount)))} />
            <Detail label="Address" value={row.deliveryAddress || '—'} className="sm:col-span-2 lg:col-span-3" />
          </dl>

          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Line items</p>
            {row.lines.length === 0 ? (
              <p className="text-sm text-muted-foreground">No line items.</p>
            ) : (
              <div className="space-y-1.5">
                {row.lines.map((line) => (
                  <div key={line.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <p className="break-words font-medium">{line.productTitle}</p>
                      <p className="text-xs text-muted-foreground">
                        <span className="font-mono">{line.sku}</span>
                        {line.variantLabel ? <span> · {line.variantLabel}</span> : null}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={line.status} />
                      <span className="tabular-nums text-muted-foreground">×{line.quantity}</span>
                      <span className="font-medium tabular-nums">{formatMoney(line.lineTotal)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </details>
    </div>
  );
}

function Detail({
  label,
  value,
  mono,
  copyable,
  className,
}: {
  label: string;
  value: string;
  mono?: boolean;
  copyable?: boolean;
  className?: string;
}) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn('flex items-center gap-1 break-words text-foreground', mono && 'font-mono text-xs')}>
        <span className="min-w-0 break-words">{value}</span>
        {copyable && value !== '—' ? <CopyButton value={value} label={label} /> : null}
      </dd>
    </div>
  );
}
