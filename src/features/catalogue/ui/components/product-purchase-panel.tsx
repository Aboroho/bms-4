'use client';

import * as React from 'react';
import { Check, Minus, Plus, ShoppingCart } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatMoney } from '@/lib/money';
import { useCart } from '@/features/cart/ui/cart-provider';

/** One attribute dimension the product actually configures, with its values. */
export type PickerAxis = {
  attributeId: string;
  name: string;
  values: Array<{ id: string; value: string; imageUrl: string | null }>;
};

/**
 * One existing, active, sellable variant — exactly as it is in the database.
 * The picker never synthesises a combination that is not in this list.
 */
export type PickerVariant = {
  stockItemId: string;
  variantId: string | null;
  sku: string;
  label: string | null;
  /** Selected attribute value ids, one per axis. Empty for a regular product. */
  attributeValueIds: string[];
  imageUrl: string | null;
  effectivePrice: string;
  /** Set when a discount applies: the price before it. */
  listPrice: string | null;
  discountPercent: number | null;
  /** Units available in the caller's visible scope. Informational only. */
  available: number;
  /** False when the variant or the product is inactive/archived — never addable. */
  sellable: boolean;
};

export type PickerProduct = {
  id: string;
  title: string;
  baseSku: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  productType: 'REGULAR' | 'VARIANT';
  /** The product's own effective price, used when there are no variants. */
  price: string;
  listPrice: string | null;
};

/**
 * Variant selection, quantity and Add to Cart for the product page.
 *
 * The rules this implements:
 *
 *   • Only combinations that exist in the database can be chosen. Every value
 *     offered is taken from a real active variant, and a value that would make
 *     the current selection impossible is disabled rather than hidden — so no
 *     arbitrary combination can ever be produced.
 *
 *   • The selected combination resolves to one actual variant, and that
 *     variant's own image (already resolved by the existing image-inheritance
 *     rules), SKU, effective price, discount and attributes are what is shown.
 *
 *   • The cart is the existing staff cart (`useCart`) with its existing item
 *     snapshots. Nothing is re-implemented and nothing is reserved: adding to
 *     the cart is frontend-only, and order creation re-validates stock and
 *     price on the server.
 *
 *   • An out-of-stock selection is NOT blocked. The existing order policy opens
 *     a line that exceeds available stock as a pre-order and reserves nothing,
 *     so the picker reports the availability honestly and lets that policy
 *     decide — this component must not invent a different rule.
 *
 *   • Inactive and archived products, and inactive variants, cannot be added.
 */
