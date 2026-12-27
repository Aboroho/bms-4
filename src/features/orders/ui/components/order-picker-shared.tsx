'use client';

import * as React from 'react';
import { Minus, PackageSearch, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { COMPACT_ICON_ACTION_CLASS } from '@/features/inventory/ui/components/inventory-indicators';
import { ImagePreview } from '@/components/shared/image-preview';
import type { PickerAxisValue, PickerProduct, PickerVariant } from '@/features/orders/application/queries/picker';
import {
  reachableValueIds,
  resolveSelectedVariant,
  selectionPreviewImage,
  type VariantSelection,
  type VariantSelectionInput,
} from '@/features/catalogue/domain/variant-selection';

export type { VariantSelection };

/**
 * Presentation pieces shared by the order product picker's desktop and mobile
 * renderers. Both layouts must behave identically — SKU-only identity, the
 * effective variant image, compact attribute options and compact quantity
 * controls — so the markup and the small rules behind them live here once
 * rather than being written twice and drifting apart.
 */

/**
 * The selection model in the shared shape the catalogue's variant-selection
 * helpers work in, so this picker, the Product Detail purchase panel and the
 * Product List Add to Cart dialog all answer the same questions the same way.
 */
export function selectionInputFor(product: PickerProduct): VariantSelectionInput {
  return {
    axes: product.axes,
    variants: product.variants.map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      imageUrl: variant.imageUrl,
      isActive: variant.isActive,
      attributeValueIds: variant.attributeValueIds,
    })),
    productImageUrl: product.imageUrl,
  };
}

/**
 * The same input narrowed to variants an order line can actually hold: active
 * AND backed by a stock item. Editing an existing line resolves exclusively
 * inside this set, so a combination whose variant was retired or never
 * stocked can never be landed on (matching the picker's refusal to add a
 * stock-item-less variant).
 */
export function sellableSelectionInputFor(product: PickerProduct): VariantSelectionInput {
  return {
    axes: product.axes,
    variants: product.variants
      .filter((variant) => variant.isActive && variant.stockItemId)
      .map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        imageUrl: variant.imageUrl,
        isActive: variant.isActive,
        attributeValueIds: variant.attributeValueIds,
      })),
    productImageUrl: product.imageUrl,
  };
}

/**
 * The picture the product area shows.
 *
 * Nothing chosen → the product's base image. A chosen attribute value that has
 * an image of its own → that image straight away, even while the other axes are
 * still unchosen, so picking "Red" shows Red immediately. A complete selection
 * that names a real variant → that variant's EFFECTIVE image, already resolved
 * on the server through the catalogue's inheritance rules (variant -> attribute
 * -> product). A chosen value with no image of its own never borrows a picture
 * from an unrelated variant: the next chosen value with an image is used, and
 * otherwise the product image stands.
 */
export function effectiveProductImage(
  product: Pick<PickerProduct, 'imageUrl'>,
  selectedVariant: Pick<PickerVariant, 'imageUrl'> | null,
): string | null {
  return selectedVariant?.imageUrl ?? product.imageUrl;
}

/** The same rule as `effectiveProductImage`, but aware of a PARTIAL selection. */
export function pickerPreviewImage(
  product: PickerProduct,
  picked: VariantSelection,
  selectedVariant: PickerVariant | null,
): string | null {
  return selectionPreviewImage(selectionInputFor(product), picked, selectedVariant);
}

/** The one real variant this combination names, or null when it names none. */
export function pickerSelectedVariant(product: PickerProduct, picked: VariantSelection): PickerVariant | null {
  const resolved = resolveSelectedVariant(selectionInputFor(product), picked);
  return resolved ? product.variants.find((variant) => variant.id === resolved.id) ?? null : null;
}

/**
 * The values of one axis that can still lead somewhere, given the rest of the
 * selection. An impossible combination is offered as unavailable rather than
 * being selectable and then failing to resolve.
 */
export function reachableValuesFor(product: PickerProduct, picked: VariantSelection, attributeId: string): Set<string> {
  return reachableValueIds(selectionInputFor(product), picked, attributeId);
}

/** The product (or selected variant) image with the shared placeholder. */
export function PickerProductImage({
  src,
  alt,
  className,
  iconClassName,
  previewable = false,
}: {
  src: string | null;
  alt: string;
  className?: string;
  iconClassName?: string;
  /**
   * Open the shared image viewer on click. Opt-in because some call sites
   * render this image INSIDE the picker's expand/collapse button, where a
   * second button would be invalid nesting; standalone usages (the mobile
   * card header, the resolved-variant row) pass it explicitly.
   */
  previewable?: boolean;
}) {
  if (src) {
    const img = (
      // eslint-disable-next-line @next/next/no-img-element
      <img loading="lazy" decoding="async" src={src} alt={alt} className={cn('shrink-0 object-cover', className)} />
    );
    return previewable ? (
      <ImagePreview
        src={src}
        alt={alt}
        // A full-bleed call site (the mobile card header) sizes its img with
        // h-full/w-full; the preview button must carry the same box or the
        // image stops filling its aspect container.
        className={cn('block shrink-0 focus-visible:ring-2 focus-visible:ring-ring', className?.includes('w-full') && 'h-full w-full')}
      >
        {img}
      </ImagePreview>
    ) : (
      img
    );
  }
  return (
    <span className={cn('flex shrink-0 items-center justify-center bg-muted text-muted-foreground', className)}>
      <PackageSearch className={cn('size-4', iconClassName)} aria-hidden />
    </span>
  );
}

