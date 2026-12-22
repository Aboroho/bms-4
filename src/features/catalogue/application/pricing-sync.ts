import 'server-only';

import { Prisma } from '@prisma/client';
import { type Tx } from '@/lib/db';
import {
  PRODUCT_ATTRIBUTE_IMAGE_SELECT,
  attributeImageCandidates,
  resolveVariantImageDetailed,
} from '@/features/catalogue/domain/image-inheritance';
import { resolveEffectivePricing } from '@/features/catalogue/domain/pricing';
import { can } from '@/lib/auth/authorize';

/**
 * Keeps the `StockItem` projections in step with the authoritative product and
 * variant rows.
 *
 * A stock item stores prices and an image because orders, purchases, price tags
 * and the storefront need them without joining the product on every read — but
 * they are projections, and any command that changes a price or an image must
 * call this inside its transaction so the two can never disagree. The command
 * layer therefore never writes `StockItem.sellingPrice` by hand.
 */
export async function syncStockItemProjections(
  tx: Tx,
  productId: string,
  options: { variantIds?: string[]; includeImage?: boolean } = {},
): Promise<void> {
  const product = await tx.product.findUnique({
    where: { id: productId },
    select: {
      sellingPrice: true,
      discountPrice: true,
      primaryImage: true,
      attributes: { orderBy: [{ imagePriority: 'asc' }, { attributeId: 'asc' }], select: PRODUCT_ATTRIBUTE_IMAGE_SELECT },
      variants: {
        where: options.variantIds ? { id: { in: options.variantIds } } : undefined,
        select: {
          id: true,
          sellingPrice: true,
          discountPrice: true,
          discountDisabled: true,
          imageUrl: true,
          attributes: { select: { attributeValueId: true } },
          stockItem: { select: { id: true, imageUrl: true, sellingPrice: true, discountPrice: true, listPrice: true } },
        },
      },
      // Only the implicit stock item of a regular product; variant items are
      // reached through `variants[].stockItem`. Selecting variant items here used
      // to re-apply product pricing and the product image on top of a variant's
      // own projection.
      stockItems: { where: { variantId: null }, select: { id: true, variantId: true } },
    },
  });
  if (!product) return;

  const candidates = attributeImageCandidates(product.attributes);
  const updates: Array<{ id: string; data: Prisma.StockItemUpdateInput }> = [];

  for (const variant of product.variants) {
    if (!variant.stockItem) continue;
    const pricing = resolveEffectivePricing(product, variant);
    const data: Prisma.StockItemUpdateInput = {
      listPrice: pricing.listPrice,
      sellingPrice: pricing.sellingPrice,
      discountPrice: pricing.discountPrice ?? null,
    };
    if (options.includeImage !== false) {
      const image = resolveVariantImageDetailed({
        variantImage: variant.imageUrl,
        attributeValueIds: variant.attributes.map((attribute) => attribute.attributeValueId),
        candidates,
        productImage: product.primaryImage,
      });
      /*
       * Only overwrite when the ladder produced a photo. A stock item may still
       * carry a legacy image from before attribute photos existed, and that is
       * the documented last resort — writing null here would erase it.
       */
      if (image.url) data.imageUrl = image.url;
      else if (!variant.stockItem.imageUrl) data.imageUrl = null;
    }
    updates.push({ id: variant.stockItem.id, data });
  }

  // Regular products have exactly one stock item and no variant overrides.
  for (const item of product.stockItems) {
    const pricing = resolveEffectivePricing(product, null);
    updates.push({
      id: item.id,
      data: {
        listPrice: pricing.listPrice,
        sellingPrice: pricing.sellingPrice,
        discountPrice: pricing.discountPrice ?? null,
        // A regular product's only photo source is the product image. Without one
        // the existing stock-item image (if any) is left alone.
        ...(options.includeImage !== false && product.primaryImage ? { imageUrl: product.primaryImage } : {}),
      },
    });
  }

  for (const update of updates) {
    await tx.stockItem.update({ where: { id: update.id }, data: update.data });
  }
}

/**
 * The image a variant resolves to, for callers that need an explanation as well
 * as a URL (the product form and the quick image editor).
 */
export async function resolveProductVariantImage(
  tx: Tx,
  productId: string,
  variantId: string,
): Promise<{ url: string | null; source: string; attributeName?: string; value?: string }> {
  const product = await tx.product.findUniqueOrThrow({
    where: { id: productId },
    select: {
      primaryImage: true,
      attributes: { orderBy: [{ imagePriority: 'asc' }, { attributeId: 'asc' }], select: PRODUCT_ATTRIBUTE_IMAGE_SELECT },
      variants: {
        where: { id: variantId },
        select: { imageUrl: true, attributes: { select: { attributeValueId: true } } },
        take: 1,
      },
    },
  });
  const variant = product.variants[0];
  return resolveVariantImageDetailed({
    variantImage: variant?.imageUrl,
    attributeValueIds: variant?.attributes.map((attribute) => attribute.attributeValueId) ?? [],
    candidates: attributeImageCandidates(product.attributes),
    productImage: product.primaryImage,
  });
}

/** Rounds a money value for comparison without losing the Decimal type. */
export function sameMoney(left: Prisma.Decimal | null | undefined, right: Prisma.Decimal | null | undefined): boolean {
  if (!left && !right) return true;
  if (!left || !right) return false;
  return left.equals(right);
}
