import 'server-only';

import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { decOrNull } from '@/lib/money';

import type { BulkVariantUpdateInput } from '@/features/catalogue/schemas/catalogue.schema';
import { canEditCosts } from '../../domain/policies/cost-visibility.policy';
import { syncStockItemProjections } from '../pricing-sync';
import { bumpProductVersion } from './quick-edit';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Applies one price/discount/cost change to several variants of *one* product.
 *
 * The product id is part of the command, and every variant id is matched against
 * that product before anything is written: a bulk action can never reach into
 * another product, and an id from a stale table cannot silently no-op. A field
 * that is omitted (`undefined`) is left alone; `null` clears the override.
 */
export async function updateVariantBulk(user: SessionUser, input: BulkVariantUpdateInput): Promise<{ updated: number }> {
  const touchesCost = input.cost !== undefined;
  if (touchesCost && !canEditCosts(user)) {
    throw new DomainError('You do not have permission to change the unit cost.', 'FORBIDDEN');
  }

  const updated = await withTransaction(async (tx) => {
    const product = await tx.product.findUnique({
      where: { id: input.productId },
      select: { id: true, baseSku: true, sellingPrice: true },
    });
    if (!product) throw new NotFoundError('Product');

    const variants = await tx.productVariant.findMany({
      where: { productId: product.id, id: { in: input.variantIds } },
      select: { id: true, label: true, sellingPrice: true, discountPrice: true, discountDisabled: true, stockItem: { select: { id: true } } },
    });
    if (variants.length !== input.variantIds.length) {
      throw new ValidationError('Select variants of this product only.', { variantIds: ['One or more variants are not part of this product'] });
    }

    const selling = input.sellingPrice === undefined ? undefined : decOrNull(input.sellingPrice);
    const discount = input.discountPrice === undefined ? undefined : decOrNull(input.discountPrice);
    const effectiveSelling = Number(selling ?? product.sellingPrice);
    if (discount !== undefined && discount !== null && Number(discount) >= effectiveSelling) {
      throw new ValidationError('Discount price must be lower than the selling price.', {
        discountPrice: ['Discount price must be lower than the selling price.'],
      });
    }

    for (const variant of variants) {
      const nextSelling = selling === undefined ? variant.sellingPrice : selling;
      const nextDiscount = discount === undefined ? (input.discountDisabled ? null : variant.discountPrice) : discount;
      await tx.productVariant.update({
        where: { id: variant.id },
        data: {
          ...(selling !== undefined ? { sellingPrice: selling } : {}),
          ...(discount !== undefined ? { discountPrice: discount } : {}),
          ...(input.discountDisabled !== undefined ? { discountDisabled: input.discountDisabled } : {}),
          ...(input.discountDisabled && discount !== undefined ? { discountPrice: null } : {}),
        },
      });
      if (touchesCost && variant.stockItem) {
        await tx.stockItem.update({ where: { id: variant.stockItem.id }, data: { currentCost: decOrNull(input.cost ?? null) } });
      }
      await recordActivity(tx, user, {
        module: 'products',
        action: touchesCost ? 'VARIANT_COST_BULK_UPDATED' : 'VARIANT_PRICING_BULK_UPDATED',
        entityType: 'ProductVariant',
        entityId: variant.id,
        entityRef: product.baseSku,
        beforeData: {
          sellingPrice: variant.sellingPrice?.toString() ?? null,
          discountPrice: variant.discountPrice?.toString() ?? null,
          discountDisabled: variant.discountDisabled,
        },
        afterData: {
          sellingPrice: nextSelling?.toString() ?? null,
          discountPrice: nextDiscount?.toString() ?? null,
          cost: touchesCost ? (input.cost ?? null) : undefined,
          variant: variant.label,
        },
        reason: input.reason,
      });
    }

    await syncStockItemProjections(tx, product.id, { variantIds: variants.map((variant) => variant.id) });
    await bumpProductVersion(tx, product.id);
    return variants.length;
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { updated };
}
