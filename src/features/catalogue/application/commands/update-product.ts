import 'server-only';
import { Prisma } from '@prisma/client';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { slugifyProductTitle } from '@/features/catalogue/domain/slug';
import { withTransaction } from '@/lib/db-utils';
import { isBarcodeUniqueConflict } from '@/lib/barcode';
import { DomainError, NotFoundError, ValidationError, VersionConflictError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { decOrNull } from '@/lib/money';
import type { UpdateProductInput } from '@/features/catalogue/schemas/catalogue.schema';
import { normalizeProductMedia } from '@/features/catalogue/domain/media';
import { buildProductDetailsData, pruneCategoryAttributesForCategory, syncProductCategoryAttributes } from './product-details-sync';

import { nextSellableBarcode, translateProductError, uniqueSlug, uniqueTags } from './create-product';
import { syncStockItemProjections } from '../pricing-sync';
import { canEditCosts } from '../../domain/policies/cost-visibility.policy';
import { assertProductType, ensureRegularStockItem, syncProductAttributes, syncVariants } from './variant-sync';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Saves the whole product form.
 *
 * This is the only command that may touch every field at once, and it is
 * deliberately version-checked: a focused quick action bumps `version` too, so an
 * old form payload cannot quietly undo a price change made from the detail page.
 */
export async function updateProduct(user: SessionUser, input: UpdateProductInput): Promise<{ id: string }> {
  const mayEditCosts = canEditCosts(user);
  if (!mayEditCosts && input.variants.some((variant) => (variant.cost ?? null) !== null)) {
    throw new DomainError('You do not have permission to set the unit cost.', 'FORBIDDEN');
  }

  try {
    await (async () => {
      let lastBarcodeError: unknown;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try {
          return await withTransaction(async (tx) => {
            const current = await tx.product.findUnique({
              where: { id: input.productId },
              select: {
                id: true,
                version: true,
                productType: true,
                title: true,
                slug: true,
                categoryId: true,
                primaryImage: true,
                stockItems: { where: { variantId: null }, select: { id: true } },
              },
            });
            if (!current) throw new NotFoundError('Product');
            if (current.version !== input.expectedVersion) throw new VersionConflictError('product');
            assertProductType(current.productType, input.productType);

            const category = await tx.category.findUnique({ where: { id: input.categoryId }, select: { id: true, isActive: true } });
            if (!category || !category.isActive) throw new ValidationError('Choose an active category.', { categoryId: ['Choose an active category'] });
            if (input.preferredSupplierId) await assertSupplier(tx, input.preferredSupplierId);

            const nextSlug =
              input.slug && input.slug !== current.slug ? await uniqueSlug(tx, slugifyProductTitle(input.slug)) : undefined;

            /*
             * Primary/gallery rule (domain/media.ts): an explicitly provided
             * primary wins (and is added to the gallery if missing); null is
             * an explicit removal; an absent primary keeps the stored one only
             * while it is still in the gallery. Saving NEVER promotes an
             * arbitrary gallery image to primary.
             */
            const media = normalizeProductMedia({
              primaryImage: input.primaryImage,
              images: input.images,
              previousPrimary: current.primaryImage,
            });
            const detailsData = buildProductDetailsData(input, 'update');

            await tx.product.update({
              where: { id: current.id },
              data: {
                title: input.title,
                ...(nextSlug ? { slug: nextSlug } : {}),
                categoryId: input.categoryId,
                brandId: input.brandId || null,
                shortDescription: input.shortDescription,
                sellingPrice: new Prisma.Decimal(input.sellingPrice),
                discountPrice: decOrNull(input.discountPrice),
                lowStockThreshold: input.lowStockThreshold ?? null,
                isFeatured: input.isFeatured,
                primaryImage: media.primaryImage,
                ...(detailsData as Record<string, unknown>),
                seoTitle: input.seoTitle,
                seoDescription: input.seoDescription,
                socialTitle: input.socialTitle,
                socialDescription: input.socialDescription,
                socialImage: input.socialImage || null,
                unitOfMeasure: input.unitOfMeasure,
                preferredSupplierId: input.preferredSupplierId || null,
                supplierSku: input.supplierSku,
                reorderLevel: input.reorderLevel ?? null,
                reorderQuantity: input.reorderQuantity ?? null,
                leadTimeDays: input.leadTimeDays ?? null,
                shippingWeightGrams: input.shippingWeightGrams ?? null,
                packageLengthMm: input.packageLengthMm ?? null,
                packageWidthMm: input.packageWidthMm ?? null,
                packageHeightMm: input.packageHeightMm ?? null,
                version: { increment: 1 },
              },
            });

            // Gallery order is exactly the submitted order (positions recomputed).
            await tx.productImage.deleteMany({ where: { productId: current.id } });
            if (media.images.length > 0) {
              await tx.productImage.createMany({
                data: media.images.map((image, index) => ({ productId: current.id, url: image.url, alt: image.alt ?? null, position: index })),
              });
            }

            /*
             * Category-scoped product attribute values. When the product moved
             * to another category, values belonging to the old category's
             * definitions are removed — never left dangling against a foreign
             * category. Submitted values are validated against the product's
             * (new) category.
             */
            if (current.categoryId !== input.categoryId) {
              await pruneCategoryAttributesForCategory(tx, current.id, input.categoryId);
            }
            await syncProductCategoryAttributes(tx, current.id, input.categoryId, input.categoryAttributes ?? []);

            await replaceSpecifications(tx, current.id, input.specifications ?? []);
            await replaceTags(tx, current.id, (input.tags ?? []).map((tag) => tag.label));

            /*
             * Attribute axes are synced before the variants, because a variant is only
             * valid if its attribute rows exist. Creating them here (and dropping axes
             * that were removed) also gives attribute-level photos somewhere to live.
             */
            if (input.productType === 'VARIANT') {
              await syncProductAttributes(tx, current.id, input.attributeIds, input.attributeImages ?? [], input.attributePriorities ?? []);
            }

            if (current.productType === 'REGULAR') {
              await ensureRegularStockItem(tx, current.id, {
                sku: input.baseSku,
                title: input.title,
                currentCost: decOrNull(input.baseCost),
                mayEditCosts,
              });
              await syncStockItemProjections(tx, current.id);
            } else {
              await syncVariants(tx, {
                productId: current.id,
                variants: input.variants,
                attributeIds: input.attributeIds,
                mayEditCosts,
              });
            }

            await recordActivity(tx, user, {
              module: 'products',
              action: 'PRODUCT_UPDATED',
              entityType: 'Product',
              entityId: current.id,
              entityRef: input.baseSku,
              beforeData: { title: current.title },
              afterData: { title: input.title, variants: input.variants.length },
            });
            return { id: current.id };
          });
        } catch (e) {
          lastBarcodeError = e;
          if (!isBarcodeUniqueConflict(e) || attempt === 4) throw e;
        }
      }
      throw lastBarcodeError;
    })();
    await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
    return { id: input.productId };
  } catch (error) {
    throw translateProductError(error, input.baseSku);
  }
}

