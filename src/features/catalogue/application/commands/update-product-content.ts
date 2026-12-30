import 'server-only';

import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';

import type { UpdateProductContentInput } from '@/features/catalogue/schemas/catalogue.schema';
import { buildRichDescription, buildRichShortDescription, MAX_SHORT_DESCRIPTION_LENGTH } from '@/features/catalogue/domain/rich-content';
import { Prisma } from '@prisma/client';
import { replaceSpecifications, replaceTags } from './update-product';
import { buildProductDetailsData } from './product-details-sync';
import { bumpProductVersion, loadProductForQuickEdit } from './quick-edit';
import type { SessionUser } from '@/lib/auth/session';

/** Descriptions, SEO/social metadata and the structured specification table. */
export async function updateProductContent(user: SessionUser, input: UpdateProductContentInput): Promise<{ id: string }> {
  await withTransaction(async (tx) => {
    const product = await loadProductForQuickEdit(tx, input.productId);

    // Additional-details fields share the full form's builder (absent =
    // untouched, null = cleared). Only the detail keys are picked so the
    // rich-text/plain handling below stays the single source for those.
    const detailsData = buildProductDetailsData(
      {
        description: input.description,
        descriptionContent: input.descriptionContent,
        shortDescription: input.shortDescription,
        shortDescriptionContent: input.shortDescriptionContent,
        weightGrams: input.weightGrams,
        productLengthMm: input.productLengthMm,
        productWidthMm: input.productWidthMm,
        productHeightMm: input.productHeightMm,
        capacityMl: input.capacityMl,
        strapDropMm: input.strapDropMm,
        countryOfOrigin: input.countryOfOrigin,
        warrantyMonths: input.warrantyMonths,
        warrantyDetails: input.warrantyDetails,
        sizeGuideOverride: input.sizeGuideOverride,
      } as unknown as Parameters<typeof buildProductDetailsData>[0],
      'update',
    );
    const detailFields: Record<string, unknown> = {};
    for (const key of [
      'weightGrams',
      'productLengthMm',
      'productWidthMm',
      'productHeightMm',
      'capacityMl',
      'strapDropMm',
      'countryOfOrigin',
      'warrantyMonths',
      'warrantyDetails',
      'sizeGuideOverride',
    ] as const) {
      if (key in detailsData) detailFields[key] = detailsData[key];
    }

    await tx.product.update({
      where: { id: product.id },
      data: {
        ...(detailFields as Prisma.ProductUncheckedUpdateInput),
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.shortDescription !== undefined ? { shortDescription: input.shortDescription } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.shortDescriptionContent !== undefined
          ? input.shortDescriptionContent === null
            ? { shortDescriptionContent: Prisma.DbNull, shortDescriptionHtml: null }
            : (() => {
                const built = buildRichShortDescription(input.shortDescriptionContent);
                return {
                  shortDescriptionContent: built.shortDescriptionContent as Prisma.InputJsonValue,
                  shortDescriptionHtml: built.shortDescriptionHtml,
                  // Keep the plain-text projection (cards, search, public API)
                  // useful when the caller did not send its own string.
                  ...(input.shortDescription === undefined && built.plainText
                    ? { shortDescription: built.plainText.slice(0, MAX_SHORT_DESCRIPTION_LENGTH) }
                    : {}),
                };
              })()
          : {}),
        ...(input.descriptionContent !== undefined
          ? input.descriptionContent === null
            ? { descriptionContent: Prisma.DbNull, descriptionHtml: null }
            : (() => {
                const built = buildRichDescription(input.descriptionContent);
                return {
                  descriptionContent: built.descriptionContent as Prisma.InputJsonValue,
                  descriptionHtml: built.descriptionHtml,
                  // Keep the legacy plain-text column useful when the caller
                  // did not send its own description string.
                  ...(input.description === undefined && built.plainText ? { description: built.plainText } : {}),
                };
              })()
          : {}),
        ...(input.seoTitle !== undefined ? { seoTitle: input.seoTitle } : {}),
        ...(input.seoDescription !== undefined ? { seoDescription: input.seoDescription } : {}),
        ...(input.socialTitle !== undefined ? { socialTitle: input.socialTitle } : {}),
        ...(input.socialDescription !== undefined ? { socialDescription: input.socialDescription } : {}),
        ...(input.socialImage !== undefined ? { socialImage: input.socialImage || null } : {}),
      },
    });
    if (input.specifications !== undefined) await replaceSpecifications(tx, product.id, input.specifications);
    if (input.tags !== undefined) await replaceTags(tx, product.id, input.tags.map((tag) => tag.label));

    // A renamed product renames its stock items' display title too; the SKU and
    // the barcode are identity and never change here.
    if (input.title !== undefined && input.title !== product.title) {
      await tx.stockItem.updateMany({ where: { productId: product.id }, data: { title: input.title } });
    }

    await bumpProductVersion(tx, product.id);
    await recordActivity(tx, user, {
      module: 'products',
      action: 'CONTENT_UPDATED',
      entityType: 'Product',
      entityId: product.id,
      entityRef: product.baseSku,
      afterData: { fields: Object.keys(input).filter((key) => key !== 'productId' && key !== 'reason') },
      reason: input.reason,
    });
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: input.productId };
}
