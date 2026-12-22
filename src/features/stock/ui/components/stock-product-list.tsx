'use client';

import * as React from 'react';
import { ChevronDown, Layers, LayoutGrid, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { StockAxis, StockProductRow, StockVariantRow } from '@/features/stock/shared';
import { StockBucketGrid } from './stock-figure';
import { StoreBreakdownDialog, type BreakdownTarget } from './store-breakdown-dialog';
import { QuickViewDialog } from './quick-view-dialog';
import { can } from '@/lib/auth/authorize';

type Selections = Record<string, string[]>;

/** OR within one attribute, AND across attributes — never one value per attribute. */
function matchesSelections(variant: StockVariantRow, selections: Selections): boolean {
  return Object.values(selections).every((valueIds) => {
    if (valueIds.length === 0) return true;
    return valueIds.some((valueId) => variant.attributeValueIds.includes(valueId));
  });
}

function toggleValue(current: string[], valueId: string): string[] {
  return current.includes(valueId) ? current.filter((id) => id !== valueId) : [...current, valueId];
}

function AttributeFilters({
  axes,
  selections,
  onChange,
}: {
  axes: StockAxis[];
  selections: Selections;
  onChange: (next: Selections) => void;
}) {
  const activeCount = Object.values(selections).reduce((total, ids) => total + ids.length, 0);
  if (axes.length === 0) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Filter variants</p>
        {activeCount > 0 ? (
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onChange({})}>
            <X className="size-3" /> Clear all
          </Button>
        ) : null}
      </div>
      <div className="space-y-1.5">
        {axes.map((axis) => (
          <div key={axis.attributeId} className="flex flex-wrap items-center gap-1.5">
            <span className="w-16 shrink-0 text-xs font-medium text-muted-foreground">{axis.name}</span>
            <div className="flex flex-wrap gap-1">
              {axis.values.map((value) => {
                const selected = (selections[axis.attributeId] ?? []).includes(value.id);
                return (
                  <button
                    key={value.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      onChange({
                        ...selections,
                        [axis.attributeId]: toggleValue(selections[axis.attributeId] ?? [], value.id),
                      })
                    }
                    className={cn(
                      'rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                      selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground hover:bg-muted',
                    )}
                  >
                    {value.value}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function VariantRow({
  variant,
  productTitle,
  onBreakdown,
}: {
  variant: StockVariantRow;
  productTitle: string;
  onBreakdown: (target: BreakdownTarget) => void;
}) {
  return (
    <li className="rounded-lg border bg-card p-3">
      <div className="flex items-start gap-2.5">
        {variant.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img loading="lazy" decoding="async" src={variant.imageUrl} alt="" className="size-9 shrink-0 rounded-md border object-cover" />
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">
            {variant.label ?? productTitle}
            <span className="ml-1.5 font-mono text-xs font-normal text-muted-foreground">{variant.sku}</span>
          </p>
          <p className="text-xs text-muted-foreground">{formatMoney(variant.price)}</p>
        </div>
        <Button
          size="sm"
          variant="outline"
          className="h-7 shrink-0 px-2 text-xs"
          onClick={() => onBreakdown({ stockItemId: variant.stockItemId, title: `${variant.sku}` })}
        >
          <Layers className="size-3" /> Stores
        </Button>
      </div>
      <div className="mt-2 border-t pt-2">
        <StockBucketGrid figures={variant.figures} columns={4} />
      </div>
    </li>
  );
}

/**
 * The Stock page's product list: compact base rows that expand into variants,
 * attribute filters and the two read-only dialogs (store breakdown and quick
 * view). Nothing here can mutate stock — the only server call is the
 * breakdown read.
 */
export function StockProductList({ rows }: { rows: StockProductRow[] }) {
  const [expanded, setExpanded] = React.useState<string[]>([]);
  const [selections, setSelections] = React.useState<Record<string, Selections>>({});
  const [breakdown, setBreakdown] = React.useState<BreakdownTarget | null>(null);
  const [quickView, setQuickView] = React.useState<StockProductRow | null>(null);

  if (rows.length === 0) {
    return <p className="rounded-xl border bg-card px-4 py-8 text-center text-sm text-muted-foreground">No products match.</p>;
  }

  const hiddenValueIdsFor = (product: StockProductRow): Set<string> => {
    const hidden = new Set<string>();
    const productSelections = selections[product.productId] ?? {};
    for (const axis of product.axes) {
      const chosen = productSelections[axis.attributeId] ?? [];
      if (chosen.length === 0) continue;
      for (const value of axis.values) if (!chosen.includes(value.id)) hidden.add(value.id);
    }
    return hidden;
  };

  return (
    <>
      <ul className="space-y-2">
        {rows.map((product) => {
          const isOpen = expanded.includes(product.productId);
          const productSelections = selections[product.productId] ?? {};
          const visibleVariants = product.variants.filter((variant) => matchesSelections(variant, productSelections));
          const hasFilter = Object.values(productSelections).some((ids) => ids.length > 0);

          return (
            <li key={product.productId} className="overflow-hidden rounded-xl border bg-card">
              <div className="flex items-start gap-3 p-3">
                {product.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    loading="lazy"
                    decoding="async"
                    src={product.imageUrl}
                    alt=""
                    className="size-11 shrink-0 rounded-md border object-cover"
                  />
                ) : (
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-md border bg-muted text-muted-foreground">
                    <LayoutGrid className="size-4" aria-hidden />
                  </span>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{product.title}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        <span className="font-mono">{product.baseSku}</span>
                        <span className="mx-1.5">·</span>
                        {product.priceRange
                          ? `${formatMoney(product.priceRange.min)} – ${formatMoney(product.priceRange.max)}`
                          : formatMoney(product.price)}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1">
                      {product.axes.length <= 2 ? (
                        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setQuickView(product)}>
                          Quick view
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-xs"
                        onClick={() => setBreakdown({ productId: product.productId, title: product.title })}
                      >
                        <Layers className="size-3" /> Stores
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        aria-expanded={isOpen}
                        aria-controls={`stock-variants-${product.productId}`}
                        onClick={() =>
                          setExpanded((current) =>
                            current.includes(product.productId)
                              ? current.filter((id) => id !== product.productId)
                              : [...current, product.productId],
                          )
                        }
                      >
                        {isOpen ? 'Hide' : 'Variants'}
                        <ChevronDown className={cn('size-3.5 transition-transform', isOpen && 'rotate-180')} />
                      </Button>
                    </div>
                  </div>
                  <div className="mt-2 border-t pt-2">
                    <StockBucketGrid figures={product.figures} columns={4} />
                  </div>
                </div>
              </div>

              {isOpen ? (
                <div id={`stock-variants-${product.productId}`} className="space-y-3 border-t bg-muted/20 p-3">
                  <AttributeFilters
                    axes={product.axes}
                    selections={productSelections}
                    onChange={(next) => setSelections((current) => ({ ...current, [product.productId]: next }))}
                  />
                  {hasFilter ? (
                    <p className="text-xs text-muted-foreground">
                      Showing {visibleVariants.length} of {product.variants.length} variants.
                    </p>
                  ) : null}
                  <ul className="space-y-2">
                    {visibleVariants.map((variant) => (
                      <VariantRow
                        key={variant.stockItemId}
                        variant={variant}
                        productTitle={product.title}
                        onBreakdown={setBreakdown}
                      />
                    ))}
                  </ul>
                  {visibleVariants.length === 0 ? (
                    <p className="rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
                      No variant matches this combination.
                    </p>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      <StoreBreakdownDialog target={breakdown} onOpenChange={setBreakdown} />
      <QuickViewDialog
        product={quickView}
        hiddenValueIds={quickView ? hiddenValueIdsFor(quickView) : undefined}
        onOpenChange={setQuickView}
      />
    </>
  );
}
