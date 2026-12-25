'use client';

import * as React from 'react';
import { cn } from '@/lib/utils';

export type QuickViewAxis = { attributeId: string; name: string; values: Array<{ id: string; value: string }> };

export type QuickViewVariantLike = {
  /** Stable id of the variant row (usually its stock item id). */
  key: string;
  sku: string;
  label: string | null;
  /** Attribute value ids in the product's attribute order; empty for regular products. */
  attributeValueIds: string[];
};

export type QuickViewBucket<T extends QuickViewVariantLike> = {
  key: string;
  label: string;
  /** The quantity node for one variant of this bucket. */
  render: (variant: T) => React.ReactNode;
};

/**
 * The aggregate variant matrix shared by the Stock and Inventory quick views.
 *
 * Only the attribute values this product is actually made in appear: a
 * configured value no variant of the product carries, and an axis left with no
 * used values, are both dropped, so the matrix never offers a row or column
 * that could only ever be empty. Combinations that genuinely do not exist
 * between two used values (a sparse range) still render as an empty cell
 * rather than an invented product or a zero quantity. The axis with fewer
 * distinct values becomes the horizontal columns so a wide table stays
 * readable, and the axis names are carried by a small caption above the table
 * so the sticky top-left cell can stay narrow on a phone. The header row,
 * first column and top-left corner stay pinned inside a bounded scroll
 * container, so a wide matrix is always read with its labels attached and its
 * columns aligned.
 *
 * This narrowing is presentation only: it never changes the attribute filter
 * options offered on the list itself.
 */
