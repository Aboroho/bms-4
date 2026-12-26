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
 * Information sections for wide order-list cards.
 *
 * The section grid is driven by the CARD's own width (container queries),
 * not the viewport: the list grid puts one, two or three cards across a row
 * depending on the screen, and a card must never clip or squeeze its
 * sections just because it landed in a narrower column. Below 28rem the
 * sections stack; from 28rem they pair up; only a genuinely wide card
 * (≥64rem, e.g. a single-column list on a large screen) uses four columns.
 */
export function OrderListCardDesktopUI({ data, details, expanded, onToggle, selected, onSelectedChange }: OrderListCardDesktopUIProps) {
  const detailsId = `order-details-${data.id}`;
  const toggleId = `order-details-toggle-${data.id}`;

  return (
    <article data-order-list-card-ui="desktop" className="@container relative w-full min-w-0 rounded-xl border bg-card shadow-sm shadow-foreground/[0.025]">
      {data.canSelect ? (
        <label
          className="absolute right-3 top-3 z-10 flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border bg-background transition-colors hover:bg-accent focus-within:ring-2 focus-within:ring-ring"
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
      <div data-order-card-main className="grid min-w-0 grid-cols-1 gap-x-3 gap-y-3 p-3 pr-14 @md:grid-cols-2 @md:gap-x-4 @md:p-4 @md:pr-14 @5xl:grid-cols-4">
        <section
          data-order-card-section="order"
          aria-label={`Order information for ${data.code}`}
          className="min-w-0 space-y-2 border-border/70 @md:border-r @md:pr-4"
        >
          <p aria-label={`Created ${data.createdAtLabel}`} className="flex min-w-0 items-center gap-1.5 text-xs leading-snug text-muted-foreground">
            <CalendarDays className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words tabular-nums">{data.createdAtLabel}</span>
          </p>

          <div data-order-card-order-identity className="flex min-w-0 flex-nowrap items-center gap-0.5">
            <Link
              href={data.orderHref}
              data-touch-target="true"
              className="inline-flex min-w-0 items-center break-all font-mono text-sm font-bold leading-snug text-foreground underline-offset-4 hover:underline focus-visible:underline pointer-coarse:-my-2"
            >
              {data.code}
            </Link>
            <CopyButton value={data.code} label="Order code" compact />
            <OrderKindBadge data={data} />
          </div>

          <StatusBadge status={data.status} label={data.statusLabel} className="max-w-full whitespace-normal break-words px-2 py-1 text-xs" />

          {data.creatorName && data.creatorName !== 'Not recorded' ? (
            <p className="flex min-w-0 items-start gap-1.5 text-xs leading-snug">
              <UserRound className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 break-words text-muted-foreground">
                Created by <span className="text-foreground">{data.creatorName}</span>
              </span>
            </p>
          ) : null}

          <p className="flex min-w-0 items-start gap-1.5 text-xs leading-snug text-muted-foreground">
            <Store className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 break-words text-foreground">{data.storeName}</span>
          </p>

          {data.holdUntil ? (
            <p className="flex min-w-0 items-start gap-1.5 text-xs leading-snug text-muted-foreground">
              <CalendarDays className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">Hold until {data.holdUntil}</span>
            </p>
          ) : null}

          <OrderLabelBadges labels={data.labels} />
        </section>

        <section
          data-order-card-section="customer"
          aria-label={`Customer for ${data.code}`}
          className="min-w-0 space-y-2 border-t border-border/70 pt-3 @md:border-r @md:border-t-0 @md:pl-4 @md:pt-0 @5xl:pr-4"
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
          className="min-w-0 space-y-2 border-t border-border/70 pt-3 @md:border-r @md:pr-4 @5xl:border-t-0 @5xl:pl-4 @5xl:pt-0"
        >
          {data.courierProvider ? (
            <p className="flex min-w-0 items-start gap-1.5 text-xs leading-snug text-muted-foreground">
              <Truck className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words text-foreground">{data.courierProvider}</span>
            </p>
          ) : null}

          <div data-order-card-copy-group="consignment" aria-label={`Consignment ID for ${data.code}`} className="flex min-w-0 items-start gap-0 text-xs leading-snug">
            {data.consignmentId ? (
              <>
                <span className="min-w-0 break-all font-mono text-foreground">{data.consignmentId}</span>
                <CopyButton value={data.consignmentId} label="Consignment ID" compact className="ml-0.5" />
              </>
            ) : null}
          </div>

          <StatusBadge status={data.courierStatus} className="max-w-full whitespace-normal break-words px-2 py-1 text-xs" />
          {data.dispatchedAtLabel ? (
            <p className="flex min-w-0 items-center gap-1.5 text-xs leading-snug text-muted-foreground">
              <Truck className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words tabular-nums">Dispatched {data.dispatchedAtLabel}</span>
            </p>
          ) : null}

          {data.warnings.length > 0 ? (
            <ul className="space-y-1 border-t border-dashed border-border/70 pt-2 text-xs leading-snug text-warning-foreground">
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
          className="min-w-0 space-y-2 border-t border-border/70 pt-3 @md:pl-4 @5xl:border-t-0 @5xl:pt-0"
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

      <button
        data-order-card-disclosure
        id={toggleId}
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        aria-label={`${expanded ? 'Hide' : 'Show'} details for ${data.code}`}
        className={`flex w-full items-center justify-between gap-3 border-t border-border/70 bg-muted/20 px-3 py-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-primary/[0.05] hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:px-4 ${expanded ? '' : 'rounded-b-xl'}`}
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
