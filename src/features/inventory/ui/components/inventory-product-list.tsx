'use client';

import * as React from 'react';
import Link from 'next/link';
import { LayoutGrid, Table2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { QuickViewMatrix, type QuickViewBucket } from '@/components/shared/quick-view-matrix';
import { ExpandToggle, ProductRowCard, VariantRowCard, type RowBucketCell } from '@/components/shared/product-variant-rows';
import {
  VariantAttributeFilters,
  matchesAttributeSelections,
  type AttributeSelections,
} from '@/components/shared/variant-attribute-filters';
import { StockIndicator, availableClass } from '@/features/inventory/ui/components/inventory-indicators';
import type { ProductStockRow, StoreStock, VariantStock } from '@/features/inventory/application/queries/stock-list';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';

/**
 * The Inventory page's product list, built on the inventory read model
 * (`getInventoryOverview`) rather than the Stock page's.
 *
 * It deliberately shows inventory information the Stock page does not: every
 * bucket — Incoming transit and Outgoing transit side by side and never
 * combined — plus Damaged, Complete, Lost, In air and Lost in air, the
 * low/out-of-stock status per variant and, behind the cost permission, unit
 * cost and stock value. Figures are plain scoped quantities (the permitted
 * stores, or the one selected store), not the Stock page's `order (visible)`
 * pairs. Rows share the Stock page's card primitives — expand/collapse sits at
 * the far right of product and variant rows on desktop and mobile — but the
 * data and presentation are inventory's own.
 */

type FigureDef = { key: string; label: string; value: (source: VariantStock | ProductStockRow) => number };

/** Every inventory bucket, in display order. On hand is derived, never a bucket. */
const INVENTORY_FIGURES: ReadonlyArray<FigureDef> = [
  { key: 'onHand', label: 'On hand', value: (row) => row.onHand },
  { key: 'available', label: 'Available', value: (row) => row.available },
  { key: 'booked', label: 'Booked', value: (row) => row.booked },
  { key: 'incomingTransit', label: 'Incoming transit', value: (row) => row.incomingTransit },
  { key: 'outgoingTransit', label: 'Outgoing transit', value: (row) => row.outgoingTransit },
  { key: 'damaged', label: 'Damaged', value: (row) => row.damaged },
  { key: 'complete', label: 'Complete', value: (row) => row.complete },
  { key: 'lost', label: 'Lost', value: (row) => row.lost },
  { key: 'inAir', label: 'In air', value: (row) => row.inAir },
  { key: 'lostInAir', label: 'Lost in air', value: (row) => row.lostInAir },
];

const STORE_FIGURES: ReadonlyArray<{ key: string; label: string; value: (store: StoreStock) => number }> = [
  { key: 'onHand', label: 'On hand', value: (store) => store.onHand },
  { key: 'available', label: 'Available', value: (store) => store.available },
  { key: 'booked', label: 'Booked', value: (store) => store.booked },
  { key: 'incomingTransit', label: 'Incoming transit', value: (store) => store.incomingTransit },
  { key: 'outgoingTransit', label: 'Outgoing transit', value: (store) => store.outgoingTransit },
  { key: 'damaged', label: 'Damaged', value: (store) => store.damaged },
  { key: 'complete', label: 'Complete', value: (store) => store.complete },
  { key: 'lost', label: 'Lost', value: (store) => store.lost },
  { key: 'inAir', label: 'In air', value: (store) => store.inAir },
  { key: 'lostInAir', label: 'Lost in air', value: (store) => store.lostInAir },
];

function inventoryCells(source: VariantStock | ProductStockRow): RowBucketCell[] {
  return INVENTORY_FIGURES.map((figure) => {
    const value = figure.value(source);
    return {
      key: figure.key,
      label: figure.label,
      value: <span className={cn('tabular-nums', figure.key === 'available' && availableClass(value))}>{value}</span>,
    };
  });
}

function attributeLabelsFor(product: ProductStockRow, attributeValueIds: string[]): string[] {
  return product.axes.flatMap((axis) =>
    axis.values.filter((value) => attributeValueIds.includes(value.id)).map((value) => value.value),
  );
}

type MatrixVariant = VariantStock & { key: string; label: string | null };

const AVAILABLE_BUCKET: Array<QuickViewBucket<MatrixVariant>> = [
  {
    key: 'available',
    label: 'Available',
    render: (variant) => <span className={cn('tabular-nums', availableClass(variant.available))}>{variant.available}</span>,
  },
];

/** Quick view: the sellable Available figure only, for every product. */
function InventoryQuickView({
  product,
  hiddenValueIds,
  onOpenChange,
}: {
  product: ProductStockRow | null;
  hiddenValueIds?: ReadonlySet<string>;
  onOpenChange: (product: ProductStockRow | null) => void;
}) {
  return (
    <ResponsiveDialog
      open={product !== null}
      onOpenChange={(open) => {
        if (!open) onOpenChange(null);
      }}
      title="Quick view"
      description={product ? `${product.title} · ${product.baseSku}` : undefined}
      mobileDefaultHeight={0.8}
      maxWidth="max-w-3xl"
      footer={null}
    >
      {product ? (
        <div className="space-y-2">
          <QuickViewMatrix
            axes={product.axes}
            variants={product.variants.map((variant) => ({ ...variant, key: variant.stockItemId, label: variant.variantLabel }))}
            buckets={AVAILABLE_BUCKET}
            hiddenValueIds={hiddenValueIds}
          />
          <p className="text-xs text-muted-foreground">
            Available across the stores in scope. The full bucket set lives on the rows and in the per-store expansion.
          </p>
        </div>
      ) : null}
    </ResponsiveDialog>
  );
}

/** Inline per-store quantities for one variant, straight from the read model. */
function VariantStoreDetail({ variant }: { variant: VariantStock }) {
  if (variant.byStore.length === 0) {
    return <p className="py-2 text-xs text-muted-foreground">No permitted stores.</p>;
  }
  return (
    <ul className="space-y-2">
      {variant.byStore.map((store) => (
        <li key={store.storeId} className="rounded-md border bg-card p-2.5">
          <p className="break-words text-xs font-medium">{store.storeName}</p>
          <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-4 lg:grid-cols-5">
            {STORE_FIGURES.map((figure) => (
              <div key={figure.key} className="min-w-0">
                <dt className="truncate text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{figure.label}</dt>
                <dd className={cn('text-sm font-medium tabular-nums', figure.key === 'available' ? availableClass(store.available) : undefined)}>
                  {figure.value(store)}
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

function InventoryVariantRow({ variant, product, showValue }: { variant: VariantStock; product: ProductStockRow; showValue: boolean }) {
  const [storesOpen, setStoresOpen] = React.useState(false);
  const expandedId = `inventory-variant-stores-${variant.stockItemId}`;
  return (
    <VariantRowCard
      imageUrl={variant.imageUrl}
      imageAlt={`${variant.sku} image`}
      detailHref={`/products/${product.productId}?variant=${variant.stockItemId}`}
      attributeLabels={attributeLabelsFor(product, variant.attributeValueIds)}
      sku={variant.sku}
      meta={
        <span className="flex flex-wrap items-center gap-1.5">
          <StockIndicator status={variant.status} compact />
          <span>{variant.threshold !== null ? `Low at ≤ ${variant.threshold}` : 'Low at ≤ 5 (default)'}</span>
          {showValue && variant.unitCost !== null ? <span>Unit cost {formatMoney(variant.unitCost)}</span> : null}
          {showValue && variant.stockValue > 0 ? <span>Value {formatMoney(variant.stockValue)}</span> : null}
        </span>
      }
      cells={inventoryCells(variant)}
      cellsColumns={5}
      expand={{
        open: storesOpen,
        onToggle: () => setStoresOpen((open) => !open),
        expandedId,
        label: `Store quantities for ${variant.sku}`,
        openLabel: `Hide store quantities for ${variant.sku}`,
      }}
    >
      <VariantStoreDetail variant={variant} />
    </VariantRowCard>
  );
}

export function InventoryProductList({ rows, showValue = false }: { rows: ProductStockRow[]; showValue?: boolean }) {
  const [expanded, setExpanded] = React.useState<string[]>([]);
  const [selections, setSelections] = React.useState<Record<string, AttributeSelections>>({});
  const [quickView, setQuickView] = React.useState<ProductStockRow | null>(null);

  if (rows.length === 0) {
    return <p className="rounded-xl border bg-card px-4 py-8 text-center text-sm text-muted-foreground">No products match.</p>;
  }

  const toggleExpanded = (productId: string) =>
    setExpanded((current) =>
      current.includes(productId) ? current.filter((id) => id !== productId) : [...current, productId],
    );

  const hiddenValueIdsFor = (product: ProductStockRow): Set<string> => {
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
          const visibleVariants = product.variants.filter((variant) => matchesAttributeSelections(variant, productSelections));
          const hasFilter = Object.values(productSelections).some((ids) => ids.length > 0);
          const expandedId = `inventory-variants-${product.productId}`;

          const quickViewButton = (className: string) => (
            <Button size="sm" variant="outline" className={className} onClick={() => setQuickView(product)}>
              <Table2 className="size-3" /> Quick view
            </Button>
          );

          return (
            <ProductRowCard
              key={product.productId}
              imageUrl={product.imageUrl}
              imageAlt={`${product.baseSku} image`}
              identity={
                <Link
                  href={`/products/${product.productId}`}
                  className="block max-w-full font-mono text-sm font-semibold text-foreground underline-offset-4 hover:underline"
                >
                  {product.baseSku}
                </Link>
              }
              meta={
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="break-words">{product.title}</span>
                  <StockIndicator status={product.status} compact />
                  {showValue && product.stockValue > 0 ? <span>Value {formatMoney(product.stockValue)}</span> : null}
                </p>
              }
              cells={inventoryCells(product)}
              cellsColumns={5}
              desktopActions={
                <>
                  {quickViewButton('h-7 px-2 text-xs')}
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
                  {quickViewButton('h-8 px-2.5 text-xs')}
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
              <VariantAttributeFilters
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
                  <InventoryVariantRow key={variant.stockItemId} variant={variant} product={product} showValue={showValue} />
                ))}
              </ul>
              {visibleVariants.length === 0 ? (
                <p className="flex items-center gap-1.5 rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
                  <LayoutGrid className="size-3.5" aria-hidden /> No variant matches this combination.
                </p>
              ) : null}
            </ProductRowCard>
          );
        })}
      </ul>

      <InventoryQuickView
        product={quickView}
        hiddenValueIds={quickView ? hiddenValueIdsFor(quickView) : undefined}
        onOpenChange={setQuickView}
      />
    </>
  );
}
