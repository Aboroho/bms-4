'use client';

import * as React from 'react';
import Link from 'next/link';
import { TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/lib/money';
import type { StockStatus, StoreStock, VariantStock } from '@/features/inventory/application/queries/stock-list';
import { can } from '@/lib/auth/authorize';

/** Shared inventory indicators: status labels, stock figures, per-store buckets. */
export const STATUS_LABEL: Record<StockStatus, string> = {
  NEGATIVE: "Negative stock",
  OUT: "Out of stock",
  LOW: "Low stock",
  NORMAL: "Available",
};

export const STATUS_VARIANT: Record<StockStatus, "destructive" | "warning" | "success"> = {
  NEGATIVE: "destructive",
  OUT: "destructive",
  LOW: "warning",
  NORMAL: "success",
};

/** Same readable status chip on desktop and mobile. */
export function StockIndicator({
  status,
  compact = false,
}: {
  status: StockStatus;
  compact?: boolean;
}) {
  return (
    <Badge
      variant={STATUS_VARIANT[status]}
      className={cn(compact && "px-1.5 py-0 text-xs")}
    >
      {status === "NEGATIVE" ? <TriangleAlert className="size-3" /> : null}
      {STATUS_LABEL[status]}
    </Badge>
  );
}

/** Colours available stock the same way the indicator reads. */
export function availableClass(available: number) {
  if (available < 0) return "text-destructive font-semibold";
  if (available === 0) return "text-warning-foreground font-medium";
  return "text-success font-medium";
}

export type StoreBuckets = Pick<
  StoreStock,
  | "onHand"
  | "booked"
  | "available"
  | "damaged"
  | "incomingTransit"
  | "outgoingTransit"
  | "inAir"
  | "lostInAir"
  | "complete"
  | "lost"
>;

/** Movement ledger link, optionally narrowed to one store and/or one bucket. */
export function movementHref(stockItemId: string, storeId?: string | null, bucket?: string) {
  const query = new URLSearchParams();
  if (storeId) query.set("store", storeId);
  if (bucket) query.set("bucket", bucket);
  const suffix = query.toString();
  const base = `/inventory/variants/${stockItemId}/movements`;
  return suffix ? `${base}?${suffix}` : base;
}

/**
 * One stock figure. The number links to the movement ledger, filtered to the
 * same store and bucket when it has one, so a count can be audited in one tap.
 */
export function BucketFigure({
  label,
  value,
  highlight,
  href,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  highlight?: string;
  href?: string;
  hint?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col" title={hint}>
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd className={cn("tabular-nums", highlight ?? "text-foreground")}>
        {href ? (
          <Link
            href={href}
            className="underline-offset-2 hover:underline"
            title={hint}
          >
            {value}
          </Link>
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

export function StoreBucketFigures({
  stockItemId,
  buckets,
  storeId,
  scopeLabel,
  canViewMovements,
}: {
  stockItemId: string;
  buckets: StoreBuckets;
  storeId: string | null;
  scopeLabel: string;
  canViewMovements: boolean;
}) {
  const link = (bucket?: string) =>
    canViewMovements ? movementHref(stockItemId, storeId, bucket) : undefined;
  const transit = buckets.incomingTransit + buckets.outgoingTransit;
  return (
    <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs sm:grid-cols-4">
      <BucketFigure
        label="On hand"
        value={buckets.onHand}
        hint={`${scopeLabel} · Available + Booked`}
      />
      <BucketFigure
        label="Booked"
        value={buckets.booked}
        href={link("BOOKED")}
        hint={`${scopeLabel} · Booked movements`}
      />
      <BucketFigure
        label="Available"
        value={buckets.available}
        highlight={availableClass(buckets.available)}
        href={link("AVAILABLE")}
        hint={`${scopeLabel} · Stored sellable balance`}
      />
      <BucketFigure
        label="Damaged"
        value={buckets.damaged}
        href={link("DAMAGED")}
        hint={`${scopeLabel} · Damaged movements`}
      />
      <div className="flex min-w-0 flex-col">
        <dt className="text-xs uppercase tracking-wide text-muted-foreground">
          In transit
        </dt>
        <dd className="tabular-nums">
          {transit}
          <span className="block text-xs font-normal text-muted-foreground">
            {canViewMovements ? (
              <Link
                href={movementHref(stockItemId, storeId, "INCOMING_TRANSIT")}
                className="underline-offset-2 hover:underline"
                title={`${scopeLabel} · Incoming transit movements`}
              >
                {buckets.incomingTransit} in
              </Link>
            ) : <span>{buckets.incomingTransit} in</span>}
            {" · "}
            {canViewMovements ? (
              <Link
                href={movementHref(stockItemId, storeId, "OUTGOING_TRANSIT")}
                className="underline-offset-2 hover:underline"
                title={`${scopeLabel} · Outgoing transit movements`}
              >
                {buckets.outgoingTransit} out
              </Link>
            ) : <span>{buckets.outgoingTransit} out</span>}
          </span>
        </dd>
      </div>
      <BucketFigure
        label="In air"
        value={buckets.inAir}
        href={link("IN_AIR")}
        hint={`${scopeLabel} · In air movements`}
      />
      <BucketFigure
        label="Lost in air"
        value={buckets.lostInAir}
        href={link("LOST_IN_AIR")}
        hint={`${scopeLabel} · Lost in air movements`}
      />
      <BucketFigure
        label="Complete"
        value={buckets.complete}
        href={link("COMPLETE")}
        hint={`${scopeLabel} · Complete movements`}
      />
      <BucketFigure
        label="Lost"
        value={buckets.lost}
        href={link("LOST")}
        hint={`${scopeLabel} · Lost movements`}
      />
    </dl>
  );
}

/**
 * Variant drill-down: every store the user can see, with every ledger bucket
 * (not just the sellable ones), a visible-store total, and a ledger link for
 * each figure and store. Shared by the desktop expanded row and the mobile
 * product card so both surfaces tell the same story.
 */
export function StockByStore({ variant, canViewMovements }: { variant: VariantStock; canViewMovements: boolean }) {
  if (variant.byStore.length === 0) return null;
  const totals: StoreBuckets = variant.byStore.reduce(
    (sum, store) => ({
      onHand: sum.onHand + store.onHand,
      booked: sum.booked + store.booked,
      available: sum.available + store.available,
      damaged: sum.damaged + store.damaged,
      incomingTransit: sum.incomingTransit + store.incomingTransit,
      outgoingTransit: sum.outgoingTransit + store.outgoingTransit,
      inAir: sum.inAir + store.inAir,
      lostInAir: sum.lostInAir + store.lostInAir,
      complete: sum.complete + store.complete,
      lost: sum.lost + store.lost,
    }),
    {
      onHand: 0,
      booked: 0,
      available: 0,
      damaged: 0,
      incomingTransit: 0,
      outgoingTransit: 0,
      inAir: 0,
      lostInAir: 0,
      complete: 0,
      lost: 0,
    },
  );
  return (
    <div className="mt-2 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Stock by store
        </p>
        {canViewMovements ? (
          <Link
            href={movementHref(variant.stockItemId)}
            className="shrink-0 text-xs font-medium text-primary underline-offset-4 hover:underline"
          >
            All movements
          </Link>
        ) : null}
      </div>
      <div className="space-y-1.5">
        {variant.byStore.map((store) => (
          <div
            key={store.storeId}
            className="rounded-md border bg-background/60 p-2"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="min-w-0 truncate text-xs font-medium">
                {store.storeName}
              </p>
              {canViewMovements ? (
                <Link
                  href={movementHref(variant.stockItemId, store.storeId)}
                  className="shrink-0 text-xs font-medium text-primary underline-offset-4 hover:underline"
                  title={`${store.storeName} movements for ${variant.sku}`}
                >
                  Movements
                </Link>
              ) : null}
            </div>
            <StoreBucketFigures
              stockItemId={variant.stockItemId}
              buckets={store}
              storeId={store.storeId}
              scopeLabel={store.storeName}
              canViewMovements={canViewMovements}
            />
          </div>
        ))}
        <div className="rounded-md border bg-muted/30 p-2">
          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-xs font-semibold">
              {variant.byStoreTotalLabel}
            </p>
          </div>
          <StoreBucketFigures
            stockItemId={variant.stockItemId}
            buckets={totals}
            storeId={null}
            scopeLabel={variant.byStoreTotalLabel}
            canViewMovements={canViewMovements}
          />
        </div>
      </div>
    </div>
  );
}

export function StockFigure({ label, value, highlight }: { label: string; value: number; highlight?: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn('tabular-nums', highlight ?? 'text-foreground')}>{value}</dd>
    </div>
  );
}

/**
 * Average-cost value for a product, inside a colour-coded chip: green when it is
 * healthy stock, amber when the units are running out, red when there is
 * nothing sellable left to count. A plain number in a cell made it look like
 * just another quantity column.
 */
export function StockValueChip({
  value,
  available,
  compact,
}: {
  value: number;
  available: number;
  compact?: boolean;
}) {
  const tone =
    available <= 0
      ? "border-destructive/40 bg-destructive/10 text-destructive"
      : available <= 5
        ? "border-warning/40 bg-warning/15 text-warning-foreground dark:text-warning"
        : "border-success/40 bg-success/15 text-success";
  return (
    <span
      title={`${formatMoney(value)} inventory value at Average Cost`}
      className={cn(
        "inline-flex items-center rounded-full border font-medium tabular-nums",
        compact ? "px-2 py-0.5 text-xs" : "px-2.5 py-1 text-xs",
        tone,
      )}
    >
      {formatMoney(value)}
    </span>
  );
}
