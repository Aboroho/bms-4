import 'server-only';

import { Prisma } from '@prisma/client';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { slugifyProductTitle } from '@/features/catalogue/domain/slug';
import { withTransaction } from '@/lib/db-utils';
import { isBarcodeUniqueConflict } from '@/lib/barcode';
import { ConflictError, NotFoundError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { decOrNull } from '@/lib/money';
import { DEFAULT_VARIANT_LABEL } from '@/features/catalogue/domain/constants';
import { resolveEffectivePricing } from '@/features/catalogue/domain/pricing';
import { canEditCosts } from '../../domain/policies/cost-visibility.policy';
import { nextSellableBarcode, translateProductError, uniqueSlug } from './create-product';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Duplicates a product into a brand-new catalogue record.
 *
 * What IS copied: the catalogue information — title, both descriptions (rich
 * content, sanitized HTML and their plain-text projections), category, brand,
 * pricing, primary image and gallery, attributes with their value images,
 * variants (settings, prices, thresholds, images), specifications, tags, size
 * guide, SEO/social metadata and the customer-facing product details.
 *
 * What is NEVER copied: identifiers and transactional records. Fresh ids and
 * relationships are created everywhere; stock quantities, inventory balances,
 * stock movements, order/purchase/transfer links and every other transactional
 * record stay with the source. Product and variant barcodes are NEVER copied —
 * new ones come from the existing server-side barcode generation. Variant SKUs
 * are regenerated from the new product SKU so nothing can conflict.
 *
 * The duplicate is always created INACTIVE (the existing RecordStatus
 * mechanism) so it cannot leak into orders, stock workflows or the public
 * catalogue before someone reviews and activates it.
 */
export async function duplicateProduct(user: SessionUser, productId: string): Promise<{ id: string }> {
  const mayEditCosts = canEditCosts(user);

  try {
    const result = await (async () => {
      let lastBarcodeError: unknown;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          return await withTransaction(async (tx) => {
            const source = await tx.product.findUnique({
              where: { id: productId },
              include: {
                images: { orderBy: { position: 'asc' } },
                specifications: { orderBy: { position: 'asc' } },
                tags: true,
                categoryAttributes: true,
                attributes: { include: { values: true } },
                variants: {
                  orderBy: { position: 'asc' },
                  include: { attributes: true, stockItem: { select: { currentCost: true, imageUrl: true, lowStockThreshold: true } } },
                },
                stockItems: { where: { variantId: null }, select: { currentCost: true, imageUrl: true, lowStockThreshold: true } },
              },
            });
            if (!source) throw new NotFoundError('Product');

            // New unique SKU derived from the source SKU: SOURCE-COPY, then
            // SOURCE-COPY2, SOURCE-COPY3 ... Uniqueness is checked against all
            // three SKU columns (product, variant and stock item).
            const baseSku = await nextDuplicateSku(tx, source.baseSku);
            // Unique slug generated from the title, same rule as creation.
            const slug = await uniqueSlug(tx, slugifyProductTitle(source.title));

            const product = await tx.product.create({
              data: {
                title: source.title,
                slug,
                baseSku,
                productType: source.productType,
                categoryId: source.categoryId,
                brandId: source.brandId,
                shortDescription: source.shortDescription,
                shortDescriptionContent: (source.shortDescriptionContent ?? Prisma.DbNull) as Prisma.InputJsonValue | typeof Prisma.DbNull,
                shortDescriptionHtml: source.shortDescriptionHtml,
                description: source.description,
                descriptionContent: (source.descriptionContent ?? Prisma.DbNull) as Prisma.InputJsonValue | typeof Prisma.DbNull,
                descriptionHtml: source.descriptionHtml,
                // A duplicate is ALWAYS inactive until someone activates it.
                status: 'INACTIVE',
                isFeatured: source.isFeatured,
                sellingPrice: source.sellingPrice,
                discountPrice: source.discountPrice,
                lowStockThreshold: source.lowStockThreshold,
                seoTitle: source.seoTitle,
                seoDescription: source.seoDescription,
                socialTitle: source.socialTitle,
                socialDescription: source.socialDescription,
                socialImage: source.socialImage,
                primaryImage: source.primaryImage,
                weightGrams: source.weightGrams,
                productLengthMm: source.productLengthMm,
                productWidthMm: source.productWidthMm,
                productHeightMm: source.productHeightMm,
                capacityMl: source.capacityMl,
                strapDropMm: source.strapDropMm,
                countryOfOrigin: source.countryOfOrigin,
                warrantyMonths: source.warrantyMonths,
                warrantyDetails: source.warrantyDetails,
                sizeGuideOverride: (source.sizeGuideOverride ?? Prisma.DbNull) as Prisma.InputJsonValue | typeof Prisma.DbNull,
                metadata: (source.metadata ?? Prisma.DbNull) as Prisma.InputJsonValue | typeof Prisma.DbNull,
              },
              select: { id: true, title: true, baseSku: true, productType: true },
            });

            if (source.images.length > 0) {
              await tx.productImage.createMany({
                data: source.images.map((image, index) => ({ productId: product.id, url: image.url, alt: image.alt, position: index })),
              });
            }
            if (source.specifications.length > 0) {
              await tx.productSpecification.createMany({
                data: source.specifications.map((specification, index) => ({
                  productId: product.id,
                  label: specification.label,
                  value: specification.value,
                  position: index,
                })),
              });
            }
            if (source.tags.length > 0) {
              await tx.productTag.createMany({ data: source.tags.map((tag) => ({ productId: product.id, label: tag.label })) });
            }
            if (source.categoryAttributes.length > 0) {
              await tx.productCategoryAttribute.createMany({
                data: source.categoryAttributes.map((entry) => ({
                  productId: product.id,
                  categoryAttributeId: entry.categoryAttributeId,
                  optionId: entry.optionId,
                  value: entry.value,
                })),
              });
            }

            // Attribute axes with their per-value images (fresh rows, same links).
            for (const attribute of source.attributes) {
              const row = await tx.productAttribute.create({
                data: { productId: product.id, attributeId: attribute.attributeId, imagePriority: attribute.imagePriority },
                select: { id: true },
              });
              if (attribute.values.length > 0) {
                await tx.productAttributeValue.createMany({
                  data: attribute.values.map((value) => ({
                    productAttributeId: row.id,
                    attributeValueId: value.attributeValueId,
                    imageUrl: value.imageUrl,
                  })),
                });
              }
            }

            if (source.productType === 'REGULAR') {
              const sourceItem = source.stockItems[0];
              // Barcodes are never copied — a fresh one comes from the existing
              // server-side generator. No balances or movements are created.
              const barcode = await nextSellableBarcode(tx);
              await tx.stockItem.create({
                data: {
                  sku: baseSku,
                  barcode,
                  productId: product.id,
                  title: source.title,
                  variantLabel: null,
                  listPrice: source.sellingPrice,
                  sellingPrice: source.sellingPrice,
                  discountPrice: source.discountPrice,
                  imageUrl: sourceItem?.imageUrl ?? source.primaryImage ?? null,
                  // Inactive product: its sellable item starts deactivated too,
                  // mirroring the archive lifecycle. Activation re-enables it.
                  isActive: false,
                  lowStockThreshold: sourceItem?.lowStockThreshold ?? source.lowStockThreshold ?? null,
                  currentCost: mayEditCosts ? (sourceItem?.currentCost ?? null) : null,
                },
              });
            } else {
              const takenSkus = new Set<string>([baseSku]);
              for (const [index, sourceVariant] of source.variants.entries()) {
                // Variant SKUs are regenerated from the NEW product SKU and the
                // variant's combination label — never copied — so a duplicate
                // can never collide with the source's (or any) SKUs.
                const sku = await nextDuplicateVariantSku(tx, baseSku, sourceVariant.label, index, takenSkus);
                takenSkus.add(sku);
                const barcode = await nextSellableBarcode(tx);
                const variant = await tx.productVariant.create({
                  data: {
                    productId: product.id,
                    sku,
                    barcode,
                    label: sourceVariant.label,
                    sellingPrice: sourceVariant.sellingPrice,
                    discountPrice: sourceVariant.discountDisabled ? null : sourceVariant.discountPrice,
                    discountDisabled: sourceVariant.discountDisabled,
                    lowStockThreshold: sourceVariant.lowStockThreshold,
                    imageUrl: sourceVariant.imageUrl,
                    isActive: sourceVariant.isActive,
                    position: index,
                    metadata: (sourceVariant.metadata ?? Prisma.DbNull) as Prisma.InputJsonValue | typeof Prisma.DbNull,
                  },
                  select: { id: true },
                });
                for (const link of sourceVariant.attributes) {
                  await tx.productVariantAttribute.create({
                    data: { variantId: variant.id, attributeId: link.attributeId, attributeValueId: link.attributeValueId },
                  });
                }
                const pricing = resolveEffectivePricing(
                  { sellingPrice: source.sellingPrice, discountPrice: source.discountPrice },
                  { sellingPrice: sourceVariant.sellingPrice, discountPrice: sourceVariant.discountPrice, discountDisabled: sourceVariant.discountDisabled },
                );
                await tx.stockItem.create({
                  data: {
                    sku,
                    barcode,
                    productId: product.id,
                    variantId: variant.id,
                    title: source.title,
                    variantLabel: sourceVariant.label === DEFAULT_VARIANT_LABEL ? null : sourceVariant.label,
                    listPrice: pricing.listPrice,
                    sellingPrice: pricing.sellingPrice,
                    discountPrice: pricing.discountPrice,
                    imageUrl: sourceVariant.stockItem?.imageUrl ?? sourceVariant.imageUrl ?? source.primaryImage ?? null,
                    isActive: false,
                    lowStockThreshold: sourceVariant.stockItem?.lowStockThreshold ?? sourceVariant.lowStockThreshold ?? source.lowStockThreshold ?? null,
                    currentCost: mayEditCosts ? (sourceVariant.stockItem?.currentCost ?? null) : null,
                  },
                });
              }
            }

            await recordActivity(tx, user, {
              module: 'products',
              action: 'PRODUCT_DUPLICATED',
              entityType: 'Product',
              entityId: product.id,
              entityRef: product.baseSku,
              afterData: { sourceProductId: source.id, sourceSku: source.baseSku, title: product.title },
            });
            return { id: product.id };
          });
        } catch (e) {
          lastBarcodeError = e;
          if (!isBarcodeUniqueConflict(e) || attempt === 4) throw e;
          // Barcode collision (rare race) — sequence advanced; retry with a fresh allocation.
        }
      }
      throw lastBarcodeError;
    })();
    await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
    return result;
  } catch (error) {
    if (error instanceof ConflictError || error instanceof NotFoundError) throw error;
    throw translateProductError(error, productId);
  }
}

