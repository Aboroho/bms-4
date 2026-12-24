import 'server-only';

import { Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { ValidationError } from '@/lib/errors';

import type { UpdateProductStockPolicyInput } from '@/features/catalogue/schemas/catalogue.schema';
import { bumpProductVersion, loadProductForQuickEdit } from './quick-edit';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Stock alert: the product's default low-stock threshold and per-variant
 * overrides. (Product-level replenishment/shipping facts were removed; stock
 * management itself is unchanged and keeps reading these thresholds.)
 *
 * A null threshold means "inherit": an item override wins, then the product
 * default, then no warning at all. Clearing an override is therefore a real
 * command, not an absent field — which is why `null` is passed through rather
 * than skipped.
 */
export async function updateProductStockPolicy(user: SessionUser, input: UpdateProductStockPolicyInput): Promise<{ id: string }> {
  await withTransaction(async (tx) => {
    const product = await loadProductForQuickEdit(tx, input.productId);

    if (input.lowStockThreshold !== undefined) {
      await tx.product.update({ where: { id: product.id }, data: { lowStockThreshold: input.lowStockThreshold ?? null } });
    }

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
