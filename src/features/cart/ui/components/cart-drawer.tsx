'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Minus, Plus, ShoppingCart, Trash2 } from 'lucide-react';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { PreviewableImage } from '@/components/shared/image-preview';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useCart } from '@/features/cart/ui/cart-provider';
import type { CartItem } from '@/features/cart/shared';

/**
 * The one shared cart drawer.
 *
 * Opened from the bottom navigation on a phone and from the top bar on
 * desktop; the same component, the same state. Items render as light cards
 * with quantity steppers — never a dense table — because this is a scratchpad
 * for collecting products, not a stock ledger. Nothing here reserves stock or
 * charges a stored price: "Create order" hands the cart to the order form,
 * which re-prices and re-validates everything on the server.
 */
export function CartDrawer() {
  const cart = useCart();
  const router = useRouter();
  if (!cart.enabled) return null;
  return (
    <ResponsiveDialog
      open={cart.open}
      onOpenChange={cart.setOpen}
      title="Staff cart"
      description="Collect products here, then turn them into an order. The cart never reserves stock — availability is re-checked when the order is created."
      mobileDefaultHeight={0.75}
      maxWidth="max-w-xl"
      footer={
        cart.items.length > 0 ? (
          <>
            <Button type="button" variant="outline" onClick={() => cart.clear()}>
              <Trash2 className="size-4" /> Clear cart
            </Button>
            <Button
              type="button"
              onClick={() => {
                cart.setOpen(false);
                // A fresh nonce per checkout: from this page itself the push is
                // same-path navigation, and the form imports only on a NEW nonce.
                router.push(`/orders/new?fromCart=1&cartImport=${Date.now()}`);
              }}
            >
              Create order ({cart.count})
            </Button>
          </>
        ) : null
      }
    >
      {cart.items.length === 0 ? (
        <EmptyState
          icon={ShoppingCart}
          title="The cart is empty"
          description="Add products from the Stock page, then bring them into a new order in one step."
        />
      ) : (
        <ul className="space-y-2" aria-label="Cart items">
          {cart.items.map((item) => (
            <CartItemCard key={item.stockItemId} item={item} onSetQuantity={cart.setQuantity} onRemove={cart.removeItem} />
          ))}
        </ul>
      )}
    </ResponsiveDialog>
  );
}

function CartItemCard({
  item,
  onSetQuantity,
  onRemove,
}: {
  item: CartItem;
  onSetQuantity: (stockItemId: string, quantity: number) => void;
  onRemove: (stockItemId: string) => void;
}) {
  return (
    <li className="rounded-lg border bg-card p-3" data-cart-item={item.snapshot.sku}>
      <div className="flex items-start gap-2.5">
        <PreviewableImage src={item.snapshot.imageUrl} alt={`${item.snapshot.sku} image`} className="size-12 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="break-words text-sm font-medium leading-snug">{item.snapshot.productTitle}</p>
          {item.snapshot.variantLabel ? <p className="break-words text-xs text-muted-foreground">{item.snapshot.variantLabel}</p> : null}
          <p className="break-all font-mono text-xs text-muted-foreground">{item.snapshot.sku}</p>
          <p className="text-xs text-muted-foreground">Last seen price {item.snapshot.unitPrice} — current prices apply in the order.</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8"
            aria-label={`Decrease quantity of ${item.snapshot.sku}`}
            onClick={() => onSetQuantity(item.stockItemId, item.quantity - 1)}
          >
            <Minus className="size-3.5" />
          </Button>
          <span className="min-w-8 text-center text-sm font-semibold tabular-nums">
            <span className="sr-only">Quantity of {item.snapshot.sku}:</span>
            {item.quantity}
          </span>
          <Button
            type="button"
            size="icon"
            variant="outline"
            className="size-8"
            aria-label={`Increase quantity of ${item.snapshot.sku}`}
            onClick={() => onSetQuantity(item.stockItemId, item.quantity + 1)}
          >
            <Plus className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-8 text-destructive"
            aria-label={`Remove ${item.snapshot.sku} from the cart`}
            onClick={() => onRemove(item.stockItemId)}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>
    </li>
  );
}

/** Item-count badge shared by both triggers. */
export function CartCountBadge() {
  const cart = useCart();
  if (!cart.hydrated || cart.count === 0) return null;
  return (
    <span
      data-testid="cart-count-badge"
      className="absolute -right-0.5 -top-0.5 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground"
    >
      {cart.count > 99 ? '99+' : cart.count}
    </span>
  );
}

/** Top-bar trigger for desktop (hidden on phones, where the bottom navigation carries it). */
export function CartTopbarTrigger() {
  const cart = useCart();
  if (!cart.enabled) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="relative hidden text-muted-foreground md:inline-flex"
      aria-label={`Open staff cart${cart.count ? `, ${cart.count} item${cart.count === 1 ? '' : 's'}` : ''}`}
      onClick={() => cart.setOpen(true)}
    >
      <ShoppingCart className="size-4" />
      <CartCountBadge />
    </Button>
  );
}

/** Bottom-navigation trigger for phones. */
export function CartBottomNavTrigger() {
  const cart = useCart();
  if (!cart.enabled) return null;
  return (
    <button
      type="button"
      onClick={() => cart.setOpen(true)}
      aria-label={`Open staff cart${cart.count ? `, ${cart.count} item${cart.count === 1 ? '' : 's'}` : ''}`}
      className="relative flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl px-1 py-1 text-xs font-semibold text-muted-foreground transition-colors duration-200 hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none"
    >
      <span className="relative">
        <ShoppingCart className="size-5" aria-hidden />
        <CartCountBadge />
      </span>
      <span>Cart</span>
    </button>
  );
}

/** Link used where a plain anchor is enough (e.g. empty states). */
export function CartCheckoutLink({ className }: { className?: string }) {
  return (
    <Link href="/orders/new?fromCart=1" className={className}>
      Create order from cart
    </Link>
  );
}