/** True when any of the three SKU columns already uses this value. */
async function skuTaken(tx: Prisma.TransactionClient, sku: string): Promise<boolean> {
  const [product, variant, stockItem] = await Promise.all([
    tx.product.findFirst({ where: { baseSku: sku }, select: { id: true } }),
    tx.productVariant.findFirst({ where: { sku }, select: { id: true } }),
    tx.stockItem.findFirst({ where: { sku }, select: { id: true } }),
  ]);
  return Boolean(product || variant || stockItem);
}

/** SOURCE-COPY, SOURCE-COPY2, SOURCE-COPY3 ... — the first globally unused one. */
async function nextDuplicateSku(tx: Prisma.TransactionClient, sourceSku: string): Promise<string> {
  const root = `${sourceSku}-COPY`.slice(0, 74);
  for (let counter = 1; ; counter += 1) {
    const candidate = counter === 1 ? root : `${root}${counter}`;
    if (!(await skuTaken(tx, candidate))) return candidate;
  }
}

/**
 * A variant SKU regenerated from the new product SKU and the variant's
 * combination label ("Red / Large" -> NEWBASE-RED-LARGE), with an incremental
 * suffix when needed so the result is unique across every SKU column.
 */
async function nextDuplicateVariantSku(
  tx: Prisma.TransactionClient,
  baseSku: string,
  label: string,
  index: number,
  taken: ReadonlySet<string>,
): Promise<string> {
  const parts =
    label && label !== DEFAULT_VARIANT_LABEL
      ? label
          .split('/')
          .map((part) => part.trim().toUpperCase().replace(/[^A-Z0-9]+/g, ''))
          .filter(Boolean)
          .join('-')
      : '';
  const root = (parts ? `${baseSku}-${parts}` : `${baseSku}-${index + 1}`).slice(0, 74);
  for (let counter = 1; ; counter += 1) {
    const candidate = counter === 1 ? root : `${root}-${counter}`;
    if (!taken.has(candidate) && !(await skuTaken(tx, candidate))) return candidate;
  }
}
