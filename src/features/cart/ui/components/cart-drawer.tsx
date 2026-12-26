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
import { hydrateOrderCartItemsAction } from '@/features/orders/server/picker.actions';
import { formatMoney } from '@/lib/money';

/**
 * The one shared cart drawer.
 *
 * Opened from the bottom navigation on a phone and from the top bar on
 * desktop; the same component, the same state. Items render as light cards
 * with quantity steppers — never a dense table — because this is a scratchpad
 * for collecting products, not a stock ledger. Nothing here reserves stock or
 * charges a stored price: "Create order" hands the cart to the order form,
 * which re-prices and re-validates everything on the server.
 *
 * Prices shown here are CURRENT effective selling prices, fetched with the
 * same batched hydration the order form imports through (one request for the
 * whole cart, under the selected-store context when there is one). The stored
 * snapshot price is never presented as effective: if hydration cannot verify
 * a current price, the card shows no price rather than the snapshot.
 */
export function CartDrawer({ storeId = null }: { storeId?: string | null }) {
  const cart = useCart();
  const router = useRouter();

  /*
   * Current effective prices by stockItemId, refreshed whenever the drawer
   * opens over a changed basket or the selected store changes. A generation
   * counter discards responses that land after a newer request started.
   */
  const [currentPrices, setCurrentPrices] = React.useState<Record<string, string>>({});
  const [pricesChecked, setPricesChecked] = React.useState(false);
  const generationRef = React.useRef(0);
  const itemIdsKey = cart.items.map((item) => item.stockItemId).join(',');

  React.useEffect(() => {
    if (!cart.open || cart.items.length === 0) return;
    const generation = ++generationRef.current;
    const ids = cart.items.map((item) => item.stockItemId);
    setPricesChecked(false);
    void (async () => {
      const result = await hydrateOrderCartItemsAction({
        stockItemIds: ids,
        ...(storeId ? { storeId } : {}),
      });
      if (generation !== generationRef.current) return;
      if (result.ok) {
        const prices: Record<string, string> = {};
        for (const hydrated of result.data.items) {
          if (hydrated.status === 'OK' && hydrated.unitPrice !== null) {
            prices[hydrated.stockItemId] = hydrated.unitPrice;
          }
        }
        setCurrentPrices(prices);
      } else {
        setCurrentPrices({});
      }
      setPricesChecked(true);
    })();
    // itemIdsKey captures the basket identity; cart.items itself is stable
    // across the quantity-only edits this effect does not need to chase.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cart.open, itemIdsKey, storeId]);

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
            <CartItemCard
              key={item.stockItemId}
              item={item}
              currentUnitPrice={currentPrices[item.stockItemId] ?? null}
              pricesChecked={pricesChecked}
              onSetQuantity={cart.setQuantity}
              onRemove={cart.removeItem}
            />
          ))}
        </ul>
      )}
    </ResponsiveDialog>
  );
}

function CartItemCard({
  item,
  currentUnitPrice,
  pricesChecked,
  onSetQuantity,
  onRemove,
}: {
  item: CartItem;
  /** Server-verified current effective unit price; null until/unless verified. The stored snapshot price is never shown. */
  currentUnitPrice: string | null;
  pricesChecked: boolean;
  onSetQuantity: (stockItemId: string, quantity: number) => void;
  onRemove: (stockItemId: string) => void;
}) {
  return (
    <li className="rounded-lg border bg-card p-3" data-cart-item={item.snapshot.sku}>
      <div className="flex items-start gap-2.5">
        <PreviewableImage src={item.snapshot.imageUrl} alt={`${item.snapshot.sku} image`} className="size-14 shrink-0" />
        <div className="min-w-0 flex-1">
          {/* The SKU is the primary identifier; the product title is not shown. */}
          <p className="break-all font-mono text-sm font-semibold leading-snug">{item.snapshot.sku}</p>
          {item.snapshot.variantLabel ? <p className="break-words text-xs text-muted-foreground">{item.snapshot.variantLabel}</p> : null}
          {currentUnitPrice !== null ? (
            <p className="mt-0.5 text-sm font-bold tabular-nums text-success" aria-label={`Current price for ${item.snapshot.sku}`}>
              {formatMoney(currentUnitPrice)}
            </p>
          ) : (
            <p className="mt-0.5 text-xs text-muted-foreground">
              {pricesChecked ? 'Current price unavailable — re-checked when the order is created.' : 'Checking current price…'}
            </p>
          )}
        </div>
        {/* Delete keeps its size, position and behaviour. */}
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8 shrink-0 text-destructive"
          aria-label={`Remove ${item.snapshot.sku} from the cart`}
          onClick={() => onRemove(item.stockItemId)}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
      {/* Quantity controls sit at the card's bottom-right, slightly smaller
          than before but still comfortable thumb targets. */}
      <div className="mt-2 flex items-center justify-end gap-1">
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="size-7"
          aria-label={`Decrease quantity of ${item.snapshot.sku}`}
          onClick={() => onSetQuantity(item.stockItemId, item.quantity - 1)}
        >
          <Minus className="size-3.5" />
        </Button>
        <span className="min-w-7 text-center text-sm font-semibold tabular-nums">
          <span className="sr-only">Quantity of {item.snapshot.sku}:</span>
          {item.quantity}
        </span>
        <Button
          type="button"
          size="icon"
          variant="outline"
          className="size-7"
          aria-label={`Increase quantity of ${item.snapshot.sku}`}
          onClick={() => onSetQuantity(item.stockItemId, item.quantity + 1)}
        >
          <Plus className="size-3.5" />
        </Button>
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
