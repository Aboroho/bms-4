'use client';

import * as React from 'react';
import Link from 'next/link';
import { Info, Layers, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ExpandToggle, ProductRowCard, VariantRowCard, type RowBucketCell } from '@/components/shared/product-variant-rows';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { StockAxis, StockProductRow, StockVariantRow } from '@/features/stock/shared';
import { stockBucketCells } from './stock-figure';
import { StoreBreakdownDialog, type BreakdownTarget } from './store-breakdown-dialog';
import { QuickViewDialog } from './quick-view-dialog';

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

/** Human-readable attribute values for one variant, in catalogue order. */
export function attributeLabelsFor(axes: StockAxis[], attributeValueIds: string[]): string[] {
  return axes.flatMap((axis) =>
    axis.values.filter((value) => attributeValueIds.includes(value.id)).map((value) => value.value),
  );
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
  product,
  onBreakdown,
}: {
  variant: StockVariantRow;
  product: StockProductRow;
  onBreakdown: (target: BreakdownTarget) => void;
}) {
  const cells: RowBucketCell[] = stockBucketCells(variant.figures);
  return (
    <VariantRowCard
      imageUrl={variant.imageUrl}
      imageAlt={`${variant.sku} image`}
      detailHref={`/products/${product.productId}?variant=${variant.stockItemId}`}
      attributeLabels={attributeLabelsFor(product.axes, variant.attributeValueIds)}
      sku={variant.sku}
      meta={<span>{formatMoney(variant.price)}</span>}
      cells={cells}
      actions={
        <Button
          size="sm"
          variant="outline"
          className="h-7 shrink-0 px-2 text-xs"
          onClick={() => onBreakdown({ stockItemId: variant.stockItemId, title: `${variant.sku}` })}
        >
          <Layers className="size-3" /> Stores
        </Button>
      }
    />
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

  const toggleExpanded = (productId: string) =>
    setExpanded((current) =>
      current.includes(productId) ? current.filter((id) => id !== productId) : [...current, productId],
    );

  return (
    <>
      <ul className="space-y-2">
        {rows.map((product) => {
          const isOpen = expanded.includes(product.productId);
          const productSelections = selections[product.productId] ?? {};
          const visibleVariants = product.variants.filter((variant) => matchesSelections(variant, productSelections));
          const hasFilter = Object.values(productSelections).some((ids) => ids.length > 0);
          const detailHref = `/products/${product.productId}`;
          const expandedId = `stock-variants-${product.productId}`;

          const quickViewButton = (className: string) => (
            <Button size="sm" variant="outline" className={className} onClick={() => setQuickView(product)}>
              Quick view
            </Button>
          );
          const storesButton = (className: string) => (
            <Button
              size="sm"
              variant="outline"
              className={className}
              onClick={() => setBreakdown({ productId: product.productId, title: product.title })}
            >
              <Layers className="size-3" /> Stores
            </Button>
          );
          const infoButton = (className: string) => (
            <Button asChild size="sm" variant="ghost" className={className} aria-label="Product info">
              <Link href={detailHref}>
                <Info className="size-3.5" />
              </Link>
            </Button>
          );

          return (
            <ProductRowCard
              key={product.productId}
              imageUrl={product.imageUrl}
              imageAlt={`${product.baseSku} image`}
              identity={
                // The SKU is the product's identity on this page; it opens the
                // product info separately from the image preview.
                <Link
                  href={detailHref}
                  className="block max-w-full font-mono text-sm font-semibold text-foreground underline-offset-4 hover:underline"
                >
                  {product.baseSku}
                </Link>
              }
              meta={
                <p className="truncate text-xs text-muted-foreground">
                  {product.priceRange
                    ? `${formatMoney(product.priceRange.min)} – ${formatMoney(product.priceRange.max)}`
                    : formatMoney(product.price)}
                </p>
              }
              cells={stockBucketCells(product.figures)}
              desktopActions={
                <>
                  {product.axes.length <= 2 ? quickViewButton('h-7 px-2 text-xs') : null}
                  {storesButton('h-7 px-2 text-xs')}
                  {infoButton('h-7 px-2 text-xs')}
                  <ExpandToggle
                    open={isOpen}
                    expandedId={expandedId}
                    label="Variants"
                    openLabel="Hide variants"
                    onToggle={() => toggleExpanded(product.productId)}
                  />
                </>
              }
              mobileActions={
                <>
                  {product.axes.length <= 2 ? quickViewButton('h-8 px-2.5 text-xs') : null}
                  {storesButton('h-8 px-2.5 text-xs')}
                  <Button asChild size="sm" variant="ghost" className="h-8 px-2.5 text-xs" aria-label="Product info">
                    <Link href={detailHref}>
                      <Info className="size-3.5" /> Info
                    </Link>
                  </Button>
                  <ExpandToggle
                    open={isOpen}
                    expandedId={expandedId}
                    label="Show variant list"
                    openLabel="Hide variant list"
                    onToggle={() => toggleExpanded(product.productId)}
                    className="ml-auto h-8"
                  />
                </>
              }
              expanded={isOpen}
              expandedId={expandedId}
            >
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
                    product={product}
                    onBreakdown={setBreakdown}
                  />
                ))}
              </ul>
              {visibleVariants.length === 0 ? (
                <p className="rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
                  No variant matches this combination.
                </p>
              ) : null}
            </ProductRowCard>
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
