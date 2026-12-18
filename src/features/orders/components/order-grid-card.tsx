import Link from 'next/link';
import { AlertTriangle, CalendarDays, MapPin, Phone, Store, UserRound } from 'lucide-react';
import { CopyButton } from '@/components/shared/copy-button';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { OrderRowActions, type RowActionTarget } from '@/features/orders/components/order-row-actions';
import { quantityOutcomeSummary, rowWarnings } from '@/features/orders/components/order-list-card';
import { formatDate } from '@/lib/dates';
import { formatMoney } from '@/lib/money';
import { formatPhone } from '@/lib/validation/phone';
import type { OrderListRow } from '@/features/orders/service';

export function OrderGridCard({
  row,
  canSelect,
  targets,
}: {
  row: OrderListRow;
  canSelect: boolean;
  targets: RowActionTarget[];
}) {
  const location = [row.deliveryUpazila, row.deliveryDistrict].filter(Boolean).join(', ');
  const warnings = rowWarnings(row);
  const quantityOutcomes = quantityOutcomeSummary(row);
  const isUnavailablePreOrder = row.status === 'PRE_ORDER' && row.preOrderAvailability === 'AVAILABLE';
  const canSelectRow = canSelect && !(row.isExchange && row.status === 'CANCELLED');

  return (
    <div
      className="scrollbar-table min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      role="region"
      tabIndex={0}
      aria-label={`Order data for ${row.code}; scroll horizontally to see all columns`}
    >
      <div className="flex min-w-[54rem] items-stretch p-3 xl:min-w-0">
        <section className="flex min-w-[9rem] flex-[1] flex-col justify-center gap-2 py-1">
          <div className="flex min-w-0 items-start gap-1">
            <Link
              href={`/orders/${row.id}`}
              className="min-w-0 break-all font-mono text-[13px] font-semibold leading-snug text-foreground underline-offset-4 hover:underline focus-visible:underline"
            >
              {row.code}
            </Link>
            <CopyButton value={row.code} label="Order code" />
          </div>
          <p className="flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground">
            <CalendarDays className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate tabular-nums">{formatDate(row.orderDate)}</span>
          </p>
          <p className="flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground">
            <Store className="size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words" title={row.store.name}>{row.store.name}</span>
          </p>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="text-[9px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Order</span>
            <StatusBadge
              status={row.status}
              label={isUnavailablePreOrder ? 'Pre-order · Available' : undefined}
              className="max-w-full text-[10px]"
            />
            {row.isExchange ? (
              row.originalOrderId ? (
                <Link
                  href={`/orders/${row.originalOrderId}`}
                  className="inline-flex items-center rounded-full border border-info/30 bg-info/10 px-2 py-0.5 text-[10px] font-semibold text-info hover:underline"
                >
                  Exchange
                </Link>
              ) : <Badge variant="outline" className="text-[10px]">Exchange</Badge>
            ) : null}
          </div>
        </section>

        <section aria-label={`Customer for ${row.code}`} className="flex min-w-[11rem] flex-[1.25] flex-col justify-center gap-2 border-l border-border/70 py-1 pl-3">
          <p className="flex min-w-0 items-start gap-1.5 text-sm font-medium leading-snug text-foreground">
            <UserRound className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 break-words">{row.customerName || 'Walk-in customer'}</span>
          </p>
          <p className="flex min-w-0 items-center gap-1.5 text-xs">
            <Phone className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 break-all font-medium tabular-nums text-foreground">
              {row.customerPhone ? formatPhone(row.customerPhone) : 'No phone'}
            </span>
            {row.customerPhone ? <CopyButton value={row.customerPhone} label="Phone number" /> : null}
          </p>
          {location ? (
            <p className="flex min-w-0 items-start gap-1.5 text-[10px] leading-snug text-muted-foreground">
              <MapPin className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{location}</span>
            </p>
          ) : null}
        </section>

        <section aria-label={`Order amount and quantities for ${row.code}`} className="flex min-w-[8rem] flex-[0.9] flex-col justify-center gap-2 border-l border-border/70 py-1 pl-3">
          <div className="min-w-0">
            <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Customer pays</p>
            <p className="break-words text-sm font-semibold tabular-nums text-foreground">{formatMoney(row.customerCollectable)}</p>
          </div>
          {quantityOutcomes.length > 0 ? (
            <div aria-label="Line-item quantity outcomes" className="flex min-w-0 flex-wrap gap-1">
              {quantityOutcomes.map((outcome) => (
                <Badge key={outcome.label} variant="outline" className="px-1.5 py-0.5 text-[9px] leading-none">
                  {outcome.label} {outcome.quantity}
                </Badge>
              ))}
            </div>
          ) : null}
        </section>

        <section aria-label={`Courier details for ${row.code}`} className="flex min-w-[11rem] flex-[1.15] flex-col justify-center gap-2 border-l border-border/70 py-1 pl-3">
          <div className="space-y-1">
            <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Courier</p>
            <StatusBadge status={row.courierStatus} className="max-w-full text-[10px]" />
          </div>
          {row.consignment?.consignmentId || row.consignment?.trackingCode ? (
            <div className="min-w-0 space-y-0.5 border-t border-dashed pt-2 text-[10px]">
              {row.consignment.consignmentId ? (
                <CopyableReference label="Consignment" value={row.consignment.consignmentId} copyLabel="Consignment ID" />
              ) : null}
              {row.consignment.trackingCode ? (
                <CopyableReference label="Tracking" value={row.consignment.trackingCode} copyLabel="Tracking code" />
              ) : null}
            </div>
          ) : (
            <p className="border-t border-dashed pt-2 text-[10px] text-muted-foreground">No courier reference yet</p>
          )}
          {warnings.length > 0 ? (
            <p className="flex min-w-0 items-start gap-1 text-[10px] text-warning-foreground" title={warnings.join(' · ')}>
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
              <span className="min-w-0 break-words">{warnings.join(' · ')}</span>
            </p>
          ) : null}
        </section>

        <div className="flex min-w-[12rem] flex-[1.2] items-center justify-between gap-2 border-l border-border/70 py-1 pl-3">
          {canSelectRow ? (
            <label className="hidden size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border bg-background transition-colors hover:bg-accent focus-within:ring-2 focus-within:ring-ring md:flex" title={`Select ${row.code}`}>
              <input
                type="checkbox"
                data-bulk-form="orders-bulk"
                value={row.id}
                aria-label={`Select ${row.code}`}
                className="size-4 rounded border-input accent-primary"
              />
            </label>
          ) : null}
          <OrderRowActions
            orderId={row.id}
            code={row.code}
            status={row.status}
            total={row.customerCollectable.toString()}
            targets={targets}
            warnings={warnings}
          />
        </div>
      </div>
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