/** Specifications are authored as a list, so they are replaced — positions follow it. */
export async function replaceSpecifications(
  tx: Prisma.TransactionClient,
  productId: string,
  specifications: Array<{ label: string; value: string }>,
): Promise<void> {
  await tx.productSpecification.deleteMany({ where: { productId } });
  const seen = new Set<string>();
  const rows = specifications
    .filter((specification) => {
      const key = specification.label.trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((specification, index) => ({
      productId,
      label: specification.label.trim(),
      value: specification.value.trim(),
      position: index,
    }));
  if (rows.length > 0) await tx.productSpecification.createMany({ data: rows });
}

/** Merchandising tags, de-duplicated case-insensitively and replaced wholesale. */
export async function replaceTags(tx: Prisma.TransactionClient, productId: string, labels: readonly string[]): Promise<void> {
  await tx.productTag.deleteMany({ where: { productId } });
  const tags = uniqueTags(labels);
  if (tags.length > 0) await tx.productTag.createMany({ data: tags.map((label) => ({ productId, label })) });
}

/** A preferred supplier must exist; an inactive one is still a valid historical fact. */
export async function assertSupplier(tx: Prisma.TransactionClient, supplierId: string): Promise<void> {
  const supplier = await tx.supplier.findUnique({ where: { id: supplierId }, select: { id: true } });
  if (!supplier) throw new ValidationError('Supplier not found.', { preferredSupplierId: ['Supplier not found'] });
}

/** Re-exported so `server.ts` and the pricing commands share one barcode source. */
export { nextSellableBarcode };
