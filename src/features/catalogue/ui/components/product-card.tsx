'use client';

import * as React from 'react';
import Link from 'next/link';
import { Eye, ShoppingCart } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { PreviewableImage } from '@/components/shared/image-preview';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/lib/money';
import { useCart } from '@/features/cart/ui/cart-provider';
import { ProductRowActions } from './product-row-actions';
import { AddToCartDialog } from './add-to-cart-dialog';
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
  canArchive,
  canRestore,
}: {
  product: ProductGridCard;
  userId: string;
  canCreate: boolean;
  canArchive: boolean;
  canRestore: boolean;
}) {
  const cart = useCart();
  const selection = useProductSelection();
  const [cartOpen, setCartOpen] = React.useState(false);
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
        <Link
          href={`/products/${product.id}`}
          className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`View ${product.title}`}
        >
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
        </Link>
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

      <div className="flex flex-1 flex-col gap-2 p-3">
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

          <div className="flex items-center gap-1.5">
            <Button asChild size="sm" variant="outline" className="h-9 flex-1 px-2 text-xs">
              <Link href={`/products/${product.id}`}>
                <Eye className="size-3.5" /> View Product
              </Link>
            </Button>
            {showAddToCart ? (
              <Button
                type="button"
                size="sm"
                className="h-9 flex-1 px-2 text-xs"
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
              canArchive={canArchive}
              canRestore={canRestore}
            />
          </div>
        </div>
      </div>

      {showAddToCart ? (
        <AddToCartDialog productId={product.id} productTitle={product.title} open={cartOpen} onOpenChange={setCartOpen} />
      ) : null}
    </li>
  );
}
