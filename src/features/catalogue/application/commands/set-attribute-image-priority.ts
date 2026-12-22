import 'server-only';

import { withTransaction } from '@/lib/db-utils';
import { recordActivity } from '@/lib/activity';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { ValidationError } from '@/lib/errors';

import type { z } from 'zod';
import type { setAttributeImagePrioritySchema } from '@/features/catalogue/schemas/catalogue.schema';
import { syncStockItemProjections } from '../pricing-sync';
import { bumpProductVersion, loadProductForQuickEdit } from './quick-edit';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Product-specific order of the attributes that may supply an image.
 *
 * Only `supportsImages` attributes can be ranked, and the ranking is stored per
 * product (`ProductAttribute.imagePriority`) — moving "Colour" above "Material"
 * in the catalogue settings never re-picks photos for products that already made
 * their own choice. The stock-item projections are refreshed because which
 * attribute wins decides the image written to them.
 */
export async function setAttributeImagePriority(
  user: SessionUser,
  input: z.infer<typeof setAttributeImagePrioritySchema>,
): Promise<{ id: string }> {
  await withTransaction(async (tx) => {
    const product = await loadProductForQuickEdit(tx, input.productId);
    const ids = input.priorities.map((entry) => entry.attributeId);
    const rows = await tx.productAttribute.findMany({
      where: { productId: product.id, attributeId: { in: ids } },
      select: { id: true, attributeId: true, attribute: { select: { supportsImages: true } } },
    });
    if (rows.length !== ids.length) {
      throw new ValidationError('Select attributes of this product only.', { priorities: ['One or more attributes are not part of this product'] });
    }
    if (rows.some((row) => !row.attribute.supportsImages)) {
      throw new ValidationError('Only image-capable attributes can be ranked.', { priorities: ['Attribute does not support images'] });
    }
    for (const entry of input.priorities) {
      await tx.productAttribute.update({ where: { id: rows.find((row) => row.attributeId === entry.attributeId)!.id }, data: { imagePriority: entry.imagePriority } });
    }
    await syncStockItemProjections(tx, product.id);
    await bumpProductVersion(tx, product.id);
    await recordActivity(tx, user, {
      module: 'products',
      action: 'ATTRIBUTE_IMAGE_PRIORITY_UPDATED',
      entityType: 'Product',
      entityId: product.id,
      entityRef: product.baseSku,
      afterData: { priorities: input.priorities },
      reason: input.reason,
    });
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return { id: input.productId };
}
