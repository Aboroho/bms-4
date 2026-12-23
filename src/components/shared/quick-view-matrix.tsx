'use client';

import * as React from 'react';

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
 * The axis with fewer distinct values becomes the horizontal columns so a wide
 * table stays readable; a combination that has no variant is rendered as an
 * empty cell rather than an invented product or a zero quantity. Each table
 * keeps its header row, its first column and the top-left intersection pinned
 * inside a bounded scroll container, so a wide matrix is always read with its
 * labels attached.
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
  const visibleAxes = axes.map((axis) => ({
    ...axis,
    values: axis.values.filter((value) => !isHidden(value.id)),
  }));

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

  const cellStack = (variant: T) => (
    <div className="space-y-0.5 text-center text-xs">
      {buckets.map((bucket) => (
        <div key={bucket.key} className="whitespace-nowrap">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{bucket.label} </span>
          {bucket.render(variant)}
        </div>
      ))}
    </div>
  );

  if (visibleAxes.length === 0) {
    const variant = variants[0];
    if (!variant) return null;
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          <span className="font-mono">{variant.sku}</span>
          {variant.label ? <span> · {variant.label}</span> : null}
        </p>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {buckets.map((bucket) => (
            <div key={bucket.key} className="rounded-md border p-2">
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
      <div className="max-h-[min(65dvh,34rem)] overflow-x-auto overflow-y-auto rounded-md border">
        <table className="w-full min-w-[26rem] border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-30 border-b border-border/60 bg-card py-2 pr-3 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
                {axis.name}
              </th>
              {buckets.map((bucket) => (
                <th
                  key={bucket.key}
                  className="sticky top-0 z-20 border-b border-border/60 bg-card py-2 pr-3 text-right text-xs font-medium uppercase tracking-wide text-muted-foreground"
                >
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
                  <th scope="row" className="sticky left-0 z-10 border-b border-border/60 bg-card py-2 pr-3 text-left font-medium">
                    {value.value}
                  </th>
                  {buckets.map((bucket) => (
                    <td key={bucket.key} className="border-b border-border/60 py-2 pr-3 text-right">
                      {variant ? bucket.render(variant) : <span className="text-muted-foreground">—</span>}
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

  const [vertical, horizontal] =
    visibleAxes[0]!.values.length >= visibleAxes[1]!.values.length ? [visibleAxes[0]!, visibleAxes[1]!] : [visibleAxes[1]!, visibleAxes[0]!];

  return (
    <div className="max-h-[min(65dvh,34rem)] overflow-x-auto overflow-y-auto rounded-md border">
      <table className="w-full min-w-[30rem] border-separate border-spacing-0 text-sm">
        <thead>
          <tr>
            <th className="sticky left-0 top-0 z-30 border-b border-border/60 bg-card py-2 pr-3 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {vertical.name} / {horizontal.name}
            </th>
            {horizontal.values.map((value) => (
              <th
                key={value.id}
                className="sticky top-0 z-20 border-b border-border/60 bg-card py-2 pl-3 text-center text-xs font-medium uppercase tracking-wide text-muted-foreground"
              >
                {value.value}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {vertical.values.map((rowValue) => (
            <tr key={rowValue.id}>
              <th scope="row" className="sticky left-0 z-10 border-b border-border/60 bg-card py-2 pr-3 text-left font-medium">
                {rowValue.value}
              </th>
              {horizontal.values.map((columnValue) => {
                const variant = findVariant([rowValue.id, columnValue.id]);
                return (
                  <td key={columnValue.id} className="border-b border-border/60 py-1.5 pl-3 align-top">
                    {variant ? cellStack(variant) : <span className="block text-center text-muted-foreground">—</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
