import 'server-only';

import { Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { ValidationError } from '@/lib/errors';

import type { UpdateProductStockPolicyInput } from '@/features/catalogue/schemas/catalogue.schema';
import { assertSupplier } from './update-product';
import { bumpProductVersion, loadProductForQuickEdit } from './quick-edit';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Low-stock thresholds and the replenishment/shipping facts.
 *
 * A null threshold means "inherit": an item override wins, then the product
 * default, then no warning at all. Clearing an override is therefore a real
 * command, not an absent field — which is why `null` is passed through rather
 * than skipped.
 */
export async function updateProductStockPolicy(user: SessionUser, input: UpdateProductStockPolicyInput): Promise<{ id: string }> {
  await withTransaction(async (tx) => {
    const product = await loadProductForQuickEdit(tx, input.productId);
    if (input.preferredSupplierId) await assertSupplier(tx, input.preferredSupplierId);

    const data: Prisma.ProductUpdateInput = {
      ...(input.lowStockThreshold !== undefined ? { lowStockThreshold: input.lowStockThreshold ?? null } : {}),
      ...(input.unitOfMeasure !== undefined ? { unitOfMeasure: input.unitOfMeasure } : {}),
      ...(input.preferredSupplierId !== undefined ? { preferredSupplier: input.preferredSupplierId ? { connect: { id: input.preferredSupplierId } } : { disconnect: true } } : {}),
      ...(input.supplierSku !== undefined ? { supplierSku: input.supplierSku } : {}),
      ...(input.reorderLevel !== undefined ? { reorderLevel: input.reorderLevel ?? null } : {}),
      ...(input.reorderQuantity !== undefined ? { reorderQuantity: input.reorderQuantity ?? null } : {}),
      ...(input.leadTimeDays !== undefined ? { leadTimeDays: input.leadTimeDays ?? null } : {}),
      ...(input.shippingWeightGrams !== undefined ? { shippingWeightGrams: input.shippingWeightGrams ?? null } : {}),
      ...(input.packageLengthMm !== undefined ? { packageLengthMm: input.packageLengthMm ?? null } : {}),
      ...(input.packageWidthMm !== undefined ? { packageWidthMm: input.packageWidthMm ?? null } : {}),
      ...(input.packageHeightMm !== undefined ? { packageHeightMm: input.packageHeightMm ?? null } : {}),
    };
    await tx.product.update({ where: { id: product.id }, data });

    if (input.variantThresholds && input.variantThresholds.length > 0) {
      const ids = input.variantThresholds.map((entry) => entry.variantId);
      const variants = await tx.productVariant.findMany({ where: { productId: product.id, id: { in: ids } }, select: { id: true } });
      if (variants.length !== ids.length) {
        throw new ValidationError('Select variants of this product only.', { variantThresholds: ['One or more variants are not part of this product'] });
      }
      for (const entry of input.variantThresholds) {
        await tx.productVariant.update({ where: { id: entry.variantId }, data: { lowStockThreshold: entry.lowStockThreshold } });
      }
    }

    await bumpProductVersion(tx, product.id);
    await recordActivity(tx, user, {
      module: 'products',
      action: 'STOCK_POLICY_UPDATED',
      entityType: 'Product',
      entityId: product.id,
      entityRef: product.baseSku,
      afterData: { lowStockThreshold: input.lowStockThreshold ?? null, variantThresholds: input.variantThresholds?.length ?? 0 },
      reason: input.reason,
    });
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: input.productId };
}
