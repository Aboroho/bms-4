'use client';

import * as React from 'react';
import Link from 'next/link';
import { Info, Layers } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  ExpandToggle,
  ProductRowCard,
  VariantRowCard,
  type RowBucketCell,
} from '@/components/shared/product-variant-rows';
import { QuickViewMatrix, type QuickViewBucket } from '@/components/shared/quick-view-matrix';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/utils';
import type { ProductStockRow, StoreStock, VariantStock } from '@/features/inventory/application/queries/stock-list';
import { StockIndicator, StockValueChip, availableClass } from '@/features/inventory/ui/components/inventory-indicators';

/** The nine real buckets plus derived On hand, in display order. */
const ROW_BUCKETS = [
  { key: 'onHand', label: 'On hand' },
  { key: 'available', label: 'Available' },
  { key: 'booked', label: 'Booked' },
  { key: 'incomingTransit', label: 'Incoming transit' },
  { key: 'outgoingTransit', label: 'Outgoing transit' },
  { key: 'damaged', label: 'Damaged' },
  { key: 'complete', label: 'Complete' },
  { key: 'lost', label: 'Lost' },
  { key: 'inAir', label: 'In air' },
  { key: 'lostInAir', label: 'Lost in air' },
] as const satisfies ReadonlyArray<{ key: keyof StoreStock; label: string }>;

const MATRIX_BUCKETS = ROW_BUCKETS.filter((bucket) => bucket.key !== 'onHand');

type BucketCarrier = Pick<StoreStock, (typeof ROW_BUCKETS)[number]['key']>;

function rowCells(source: BucketCarrier): RowBucketCell[] {
  return ROW_BUCKETS.map((bucket) => ({
    key: bucket.key,
    label: bucket.label,
    value: (
      <span className={cn('tabular-nums', bucket.key === 'available' ? availableClass(source.available) : undefined)}>
        {source[bucket.key]}
      </span>
    ),
  }));
}

type InventoryMatrixVariant = VariantStock & { key: string; label: string | null };

function matrixBuckets(): Array<QuickViewBucket<InventoryMatrixVariant>> {
  return MATRIX_BUCKETS.map((bucket) => ({
    key: bucket.key,
    label: bucket.label,
    render: (variant) => (
      <span className={cn('tabular-nums', bucket.key === 'available' ? availableClass(variant.available) : undefined)}>
        {variant[bucket.key]}
      </span>
    ),
  }));
}

/** Aggregate variant matrix for one product, scoped to the selected stores. */
function InventoryQuickViewDialog({
  product,
  onOpenChange,
}: {
  product: ProductStockRow | null;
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
        <QuickViewMatrix
          axes={product.axes}
          variants={product.variants.map((variant): InventoryMatrixVariant => ({ ...variant, key: variant.stockItemId, label: variant.variantLabel }))}
          buckets={matrixBuckets()}
        />
      ) : null}
    </ResponsiveDialog>
  );
}

export type BreakdownTarget = {
  title: string;
  sku: string;
  rows: StoreStock[];
  totalLabel: string;
};

