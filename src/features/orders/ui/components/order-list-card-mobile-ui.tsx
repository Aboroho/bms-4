'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { AlertTriangle, ChevronDown, MapPin, Phone, UserRound } from 'lucide-react';
import { CopyButton } from '@/components/shared/copy-button';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { OrderRowActions } from '@/features/orders/ui/components//order-row-actions';
import { OrderLabelBadges } from '@/features/orders/ui/components//order-label-badges';
import type { OrderListCardData } from '@/features/orders/ui/view-models/order-list-card-data';

type OrderListCardMobileUIProps = {
  data: OrderListCardData;
  details: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  /** Bulk selection is shared React state — the checkbox is fully controlled. */
  selected: boolean;
  onSelectedChange: (checked: boolean) => void;
};

/**
 * Phone order card.
 *
 * The previous card squeezed four bordered quadrants into a 390 px screen, so
 * every value was 9–10 px and the eye had no entry point. This version reads top
 * to bottom the way staff think about an order:
 *
 *   1. which order is this, and what state is it in
 *   2. who is it for, and how do I reach them
 *   3. what money is at stake, and where is the parcel
 *   4. what can I do next
 *
 * Courier identifiers, creator, labels and warnings remain available, but the
 * ones that are not needed to recognise the order sit below the disclosure so
 * the summary stays scannable. Secondary data is disclosed, never dropped.
 */
