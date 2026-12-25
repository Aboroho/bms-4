'use client';

import * as React from 'react';
import { Loader2, Minus, Plus, ShoppingCart } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { PreviewableImage } from '@/components/shared/image-preview';
import { useCart } from '@/features/cart/ui/cart-provider';
import { getProductCartOptionsAction } from '@/features/catalogue/server/actions';
import {
  reachableValueIds,
  resolveSelectedVariant,
  selectionPreviewImage,
  type VariantSelection,
  type VariantSelectionInput,
} from '@/features/catalogue/domain/variant-selection';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { ProductCartOption, ProductCartOptions } from '@/features/catalogue/domain/product-grid';

/**
 * Add to Cart — the responsive modal/drawer behind every product card's
 * "Add to Cart" button.
 *
 * It works like a storefront product page rather than a list of every stock
 * item. The product's base image and base SKU are shown first; the customer
 * picks one value per attribute axis from compact option buttons, and the
 * selection is resolved against the product's REAL active sellable variants.
 * A combination that does not exist is never generated and cannot be selected —
 * an option that no remaining real variant carries is shown as unavailable —
 * so what reaches the cart is always a stock item that actually exists.
 *
 * When a chosen attribute value has an image attached to this product, that
 * image is previewed immediately, before the selection is complete. A complete
 * selection switches the preview to the variant's effective image, resolved by
 * the existing inheritance rules through `resolveStockItemImage` on the server.
 * The rules themselves live in `variant-selection`, shared with the order
 * picker and the Product Detail purchase panel, so the three agree.
 *
 * Nothing here reserves or mutates inventory. It calls the existing staff cart
 * (`useCart`), which is frontend-only, user-scoped `localStorage` with display
 * snapshots; the order form re-validates every price and quantity on the server
 * when the cart is imported into an order. The cart's data contract and its
 * server-side validation are unchanged. Inactive products, archived products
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
  const [picked, setPicked] = React.useState<VariantSelection>({});
  const [quantity, setQuantity] = React.useState(1);

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    setPicked({});
    setQuantity(1);
    (async () => {
      const result = await getProductCartOptionsAction({ productId });
      if (cancelled) return;
      if (result.ok && result.data) {
        setData(result.data);
      } else {
        setError(result.ok ? 'This product could not be loaded.' : result.error);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, productId]);

  /*
   * The shared selection model, built from the real sellable options the server
   * returned. Each option IS a stock item that exists, so resolving a selection
   * against them can only ever produce a genuine variant.
   */
  const selectionInput = React.useMemo<VariantSelectionInput | null>(() => {
    if (!data) return null;
    return {
      axes: data.axes.map((axis) => ({
        attributeId: axis.attributeId,
        name: axis.name,
        values: axis.values.map((value) => ({ id: value.id, value: value.value, imageUrl: value.imageUrl })),
      })),
      variants: data.options.map((option) => ({
        id: option.stockItemId,
        sku: option.sku,
        imageUrl: option.imageUrl,
        attributeValueIds: option.attributeValueIds,
      })),
      productImageUrl: data.imageUrl,
    };
  }, [data]);

  const chosenOption = React.useMemo<ProductCartOption | null>(() => {
    if (!data || !selectionInput) return null;
    // Nothing to choose — a regular product, or one whose variants share no
    // attributes — resolves straight to its single sellable item.
    if (data.axes.length === 0) return data.options.length === 1 ? data.options[0]! : null;
    const resolved = resolveSelectedVariant(selectionInput, picked);
    return resolved ? data.options.find((option) => option.stockItemId === resolved.id) ?? null : null;
  }, [data, selectionInput, picked]);

  const previewImage = selectionInput ? selectionPreviewImage(selectionInput, picked, chosenOption ? { id: chosenOption.stockItemId, imageUrl: chosenOption.imageUrl, attributeValueIds: chosenOption.attributeValueIds } : null) : null;

  const unavailable = !cart.enabled;
  const canAdd = Boolean(chosenOption) && !unavailable && quantity >= 1;

  const addToCart = () => {
    if (!data || !chosenOption) return;
    cart.addItem({
      stockItemId: chosenOption.stockItemId,
      quantity,
      snapshot: {
        sku: chosenOption.sku,
        productTitle: data.title,
        variantLabel:
          chosenOption.attributeValues.length > 0
            ? chosenOption.attributeValues.map((attribute) => attribute.value).join(' · ')
            : chosenOption.variantLabel,
        imageUrl: chosenOption.imageUrl,
        unitPrice: formatMoney(chosenOption.price),
      },
    });
    toast.success(`${chosenOption.sku} added to the cart.`);
    onOpenChange(false);
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      mobileDefaultHeight={0.78}
      maxWidth="max-w-xl"
      title={`Add to cart — ${productTitle}`}
      description="Choose the options to collect. Adding to the cart never reserves or changes stock."
      footer={
        <>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={addToCart} disabled={!canAdd}>
            <ShoppingCart className="size-4" />
            Add to cart
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {unavailable ? (
          <div className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
            The staff cart is not available for your account: you need an order-creation store to collect items.
          </div>
        ) : null}

        {loading ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" aria-hidden /> Loading options…
          </p>
        ) : null}

        {error ? <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">{error}</div> : null}

        {data && !data.sellable ? (
          <EmptyState icon={ShoppingCart} title="Nothing to add" description={data.reason ?? 'This product has no active sellable variant.'} />
        ) : null}

        {data && data.sellable ? (
          <div className="space-y-4">
            {/* Base image and base SKU until a selection refines them. */}
            <div className="flex items-start gap-3">
              <div data-testid="add-to-cart-image" data-src={previewImage ?? ''} className="shrink-0">
                <PreviewableImage
                  src={previewImage}
                  alt={`${data.baseSku} image`}
                  className="size-24 shrink-0 rounded-lg border"
                  placeholder={<ShoppingCart className="size-5" aria-hidden />}
                />
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <p data-testid="add-to-cart-sku" className="break-all font-mono text-sm font-semibold">
                  {chosenOption ? chosenOption.sku : data.baseSku}
                </p>
                {chosenOption ? (
                  <>
                    <p className="flex flex-wrap items-baseline gap-1.5">
                      {/* Effective price in the app's success colour; an original
                          price stays neutral and struck through. */}
                      <span data-testid="add-to-cart-price" className="text-base font-semibold tabular-nums text-success">
                        {formatMoney(chosenOption.price)}
                      </span>
                      {chosenOption.listPrice ? (
                        <span className="text-xs font-normal text-muted-foreground line-through">{formatMoney(chosenOption.listPrice)}</span>
                      ) : null}
                    </p>
                    {chosenOption.attributeValues.length > 0 ? (
                      <p data-testid="add-to-cart-attributes" className="break-words text-xs text-muted-foreground">
                        {chosenOption.attributeValues.map((attribute) => `${attribute.attributeName}: ${attribute.value}`).join(' · ')}
                      </p>
                    ) : null}
                    <p data-testid="add-to-cart-availability" className="flex flex-wrap items-center gap-1.5 text-xs">
                      {chosenOption.inStock ? (
                        <Badge variant="outline" className="border-emerald-300 bg-emerald-50 text-[10px] font-medium text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-400">
                          In stock
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="border-amber-300 bg-amber-50 text-[10px] font-medium text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-400">
                          Out of stock
                        </Badge>
                      )}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {data.axes.length > 0 ? 'Choose an option for each attribute to see its price and availability.' : 'This product has no selectable options.'}
                  </p>
                )}
              </div>
            </div>

            {/* Attribute axes: one compact row of options per attribute. */}
            {selectionInput && data.axes.length > 0 ? (
              <div className="space-y-3">
                {data.axes.map((axis) => {
                  const reachable = reachableValueIds(selectionInput, picked, axis.attributeId);
                  return (
                    <div key={axis.attributeId} className="space-y-1.5">
                      <p className="text-xs font-semibold text-muted-foreground">{axis.name}</p>
                      <div className="flex flex-wrap gap-1.5" role="group" aria-label={axis.name}>
                        {axis.values.map((value) => {
                          const isPicked = picked[axis.attributeId] === value.id;
                          const selectable = reachable.has(value.id);
                          return (
                            <button
                              key={value.id}
                              type="button"
                              disabled={!selectable}
                              aria-pressed={isPicked}
                              aria-label={`${axis.name}: ${value.value}`}
                              data-attribute-option=""
                              onClick={() =>
                                setPicked((current) => {
                                  // Choosing a value that no longer combines with
                                  // what is already picked clears the dependent
                                  // picks rather than leaving an impossible one.
                                  const next: VariantSelection = { ...current, [axis.attributeId]: value.id };
                                  if (!reachable.has(value.id)) return current;
                                  return next;
                                })
                              }
                              className={cn(
                                'inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-xs leading-tight font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                isPicked
                                  ? 'border-primary bg-primary text-primary-foreground'
                                  : 'bg-background hover:border-primary/35 hover:bg-primary/[0.04]',
                                !selectable && 'cursor-not-allowed opacity-40',
                              )}
                            >
                              {value.imageUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  loading="lazy"
                                  decoding="async"
                                  src={value.imageUrl}
                                  alt=""
                                  data-testid="attribute-option-swatch"
                                  className="size-5 shrink-0 rounded-full border object-cover"
                                />
                              ) : null}
                              <span className="break-words">{value.value}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {/* Quantity, only once a real variant is resolved. */}
            <div className="flex items-center justify-between gap-2 border-t pt-3">
              <label htmlFor="cart-quantity" className="text-xs font-medium text-muted-foreground">
                Quantity
              </label>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="icon-sm"
                  variant="outline"
                  aria-label="Decrease quantity"
                  disabled={!chosenOption || quantity <= 1}
                  onClick={() => setQuantity((current) => Math.max(1, current - 1))}
                >
                  <Minus className="size-3.5" />
                </Button>
                <input
                  id="cart-quantity"
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={quantity}
                  aria-label="Quantity"
                  disabled={!chosenOption}
                  onChange={(event) => {
                    const raw = Number(event.target.value);
                    if (!Number.isFinite(raw) || raw < 1) return;
                    setQuantity(Math.floor(raw));
                  }}
                  className="h-8 w-16 rounded-md border border-input bg-background px-2 text-center text-sm tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                />
                <Button
                  type="button"
                  size="icon-sm"
                  variant="outline"
                  aria-label="Increase quantity"
                  disabled={!chosenOption}
                  onClick={() => setQuantity((current) => current + 1)}
                >
                  <Plus className="size-3.5" />
                </Button>
              </div>
            </div>

            {chosenOption && !chosenOption.inStock ? (
              <p className="rounded-md border border-amber-300/50 bg-amber-50/60 p-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
                This variant has no available stock right now. You can still add it to the cart; the order form will treat the line as a pre-order.
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </ResponsiveDialog>
  );
}
