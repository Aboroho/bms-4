'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { AlertTriangle, CalendarDays, ChevronDown, MapPin, Phone, Store, Truck, UserRound } from 'lucide-react';
import { CopyButton } from '@/components/shared/copy-button';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { OrderRowActions } from '@/features/orders/ui/components//order-row-actions';
import { OrderLabelBadges } from '@/features/orders/ui/components//order-label-badges';
import type { OrderListCardData } from '@/features/orders/ui/view-models/order-list-card-data';

type OrderListCardDesktopUIProps = {
  data: OrderListCardData;
  details: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  /** Bulk selection is shared React state — the checkbox is fully controlled. */
  selected: boolean;
  onSelectedChange: (checked: boolean) => void;
};

/**
 * One order, one full-width row.
 *
 * Order-library lists are worked top to bottom, so each order now spans the
 * whole list width as a single compact row instead of sharing a line with two
 * neighbouring orders: order identity, customer, courier and payment/actions
 * sit side by side on one line whenever the card is wide enough, and wrap to
 * a two-by-two arrangement on tablet widths. The section grid is driven by
 * the CARD's own width (container queries), every track is minmax(0, …) and
 * every value wraps, so long names, addresses, IDs and warnings stay fully
 * readable with no clipping at any width the row lands in.
 */
