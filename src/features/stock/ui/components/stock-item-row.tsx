'use client';

import * as React from 'react';
import { Layers, ShoppingCart } from 'lucide-react';
import { toast } from 'sonner';
import { useCart } from '@/features/cart/ui/cart-provider';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { VariantRowCard, type RowBucketCell } from '@/components/shared/product-variant-rows';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/lib/money';
import type { StockAxis, StockVariantRow } from '@/features/stock/shared';
import { stockBucketCells } from './stock-figure';
import { VariantStorePanel } from './variant-store-panel';
import type { BreakdownTarget } from './store-breakdown-dialog';

/** Human-readable attribute values for one stock item, in catalogue order. */
export function attributeLabelsFor(axes: StockAxis[], attributeValueIds: string[]): string[] {
  return axes.flatMap((axis) =>
    axis.values.filter((value) => attributeValueIds.includes(value.id)).map((value) => value.value),
  );
}

/**
 * One sellable stock item — the single row presentation used by BOTH the Stock
 * page and the Product Detail Inventory tab.
 *
 * This is the only implementation of a stock-item row. It shows the variant
 * image, the attribute labels, the SKU and price, the four Stock figures in
 * `order (visible)` notation with the Available emphasis, the store-breakdown
 * interaction (inline per-store panel plus the shared breakdown dialog) and
 * the responsive behaviour of `VariantRowCard`. The caller supplies figures
 * already folded into both scopes by the Stock read model, so the same stock
 * item reports the same numbers on both surfaces.
 *
 * Everything here is read-only. The only write is adding to the staff cart,
 * which is frontend-only and never reserves or mutates stock.
 */
export function StockItemRow({
  variant,
  product,
  onBreakdown,
  highlighted = false,
  inactive = false,
  inactiveLabel,
  detailHref,
}: {
  /** The stock item with its figures, as produced by the Stock read model. */
  variant: StockVariantRow;
  /** Product context: cart snapshot title and the attribute axes for labels. */
  product: { productId: string; title: string; axes: StockAxis[] };
  /** Opens the shared store-breakdown dialog for this stock item. */
  onBreakdown: (target: BreakdownTarget) => void;
  /** True when this row is the `?variant=` deep-link target. */
  highlighted?: boolean;
  /**
   * True when the stock item or its product is inactive or archived. The row
   * still renders with its full figures — history is never hidden — it is only
   * marked.
   */
  inactive?: boolean;
  /** Badge text for `inactive`, e.g. 'Inactive' or 'Archived product'. */
  inactiveLabel?: string;
  /** Overrides the row's Product Detail link (defaults to the variant deep link). */
  detailHref?: string;
}) {
  const cart = useCart();
  const [storesOpen, setStoresOpen] = React.useState(false);
  const cells: RowBucketCell[] = stockBucketCells(variant.figures);
  const expandedId = `stock-item-stores-${variant.stockItemId}`;
  const attributeLabels = attributeLabelsFor(product.axes, variant.attributeValueIds);

  return (
    <div
      data-stock-item-id={variant.stockItemId}
      data-highlighted={highlighted ? 'true' : undefined}
      className={cn(highlighted && 'rounded-lg ring-2 ring-primary ring-offset-2 ring-offset-background')}
    >
      <VariantRowCard
        imageUrl={variant.imageUrl}
        imageAlt={`${variant.sku} image`}
        detailHref={detailHref ?? `/products/${product.productId}?variant=${variant.stockItemId}`}
        attributeLabels={attributeLabels}
        sku={variant.sku}
        meta={
          <span className="flex flex-wrap items-center gap-1.5">
            <span>{formatMoney(variant.price)}</span>
            {inactive ? (
              <Badge variant="outline" className="border-amber-300 bg-amber-50 text-[10px] font-medium text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-400">
                {inactiveLabel ?? 'Inactive'}
              </Badge>
            ) : null}
          </span>
        }
        cells={cells}
        cellsColumns={4}
        actions={
          <>
            {/* Collecting a product is frontend-only: no stock is reserved and
                the cart is not tied to the currently selected store. */}
            {cart.enabled ? (
              <Button
                size="sm"
                variant="outline"
                className="h-7 shrink-0 px-2 text-xs"
                aria-label={`Add ${variant.sku} to cart`}
                onClick={() => {
                  cart.addItem({
                    stockItemId: variant.stockItemId,
                    quantity: 1,
                    snapshot: {
                      sku: variant.sku,
                      productTitle: product.title,
                      variantLabel: attributeLabels.length > 0 ? attributeLabels.join(' · ') : variant.label,
                      imageUrl: variant.imageUrl,
                      unitPrice: formatMoney(variant.price),
                    },
                  });
                  toast.success(`${variant.sku} added to the cart.`);
                }}
              >
                <ShoppingCart className="size-3" /> Add
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              className="h-7 shrink-0 px-2 text-xs"
              onClick={() => onBreakdown({ stockItemId: variant.stockItemId, title: `${variant.sku}` })}
            >
              <Layers className="size-3" /> Stores
            </Button>
          </>
        }
        expand={{
          open: storesOpen,
          onToggle: () => setStoresOpen((open) => !open),
          expandedId,
          label: `Store quantities for ${variant.sku}`,
          openLabel: `Hide store quantities for ${variant.sku}`,
        }}
      >
        <VariantStorePanel stockItemId={variant.stockItemId} />
      </VariantRowCard>
    </div>
  );
}
