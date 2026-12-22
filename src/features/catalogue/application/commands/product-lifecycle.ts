import 'server-only';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { withTransaction } from '@/lib/db-utils';
import { NotFoundError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/session';


/** Archives a product so it disappears from pickers while history stays intact. */
export async function archiveProduct(user: SessionUser, productId: string, reason: string): Promise<void> {
  await withTransaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true, status: true, title: true } });
    if (!product) throw new NotFoundError('Product');
    if (product.status === 'ARCHIVED') return;
    await tx.product.update({ where: { id: productId }, data: { status: 'ARCHIVED', archivedAt: new Date(), version: { increment: 1 } } });
    await tx.stockItem.updateMany({ where: { productId }, data: { isActive: false } });
    await recordActivity(tx, user, {
      module: 'products',
      action: 'PRODUCT_ARCHIVED',
      entityType: 'Product',
      entityId: productId,
      entityRef: product.title,
      reason,
    });
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
}

export async function restoreProduct(user: SessionUser, productId: string): Promise<void> {
  await withTransaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true, status: true, title: true } });
    if (!product) throw new NotFoundError('Product');
    await tx.product.update({ where: { id: productId }, data: { status: 'ACTIVE', archivedAt: null, version: { increment: 1 } } });
    await tx.stockItem.updateMany({ where: { productId }, data: { isActive: true } });
    await tx.productVariant.updateMany({ where: { productId }, data: { isActive: true } });
    await recordActivity(tx, user, {
      module: 'products',
      action: 'PRODUCT_RESTORED',
      entityType: 'Product',
      entityId: productId,
      entityRef: product.title,
    });
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
}
