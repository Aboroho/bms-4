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

/**
 * One expanded variant row: photo, bold attribute values, full SKU and the
 * bucket cells, with every variant-level action in its own footer row along
 * the bottom of the card. Actions never sit beside the SKU or the attribute
 * values, and a variant card no longer expands into an inline store panel —
 * its Stores action opens the shared store breakdown dialog instead.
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
  /** Variant-level actions; rendered in the card's dedicated footer row. */
  actions?: React.ReactNode;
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
      </div>
      <div className="mt-2 border-t pt-2">
        <BucketCellsGrid cells={cells} columns={cellsColumns} />
      </div>
      {actions ? (
        <div data-slot="variant-card-footer" className="mt-2 flex flex-wrap items-center gap-1 border-t pt-2">
          {actions}
        </div>
      ) : null}
    </li>
  );
}

/**
 * One product row card: identity and stock figures at the top, then a
 * dedicated footer row along the bottom holding every product-level action
 * (Quick view, Stores) and the expand control that reveals the variant list.
 * The footer is the same on desktop and mobile, so the actions never sit next
 * to the SKU or the figures at any width.
 */
export function ProductRowCard({
  imageUrl,
  imageAlt,
  identity,
  meta,
  cells,
  cellsColumns,
  actions,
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
  /** Product-level actions plus the variant-list expander. */
  actions: React.ReactNode;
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
          <div className="min-w-0">
            {identity}
            {meta ? <div className="mt-0.5">{meta}</div> : null}
          </div>
          <div className="mt-2 border-t pt-2">
            <BucketCellsGrid cells={cells} columns={cellsColumns} />
          </div>
        </div>
      </div>
      <div data-slot="product-card-footer" className="flex flex-wrap items-center gap-1 border-t bg-muted/20 px-2 py-1.5 sm:px-3">
        {actions}
      </div>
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
        'inline-flex h-7 min-h-8 items-center justify-center gap-1 rounded-md px-1.5 text-xs transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        className,
      )}
    >
      <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
    </button>
  );
}