export function ProductPurchasePanel({
  product,
  axes,
  variants,
  focusedStockItemId,
  onVariantChange,
}: {
  product: PickerProduct;
  axes: PickerAxis[];
  /** Real active variants only. Empty for a regular product. */
  variants: PickerVariant[];
  /** The `?variant=<stockItemId>` deep link, preselected when present. */
  focusedStockItemId?: string | null;
  /** Lets the gallery follow the selected variant's image. */
  onVariantChange?: (variant: PickerVariant | null) => void;
}) {
  const cart = useCart();
  const isVariable = product.productType === 'VARIANT' && axes.length > 0 && variants.length > 0;

  /** Attribute value ids of one variant, keyed by attribute id. */
  const selectionOf = React.useCallback(
    (variant: PickerVariant): Record<string, string> => {
      const selection: Record<string, string> = {};
      for (const axis of axes) {
        const match = axis.values.find((value) => variant.attributeValueIds.includes(value.id));
        if (match) selection[axis.attributeId] = match.id;
      }
      return selection;
    },
    [axes],
  );

  const initialVariant = React.useMemo(() => {
    if (variants.length === 0) return null;
    if (focusedStockItemId) {
      const focused = variants.find((variant) => variant.stockItemId === focusedStockItemId);
      if (focused) return focused;
    }
    // A single variant is unambiguous, so it starts selected. With several, the
    // shopper chooses — the panel never guesses a combination for them.
    return variants.length === 1 ? variants[0]! : null;
  }, [variants, focusedStockItemId]);

  const [selection, setSelection] = React.useState<Record<string, string>>(() =>
    initialVariant ? selectionOf(initialVariant) : {},
  );
  const [quantity, setQuantity] = React.useState(1);

  /** The one real variant matching the current selection, if any. */
  const selectedVariant = React.useMemo(() => {
    if (!isVariable) return variants[0] ?? null;
    if (Object.keys(selection).length < axes.length) return null;
    return (
      variants.find((variant) =>
        axes.every((axis) => {
          const chosen = selection[axis.attributeId];
          return chosen ? variant.attributeValueIds.includes(chosen) : false;
        }),
      ) ?? null
    );
  }, [isVariable, variants, axes, selection]);

  React.useEffect(() => {
    onVariantChange?.(selectedVariant);
  }, [selectedVariant, onVariantChange]);

  /**
   * Would choosing this value still leave at least one real variant, given the
   * other attributes already chosen? If not, the option is disabled.
   */
  const valueIsAvailable = React.useCallback(
    (axis: PickerAxis, valueId: string): boolean => {
      const next = { ...selection, [axis.attributeId]: valueId };
      return variants.some((variant) =>
        axes.every((candidate) => {
          const chosen = next[candidate.attributeId];
          return chosen ? variant.attributeValueIds.includes(chosen) : true;
        }),
      );
    },
    [selection, variants, axes],
  );

  /** Only values that exist on at least one real variant are ever offered. */
  const offeredValues = React.useCallback(
    (axis: PickerAxis) => axis.values.filter((value) => variants.some((variant) => variant.attributeValueIds.includes(value.id))),
    [variants],
  );

  const choose = (axis: PickerAxis, valueId: string) =>
    setSelection((current) => {
      // Clicking the chosen value again clears that one attribute.
      if (current[axis.attributeId] === valueId) {
        const next = { ...current };
        delete next[axis.attributeId];
        return next;
      }
      return { ...current, [axis.attributeId]: valueId };
    });

  const productSellable = product.status === 'ACTIVE';
  const activeVariant = selectedVariant;
  const canAddToCart =
    cart.enabled && productSellable && Boolean(activeVariant) && Boolean(activeVariant?.sellable) && quantity >= 1;

  const missingAxes = axes.filter((axis) => !selection[axis.attributeId]);

  const addToCart = () => {
    if (!activeVariant) return;
    const attributeLabels = axes.flatMap((axis) => {
      const chosen = selection[axis.attributeId];
      const value = chosen ? axis.values.find((candidate) => candidate.id === chosen) : null;
      return value ? [value.value] : [];
    });
    cart.addItem({
      stockItemId: activeVariant.stockItemId,
      quantity,
      snapshot: {
        sku: activeVariant.sku,
        productTitle: product.title,
        variantLabel: attributeLabels.length > 0 ? attributeLabels.join(' · ') : activeVariant.label,
        imageUrl: activeVariant.imageUrl,
        unitPrice: formatMoney(activeVariant.effectivePrice),
      },
    });
    toast.success(`${activeVariant.sku} × ${quantity} added to the cart.`);
  };

  const displayPrice = activeVariant?.effectivePrice ?? product.price;
  const displayListPrice = activeVariant ? activeVariant.listPrice : product.listPrice;
  const displayDiscount = activeVariant?.discountPercent ?? null;

  return (
    <div className="space-y-4" data-testid="product-purchase-panel">
      {/* Price first, the way a product page reads. */}
      <div className="space-y-1">
        <p className="flex flex-wrap items-baseline gap-2">
          <span className="text-2xl font-semibold tabular-nums" data-testid="effective-price">
            {formatMoney(displayPrice)}
          </span>
          {displayListPrice ? (
            <>
              <span className="text-sm text-muted-foreground line-through tabular-nums">{formatMoney(displayListPrice)}</span>
              {displayDiscount ? (
                <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">−{displayDiscount}%</Badge>
              ) : null}
            </>
          ) : null}
        </p>
        {activeVariant ? (
          <p className="break-all font-mono text-xs text-muted-foreground" data-testid="selected-sku">
            SKU {activeVariant.sku}
          </p>
        ) : (
          <p className="break-all font-mono text-xs text-muted-foreground">Base SKU {product.baseSku}</p>
        )}
      </div>

      {/* Attribute selection. Only real variants' values are offered. */}
      {isVariable ? (
        <div className="space-y-3">
          {axes.map((axis) => {
            const values = offeredValues(axis);
            if (values.length === 0) return null;
            return (
              <div key={axis.attributeId} className="space-y-1.5">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {axis.name}
                  {selection[axis.attributeId] ? (
                    <span className="ml-1.5 font-normal normal-case tracking-normal text-foreground">
                      {axis.values.find((value) => value.id === selection[axis.attributeId])?.value}
                    </span>
                  ) : null}
                </p>
                <div className="flex flex-wrap gap-1.5" role="group" aria-label={axis.name}>
                  {values.map((value) => {
                    const isChosen = selection[axis.attributeId] === value.id;
                    const available = valueIsAvailable(axis, value.id);
                    return (
                      <button
                        key={value.id}
                        type="button"
                        disabled={!available && !isChosen}
                        aria-pressed={isChosen}
                        aria-label={`${axis.name}: ${value.value}${available ? '' : ' (not available with this selection)'}`}
                        onClick={() => choose(axis, value.id)}
                        className={cn(
                          'inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          isChosen
                            ? 'border-primary bg-primary/10 font-medium text-foreground'
                            : available
                              ? 'border-border hover:border-muted-foreground/60'
                              : 'cursor-not-allowed border-dashed border-border text-muted-foreground/60 line-through',
                        )}
                      >
                        {value.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={value.imageUrl} alt="" className="size-5 rounded-full border object-cover" />
                        ) : null}
                        {isChosen ? <Check className="size-3.5" aria-hidden /> : null}
                        {value.value}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {/* The selected variant's own facts. */}
      {activeVariant ? (
        <div className="rounded-lg border bg-muted/30 p-3" data-testid="selected-variant-summary">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
            {axes.map((axis) => {
              const chosen = selection[axis.attributeId];
              const value = chosen ? axis.values.find((candidate) => candidate.id === chosen) : null;
              return value ? (
                <div key={axis.attributeId} className="min-w-0">
                  <dt className="truncate uppercase tracking-wide text-muted-foreground">{axis.name}</dt>
                  <dd className="truncate text-sm font-medium">{value.value}</dd>
                </div>
              ) : null;
            })}
            <div className="min-w-0">
              <dt className="truncate uppercase tracking-wide text-muted-foreground">SKU</dt>
              <dd className="truncate font-mono text-sm">{activeVariant.sku}</dd>
            </div>
            <div className="min-w-0">
              <dt className="truncate uppercase tracking-wide text-muted-foreground">Available</dt>
              <dd className="text-sm font-medium tabular-nums">{activeVariant.available}</dd>
            </div>
          </dl>
        </div>
      ) : isVariable && missingAxes.length > 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
          Choose {missingAxes.map((axis) => axis.name.toLowerCase()).join(' and ')} to select an existing variant. Only
          combinations that already exist as variants can be selected.
        </p>
      ) : null}

      {/* Stock status — reported honestly, never used to invent a new rule. */}
      {activeVariant && activeVariant.available <= 0 ? (
        <p className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300">
          <span className="font-medium">Out of stock</span> in the stores you can see. You can still collect it into the
          cart — the existing order policy opens any line beyond available stock as a pre-order and never reserves stock.
        </p>
      ) : null}

      {/* Quantity + Add to Cart. Compact and reachable on a phone. */}
      <div className="space-y-2 border-t pt-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor="product-quantity" className="block text-xs font-medium uppercase tracking-wide text-muted-foreground">
              Quantity
            </label>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label="Decrease quantity"
                className="size-9"
                disabled={quantity <= 1}
                onClick={() => setQuantity((current) => Math.max(1, current - 1))}
              >
                <Minus className="size-4" />
              </Button>
              <input
                id="product-quantity"
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                value={quantity}
                aria-label="Quantity"
                onChange={(event) => {
                  const raw = Number(event.target.value);
                  setQuantity(Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1);
                }}
                className="h-9 w-16 rounded-md border border-input bg-background px-2 text-center text-sm tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label="Increase quantity"
                className="size-9"
                onClick={() => setQuantity((current) => current + 1)}
              >
                <Plus className="size-4" />
              </Button>
            </div>
          </div>

          {cart.enabled ? (
            <Button type="button" size="default" className="h-9 min-w-40 flex-1 sm:flex-none" disabled={!canAddToCart} onClick={addToCart}>
              <ShoppingCart className="size-4" /> Add to Cart
            </Button>
          ) : null}
        </div>

        {!productSellable ? (
          <p className="text-xs text-muted-foreground">
            {product.status === 'ARCHIVED' ? 'Archived products' : 'Inactive products'} cannot be added to the cart.
          </p>
        ) : !cart.enabled ? (
          <p className="text-xs text-muted-foreground">
            The staff cart is not available for your account: you need an order-creation store to collect items.
          </p>
        ) : isVariable && !activeVariant ? (
          <p className="text-xs text-muted-foreground">Select a variant to add it to the cart.</p>
        ) : null}
      </div>
    </div>
  );
}