/** Permission-scoped read-only store breakdown built from the loaded row data. */
function InventoryStoreBreakdownDialog({
  target,
  onOpenChange,
}: {
  target: BreakdownTarget | null;
  onOpenChange: (target: BreakdownTarget | null) => void;
}) {
  const totals: StoreStock | null = target
    ? target.rows.reduce<StoreStock>(
        (sum, row) => ({
          storeId: 'total',
          storeName: target.totalLabel,
          onHand: sum.onHand + row.onHand,
          booked: sum.booked + row.booked,
          available: sum.available + row.available,
          damaged: sum.damaged + row.damaged,
          incomingTransit: sum.incomingTransit + row.incomingTransit,
          outgoingTransit: sum.outgoingTransit + row.outgoingTransit,
          complete: sum.complete + row.complete,
          lost: sum.lost + row.lost,
          inAir: sum.inAir + row.inAir,
          lostInAir: sum.lostInAir + row.lostInAir,
        }),
        {
          storeId: 'total',
          storeName: target.totalLabel,
          onHand: 0,
          booked: 0,
          available: 0,
          damaged: 0,
          incomingTransit: 0,
          outgoingTransit: 0,
          complete: 0,
          lost: 0,
          inAir: 0,
          lostInAir: 0,
        },
      )
    : null;

  return (
    <ResponsiveDialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) onOpenChange(null);
      }}
      title="Stock by store"
      description={target ? `${target.title} — only stores in your inventory scope appear here.` : undefined}
      mobileDefaultHeight={0.72}
      maxWidth="max-w-3xl"
      footer={null}
    >
      {!target || target.rows.length === 0 ? (
        <EmptyState icon={Layers} title="No stores in your scope" description="Only stores you hold inventory view permission for appear here." />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 border-b border-border/60 bg-card py-2 pr-3 text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Store
                </th>
                {MATRIX_BUCKETS.map((bucket) => (
                  <th
                    key={bucket.key}
                    className="border-b border-border/60 py-2 pl-2 text-right text-xs font-medium uppercase tracking-wide text-muted-foreground"
                  >
                    {bucket.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...target.rows, totals!].map((row) => (
                <tr key={row.storeId}>
                  <th scope="row" className="sticky left-0 z-10 border-b border-border/60 bg-card py-2 pr-3 text-left font-medium">
                    {row.storeName}
                  </th>
                  {MATRIX_BUCKETS.map((bucket) => (
                    <td
                      key={bucket.key}
                      className={cn(
                        'border-b border-border/60 py-2 pl-2 text-right tabular-nums',
                        bucket.key === 'available' ? availableClass(row.available) : undefined,
                      )}
                    >
                      {row[bucket.key]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ResponsiveDialog>
  );
}

/**
 * The Inventory Products/Variants tab: the shared Stock-page row structure
 * (expandable variants, images, attributes, SKUs, Quick View, Stores
 * breakdown, Product Detail navigation) displaying all nine inventory buckets
 * for the selected scope. Read-only: Adjust and Transfer actions live on their
 * own dedicated pages.
 */
export function InventoryProductList({
  rows,
  showCosts,
  canViewMovements,
}: {
  rows: ProductStockRow[];
  showCosts: boolean;
  canViewMovements: boolean;
}) {
  const [expanded, setExpanded] = React.useState<string[]>([]);
  const [breakdown, setBreakdown] = React.useState<BreakdownTarget | null>(null);
  const [quickView, setQuickView] = React.useState<ProductStockRow | null>(null);

  if (rows.length === 0) {
    return <p className="rounded-xl border bg-card px-4 py-8 text-center text-sm text-muted-foreground">No products match.</p>;
  }

  const toggleExpanded = (productId: string) =>
    setExpanded((current) =>
      current.includes(productId) ? current.filter((id) => id !== productId) : [...current, productId],
    );

  const variantBreakdown = (product: ProductStockRow, variant: VariantStock): BreakdownTarget => ({
    title: `${product.title} · ${variant.sku}`,
    sku: variant.sku,
    rows: variant.byStore,
    totalLabel: variant.byStoreTotalLabel,
  });

  const productBreakdown = (product: ProductStockRow): BreakdownTarget => {
    const byStore = new Map<string, StoreStock>();
    for (const variant of product.variants) {
      for (const store of variant.byStore) {
        const entry = byStore.get(store.storeId) ?? {
          storeId: store.storeId,
          storeName: store.storeName,
          onHand: 0,
          booked: 0,
          available: 0,
          damaged: 0,
          incomingTransit: 0,
          outgoingTransit: 0,
          complete: 0,
          lost: 0,
          inAir: 0,
          lostInAir: 0,
        };
        for (const key of ROW_BUCKETS) entry[key.key] += store[key.key];
        byStore.set(store.storeId, entry);
      }
    }
    return {
      title: product.title,
      sku: product.baseSku,
      rows: [...byStore.values()],
      totalLabel: product.variants[0]?.byStoreTotalLabel ?? 'Visible-store total',
    };
  };

  return (
    <>
      <ul className="space-y-2">
        {rows.map((product) => {
          const isOpen = expanded.includes(product.productId);
          const expandedId = `inventory-variants-${product.productId}`;
          const detailHref = `/products/${product.productId}`;

          const quickViewButton = (className: string) =>
            product.axes.length <= 2 ? (
              <Button size="sm" variant="outline" className={className} onClick={() => setQuickView(product)}>
                Quick view
              </Button>
            ) : null;
          const storesButton = (className: string) => (
            <Button size="sm" variant="outline" className={className} onClick={() => setBreakdown(productBreakdown(product))}>
              <Layers className="size-3" /> Stores
            </Button>
          );

          return (
            <ProductRowCard
              key={product.productId}
              imageUrl={product.imageUrl}
              imageAlt={`${product.baseSku} image`}
              identity={
                <Link
                  href={detailHref}
                  className="block max-w-full font-mono text-sm font-semibold text-foreground underline-offset-4 hover:underline"
                >
                  {product.baseSku}
                </Link>
              }
              meta={
                <div className="flex flex-wrap items-center gap-1.5">
                  <StockIndicator status={product.status} compact />
                  {showCosts ? (
                    <>
                      <span className="text-[11px] uppercase tracking-wide text-muted-foreground">Stock value</span>
                      <StockValueChip value={product.stockValue} available={product.available} compact />
                    </>
                  ) : null}
                </div>
              }
              cells={rowCells(product)}
              cellsColumns={5}
              desktopActions={
                <>
                  {quickViewButton('h-7 px-2 text-xs')}
                  {storesButton('h-7 px-2 text-xs')}
                  <Button asChild size="sm" variant="ghost" className="h-7 px-2 text-xs" aria-label="Product info">
                    <Link href={detailHref}>
                      <Info className="size-3.5" />
                    </Link>
                  </Button>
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
              <ul className="space-y-2">
                {product.variants.map((variant) => (
                  <VariantRowCard
                    key={variant.stockItemId}
                    imageUrl={variant.imageUrl}
                    imageAlt={`${variant.sku} image`}
                    detailHref={`/products/${product.productId}?variant=${variant.stockItemId}`}
                    attributeLabels={variant.attributes}
                    sku={variant.sku}
                    cells={rowCells(variant)}
                    cellsColumns={5}
                    actions={
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 shrink-0 px-2 text-xs"
                          onClick={() => setBreakdown(variantBreakdown(product, variant))}
                        >
                          <Layers className="size-3" /> Stores
                        </Button>
                        {canViewMovements ? (
                          <Button asChild size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs" aria-label={`Movements for ${variant.sku}`}>
                            <Link href={`/inventory/variants/${variant.stockItemId}/movements`}>Movements</Link>
                          </Button>
                        ) : null}
                      </>
                    }
                  />
                ))}
              </ul>
              {product.variants.length === 0 ? (
                <p className="rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">No active variants.</p>
              ) : null}
            </ProductRowCard>
          );
        })}
      </ul>

      <InventoryStoreBreakdownDialog target={breakdown} onOpenChange={setBreakdown} />
      <InventoryQuickViewDialog product={quickView} onOpenChange={setQuickView} />
    </>
  );
}