export function QuickViewMatrix<T extends QuickViewVariantLike>({
  axes,
  variants,
  buckets,
  hiddenValueIds,
}: {
  axes: QuickViewAxis[];
  variants: T[];
  buckets: Array<QuickViewBucket<T>>;
  /** Values the active attribute filters have excluded, so the matrix agrees with the list. */
  hiddenValueIds?: ReadonlySet<string>;
}) {
  const isHidden = (valueId: string) => Boolean(hiddenValueIds?.has(valueId));
  /*
   * Every attribute value id carried by at least one variant of THIS product.
   * The configured option list is wider than the range actually produced, so
   * the matrix is built from this set instead.
   */
  const usedValueIds = new Set<string>();
  for (const variant of variants) for (const id of variant.attributeValueIds) usedValueIds.add(id);
  const visibleAxes = axes
    .map((axis) => ({
      ...axis,
      values: axis.values.filter((value) => usedValueIds.has(value.id) && !isHidden(value.id)),
    }))
    // An axis nothing is made in is not an axis of this product: drop it rather
    // than render an all-empty dimension.
    .filter((axis) => axis.values.length > 0);

  const findVariant = (valueIds: string[]): T | null => {
    return (
      variants.find(
        (variant) =>
          valueIds.length === variant.attributeValueIds.length &&
          valueIds.every((id) => variant.attributeValueIds.includes(id)) &&
          !variant.attributeValueIds.some((id) => isHidden(id)),
      ) ?? null
    );
  };

  const empty = <span className="text-muted-foreground">—</span>;

  // One bucket per cell means the cell holds just the quantity — the label
  // lives in the column header instead of repeating in every cell.
  const cellValue = (variant: T | null) => {
    if (!variant) return empty;
    return buckets.length === 1 ? (
      <span className="inline-block text-xs">{buckets[0]!.render(variant)}</span>
    ) : (
      <div className="space-y-0.5 text-center text-xs">
        {buckets.map((bucket) => (
          <div key={bucket.key} className="whitespace-nowrap">
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{bucket.label} </span>
            {bucket.render(variant)}
          </div>
        ))}
      </div>
    );
  };

  const cornerCell = 'sticky left-0 top-0 z-30 border-b border-r border-border bg-card px-2 py-1.5 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground sm:px-3 sm:py-2';
  const headerCell = 'sticky top-0 z-20 border-b border-r border-border bg-card px-2 py-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground sm:px-3 sm:py-2';
  const rowHeaderCell = 'sticky left-0 z-10 border-b border-r border-border bg-card px-2 py-1.5 text-left font-medium sm:px-3 sm:py-2';

  if (visibleAxes.length === 0) {
    const variant = variants[0];
    if (!variant) return null;
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          <span className="font-mono">{variant.sku}</span>
          {variant.label ? <span> · {variant.label}</span> : null}
        </p>
        <dl className={cn('grid gap-3', buckets.length === 1 ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-4')}>
          {buckets.map((bucket) => (
            <div key={bucket.key} className="rounded-md border border-border p-2">
              <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{bucket.label}</dt>
              <dd className="text-sm font-medium">{bucket.render(variant)}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }

  if (visibleAxes.length === 1) {
    const axis = visibleAxes[0]!;
    return (
      <div className="max-h-[min(65dvh,34rem)] overflow-x-auto overflow-y-auto rounded-md border border-border">
        <table className="w-full min-w-[16rem] border-separate border-spacing-0 border-t border-l border-border text-sm">
          <thead>
            <tr>
              <th scope="col" className={cornerCell}>
                {axis.name}
              </th>
              {buckets.map((bucket) => (
                <th key={bucket.key} scope="col" className={cn(headerCell, 'text-right')}>
                  {bucket.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {axis.values.map((value) => {
              const variant = findVariant([value.id]);
              return (
                <tr key={value.id}>
                  <th scope="row" className={rowHeaderCell}>
                    {value.value}
                  </th>
                  {buckets.map((bucket) => (
                    <td key={bucket.key} className="border-b border-r border-border px-2 py-1.5 text-right sm:px-3 sm:py-2">
                      {variant ? bucket.render(variant) : empty}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  /*
   * More than two attribute dimensions cannot fold into a readable grid, so
   * every variant renders as its own list row — attribute labels, SKU and the
   * bucket quantities — instead of quick view being unavailable at all.
   */
  if (visibleAxes.length > 2) {
    const shown = variants.filter((variant) => !variant.attributeValueIds.some((id) => isHidden(id)));
    return (
      <ul className="max-h-[min(65dvh,34rem)] space-y-2 overflow-y-auto">
        {shown.map((variant) => {
          const labels = visibleAxes.flatMap((axis) =>
            axis.values.filter((value) => variant.attributeValueIds.includes(value.id)).map((value) => value.value),
          );
          return (
            <li key={variant.key} className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
              <div className="min-w-0">
                {labels.length > 0 ? <p className="break-words text-sm font-medium">{labels.join(' · ')}</p> : null}
                <p className="break-all font-mono text-xs text-muted-foreground">{variant.sku}</p>
              </div>
              <div className="shrink-0 text-right">{cellValue(variant)}</div>
            </li>
          );
        })}
        {shown.length === 0 ? <li className="px-3 py-2 text-xs text-muted-foreground">No variant matches the active filters.</li> : null}
      </ul>
    );
  }

  const [vertical, horizontal] =
    visibleAxes[0]!.values.length >= visibleAxes[1]!.values.length ? [visibleAxes[0]!, visibleAxes[1]!] : [visibleAxes[1]!, visibleAxes[0]!];

  return (
    <div className="space-y-1">
      {/*
        The two axis names used to live inside the sticky top-left cell, where
        "Size / Colour" claimed a wide column on a phone and squeezed the
        figures out of view. They are a caption above the matrix now, which
        leaves the corner cell narrow while the accessible header text is kept
        for screen readers.
      */}
      <p data-testid="quick-view-axis-caption" className="flex flex-wrap items-center gap-x-1 text-[11px] leading-tight text-muted-foreground">
        <span className="font-medium text-foreground">{vertical.name}</span>
        <span aria-hidden>↓</span>
        <span className="font-medium text-foreground">{horizontal.name}</span>
        <span aria-hidden>→</span>
      </p>
      <div className="max-h-[min(65dvh,34rem)] overflow-x-auto overflow-y-auto rounded-md border border-border">
        <table className="w-full min-w-[24rem] border-separate border-spacing-0 border-t border-l border-border text-sm">
          <thead>
            <tr>
              <th scope="col" data-testid="quick-view-corner-cell" className={cn(cornerCell, 'w-7 max-w-[2.25rem] px-1 sm:w-auto sm:max-w-none sm:px-3')}>
                <span className="sr-only">
                  {vertical.name} / {horizontal.name}
                </span>
                <span aria-hidden className="text-muted-foreground/60">
                  ·
                </span>
              </th>
              {horizontal.values.map((value) => (
                <th key={value.id} scope="col" className={cn(headerCell, 'text-center')}>
                  {value.value}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {vertical.values.map((rowValue) => (
              <tr key={rowValue.id}>
                <th scope="row" className={rowHeaderCell}>
                  {rowValue.value}
                </th>
                {horizontal.values.map((columnValue) => {
                  const variant = findVariant([rowValue.id, columnValue.id]);
                  return (
                    <td key={columnValue.id} className="border-b border-r border-border px-2 py-1.5 text-center align-middle sm:px-3 sm:py-2">
                      {cellValue(variant)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
