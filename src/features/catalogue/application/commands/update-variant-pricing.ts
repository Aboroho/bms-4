import 'server-only';

import { Prisma } from '@prisma/client';
import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { decOrNull } from '@/lib/money';
import type { SessionUser } from '@/lib/auth/session';
import type { UpdateVariantPricingInput } from '@/features/catalogue/schemas/catalogue.schema';
import { syncStockItemProjections } from '../pricing-sync';
import { bumpProductVersion } from './quick-edit';

/**
 * Sets one variant's price overrides — or clears them to inherit again.
 *
 * `sellingPrice: null` inherits the product base price; `discountPrice: null`
 * inherits the product discount unless `discountDisabled` says it must not. The
 * variant row keeps nulls, so "inherit" stays visible instead of being frozen
 * into a copied number that later drifts from the product.
 */
export async function updateVariantPricing(user: SessionUser, input: UpdateVariantPricingInput): Promise<{ id: string }> {
  await withTransaction(async (tx) => {
    const product = await tx.product.findUnique({
      where: { id: input.productId },
      select: { id: true, baseSku: true, sellingPrice: true, discountPrice: true },
    });
    if (!product) throw new NotFoundError('Product');
    const variant = await tx.productVariant.findFirst({
      where: { id: input.variantId, productId: product.id },
      select: { id: true, label: true, sellingPrice: true, discountPrice: true, discountDisabled: true },
    });
    if (!variant) throw new NotFoundError('Variant');

    const selling = decOrNull(input.sellingPrice);
    const discount = input.discountDisabled ? null : decOrNull(input.discountPrice);
    const effectiveSelling = Number(selling ?? product.sellingPrice);
    if (discount !== null && Number(discount) >= effectiveSelling) {
      throw new ValidationError('Discount price must be lower than the selling price.', {
        discountPrice: ['Discount price must be lower than the selling price.'],
      });
    }

    await tx.productVariant.update({
      where: { id: variant.id },
      data: { sellingPrice: selling, discountPrice: discount, discountDisabled: input.discountDisabled },
    });
    await syncStockItemProjections(tx, product.id, { variantIds: [variant.id] });
    await recordActivity(tx, user, {
      module: 'products',
      action: 'VARIANT_PRICING_UPDATED',
      entityType: 'ProductVariant',
      entityId: variant.id,
      entityRef: product.baseSku,
      beforeData: {
        sellingPrice: variant.sellingPrice?.toString() ?? null,
        discountPrice: variant.discountPrice?.toString() ?? null,
        discountDisabled: variant.discountDisabled,
      },
      afterData: {
        sellingPrice: selling?.toString() ?? null,
        discountPrice: discount?.toString() ?? null,
        discountDisabled: input.discountDisabled,
        variant: variant.label,
      },
      reason: input.reason,
    });
    await bumpProductVersion(tx, product.id);
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: input.productId };
}
