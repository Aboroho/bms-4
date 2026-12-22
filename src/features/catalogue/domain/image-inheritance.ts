import type { Prisma } from '@prisma/client';
import { can } from '@/lib/auth/authorize';

/**
 * Image inheritance for variants and stock items.
 *
 * A sellable item shows, in this order:
 *   1. its own image, when someone set one on the variant;
 *   2. otherwise the photo of one of its attribute values — a photo of "Red"
 *      beats a generic shot of the product;
 *   3. otherwise the product's primary image.
 *
 * Step 2 is intentionally product-specific. A variant can combine several
 * attributes that both carry photos (Colour + Material), and which one wins is
 * decided by the *product's* attribute image priority — never by the global
 * attribute order. Changing "Material" in the catalogue therefore cannot
 * silently re-pick photos for products that already ordered their attributes.
 *
 * Only attributes flagged `supportsImages` take part: "Size" never contributes
 * a photo even if someone once stored one against a size value.
 *
 * The rules live here, in one module, because they are applied in several
 * places that must not drift apart: what a variant renders, what the product
 * pickers offer, what is written to the stock item, and what the ecommerce API
 * publishes.
 */

/** One attribute-value photo together with the attribute it belongs to. */
export type AttributeImageCandidate = {
  attributeValueId: string;
  imageUrl: string | null;
  /** Human name of the attribute, used to explain where a photo came from. */
  attributeName?: string;
  /** Value text ("Red"), used in the explanation. */
  value?: string;
};

export type VariantImageSource = 'variant' | 'attribute' | 'product' | 'none';

export type ResolvedVariantImage = {
  url: string | null;
  source: VariantImageSource;
  /** Set when `source === 'attribute'`, e.g. "Colour". */
  attributeName?: string;
  /** Set when `source === 'attribute'`, e.g. "Red". */
  value?: string;
};

/** Cleans a stored URL, treating blank strings as "no image". */
export function cleanImageUrl(value: string | null | undefined): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? trimmed : null;
}

/**
 * The image a variant should show, with an explanation of where it came from.
 *
 * `candidates` must already be ordered by the product's image priority (see
 * {@link attributeImageCandidates}); the first candidate whose value the variant
 * actually uses wins.
 */
export function resolveVariantImageDetailed(input: {
  variantImage?: string | null;
  attributeValueIds?: readonly string[];
  candidates?: readonly AttributeImageCandidate[];
  productImage?: string | null;
}): ResolvedVariantImage {
  const own = cleanImageUrl(input.variantImage);
  if (own) return { url: own, source: 'variant' };

  const used = new Set(input.attributeValueIds ?? []);
  for (const candidate of input.candidates ?? []) {
    if (used.size > 0 && !used.has(candidate.attributeValueId)) continue;
    const url = cleanImageUrl(candidate.imageUrl);
    if (!url) continue;
    return {
      url,
      source: 'attribute',
      attributeName: candidate.attributeName,
      value: candidate.value,
    };
  }

  const product = cleanImageUrl(input.productImage);
  if (product) return { url: product, source: 'product' };
  return { url: null, source: 'none' };
}

/**
 * The image a variant should show.
 *
 * Backwards-compatible wrapper around {@link resolveVariantImageDetailed} for
 * callers that only need the URL. `attributeImages` may be a priority-ordered
 * lookup (a Map keeps insertion order) or a plain record.
 */
export function resolveVariantImage(input: {
  variantImage?: string | null;
  attributeValueIds?: readonly string[];
  attributeImages?: ReadonlyMap<string, string | null> | Record<string, string | null>;
  candidates?: readonly AttributeImageCandidate[];
  productImage?: string | null;
}): string | null {
  return resolveVariantImageDetailed({
    variantImage: input.variantImage,
    attributeValueIds: input.attributeValueIds,
    candidates: input.candidates ?? candidatesFromLookup(input.attributeImages),
    productImage: input.productImage,
  }).url;
}

