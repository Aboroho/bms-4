import Link from 'next/link';
import { AlertTriangle, CalendarDays, MapPin } from 'lucide-react';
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
    <div className="flex h-full min-w-0 flex-col gap-3 p-3.5">
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1">
            <Link
              href={`/orders/${row.id}`}
              className="min-w-0 break-all font-mono text-[13px] font-semibold leading-snug text-foreground underline-offset-4 hover:underline focus-visible:underline"
            >
              {row.code}
            </Link>
            <CopyButton value={row.code} label="Order code" />
          </div>
          <p className="mt-1 flex min-w-0 items-center gap-1 text-[10px] text-muted-foreground">
            <CalendarDays className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate tabular-nums">{formatDate(row.orderDate)} · {row.store.name}</span>
          </p>
        </div>
        {canSelectRow ? (
          <label className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border bg-background transition-colors hover:bg-accent focus-within:ring-2 focus-within:ring-ring" title={`Select ${row.code}`}>
            <input
              type="checkbox"
              data-bulk-form="orders-bulk"
              value={row.id}
              aria-label={`Select ${row.code}`}
              className="size-4 rounded border-input accent-primary"
            />
          </label>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-wrap items-end gap-x-3 gap-y-2">
        <div className="min-w-0 space-y-1">
          <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Order</p>
          <StatusBadge
            status={row.status}
            label={isUnavailablePreOrder ? 'Pre-order · Available' : undefined}
            className="max-w-full text-[10px]"
          />
        </div>
        <div className="min-w-0 space-y-1">
          <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Courier</p>
          <StatusBadge status={row.courierStatus} className="max-w-full text-[10px]" />
        </div>
        {row.isExchange ? (
          row.originalOrderId ? (
            <Link
              href={`/orders/${row.originalOrderId}`}
              className="mb-0.5 inline-flex items-center rounded-full border border-info/30 bg-info/10 px-2 py-0.5 text-[10px] font-semibold text-info hover:underline"
            >
              Exchange
            </Link>
          ) : <Badge variant="outline" className="mb-0.5 text-[10px]">Exchange</Badge>
        ) : null}
      </div>

      <div className="min-w-0 rounded-lg bg-muted/30 px-2.5 py-2">
        <p className="truncate text-sm font-medium leading-tight text-foreground">{row.customerName || 'Walk-in customer'}</p>
        <div className="mt-1 flex min-w-0 items-center gap-1 text-xs">
          <span className="min-w-0 truncate font-medium tabular-nums text-foreground">
            {row.customerPhone ? formatPhone(row.customerPhone) : 'No phone'}
          </span>
          {row.customerPhone ? <CopyButton value={row.customerPhone} label="Phone number" /> : null}
        </div>
        {location ? (
          <p className="mt-1 flex min-w-0 items-start gap-1 text-[10px] leading-snug text-muted-foreground">
            <MapPin className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words">{location}</span>
          </p>
        ) : null}
      </div>

      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[9px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Customer pays</p>
          <p className="truncate text-sm font-semibold tabular-nums text-foreground">{formatMoney(row.customerCollectable)}</p>
          <p className="text-[10px] tabular-nums text-muted-foreground">Collected {formatMoney(row.collectedAmount)}</p>
        </div>
        <div className="min-w-0 text-right">
          <p className="mb-1 text-[9px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Settlement</p>
          <StatusBadge status={row.settlementStatus} className="max-w-full text-[10px]" />
        </div>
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
        <p className="flex min-w-0 items-center gap-1 text-[10px] text-warning-foreground" title={warnings.join(' · ')}>
          <AlertTriangle className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span className="truncate">{warnings[0]}</span>
          {warnings.length > 1 ? <span className="shrink-0 tabular-nums">+{warnings.length - 1}</span> : null}
          <span className="sr-only">{warnings.join('. ')}</span>
        </p>
      ) : null}

      <div className="mt-auto flex min-w-0 justify-end border-t border-dashed pt-2">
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
