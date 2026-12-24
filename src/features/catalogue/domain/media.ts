import { DomainError } from '@/lib/errors';
import { MAX_IMAGES_PER_PRODUCT } from './constants';

/**
 * Product media rules — the single place where the relationship between
 * `Product.primaryImage` and the `ProductImage` gallery is decided.
 *
 * Rule: the primary image is ALWAYS a member of the gallery. Saving a product
 * never silently promotes an arbitrary gallery image to primary:
 * - an explicitly provided primary that is missing from the gallery is added
 *   to it (when there is room);
 * - an explicitly provided null primary clears the primary — the product is
 *   then simply without one;
 * - when the caller does not provide a primary (undefined) the previous
 *   primary is kept if it is still in the gallery, otherwise the product is
 *   left without a primary. Never "first gallery image".
 *
 * Gallery order is exactly the submitted array order; entries are deduplicated
 * by URL (first occurrence wins) and capped at MAX_IMAGES_PER_PRODUCT — the
 * same limit enforced by the zod schema and mirrored by the form.
 */

export type ProductImageInput = { url: string; alt?: string | null };

export type NormalizedProductMedia = {
  primaryImage: string | null;
  images: Array<{ url: string; alt: string | null }>;
};

export function normalizeProductMedia(input: {
  /** undefined = caller did not touch the primary; null = explicit removal. */
  primaryImage?: string | null;
  images: ProductImageInput[];
  /** The primary currently stored on the product (update flows only). */
  previousPrimary?: string | null;
  maxImages?: number;
}): NormalizedProductMedia {
  const maxImages = input.maxImages ?? MAX_IMAGES_PER_PRODUCT;
  const primaryProvided = input.primaryImage !== undefined;
  const requestedPrimary = typeof input.primaryImage === 'string' ? input.primaryImage.trim() || null : input.primaryImage ?? null;

  // Dedupe gallery by URL, first occurrence wins; normalize alt text.
  const seen = new Set<string>();
  const images: Array<{ url: string; alt: string | null }> = [];
  for (const image of input.images) {
    const url = image.url.trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const alt = typeof image.alt === 'string' && image.alt.trim() ? image.alt.trim().slice(0, 200) : null;
    images.push({ url, alt });
  }

  let primaryImage: string | null;
  if (primaryProvided) {
    primaryImage = requestedPrimary;
    if (primaryImage && !seen.has(primaryImage)) {
      // The primary must be part of the gallery — add it at the front.
      images.unshift({ url: primaryImage, alt: null });
      seen.add(primaryImage);
    }
  } else {
    // Caller did not touch the primary: keep the stored one only when it is
    // still part of the (possibly reordered/pruned) gallery.
    const previous = input.previousPrimary ?? null;
    primaryImage = previous && seen.has(previous) ? previous : null;
  }

  if (images.length > maxImages) {
    throw new DomainError(`A product may have at most ${maxImages} gallery images.`, 'VALIDATION', {
      fieldErrors: { images: [`A product may have at most ${maxImages} gallery images.`] },
    });
  }
  return { primaryImage, images };
}