function candidatesFromLookup(
  lookup: ReadonlyMap<string, string | null> | Record<string, string | null> | undefined,
): AttributeImageCandidate[] {
  if (!lookup) return [];
  const entries = lookup instanceof Map ? [...lookup.entries()] : Object.entries(lookup);
  return entries.map(([attributeValueId, imageUrl]) => ({ attributeValueId, imageUrl }));
}

/**
 * Resolves a stock item's image while keeping older saved stock-item photos
 * usable. New variant images follow variant -> attribute value -> product; only
 * when that whole chain is empty do we consult the legacy stock-item image. A
 * non-variant stock item keeps its historic stock-item -> product priority.
 */
export function resolveStockItemImage(input: {
  stockItemImage?: string | null;
  variant?: { imageUrl?: string | null; attributeValueIds?: readonly string[] } | null;
  attributeImages?: ReadonlyMap<string, string | null> | Record<string, string | null>;
  candidates?: readonly AttributeImageCandidate[];
  productImage?: string | null;
}): string | null {
  const stockItemImage = cleanImageUrl(input.stockItemImage);
  if (!input.variant) return stockItemImage ?? cleanImageUrl(input.productImage);
  return (
    resolveVariantImage({
      variantImage: input.variant.imageUrl,
      attributeValueIds: input.variant.attributeValueIds,
      attributeImages: input.attributeImages,
      candidates: input.candidates,
      productImage: input.productImage,
    }) ?? stockItemImage
  );
}

/**
 * Flattens product attribute rows into priority-ordered image candidates.
 *
 * Rows are ordered by the product's own `imagePriority`, so this is the single
 * place that decides which attribute wins. Attributes without image support are
 * dropped: their values can still exist, they just never supply a photo.
 */
export function attributeImageCandidates(
  attributes: ReadonlyArray<{
    imagePriority?: number | null;
    attribute?: { name?: string; supportsImages?: boolean } | null;
    values: Array<{ attributeValueId: string; imageUrl: string | null; attributeValue?: { value?: string } | null }>;
  }>,
): AttributeImageCandidate[] {
  return [...attributes]
    .filter((attribute) => attribute.attribute?.supportsImages !== false)
    .sort((left, right) => (left.imagePriority ?? 0) - (right.imagePriority ?? 0))
    .flatMap((attribute) =>
      attribute.values.map((value) => ({
        attributeValueId: value.attributeValueId,
        imageUrl: value.imageUrl,
        attributeName: attribute.attribute?.name,
        value: value.attributeValue?.value,
      })),
    );
}

/** Lookup form of {@link attributeImageCandidates}, preserving priority order. */
export function attributeImageMap(
  attributes: ReadonlyArray<{
    imagePriority?: number | null;
    attribute?: { name?: string; supportsImages?: boolean } | null;
    values: Array<{ attributeValueId: string; imageUrl: string | null }>;
  }>,
): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const candidate of attributeImageCandidates(attributes)) {
    map.set(candidate.attributeValueId, candidate.imageUrl);
  }
  return map;
}

/**
 * Product-attribute selection that carries the value image, the attribute's
 * image capability and the product-specific priority. Spread into a Prisma
 * `select` for `product.attributes` so every caller reads the chain the same
 * way.
 */
export const PRODUCT_ATTRIBUTE_IMAGE_SELECT = {
  attributeId: true,
  imagePriority: true,
  attribute: { select: { name: true, supportsImages: true } },
  values: {
    select: {
      attributeValueId: true,
      imageUrl: true,
      attributeValue: { select: { value: true, position: true } },
    },
  },
} satisfies Prisma.ProductAttributeSelect;

/** The same selection, ordered for image resolution. */
export const PRODUCT_ATTRIBUTE_IMAGE_ORDER = [
  { imagePriority: 'asc' },
  { attributeId: 'asc' },
] satisfies Prisma.ProductAttributeOrderByWithRelationInput[];
