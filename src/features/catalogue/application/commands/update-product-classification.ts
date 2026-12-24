import 'server-only';

import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { ValidationError } from '@/lib/errors';

import type { UpdateProductClassificationInput } from '@/features/catalogue/schemas/catalogue.schema';
import { replaceTags } from './update-product';
import { pruneCategoryAttributesForCategory } from './product-details-sync';
import { bumpProductVersion, loadProductForQuickEdit } from './quick-edit';
import type { SessionUser } from '@/lib/auth/session';

/** Category, brand, featured flag and merchandising tags. */
export async function updateProductClassification(
  user: SessionUser,
  input: UpdateProductClassificationInput,
): Promise<{ id: string }> {
  await withTransaction(async (tx) => {
    const product = await loadProductForQuickEdit(tx, input.productId);
    if (input.categoryId) {
      const category = await tx.category.findUnique({ where: { id: input.categoryId }, select: { id: true, isActive: true } });
      if (!category || !category.isActive) throw new ValidationError('Choose an active category.', { categoryId: ['Choose an active category'] });
    }
    if (input.brandId) {
      const brand = await tx.brand.findUnique({ where: { id: input.brandId }, select: { id: true } });
      if (!brand) throw new ValidationError('Brand not found.', { brandId: ['Brand not found'] });
    }

    await tx.product.update({
      where: { id: product.id },
      data: {
        ...(input.categoryId ? { categoryId: input.categoryId } : {}),
        ...(input.brandId !== undefined ? { brandId: input.brandId || null } : {}),
        ...(input.isFeatured !== undefined ? { isFeatured: input.isFeatured } : {}),
      },
    });
    // Moving to another category invalidates values of the old category's
    // attribute definitions — they are removed, never left dangling.
    if (input.categoryId) await pruneCategoryAttributesForCategory(tx, product.id, input.categoryId);
    if (input.tags !== undefined) await replaceTags(tx, product.id, input.tags.map((tag) => tag.label));
    await bumpProductVersion(tx, product.id);
    await recordActivity(tx, user, {
      module: 'products',
      action: 'CLASSIFICATION_UPDATED',
      entityType: 'Product',
      entityId: product.id,
      entityRef: product.baseSku,
      afterData: { categoryId: input.categoryId ?? null, brandId: input.brandId ?? null, isFeatured: input.isFeatured ?? null },
      reason: input.reason,
    });
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: input.productId };
}