/**
 * One attribute value option: compact (about 32px tall, tight vertical padding
 * and compact text) with its own swatch when — and only when — an image is
 * attached to that exact product attribute value. A value without an image
 * renders with no swatch at all; a picture is never borrowed from a variant
 * that happens to carry the same value.
 */
export function AttributeValueOption({
  value,
  picked,
  reachable,
  onSelect,
  ariaLabel,
}: {
  value: PickerAxisValue;
  picked: boolean;
  /** False when no active variant carries this value, so it cannot be chosen. */
  reachable: boolean;
  onSelect: () => void;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      disabled={!reachable}
      aria-pressed={picked}
      aria-label={ariaLabel}
      onClick={onSelect}
      data-attribute-value-option=""
      className={cn(
        'inline-flex min-h-8 max-w-full items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs leading-tight font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        picked ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:border-primary/35 hover:bg-primary/[0.04]',
        !reachable && 'cursor-not-allowed opacity-40',
      )}
    >
      {value.imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img loading="lazy" decoding="async" src={value.imageUrl} alt="" data-testid="attribute-value-swatch" data-attribute-value-swatch="" className="size-4 shrink-0 rounded-full border object-cover" />
      ) : null}
      <span className="break-words">{value.value}</span>
    </button>
  );
}

/**
 * A descriptive (non-selectable) attribute value. It carries the same swatch
 * rule as the selectable options: only the image attached to that exact value.
 */
export function AttributeValueChip({ value }: { value: PickerAxisValue }) {
  return (
    <span
      data-attribute-value-chip=""
      className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-full border bg-muted/40 px-2.5 py-0.5 text-xs leading-tight break-words"
    >
      {value.imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img loading="lazy" decoding="async" src={value.imageUrl} alt="" data-testid="attribute-value-swatch" data-attribute-value-swatch="" className="size-4 shrink-0 rounded-full border object-cover" />
      ) : null}
      {value.value}
    </span>
  );
}

/**
 * Quantity control for one selected item: compact ~32px steppers around a
 * narrow, fixed-width figure, applied the same way in both layouts.
 */
export function PickerQuantityControl({
  sku,
  quantity,
  onDecrease,
  onIncrease,
  onRemove,
}: {
  sku: string;
  quantity: number;
  onDecrease: () => void;
  onIncrease: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <Button type="button" size="icon-sm" variant="outline" className={COMPACT_ICON_ACTION_CLASS} onClick={onDecrease} aria-label={`Decrease ${sku}`}>
        <Minus className="size-3.5" />
      </Button>
      <span data-quantity-figure="" className="w-8 text-center text-xs tabular-nums">
        {quantity}
      </span>
      <Button type="button" size="icon-sm" variant="outline" className={COMPACT_ICON_ACTION_CLASS} onClick={onIncrease} aria-label={`Increase ${sku}`}>
        <Plus className="size-3.5" />
      </Button>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className={cn(COMPACT_ICON_ACTION_CLASS, 'text-muted-foreground hover:text-destructive')}
        onClick={onRemove}
        aria-label={`Remove ${sku}`}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );
}

/**
 * One selected item in the picker's "Selected items" list.
 *
 * The variant SKU is the line's identifier here — the product title and the
 * attribute chips are deliberately not repeated, because the SKU already names
 * the exact variant. The product title is untouched in the order-line data and
 * snapshots elsewhere in the application. `indicator` is the caller's own
 * availability/status badge, which each layout already reported.
 */
export function PickerSelectedLine({
  line,
  indicator,
  onDecrease,
  onIncrease,
  onRemove,
}: {
  line: { variantId: string; sku: string; imageUrl: string | null; quantity: number };
  indicator?: React.ReactNode;
  onDecrease: () => void;
  onIncrease: () => void;
  onRemove: () => void;
}) {
  return (
    <div data-testid="order-picker-selected-line" data-sku={line.sku} className="flex min-w-0 items-center gap-2 rounded-xl border border-border/80 bg-background p-2">
      <PickerProductImage src={line.imageUrl} alt="" className="size-12 shrink-0 rounded border sm:size-14" />
      <div className="min-w-0 flex-1">
        <p data-testid="order-picker-selected-sku" className="break-all font-mono text-xs font-medium">
          {line.sku}
        </p>
        {indicator ? <p className="flex flex-wrap items-center gap-1">{indicator}</p> : null}
      </div>
      <PickerQuantityControl sku={line.sku} quantity={line.quantity} onDecrease={onDecrease} onIncrease={onIncrease} onRemove={onRemove} />
    </div>
  );
}
