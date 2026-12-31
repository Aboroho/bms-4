'use client';

import * as React from 'react';
import Link from 'next/link';
import { Eye, LayoutGrid, ShoppingCart } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { PreviewableImage } from '@/components/shared/image-preview';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/lib/money';
import { useCart } from '@/features/cart/ui/cart-provider';
import { ProductRowActions } from './product-row-actions';
import { AddToCartDialog } from './add-to-cart-dialog';
import { ProductQuickViewDialog } from './product-quick-view-dialog';
import { useProductSelection } from './product-selection';
import type { ProductGridCard } from '@/features/catalogue/domain/product-grid';

/**
 * One product card in the Product List grid.
 *
 * An ecommerce-style card, not a table row: image, title, base SKU, effective
 * price or variant price range, and two clear actions — View Product and Add to
 * Cart. There is no expandable row and no table anywhere on this list.
 *
 * Add to Cart is offered only when the product is actually sellable (active,
 * not archived, with at least one active sellable variant) and the existing
 * staff-cart rules allow a cart at all. Inactive and archived products never
 * get the button — and the server read behind it refuses them regardless.
 */
export function ProductCard({
  product,
  userId,
  canCreate,
  canEdit,
  canArchive,
  canRestore,
  onQuickView,
}: {
  product: ProductGridCard;
  userId: string;
  canCreate: boolean;
  /** May open the product edit form — the detail page/edit route's own gate. */
  canEdit: boolean;
  canArchive: boolean;
  canRestore: boolean;
  /**
   * Optional quick-view controller (the grid). When absent the card owns its
   * dialog and a per-card session cache; either way the button is always
   * offered — the server decides whether stock quantities may be shown.
   */
  onQuickView?: (product: ProductGridCard) => void;
}) {
  const cart = useCart();
  const selection = useProductSelection();
  const [cartOpen, setCartOpen] = React.useState(false);
  const [quickViewOpen, setQuickViewOpen] = React.useState(false);
  const quickViewCache = React.useRef(new Map());
  const selectable = selection.enabled;
  const selected = selection.selected.has(product.id);

  const priceLabel = product.priceRange
    ? `${formatMoney(product.priceRange.min)} – ${formatMoney(product.priceRange.max)}`
    : formatMoney(product.price);

  const showAddToCart = product.sellable && cart.enabled;

  return (
    <li
      data-product-id={product.id}
      className={cn(
        'group flex flex-col overflow-hidden rounded-xl border bg-card transition-shadow hover:shadow-md',
        selected && 'ring-2 ring-primary',
      )}
    >
      <div className="relative">
        {/* The photo opens the shared image viewer; it never navigates. The
            title link and View Product remain the navigation to the detail
            page, and the preview button is never nested inside a link. */}
        <PreviewableImage
          src={product.primaryImage}
          alt={`${product.title} image`}
          className="aspect-[4/3] w-full rounded-none border-0 border-b"
          placeholder={
            <span className="text-xs font-medium">
              {product.title.slice(0, 2).toUpperCase()}
            </span>
          }
        />
        {selectable ? (
          <div className="absolute left-2 top-2 rounded-md bg-background/90 p-1 shadow-sm">
            <Checkbox
              checked={selected}
              onCheckedChange={() => selection.toggle(product.id)}
              aria-label={`Select ${product.title}`}
            />
          </div>
        ) : null}
        {product.status !== 'ACTIVE' ? (
          <Badge
            variant="outline"
            className="absolute right-2 top-2 border-amber-300 bg-amber-50 text-[10px] font-medium text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-400"
          >
            {product.status === 'ARCHIVED' ? 'Archived' : 'Inactive'}
          </Badge>
        ) : null}
      </div>

      <div className="flex flex-1 flex-col gap-2 p-2.5 sm:p-3">
        <div className="min-w-0">
          <Link
            href={`/products/${product.id}`}
            className="line-clamp-2 block text-sm font-semibold leading-snug text-foreground underline-offset-4 hover:underline"
          >
            {product.title}
          </Link>
          <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">{product.baseSku}</p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {product.categoryName}
            {product.brandName ? ` · ${product.brandName}` : ''}
          </p>
        </div>

        <div className="mt-auto space-y-2">
          <p className="flex flex-wrap items-baseline gap-1.5">
            <span className="text-base font-semibold tabular-nums">{priceLabel}</span>
            {product.hasDiscount ? (
              <Badge variant="outline" className="border-emerald-300 bg-emerald-50 text-[10px] font-medium text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-400">
                Discounted
              </Badge>
            ) : null}
          </p>
          {product.productType === 'VARIANT' ? (
            <p className="text-[11px] text-muted-foreground">
              {product.sellableCount} sellable variant{product.sellableCount === 1 ? '' : 's'}
            </p>
          ) : null}

          {/* Two cards per row on a phone leaves each card narrow, so the
              actions wrap onto tidy rows instead of clipping: every button
              keeps a readable minimum width and the row menu stays put. */}
          <div className="flex flex-wrap items-center gap-1.5">
            <Button asChild size="sm" variant="outline" className="h-8 min-w-24 flex-1 px-2 text-xs">
              <Link href={`/products/${product.id}`}>
                <Eye className="size-3.5" /> View Product
              </Link>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 min-w-24 flex-1 px-2 text-xs"
              onClick={() => (onQuickView ? onQuickView(product) : setQuickViewOpen(true))}
              aria-label={`Quick view ${product.title}`}
            >
              <LayoutGrid className="size-3.5" /> Quick view
            </Button>
            {showAddToCart ? (
              <Button
                type="button"
                size="sm"
                className="h-8 min-w-24 flex-1 px-2 text-xs"
                onClick={() => setCartOpen(true)}
                aria-label={`Add ${product.title} to cart`}
              >
                <ShoppingCart className="size-3.5" /> Add to Cart
              </Button>
            ) : null}
            <ProductRowActions
              productId={product.id}
              title={product.title}
              status={product.status}
              userId={userId}
              canCreate={canCreate}
              canEdit={canEdit}
              canArchive={canArchive}
              canRestore={canRestore}
            />
          </div>
        </div>
      </div>

      {showAddToCart ? (
        <AddToCartDialog productId={product.id} productTitle={product.title} open={cartOpen} onOpenChange={setCartOpen} />
      ) : null}
      {!onQuickView ? (
        <ProductQuickViewDialog
          product={quickViewOpen ? { id: product.id, title: product.title, baseSku: product.baseSku, primaryImage: product.primaryImage } : null}
          cache={quickViewCache}
          onClose={() => setQuickViewOpen(false)}
        />
      ) : null}
    </li>
  );
}
