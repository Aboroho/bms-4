import 'server-only';

import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';

import type { UpdateProductMediaInput } from '@/features/catalogue/schemas/catalogue.schema';
import { syncStockItemProjections } from '../pricing-sync';
import { bumpProductVersion, loadProductForQuickEdit } from './quick-edit';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Primary image and the ordered gallery.
 *
 * The gallery is replaced as a list, so a reorder is just the order of the array.
 * Stock-item images are recomputed afterwards because a variant that inherits
 * from the product must follow the new primary image.
 */
export async function updateProductMedia(user: SessionUser, input: UpdateProductMediaInput): Promise<{ id: string }> {
  await withTransaction(async (tx) => {
    const product = await loadProductForQuickEdit(tx, input.productId);
    const primaryImage = input.primaryImage || input.images[0]?.url || null;

    await tx.product.update({ where: { id: product.id }, data: { primaryImage } });
    await tx.productImage.deleteMany({ where: { productId: product.id } });
    if (input.images.length > 0) {
      await tx.productImage.createMany({
        data: input.images.map((image, index) => ({ productId: product.id, url: image.url, alt: image.alt ?? null, position: index })),
      });
    }
    await syncStockItemProjections(tx, product.id);
    await bumpProductVersion(tx, product.id);
    await recordActivity(tx, user, {
      module: 'products',
      action: 'MEDIA_UPDATED',
      entityType: 'Product',
      entityId: product.id,
      entityRef: product.baseSku,
      afterData: { primaryImage, images: input.images.length },
      reason: input.reason,
    });
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: input.productId };
}
