import type { Prisma } from '@prisma/client';

/**
 * Image inheritance for variants.
 *
 * A variant shows, in this order:
 *   1. its own image, when someone set one;
 *   2. otherwise the image of one of its attribute values — a photo of "Red"
 *      beats a generic shot of the product;
 *   3. otherwise the product's own image.
 *
 * Step 2 is what makes an attribute photo useful: setting "Red" once covers
 * every Red variant, and a variant-specific photo still wins over it.
 *
 * The rules live here, in one module, because they are applied in three places
 * that must not drift apart: what a variant renders, what the picker offers, and
 * what is written to the variant's stock item.
 */

/** An attribute value id paired with the image attached to it, if any. */
export type AttributeValueImage = { attributeValueId: string; imageUrl: string | null };

/**
 * The image a variant should show, given its own override, the images of the
 * attribute values it is made of, and the product image.
 *
 * `attributeImages` is a lookup of attributeValueId -> imageUrl. When a variant
 * combines several attributes that both have images (Red + Large), the first
 * non-empty one in the order given wins; callers pass them in the product's own
 * attribute order so the result is stable rather than dependent on map order.
 */
export function resolveVariantImage(input: {
  variantImage?: string | null;
  attributeValueIds?: readonly string[];
  attributeImages?: ReadonlyMap<string, string | null> | Record<string, string | null>;
  productImage?: string | null;
}): string | null {
  const own = clean(input.variantImage);
  if (own) return own;

  const lookup = input.attributeImages;
  const valueIds = input.attributeValueIds ?? [];
  if (lookup && valueIds.length > 0) {
    for (const valueId of valueIds) {
      const candidate =
        lookup instanceof Map ? lookup.get(valueId) : (lookup as Record<string, string | null>)[valueId];
      const found = clean(candidate);
      if (found) return found;
    }
  }

  return clean(input.productImage);
}

/**
 * Resolves a stock item's image while keeping older saved stock-item photos
 * usable. New variant images follow variant -> attribute value -> product;
 * only when that whole chain is empty do we consult the legacy stock-item
 * image. A non-variant stock item keeps its historic stock-item -> product
 * priority.
 */
export function resolveStockItemImage(input: {
  stockItemImage?: string | null;
  variant?: { imageUrl?: string | null; attributeValueIds?: readonly string[] } | null;
  attributeImages?: ReadonlyMap<string, string | null> | Record<string, string | null>;
  productImage?: string | null;
}): string | null {
  const stockItemImage = clean(input.stockItemImage);
  if (!input.variant) return stockItemImage ?? clean(input.productImage);
  return resolveVariantImage({
    variantImage: input.variant.imageUrl,
    attributeValueIds: input.variant.attributeValueIds,
    attributeImages: input.attributeImages,
    productImage: input.productImage,
  }) ?? stockItemImage;
}

function clean(value: string | null | undefined): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? trimmed : null;
}

/**
 * Product-attribute `values` selection that also carries the value's image.
 * Spread into a Prisma `select` for `product.attributes` so every caller reads
 * attribute images the same way.
 */
export const PRODUCT_ATTRIBUTE_IMAGE_SELECT = {
  attributeId: true,
  values: {
    select: {
      attributeValueId: true,
      imageUrl: true,
      attributeValue: { select: { value: true, position: true } },
    },
  },
} satisfies Prisma.ProductAttributeSelect;

/** Flattens the selected rows into a lookup usable by {@link resolveVariantImage}. */
export function attributeImageMap(
  attributes: Array<{ values: Array<{ attributeValueId: string; imageUrl: string | null }> }>,
): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const attribute of attributes) {
    for (const value of attribute.values) map.set(value.attributeValueId, value.imageUrl);
  }
  return map;
}
