'use client';

import * as React from 'react';
import Link from 'next/link';
import { ChevronDown, LayoutGrid } from 'lucide-react';
import { PreviewableImage } from '@/components/shared/image-preview';
import { cn } from '@/lib/utils';

/**
 * Shared product/variant row rendering for the Stock and Inventory product
 * lists. Buckets and scope notation arrive as prepared cells (`value` is
 * already styled and formatted per surface — dual-scope `order (visible)` on
 * Stock, plain scoped numbers on Inventory), so both pages render the same
 * card structure without duplicating markup.
 */

export type RowBucketCell = {
  key: string;
  label: string;
  /** Pre-rendered quantity (styling and scope notation included). */
  value: React.ReactNode;
};

export function BucketCellsGrid({ cells, columns = 4, className }: { cells: RowBucketCell[]; columns?: 2 | 4 | 5; className?: string }) {
  const grid = columns === 5 ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5' : columns === 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2';
  return (
    <dl className={cn(`grid ${grid} gap-x-3 gap-y-1.5`, className)}>
      {cells.map((cell) => (
        <div key={cell.key} className="min-w-0">
          {cell.label ? (
            <dt className="truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{cell.label}</dt>
          ) : null}
          <dd className="truncate text-sm font-medium">{cell.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Expand/collapse wiring for a variant row's inline detail panel. */
export type VariantRowExpand = {
  open: boolean;
  onToggle: () => void;
  expandedId: string;
  /** Accessible name of the collapsed control. */
  label: string;
  openLabel: string;
};

/**
 * One expanded variant row: photo, bold attribute values, full SKU, cells,
 * compact actions — with the expand/collapse control pinned to the far right
 * of the action group on both desktop and mobile. When `expand.open` the row
 * renders its `children` as an inline detail panel beneath the cells.
 */
export function VariantRowCard({
  imageUrl,
  imageAlt,
  detailHref,
  attributeLabels,
  sku,
  meta,
  cells,
  cellsColumns,
  actions,
  expand,
  children,
}: {
  imageUrl: string | null;
  imageAlt: string;
  /** Product Detail href that preserves variant context where supported. */
  detailHref: string;
  attributeLabels: string[];
  sku: string;
  meta?: React.ReactNode;
  cells: RowBucketCell[];
  cellsColumns?: 2 | 4 | 5;
  actions?: React.ReactNode;
  expand?: VariantRowExpand;
  /** Inline detail shown while `expand.open` is true. */
  children?: React.ReactNode;
}) {
  // Same default background as the card; hover uses the accent token, which
  // differs from both the card and the page background, and Tailwind's hover
  // variant only applies on hover-capable devices.
  return (
    <li className="rounded-lg border bg-card p-3 transition-colors focus-within:ring-2 focus-within:ring-ring hover:bg-accent">
      <div className="flex items-start gap-2.5">
        <PreviewableImage
          src={imageUrl}
          alt={imageAlt}
          className="size-12 shrink-0"
          placeholder={<LayoutGrid className="size-4" aria-hidden />}
        />
        {/* The variant row itself opens Product Detail with the variant context. */}
        <Link href={detailHref} className="min-w-0 flex-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {attributeLabels.length > 0 ? (
            <p className="break-words text-sm font-bold leading-snug">{attributeLabels.join(' · ')}</p>
          ) : null}
          <p className="break-all font-mono text-xs text-muted-foreground">{sku}</p>
          {meta ? <div className="text-xs text-muted-foreground">{meta}</div> : null}
        </Link>
        {actions || expand ? (
          <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1">
            {actions}
            {expand ? (
              <ExpandToggle
                open={expand.open}
                expandedId={expand.expandedId}
                label={expand.label}
                openLabel={expand.openLabel}
                onToggle={expand.onToggle}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="mt-2 border-t pt-2">
        <BucketCellsGrid cells={cells} columns={cellsColumns} />
      </div>
      {expand?.open ? (
        <div id={expand.expandedId} className="mt-2 border-t pt-2">
          {children}
        </div>
      ) : null}
    </li>
  );
}

/**
 * One product row card. Desktop actions (ending with the icon-only expand
 * control) sit at the far right of the row; on a phone every product action
 * moves to the compact bar at the bottom of the card, where the caller pins
 * the expand control to the far right with `ml-auto`.
 */
export function ProductRowCard({
  imageUrl,
  imageAlt,
  identity,
  meta,
  cells,
  cellsColumns,
  desktopActions,
  mobileActions,
  expanded,
  expandedId,
  children,
}: {
  imageUrl: string | null;
  imageAlt: string;
  /** Primary identifier block (the SKU link). */
  identity: React.ReactNode;
  meta?: React.ReactNode;
  cells: RowBucketCell[];
  cellsColumns?: 2 | 4 | 5;
  desktopActions: React.ReactNode;
  mobileActions: React.ReactNode;
  expanded: boolean;
  expandedId: string;
  children?: React.ReactNode;
}) {
  return (
    <li className={cn('overflow-hidden rounded-xl bg-card transition-colors', expanded ? 'border-2 border-dotted border-primary/60' : 'border')}>
      <div className="flex items-start gap-3 p-3">
        <PreviewableImage
          src={imageUrl}
          alt={imageAlt}
          className="size-14 shrink-0"
          placeholder={<LayoutGrid className="size-5" aria-hidden />}
        />
        <div className="min-w-0 flex-1">
          {/* No wrapping: the desktop actions — and the expander at their end —
              stay pinned to the far right of every row, never drifting. */}
          <div className="flex items-start justify-between gap-x-3">
            <div className="min-w-0">
              {identity}
              {meta ? <div className="mt-0.5">{meta}</div> : null}
            </div>
            <div className="hidden shrink-0 items-center gap-1 md:flex">{desktopActions}</div>
          </div>
          <div className="mt-2 border-t pt-2">
            <BucketCellsGrid cells={cells} columns={cellsColumns} />
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-t bg-muted/20 px-3 py-2 md:hidden">{mobileActions}</div>
      {expanded ? (
        <div id={expandedId} className="space-y-3 border-t bg-muted/20 p-3">
          {children}
        </div>
      ) : null}
    </li>
  );
}

/** The icon-only expand control shared by both surfaces (desktop + mobile bars). */
export function ExpandToggle({
  open,
  expandedId,
  label,
  openLabel,
  onToggle,
  className,
}: {
  open: boolean;
  expandedId: string;
  /** Accessible name of the collapsed control (e.g. "Variants"). */
  label: string;
  openLabel: string;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      data-expand-toggle=""
      aria-expanded={open}
      aria-controls={expandedId}
      aria-label={open ? openLabel : label}
      onClick={onToggle}
      className={cn(
        'inline-flex h-7 items-center justify-center rounded-md px-1.5 text-xs transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
    >
      <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} aria-hidden />
    </button>
  );
}
