import 'server-only';

import { Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { ValidationError } from '@/lib/errors';
import { decOrNull } from '@/lib/money';

import type { UpdateProductPricingInput } from '@/features/catalogue/schemas/catalogue.schema';
import { syncStockItemProjections, sameMoney } from '../pricing-sync';
import { bumpProductVersion, loadProductForQuickEdit } from './quick-edit';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Changes the product-level selling price and discount.
 *
 * This is the fix for the old "changed the product discount, variants kept the
 * old price" bug: the stock-item projections of *every* variant are re-derived
 * from the product and the variants' own overrides inside the same transaction.
 * Variants that set their own price keep it; variants that set their own
 * discount keep it; variants that deliberately disabled the discount keep that
 * decision.
 */
export async function updateProductPricing(user: SessionUser, input: UpdateProductPricingInput): Promise<{ id: string }> {
  if (input.discountPrice !== null && Number(input.discountPrice) >= Number(input.sellingPrice)) {
    throw new ValidationError('Discount price must be lower than the selling price.', {
      discountPrice: ['Discount price must be lower than the selling price.'],
    });
  }

  await withTransaction(async (tx) => {
    const product = await loadProductForQuickEdit(tx, input.productId, input.expectedVersion);
    const selling = new Prisma.Decimal(input.sellingPrice);
    const discount = decOrNull(input.discountPrice);
    if (!sameMoney(product.sellingPrice, selling) || !sameMoney(product.discountPrice, discount)) {
      await tx.product.update({ where: { id: product.id }, data: { sellingPrice: selling, discountPrice: discount } });
      await syncStockItemProjections(tx, product.id);
      await recordActivity(tx, user, {
        module: 'products',
        action: 'PRICING_UPDATED',
        entityType: 'Product',
        entityId: product.id,
        entityRef: product.baseSku,
        beforeData: { sellingPrice: product.sellingPrice.toString(), discountPrice: product.discountPrice?.toString() ?? null },
        afterData: { sellingPrice: selling.toString(), discountPrice: discount?.toString() ?? null },
        reason: input.reason,
      });
    }
    await bumpProductVersion(tx, product.id);
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: input.productId };
}
