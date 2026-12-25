'use client';

import * as React from 'react';
import { Loader2, Minus, Plus, ShoppingCart } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { EmptyState } from '@/components/ui/empty-state';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { PreviewableImage } from '@/components/shared/image-preview';
import { useCart } from '@/features/cart/ui/cart-provider';
import { getProductCartOptionsAction } from '@/features/catalogue/server/actions';
import { formatMoney } from '@/lib/money';
import type { ProductCartOption, ProductCartOptions } from '@/features/catalogue/domain/product-grid';

/**
 * Add to Cart — the responsive modal/drawer behind every product card's
 * "Add to Cart" button.
 *
 * It lists the product's actual active, sellable variants, exactly as they
 * exist in the database: one row per `StockItem`, never a generated attribute
 * combination. A regular product shows its single default stock item.
 *
 * Staff can tick several variants and give each its own quantity, then add them
 * all with one action — that is why this is a multi-select rather than the
 * single-variant restriction a storefront would use.
 *
 * Nothing here reserves or mutates inventory. It calls the existing staff cart
 * (`useCart`), which is frontend-only, user-scoped `localStorage` with display
 * snapshots; the order form re-validates every price and quantity on the server
 * when the cart is imported into an order. Inactive products, archived products
 * and inactive variants are refused by the server read this dialog calls, and
 * the cart is only offered when the existing cart-enabled/order-store rules
 * allow it.
 */
