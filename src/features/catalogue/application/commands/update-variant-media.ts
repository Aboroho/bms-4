import 'server-only';

import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { getMediaContext } from '@/features/media/server';
import { syncProductReferences } from '@/features/media/server';

import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { ConflictError, NotFoundError } from '@/lib/errors';

import type { UpdateVariantMediaInput } from '@/features/catalogue/schemas/catalogue.schema';
import { syncStockItemProjections } from '../pricing-sync';
import { bumpProductVersion } from './quick-edit';
import type { SessionUser } from '@/lib/auth/session';

/**
 * One variant's photo and active state.
 *
 * A cleared photo re-enters inheritance (attribute photo, then product image).
 * The SKU may only change while the stock item has no ledger or document history:
 * after that the SKU is what paperwork refers to.
 */
export async function updateVariantMedia(user: SessionUser, input: UpdateVariantMediaInput): Promise<{ id: string }> {
  await withTransaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: input.productId }, select: { id: true, baseSku: true } });
    if (!product) throw new NotFoundError('Product');
    const variant = await tx.productVariant.findFirst({
      where: { id: input.variantId, productId: product.id },
      select: {
        id: true,
        sku: true,
        label: true,
        imageUrl: true,
        isActive: true,
        stockItem: {
          select: {
            id: true,
            _count: { select: { movements: true, orderLines: true, purchaseLines: true, transferLines: true } },
          },
        },
      },
    });
    if (!variant) throw new NotFoundError('Variant');

    const nextSku = input.sku && input.sku !== variant.sku ? input.sku : undefined;
    if (nextSku) {
      const history = variant.stockItem;
      const hasHistory = history
        ? history._count.movements + history._count.orderLines + history._count.purchaseLines + history._count.transferLines > 0
        : false;
      if (hasHistory) {
        throw new ConflictError('This variant already has stock history, so its SKU cannot change.');
      }
      const clash = await tx.stockItem.findFirst({ where: { sku: nextSku }, select: { id: true } });
      if (clash) throw new ConflictError(`The SKU "${nextSku}" is already in use.`);
    }

    await tx.productVariant.update({
      where: { id: variant.id },
      data: {
        imageUrl: input.imageUrl?.trim() || null,
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(nextSku ? { sku: nextSku } : {}),
      },
    });
    if (nextSku) {
      await tx.stockItem.updateMany({ where: { variantId: variant.id }, data: { sku: nextSku } });
    }
    if (input.isActive !== undefined) {
      await tx.stockItem.updateMany({ where: { variantId: variant.id }, data: { isActive: input.isActive } });
    }
    await syncStockItemProjections(tx, product.id, { variantIds: [variant.id] });
    await syncProductReferences(tx, product.id, (await getMediaContext()).urlConfig);
    await bumpProductVersion(tx, product.id);
    await recordActivity(tx, user, {
      module: 'products',
      action: 'VARIANT_MEDIA_UPDATED',
      entityType: 'ProductVariant',
      entityId: variant.id,
      entityRef: product.baseSku,
      beforeData: { imageUrl: variant.imageUrl, isActive: variant.isActive, sku: variant.sku },
      afterData: { imageUrl: input.imageUrl ?? null, isActive: input.isActive ?? variant.isActive, sku: nextSku ?? variant.sku },
      reason: input.reason,
    });
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: input.productId };
}
