import 'server-only';

import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { can, requireGlobalPermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { DEFAULT_VARIANT_LABEL } from '@/features/catalogue/domain/constants';
import type { DuplicationSource } from '@/features/catalogue/domain/product-draft';

/**
 * Reads everything needed to *build a duplication draft* in the browser.
 *
 * This replaces the old `duplicateProduct` command, which wrote a second
 * product straight into the database. Nothing is created here — this is a pure
 * read, and the draft itself only ever exists in the browser's storage until
 * the person submits the normal create form.
 *
 * Deliberately NOT selected: inventory balances, movements, reservations,
 * order/purchase/transfer lines, barcodes and any database id of a product,
 * variant or stock item. The only ids returned are the shared catalogue ids
 * (category, brand, attribute definitions) that the create form needs in order
 * to reference the same definitions the source product used.
 */
export async function getProductDuplicationSource(user: SessionUser, productId: string): Promise<DuplicationSource> {
  requireGlobalPermission(user, 'products.create');

  const product = await prisma.product.findUnique({
    where: { id: productId },
    select: {
      id: true,
      title: true,
      slug: true,
      baseSku: true,
      productType: true,
      categoryId: true,
      brandId: true,
      shortDescription: true,
      description: true,
      descriptionContent: true,
      shortDescriptionContent: true,
      sellingPrice: true,
      discountPrice: true,
      lowStockThreshold: true,
      isFeatured: true,
      seoTitle: true,
      seoDescription: true,
      socialTitle: true,
      socialDescription: true,
      socialImage: true,
      primaryImage: true,
      weightGrams: true,
      productLengthMm: true,
      productWidthMm: true,
      productHeightMm: true,
      capacityMl: true,
      strapDropMm: true,
      countryOfOrigin: true,
      warrantyMonths: true,
      warrantyDetails: true,
      sizeGuideOverride: true,
      images: { orderBy: { position: 'asc' }, select: { url: true, alt: true } },
      specifications: { orderBy: { position: 'asc' }, select: { label: true, value: true } },
      tags: { select: { label: true }, orderBy: { label: 'asc' } },
      categoryAttributes: { select: { categoryAttributeId: true, value: true } },
      attributes: {
        orderBy: [{ imagePriority: 'asc' }, { attributeId: 'asc' }],
        select: {
          attributeId: true,
          imagePriority: true,
          values: { select: { attributeValueId: true, imageUrl: true, selected: true } },
        },
      },
      variants: {
        orderBy: { position: 'asc' },
        select: {
          label: true,
          sellingPrice: true,
          discountPrice: true,
          discountDisabled: true,
          lowStockThreshold: true,
          imageUrl: true,
          isActive: true,
          attributes: { select: { attributeId: true, attributeValueId: true } },
          // Only the cost of the variant's own sellable item is carried, and
          // only when the caller may see costs; never its barcode or balance.
          stockItem: { select: { currentCost: true } },
        },
      },
      // The product-level sellable item supplies the cost for a REGULAR
      // product. Quantities, buckets and movements are never selected.
      stockItems: { where: { variantId: null }, select: { currentCost: true } },
    },
  });
  if (!product) throw new NotFoundError('Product');

  const maySeeCosts = user.isSuperAdmin || can(user, 'costs.view');

  return {
    id: product.id,
    title: product.title,
    slug: product.slug,
    baseSku: product.baseSku,
    productType: product.productType,
    categoryId: product.categoryId,
    brandId: product.brandId,
    shortDescription: product.shortDescription,
    description: product.description,
    descriptionContent: product.descriptionContent ?? null,
    shortDescriptionContent: product.shortDescriptionContent ?? null,
    sellingPrice: product.sellingPrice.toString(),
    discountPrice: product.discountPrice?.toString() ?? null,
    lowStockThreshold: product.lowStockThreshold,
    isFeatured: product.isFeatured,
    seoTitle: product.seoTitle,
    seoDescription: product.seoDescription,
    socialTitle: product.socialTitle,
    socialDescription: product.socialDescription,
    socialImage: product.socialImage,
    primaryImage: product.primaryImage,
    weightGrams: product.weightGrams,
    productLengthMm: product.productLengthMm,
    productWidthMm: product.productWidthMm,
    productHeightMm: product.productHeightMm,
    capacityMl: product.capacityMl,
    strapDropMm: product.strapDropMm,
    countryOfOrigin: product.countryOfOrigin,
    warrantyMonths: product.warrantyMonths,
    warrantyDetails: product.warrantyDetails,
    sizeGuideOverride: product.sizeGuideOverride ?? null,
    images: product.images.map((image) => ({ url: image.url, alt: image.alt })),
    specifications: product.specifications.map((specification) => ({ label: specification.label, value: specification.value })),
    tags: product.tags.map((tag) => tag.label),
    attributeIds: product.attributes.map((attribute) => attribute.attributeId),
    attributeValueSelection: Object.fromEntries(
      product.attributes.map((attribute) => [
        attribute.attributeId,
        attribute.values.filter((value) => value.selected).map((value) => value.attributeValueId),
      ]),
    ),
    attributePriorities: Object.fromEntries(product.attributes.map((attribute) => [attribute.attributeId, attribute.imagePriority])),
    attributeImages: Object.fromEntries(
      product.attributes
        .flatMap((attribute) => attribute.values)
        .filter((value) => value.imageUrl)
        .map((value) => [value.attributeValueId, value.imageUrl as string]),
    ),
    categoryAttributeValues: Object.fromEntries(product.categoryAttributes.map((entry) => [entry.categoryAttributeId, entry.value])),
    baseCost: maySeeCosts ? (product.stockItems[0]?.currentCost?.toString() ?? null) : null,
    variants: product.variants.map((variant) => ({
      label: variant.label || DEFAULT_VARIANT_LABEL,
      attributeValueIds: Object.fromEntries(variant.attributes.map((attribute) => [attribute.attributeId, attribute.attributeValueId])),
      sellingPrice: variant.sellingPrice?.toString() ?? null,
      discountPrice: variant.discountPrice?.toString() ?? null,
      discountDisabled: variant.discountDisabled,
      lowStockThreshold: variant.lowStockThreshold,
      cost: maySeeCosts ? (variant.stockItem?.currentCost?.toString() ?? null) : null,
      imageUrl: variant.imageUrl,
      isActive: variant.isActive,
    })),
  };
}
