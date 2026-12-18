'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { AlertTriangle, CalendarDays, ChevronDown, MapPin, PackageSearch, Phone, Store, Truck, UserRound, Wallet } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { CopyButton } from '@/components/shared/copy-button';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { OrderRowActions } from '@/features/orders/components/order-row-actions';
import { OrderLabelBadges } from '@/features/orders/components/order-label-badges';
import type { OrderListCardData } from '@/features/orders/components/order-list-card-data';

type OrderListCardMobileUIProps = {
  data: OrderListCardData;
  details: ReactNode;
  expanded: boolean;
  onToggle: () => void;
};

/**
 * Complete narrow-screen order card. Its content uses one or two columns only;
 * long values wrap within the card and the expanded snapshot remains separate.
 */
export function OrderListCardMobileUI({ data, details, expanded, onToggle }: OrderListCardMobileUIProps) {
  const detailsId = `order-details-${data.id}`;
  const toggleId = `order-details-toggle-${data.id}`;

  return (
    <article data-order-list-card-ui="mobile" className="w-full min-w-0 rounded-xl border bg-card shadow-sm shadow-foreground/[0.025]">
      <div className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-3 p-3 sm:gap-4 sm:p-4">
        {/* Order identity: code is the primary anchor; exchange stays secondary. */}
        <header className="col-span-2 flex min-w-0 items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-1">
            <Link href={data.orderHref} className="min-w-0 break-all font-mono text-sm font-semibold leading-snug text-foreground underline-offset-4 hover:underline focus-visible:underline">
              {data.code}
            </Link>
            <CopyButton value={data.code} label="Order code" />
          </div>
          {data.isExchange ? (
            data.originalOrderHref ? (
              <Link href={data.originalOrderHref} className="inline-flex shrink-0 items-center rounded-full border border-info/30 bg-info/10 px-2 py-1 text-[11px] font-semibold text-info hover:underline">
                Exchange
              </Link>
            ) : <Badge variant="outline" className="shrink-0 text-[11px]">Exchange</Badge>
          ) : null}
        </header>

        {/* Date and store are compact facts, so they share a two-column row. */}
        <div className="col-span-2 grid min-w-0 grid-cols-2 gap-2">
          <MetadataField label="Order date" icon={CalendarDays}>{data.orderDate}</MetadataField>
          <MetadataField label="Store" icon={Store}>{data.storeName}</MetadataField>
          {data.holdUntil ? (
            <div className="col-span-2">
              <MetadataField label="Hold until" icon={CalendarDays}>{data.holdUntil}</MetadataField>
            </div>
          ) : null}
        </div>

        <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Order status</span>
          <StatusBadge status={data.status} label={data.statusLabel} className="max-w-full break-words text-[11px]" />
        </div>
        <OrderLabelBadges labels={data.labels} className="col-span-2" />

        {/* Customer fields use the full card width for legible wrapping. */}
        <section aria-label={`Customer for ${data.code}`} className="col-span-2 min-w-0 space-y-2 border-t border-border/70 pt-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Customer</p>
          <p className="flex min-w-0 items-start gap-2 text-sm font-semibold leading-snug text-foreground">
            <UserRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 break-words">{data.customerName}</span>
          </p>
          <p className="flex min-w-0 items-start gap-2 text-sm text-foreground">
            <Phone className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 break-all tabular-nums">{data.customerPhoneLabel}</span>
            {data.customerPhone ? <CopyButton value={data.customerPhone} label="Phone number" /> : null}
          </p>
          {data.location ? (
            <p className="flex min-w-0 items-start gap-2 text-xs leading-relaxed text-muted-foreground">
              <MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{data.location}</span>
            </p>
          ) : null}
        </section>

        {/* Amount and courier state fit side-by-side; references get full width. */}
        <section aria-label={`Customer collectable for ${data.code}`} className="col-span-2 grid min-w-0 grid-cols-2 gap-3 border-t border-border/70 pt-3">
          <div className="min-w-0 space-y-2">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              <Wallet className="size-3.5 shrink-0" aria-hidden="true" /> Customer pays
            </p>
            <p className="break-words text-lg font-bold leading-tight tabular-nums text-foreground">{data.collectableLabel}</p>
            {data.quantityOutcomes.length > 0 ? (
              <div aria-label="Line-item quantity outcomes" className="flex min-w-0 flex-wrap gap-1.5">
                {data.quantityOutcomes.map((outcome) => (
                  <Badge key={outcome.label} variant="outline" className="px-2 py-1 text-[11px] leading-tight">
                    {outcome.label} {outcome.quantity}
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          <div className="min-w-0 space-y-2">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              <Truck className="size-3.5 shrink-0" aria-hidden="true" /> Courier
            </p>
            <StatusBadge status={data.courierStatus} className="max-w-full break-words text-[11px]" />
            {data.courierProvider ? <p className="break-words text-xs font-medium text-foreground">{data.courierProvider}</p> : null}
          </div>

          <div className="col-span-2 min-w-0 space-y-1 border-t border-dashed pt-2">
            {data.consignmentId || data.trackingCode ? (
              <>
                {data.consignmentId ? <CopyableReference label="Consignment" value={data.consignmentId} copyLabel="Consignment ID" /> : null}
                {data.trackingCode ? <CopyableReference label="Tracking" value={data.trackingCode} copyLabel="Tracking code" /> : null}
              </>
            ) : <p className="text-xs text-muted-foreground">No courier reference yet</p>}
          </div>

          {data.warnings.length > 0 ? (
            <ul className="col-span-2 min-w-0 space-y-1 border-t border-dashed pt-2 text-xs text-warning-foreground">
              {data.warnings.map((warning) => (
                <li key={warning} className="flex min-w-0 items-start gap-1.5">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
                  <span className="min-w-0 break-words">{warning}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        {/* Existing row actions and bulk selection remain separate from expansion. */}
        <div className="col-span-2 flex min-w-0 flex-wrap items-center justify-end gap-2 border-t border-border/70 pt-3">
          {data.canSelect ? (
            <label className="hidden size-9 shrink-0 cursor-pointer items-center justify-center rounded-lg border bg-background transition-colors hover:bg-accent focus-within:ring-2 focus-within:ring-ring md:flex" title={`Select ${data.code}`}>
              <input
                type="checkbox"
                data-bulk-form="orders-bulk"
                value={data.id}
                aria-label={`Select ${data.code}`}
                className="size-4 rounded border-input accent-primary"
              />
            </label>
          ) : null}
          <OrderRowActions
            orderId={data.id}
            code={data.code}
            status={data.status}
            total={data.actionTotal}
            targets={data.targets}
            warnings={data.warnings}
          />
        </div>
      </div>

      {/* This visually distinct panel is rendered only while the card is open. */}
      {expanded ? (
        <div id={detailsId} role="region" aria-labelledby={toggleId} className="min-w-0 border-t-2 border-dashed border-primary/25 bg-primary/[0.025] p-3 sm:p-4">
          <div className="mb-3 flex min-w-0 items-start gap-2 border-b border-border/70 pb-2">
            <PackageSearch className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground">Expanded order details</p>
              <p className="text-xs text-muted-foreground">Products, delivery snapshot, and courier record</p>
            </div>
          </div>
          {details}
        </div>
      ) : null}

      {/* The disclosure stays at the card bottom, even when details are open. */}
      <button
        data-order-card-disclosure
        id={toggleId}
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        aria-controls={expanded ? detailsId : undefined}
        aria-label={`${expanded ? 'Hide' : 'Show'} details for ${data.code}`}
        className="flex min-h-12 w-full items-center justify-between gap-3 rounded-b-xl border-t border-border/70 bg-muted/20 px-3 py-2 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-primary/[0.05] hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4"
      >
        <span>{expanded ? 'Hide order details' : 'Show order details'}</span>
        <ChevronDown className={`size-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
    </article>
  );
}

function MetadataField({ label, children, icon: Icon }: { label: string; children: ReactNode; icon: LucideIcon }) {
  return (
    <div className="min-w-0 space-y-1 rounded-lg bg-muted/35 p-2">
      <p className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        <Icon className="size-3.5 shrink-0" aria-hidden="true" /> {label}
      </p>
      <p className="min-w-0 break-words text-xs font-medium leading-snug text-foreground">{children}</p>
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
