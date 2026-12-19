'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { AlertTriangle, CalendarDays, ChevronDown, MapPin, PackageSearch, Phone, Truck, UserRound } from 'lucide-react';
import { CopyButton } from '@/components/shared/copy-button';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { OrderRowActions } from '@/features/orders/components/order-row-actions';
import { OrderLabelBadges } from '@/features/orders/components/order-label-badges';
import type { OrderListCardData } from '@/features/orders/components/order-list-card-data';

type OrderListCardDesktopUIProps = {
  data: OrderListCardData;
  details: ReactNode;
  expanded: boolean;
  onToggle: () => void;
};

/** Four aligned information columns for wide order-list cards. */
export function OrderListCardDesktopUI({ data, details, expanded, onToggle }: OrderListCardDesktopUIProps) {
  const detailsId = `order-details-${data.id}`;
  const toggleId = `order-details-toggle-${data.id}`;

  return (
    <article data-order-list-card-ui="desktop" className="w-full min-w-0 rounded-xl border bg-card shadow-sm shadow-foreground/[0.025]">
      <div data-order-card-main className="grid min-w-0 grid-cols-4 gap-3 p-3 xl:gap-4 xl:p-4">
        <section
          data-order-card-section="order"
          aria-label={`Order information for ${data.code}`}
          className="min-w-0 space-y-2 border-r border-border/70 pr-3 xl:pr-4"
        >
          <p aria-label={`Created ${data.createdAtLabel}`} className="flex min-w-0 items-center gap-1.5 text-[11px] leading-snug text-muted-foreground">
            <CalendarDays className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words tabular-nums">{data.createdAtLabel}</span>
          </p>

          <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
            <Link
              href={data.orderHref}
              className="min-w-0 break-all font-mono text-base font-bold leading-snug text-foreground underline-offset-4 hover:underline focus-visible:underline"
            >
              {data.code}
            </Link>
            <CopyButton value={data.code} label="Order code" className="size-5" />
            <OrderKindBadge data={data} />
          </div>

          <StatusBadge status={data.status} label={data.statusLabel} className="max-w-full whitespace-normal break-words px-2 py-1 text-[11px]" />

          <p className="flex min-w-0 items-start gap-1.5 text-xs leading-snug">
            <UserRound className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 break-words">
              <span className="mr-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Creator</span>
              <span className="text-foreground">{data.creatorName}</span>
            </span>
          </p>

          {data.holdUntil ? (
            <p className="flex min-w-0 items-start gap-1.5 text-[11px] leading-snug text-muted-foreground">
              <CalendarDays className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">Hold until {data.holdUntil}</span>
            </p>
          ) : null}

          {data.quantityOutcomes.length > 0 ? (
            <div aria-label="Line-item quantity outcomes" className="flex min-w-0 flex-wrap gap-1 border-t border-dashed border-border/70 pt-2">
              {data.quantityOutcomes.map((outcome) => (
                <Badge key={outcome.label} variant="outline" className="max-w-full whitespace-normal break-words px-1.5 py-0.5 text-[10px] leading-tight">
                  {outcome.label} {outcome.quantity}
                </Badge>
              ))}
            </div>
          ) : null}

          <OrderLabelBadges labels={data.labels} />
        </section>

        <section
          data-order-card-section="customer"
          aria-label={`Customer for ${data.code}`}
          className="min-w-0 space-y-2 border-r border-border/70 px-3 xl:px-4"
        >
          <p className="flex min-w-0 items-start gap-1.5 text-sm font-semibold leading-snug text-foreground">
            <UserRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 break-words">{data.customerName}</span>
          </p>
          <p className="flex min-w-0 items-start gap-1.5 text-xs leading-snug text-foreground">
            <Phone className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 break-all tabular-nums">{data.customerPhoneLabel}</span>
            {data.customerPhone ? <CopyButton value={data.customerPhone} label="Phone number" className="size-5" /> : null}
          </p>
          {data.location ? (
            <p className="flex min-w-0 items-start gap-1.5 text-xs leading-snug text-muted-foreground">
              <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{data.location}</span>
            </p>
          ) : null}
        </section>

        <section
          data-order-card-section="courier-payment"
          aria-label={`Courier and payment for ${data.code}`}
          className="min-w-0 space-y-2 border-r border-border/70 px-3 xl:px-4"
        >
          <div className="min-w-0 space-y-0.5">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">COD</p>
            <p className="break-words text-xl font-bold leading-tight tabular-nums text-foreground">{data.collectableLabel}</p>
          </div>

          <p aria-label={`Consignment ID for ${data.code}`} className="flex min-w-0 items-center gap-0.5">
            <span className={`min-w-0 break-all font-mono text-xs ${data.consignmentId ? 'text-foreground' : 'text-muted-foreground'}`}>
              {data.consignmentId ?? '-'}
            </span>
            {data.consignmentId ? <CopyButton value={data.consignmentId} label="Consignment ID" className="size-5" /> : null}
          </p>
          {data.trackingCode ? <CopyableReference label="Tracking" value={data.trackingCode} copyLabel="Tracking code" /> : null}
          {data.courierProvider ? <p className="break-words text-[11px] font-medium leading-snug text-foreground">{data.courierProvider}</p> : null}

          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Courier status</span>
            <StatusBadge status={data.courierStatus} className="max-w-full whitespace-normal break-words px-2 py-1 text-[10px]" />
          </div>
          {data.dispatchedAtLabel ? (
            <p className="flex min-w-0 items-center gap-1.5 text-[11px] leading-snug text-muted-foreground">
              <Truck className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words tabular-nums">Dispatched {data.dispatchedAtLabel}</span>
            </p>
          ) : null}

          {data.warnings.length > 0 ? (
            <ul className="space-y-1 border-t border-dashed border-border/70 pt-2 text-[11px] leading-snug text-warning-foreground">
              {data.warnings.map((warning) => (
                <li key={warning} className="flex min-w-0 items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                  <span className="min-w-0 break-words">{warning}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section
          data-order-card-section="actions"
          aria-label={`Actions for ${data.code}`}
          className="min-w-0 space-y-2 pl-3 xl:pl-4"
        >
          {data.canSelect ? (
            <div className="flex justify-end">
              <label className="hidden size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border bg-background transition-colors hover:bg-accent focus-within:ring-2 focus-within:ring-ring md:flex" title={`Select ${data.code}`}>
                <input
                  type="checkbox"
                  data-bulk-form="orders-bulk"
                  value={data.id}
                  aria-label={`Select ${data.code}`}
                  className="size-4 rounded border-input accent-primary"
                />
              </label>
            </div>
          ) : null}
          <OrderRowActions
            orderId={data.id}
            code={data.code}
            status={data.status}
            total={data.actionTotal}
            targets={data.targets}
            warnings={data.warnings}
            compact
          />
        </section>
      </div>

      <button
        data-order-card-disclosure
        id={toggleId}
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        aria-label={`${expanded ? 'Hide' : 'Show'} details for ${data.code}`}
        className={`flex min-h-11 w-full items-center justify-between gap-3 border-t border-border/70 bg-muted/20 px-3 py-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-primary/[0.05] hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring xl:px-4 ${expanded ? '' : 'rounded-b-xl'}`}
      >
        <span>{expanded ? 'Hide order details' : 'Show order details'}</span>
        <ChevronDown className={`size-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>

      {expanded ? (
        <div id={detailsId} role="region" aria-labelledby={toggleId} className="min-w-0 rounded-b-xl border-t-2 border-dashed border-primary/25 bg-primary/[0.025] p-3 xl:p-4">
          <div className="mb-3 flex min-w-0 items-start gap-2 border-b border-border/70 pb-2">
            <PackageSearch className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground">Expanded order details</p>
              <p className="text-xs text-muted-foreground">Line items and the store/channel snapshot</p>
            </div>
          </div>
          {details}
        </div>
      ) : null}
    </article>
  );
}

function OrderKindBadge({ data }: { data: OrderListCardData }) {
  if (!data.isExchange) {
    return <Badge variant="outline" className="shrink-0 px-1.5 py-0.5 text-[10px]">Regular</Badge>;
  }
  return data.originalOrderHref ? (
    <Link href={data.originalOrderHref} className="inline-flex shrink-0 items-center rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-[10px] font-semibold text-info hover:underline">
      Exchange
    </Link>
  ) : <Badge variant="info" className="shrink-0 px-1.5 py-0.5 text-[10px]">Exchange</Badge>;
}

function CopyableReference({ label, value, copyLabel }: { label: string; value: string; copyLabel: string }) {
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-0.5 text-[10px] leading-tight">
      <span className="shrink-0 font-medium text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-all font-mono text-foreground">{value}</span>
      <CopyButton value={value} label={copyLabel} className="size-5" />
    </p>
  );
}