export function OrderListCardMobileUI({ data, details, expanded, onToggle, selected, onSelectedChange }: OrderListCardMobileUIProps) {
  const detailsId = `order-details-${data.id}`;
  const toggleId = `order-details-toggle-${data.id}`;
  const courierReference = data.consignmentId ?? data.trackingCode;

  return (
    <article
      data-order-list-card-ui="mobile"
      className="w-full min-w-0 overflow-hidden rounded-2xl border bg-card shadow-sm shadow-foreground/[0.03]"
    >
      <div data-order-card-main className="min-w-0 divide-y divide-border/60">
        <section data-order-card-section="order" aria-label={`Order information for ${data.code}`} className="min-w-0 space-y-1 px-3 pb-1.5 pt-2">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div data-order-card-order-identity className="flex min-w-0 flex-nowrap items-center gap-1">
              <Link
                href={data.orderHref}
                data-touch-target="true"
                className="inline-flex min-w-0 items-center break-all font-mono text-[15px] font-semibold leading-snug text-foreground underline-offset-4 hover:underline focus-visible:underline pointer-coarse:-my-2"
              >
                {data.code}
              </Link>
              <CopyButton value={data.code} label="Order code" compact />
              <OrderKindBadge data={data} />
            </div>
            <StatusBadge
              status={data.status}
              label={data.statusLabel}
              className="shrink-0 px-2 py-1 text-xs"
            />
          </div>

          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-snug text-muted-foreground">
            <span className="tabular-nums">{data.createdAtLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="min-w-0 break-words">{data.storeName}</span>
            {data.holdUntil ? <span className="text-warning-foreground">· Hold until {data.holdUntil}</span> : null}
            {data.dispatchedAtLabel ? (
              <span className="tabular-nums">· Dispatched {data.dispatchedAtLabel}</span>
            ) : null}
          </p>

        </section>

        <section data-order-card-section="customer" aria-label={`Customer for ${data.code}`} className="min-w-0 space-y-0.5 px-3 py-1.5">
          <p className="flex min-w-0 items-start gap-1.5 text-sm font-medium leading-snug text-foreground">
            <UserRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 break-words">{data.customerName}</span>
          </p>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-5">
            <span data-order-card-copy-group="customer-phone" className="inline-flex min-w-0 items-center gap-0">
              {data.customerPhone ? (
                <a
                  href={`tel:${data.customerPhone}`}
                  className="inline-flex min-h-10 min-w-0 items-center gap-1.5 rounded py-1 text-sm tabular-nums text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={`Call ${data.customerName} on ${data.customerPhoneLabel}`}
                >
                  <Phone className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 break-all">{data.customerPhoneLabel}</span>
                </a>
              ) : (
                <span className="inline-flex items-center gap-1.5 py-1 text-sm text-muted-foreground">
                  <Phone className="size-3.5 shrink-0" aria-hidden="true" />
                  No phone number
                </span>
              )}
              {data.customerPhone ? <CopyButton value={data.customerPhone} label="Phone number" compact /> : null}
            </span>
            {data.location ? (
              <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                <MapPin className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{data.location}</span>
              </span>
            ) : null}
          </div>
        </section>

        {/*
          One compact two-column facts grid: money and courier state share the
          same rhythm instead of two stacked oversized blocks.
        */}
        <section
          data-order-card-section="facts"
          aria-label={`Payment and courier for ${data.code}`}
          className="min-w-0 space-y-1.5 px-3 py-1.5"
        >
          <dl data-payment-summary className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-1.5">
            <div className="min-w-0">
              <dt className="text-xs font-medium leading-tight text-muted-foreground">Collect (COD)</dt>
              <dd className="break-words text-sm font-bold leading-tight tabular-nums text-foreground">{data.collectableLabel}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-medium leading-tight text-muted-foreground">Collected</dt>
              <dd className="break-words text-sm font-semibold leading-tight tabular-nums text-foreground">{data.collectedLabel}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-medium leading-tight text-muted-foreground">Courier</dt>
              <dd className="mt-0.5 min-w-0">
                <StatusBadge status={data.courierStatus} className="max-w-full whitespace-normal break-words px-2 py-0.5 text-xs" />
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs font-medium leading-tight text-muted-foreground">Consignment</dt>
              <dd className="mt-0.5 flex min-w-0 items-start gap-0 text-xs leading-snug">
                {courierReference ? (
                  <span data-order-card-copy-group="consignment" className="inline-flex min-w-0 items-start gap-0">
                    <span className="min-w-0 break-all font-mono text-foreground">{courierReference}</span>
                    <CopyButton value={courierReference} label="Consignment ID" compact />
                  </span>
                ) : (
                  <span className="text-muted-foreground">Not booked</span>
                )}
              </dd>
            </div>
          </dl>

          {data.warnings.length > 0 ? (
            <ul className="space-y-1 rounded-lg bg-warning/10 px-2 py-1.5 text-xs leading-snug text-warning-foreground">
              {data.warnings.map((warning) => (
                <li key={warning} className="flex min-w-0 items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                  <span className="min-w-0 break-words">{warning}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section data-order-card-section="actions" aria-label={`Actions for ${data.code}`} className="min-w-0 px-3 py-1.5">
          {/*
            The bulk toolbar renders at every width now, so phones get the same
            controlled per-order checkbox as desktop — selection state is shared,
            and clearing it happens from the toolbar above. On mobile the
            checkbox sits beside the View button in the same action row.
          */}
          <div className="flex items-center gap-2">
            {data.canSelect ? (
              <label className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border bg-background transition-colors hover:bg-accent focus-within:ring-2 focus-within:ring-ring" title={`Select ${data.code}`}>
                <input
                  type="checkbox"
                  value={data.id}
                  aria-label={`Select ${data.code}`}
                  checked={selected}
                  onChange={(event) => onSelectedChange(event.target.checked)}
                  className="size-4 rounded border-input accent-primary"
                />
              </label>
            ) : null}
            <div className="min-w-0 flex-1">
              <OrderRowActions
                orderId={data.id}
                code={data.code}
                status={data.status}
                total={data.actionTotal}
                targets={data.targets}
                warnings={data.warnings}
                compact
                align="between"
              />
            </div>
          </div>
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
        className={cn(
          'flex w-full items-center justify-between gap-3 border-t border-border/60 bg-muted/30 px-3 py-1.5 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-primary/[0.05] hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none',
          expanded ? '' : 'rounded-b-2xl',
        )}
      >
        <span>{expanded ? 'Hide order details' : 'Show order details'}</span>
        <ChevronDown className={cn('size-4 shrink-0 transition-transform', expanded && 'rotate-180')} aria-hidden="true" />
      </button>

      {expanded ? (
        <div id={detailsId} role="region" aria-labelledby={toggleId} className="min-w-0 rounded-b-2xl border-t-2 border-dashed border-primary/40 bg-primary/[0.04] p-3">
          <dl className="mb-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-b border-border/60 pb-3 text-xs">
            <dt className="text-muted-foreground">Created by</dt>
            <dd className="min-w-0 break-words text-foreground">{data.creatorName}</dd>
            <dt className="text-muted-foreground">Order type</dt>
            <dd className="min-w-0 text-foreground">{[data.isExchange ? 'Exchange' : 'Regular order', data.storeName].filter(Boolean).join(' · ')}</dd>
            {courierReference ? (
              <>
                <dt className="text-muted-foreground">Courier reference</dt>
                <dd className="min-w-0 break-all font-mono text-foreground">
                  {[data.courierProvider, courierReference].filter(Boolean).join(' · ')}
                </dd>
              </>
            ) : null}
            {data.dispatchedAtLabel ? (
              <>
                <dt className="text-muted-foreground">Dispatched</dt>
                <dd className="min-w-0 break-words tabular-nums text-foreground">{data.dispatchedAtLabel}</dd>
              </>
            ) : null}
            {data.labels.length > 0 ? (
              <>
                <dt className="text-muted-foreground">Labels</dt>
                <dd className="min-w-0"><OrderLabelBadges labels={data.labels} className="gap-1" /></dd>
              </>
            ) : null}
          </dl>
          {details}
        </div>
      ) : null}
    </article>
  );
}

/** Only exceptional order types are badged; a regular order needs no chip. */
function OrderKindBadge({ data }: { data: OrderListCardData }) {
  if (!data.isExchange) return null;
  return data.originalOrderHref ? (
    <Link
      href={data.originalOrderHref}
      className="inline-flex shrink-0 items-center rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-xs font-semibold text-info hover:underline"
    >
      Exchange
    </Link>
  ) : (
    <Badge variant="info" className="shrink-0 px-1.5 py-0.5 text-xs">
      Exchange
    </Badge>
  );
}