export function OrderListCardDesktopUI({ data, details, expanded, onToggle, selected, onSelectedChange }: OrderListCardDesktopUIProps) {
  const detailsId = `order-details-${data.id}`;
  const toggleId = `order-details-toggle-${data.id}`;

  return (
    <article data-order-list-card-ui="desktop" className="@container relative w-full min-w-0 rounded-xl border bg-card shadow-sm shadow-foreground/[0.025]">
      <div data-order-card-main className="flex min-w-0 items-start gap-2 p-2.5 sm:gap-3 sm:p-3">
        {data.canSelect ? (
          <label
            className="mt-0.5 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border bg-background transition-colors hover:bg-accent focus-within:ring-2 focus-within:ring-ring"
            title={`Select ${data.code}`}
          >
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

        <div className="grid min-w-0 flex-1 grid-cols-1 gap-x-4 gap-y-2.5 @md:grid-cols-2 @5xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,0.95fr)]">
          <section
            data-order-card-section="order"
            aria-label={`Order information for ${data.code}`}
            className="min-w-0 space-y-1.5"
          >
            <div data-order-card-order-identity className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="inline-flex min-w-0 items-center gap-0.5">
                <Link
                  href={data.orderHref}
                  data-touch-target="true"
                  className="inline-flex min-w-0 items-center break-all font-mono text-sm font-bold leading-snug text-foreground underline-offset-4 hover:underline focus-visible:underline pointer-coarse:-my-2"
                >
                  {data.code}
                </Link>
                <CopyButton value={data.code} label="Order code" compact />
              </span>
              <OrderKindBadge data={data} />
              <StatusBadge status={data.status} label={data.statusLabel} className="max-w-full whitespace-normal break-words px-2 py-0.5 text-xs" />
            </div>

            <p aria-label={`Created ${data.createdAtLabel}`} className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs leading-snug text-muted-foreground">
              <CalendarDays className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="break-words tabular-nums">{data.createdAtLabel}</span>
              {data.creatorName && data.creatorName !== 'Not recorded' ? (
                <>
                  <span aria-hidden="true">·</span>
                  <UserRound className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words"><span className="sr-only">Created by </span>{data.creatorName}</span>
                </>
              ) : null}
              <span aria-hidden="true">·</span>
              <Store className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words text-foreground">{data.storeName}</span>
              {data.holdUntil ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="break-words text-warning-foreground">Hold until {data.holdUntil}</span>
                </>
              ) : null}
            </p>

            <OrderLabelBadges labels={data.labels} />
          </section>

          <section
            data-order-card-section="customer"
            aria-label={`Customer for ${data.code}`}
            className="min-w-0 space-y-1 border-t border-border/70 pt-2.5 @md:border-l @md:border-t-0 @md:pl-4 @md:pt-0"
          >
            <p className="flex min-w-0 items-start gap-1.5 text-sm font-semibold leading-snug text-foreground">
              <UserRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 break-words">{data.customerName}</span>
            </p>
            <p className="flex min-w-0 items-start gap-1 text-xs leading-snug text-foreground">
              <Phone className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span data-order-card-copy-group="customer-phone" className="inline-flex min-w-0 flex-1 items-start gap-0">
                <span className="min-w-0 break-all tabular-nums">{data.customerPhoneLabel}</span>
                {data.customerPhone ? <CopyButton value={data.customerPhone} label="Phone number" compact /> : null}
              </span>
            </p>
            {data.location ? (
              <p className="flex min-w-0 items-start gap-1.5 text-xs leading-snug text-muted-foreground">
                <MapPin className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{data.location}</span>
              </p>
            ) : null}
          </section>

          <section
            data-order-card-section="courier"
            aria-label={`Courier for ${data.code}`}
            className="min-w-0 space-y-1.5 border-t border-border/70 pt-2.5 @md:border-t-0 @md:pt-0 @5xl:border-l @5xl:pl-4"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {data.courierProvider ? (
                <span className="inline-flex min-w-0 items-start gap-1.5 text-xs leading-snug text-muted-foreground">
                  <Truck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words text-foreground">{data.courierProvider}</span>
                </span>
              ) : null}
              <StatusBadge status={data.courierStatus} className="max-w-full whitespace-normal break-words px-2 py-0.5 text-xs" />
            </div>

            <div data-order-card-copy-group="consignment" aria-label={`Consignment ID for ${data.code}`} className="flex min-w-0 items-start gap-0 text-xs leading-snug">
              {data.consignmentId ? (
                <>
                  <span className="min-w-0 break-all font-mono text-foreground">{data.consignmentId}</span>
                  <CopyButton value={data.consignmentId} label="Consignment ID" compact className="ml-0.5" />
                </>
              ) : null}
            </div>

            {data.dispatchedAtLabel ? (
              <p className="flex min-w-0 items-center gap-1.5 text-xs leading-snug text-muted-foreground">
                <Truck className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words tabular-nums">Dispatched {data.dispatchedAtLabel}</span>
              </p>
            ) : null}

            {data.warnings.length > 0 ? (
              <ul className="space-y-1 border-t border-dashed border-border/70 pt-1.5 text-xs leading-snug text-warning-foreground">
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
            aria-label={`Payment and actions for ${data.code}`}
            className="min-w-0 space-y-1.5 border-t border-border/70 pt-2.5 @md:border-l @md:border-t-0 @md:pl-4 @md:pt-0 @5xl:border-t-0 @5xl:pt-0"
          >
            {/* Payment sits with the actions it informs, not in a column of its own. */}
            <div data-payment-summary className="grid min-w-0 grid-cols-2 gap-1.5">
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">COD</p>
                <p className="break-words text-sm font-bold leading-tight tabular-nums text-foreground">{data.collectableLabel}</p>
              </div>
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs font-semibold tracking-wide text-muted-foreground">Collected</p>
                <p className="break-words text-sm font-semibold leading-tight tabular-nums text-foreground">{data.collectedLabel}</p>
              </div>
            </div>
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
      </div>

      <button
        data-order-card-disclosure
        id={toggleId}
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        aria-label={`${expanded ? 'Hide' : 'Show'} details for ${data.code}`}
        className={`flex w-full items-center justify-between gap-3 border-t border-border/70 bg-muted/20 px-3 py-1.5 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-primary/[0.05] hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:px-4 ${expanded ? '' : 'rounded-b-xl'}`}
      >
        <span>{expanded ? 'Hide order details' : 'Show order details'}</span>
        <ChevronDown className={`size-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>

      {expanded ? (
        <div id={detailsId} role="region" aria-labelledby={toggleId} className="min-w-0 rounded-b-xl border-t-2 border-dashed border-primary/40 bg-primary/[0.04] p-3 lg:p-4">
          {details}
        </div>
      ) : null}
    </article>
  );
}

function OrderKindBadge({ data }: { data: OrderListCardData }) {
  if (!data.isExchange) {
    return null;
  }
  return data.originalOrderHref ? (
    <Link href={data.originalOrderHref} className="inline-flex shrink-0 items-center rounded-full border border-info/30 bg-info/10 px-1.5 py-0.5 text-xs font-semibold text-info hover:underline">
      Exchange
    </Link>
  ) : <Badge variant="info" className="shrink-0 px-1.5 py-0.5 text-xs">Exchange</Badge>;
}