export function AddToCartDialog({
  productId,
  productTitle,
  open,
  onOpenChange,
}: {
  productId: string;
  productTitle: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const cart = useCart();
  const [loading, setLoading] = React.useState(false);
  const [data, setData] = React.useState<ProductCartOptions | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [selected, setSelected] = React.useState<Record<string, number>>({});

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    setSelected({});
    (async () => {
      const result = await getProductCartOptionsAction({ productId });
      if (cancelled) return;
      if (result.ok && result.data) {
        const options = result.data.options;
        setData(result.data);
        // A single sellable item starts selected at one — the common case is
        // "add this product", and the tick is still there to undo.
        if (options.length === 1) {
          setSelected({ [options[0]!.stockItemId]: 1 });
        }
      } else {
        setError(result.ok ? 'This product could not be loaded.' : result.error);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, productId]);

  const chosen = data ? data.options.filter((option) => selected[option.stockItemId] > 0) : [];
  const totalUnits = chosen.reduce((total, option) => total + (selected[option.stockItemId] ?? 0), 0);

  const toggle = (option: ProductCartOption, checked: boolean) =>
    setSelected((current) => {
      const next = { ...current };
      if (checked) next[option.stockItemId] = next[option.stockItemId] ?? 1;
      else delete next[option.stockItemId];
      return next;
    });

  const setQuantity = (option: ProductCartOption, quantity: number) =>
    setSelected((current) => {
      const next = { ...current };
      const safe = Math.max(1, Math.floor(quantity) || 1);
      next[option.stockItemId] = safe;
      return next;
    });

  const addSelected = () => {
    if (!data || chosen.length === 0) return;
    for (const option of chosen) {
      const quantity = selected[option.stockItemId] ?? 1;
      cart.addItem({
        stockItemId: option.stockItemId,
        quantity,
        snapshot: {
          sku: option.sku,
          productTitle: data.title,
          variantLabel:
            option.attributeValues.length > 0
              ? option.attributeValues.map((attribute) => attribute.value).join(' · ')
              : option.variantLabel,
          imageUrl: option.imageUrl,
          unitPrice: formatMoney(option.price),
        },
      });
    }
    toast.success(
      chosen.length === 1
        ? `${chosen[0]!.sku} added to the cart.`
        : `${chosen.length} variants (${totalUnits} units) added to the cart.`,
    );
    onOpenChange(false);
  };

  const unavailable = !cart.enabled;

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      mobileDefaultHeight={0.82}
      maxWidth="max-w-2xl"
      title={`Add to cart — ${productTitle}`}
      description="Choose the variants and quantities to collect. Adding to the cart never reserves or changes stock."
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={addSelected} disabled={chosen.length === 0 || unavailable} loading={false}>
            <ShoppingCart className="size-4" />
            {chosen.length > 0 ? `Add ${chosen.length} selected (${totalUnits})` : 'Add selected to cart'}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {unavailable ? (
          <div className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
            The staff cart is not available for your account: you need an order-creation store to collect items.
          </div>
        ) : null}

        {loading ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Loading variants…
          </p>
        ) : null}

        {error ? <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</div> : null}

        {data && !data.sellable ? (
          <EmptyState icon={ShoppingCart} title="Nothing to add" description={data.reason ?? 'This product has no active sellable variant.'} />
        ) : null}

        {data && data.sellable ? (
          <>
            {data.options.length > 1 ? (
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  {data.options.length} sellable variants. Tick as many as you need — each keeps its own quantity.
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 shrink-0 px-2 text-xs"
                  onClick={() =>
                    setSelected((current) =>
                      data.options.every((option) => current[option.stockItemId] > 0)
                        ? {}
                        : Object.fromEntries(data.options.map((option) => [option.stockItemId, current[option.stockItemId] ?? 1])),
                    )
                  }
                >
                  {data.options.every((option) => selected[option.stockItemId] > 0) ? 'Clear all' : 'Select all'}
                </Button>
              </div>
            ) : null}

            <ul className="space-y-2">
              {data.options.map((option) => {
                const quantity = selected[option.stockItemId] ?? 0;
                const checked = quantity > 0;
                const inputId = `cart-qty-${option.stockItemId}`;
                return (
                  <li
                    key={option.stockItemId}
                    className={
                      checked
                        ? 'rounded-lg border-2 border-primary/60 bg-primary/5 p-3'
                        : 'rounded-lg border bg-card p-3 transition-colors hover:bg-accent'
                    }
                  >
                    <div className="flex items-start gap-3">
                      <Checkbox
                        id={`cart-pick-${option.stockItemId}`}
                        checked={checked}
                        onCheckedChange={(value) => toggle(option, value === true)}
                        aria-label={`Select ${option.sku}`}
                        className="mt-1 shrink-0"
                      />
                      <PreviewableImage
                        src={option.imageUrl}
                        alt={`${option.sku} image`}
                        className="size-14 shrink-0"
                        placeholder={<ShoppingCart className="size-4" aria-hidden />}
                      />
                      <div className="min-w-0 flex-1">
                        <label htmlFor={`cart-pick-${option.stockItemId}`} className="block cursor-pointer">
                          {option.attributeValues.length > 0 ? (
                            <p className="break-words text-sm font-semibold leading-snug">
                              {option.attributeValues.map((attribute) => attribute.value).join(' · ')}
                            </p>
                          ) : (
                            <p className="break-words text-sm font-semibold leading-snug">{option.variantLabel ?? 'Default'}</p>
                          )}
                          <p className="break-all font-mono text-xs text-muted-foreground">{option.sku}</p>
                        </label>
                        {option.attributeValues.length > 0 ? (
                          <p className="mt-0.5 break-words text-xs text-muted-foreground">
                            {option.attributeValues.map((attribute) => `${attribute.attributeName}: ${attribute.value}`).join(' · ')}
                          </p>
                        ) : null}
                        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm font-medium">
                          <span>{formatMoney(option.price)}</span>
                          {option.listPrice ? (
                            <span className="text-xs font-normal text-muted-foreground line-through">{formatMoney(option.listPrice)}</span>
                          ) : null}
                          {!option.inStock ? (
                            <Badge variant="outline" className="border-amber-300 bg-amber-50 text-[10px] font-medium text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-400">
                              Out of stock
                            </Badge>
                          ) : null}
                        </p>
                      </div>
                    </div>

                    <div className="mt-2.5 flex items-center justify-between gap-2 border-t pt-2.5">
                      <label htmlFor={inputId} className="text-xs font-medium text-muted-foreground">
                        Quantity
                      </label>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="outline"
                          aria-label={`Decrease quantity of ${option.sku}`}
                          disabled={!checked || quantity <= 1}
                          onClick={() => setQuantity(option, quantity - 1)}
                        >
                          <Minus className="size-3.5" />
                        </Button>
                        <input
                          id={inputId}
                          type="number"
                          min={1}
                          step={1}
                          inputMode="numeric"
                          value={checked ? quantity : ''}
                          placeholder="–"
                          aria-label={`Quantity of ${option.sku}`}
                          onChange={(event) => {
                            const raw = Number(event.target.value);
                            if (!Number.isFinite(raw) || raw < 1) return;
                            setQuantity(option, raw);
                          }}
                          className="h-8 w-16 rounded-md border border-input bg-background px-2 text-center text-sm tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        />
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="outline"
                          aria-label={`Increase quantity of ${option.sku}`}
                          disabled={!checked}
                          onClick={() => setQuantity(option, quantity + 1)}
                        >
                          <Plus className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
      </div>
    </ResponsiveDialog>
  );
}
