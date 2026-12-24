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

/**
 * Deactivates a product (RecordStatus ACTIVE -> INACTIVE) without archiving it.
 *
 * This is the existing inactive mechanism, not a new status system: an
 * inactive product stays visible ONLY on the Product List and is excluded from
 * order creation, stock/inventory views, purchasing workflows, dashboards and
 * the public catalogue. Its sellable stock items are deactivated alongside it —
 * per-variant deactivation choices are preserved for when it is activated
 * again. Stock history, orders and every other record stay untouched.
 */
export async function deactivateProduct(user: SessionUser, productId: string, reason?: string | null): Promise<void> {
  await withTransaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true, status: true, title: true } });
    if (!product) throw new NotFoundError('Product');
    if (product.status === 'ARCHIVED') throw new NotFoundError('Product');
    if (product.status === 'INACTIVE') return;
    await tx.product.update({ where: { id: productId }, data: { status: 'INACTIVE', version: { increment: 1 } } });
    await tx.stockItem.updateMany({ where: { productId }, data: { isActive: false } });
    await recordActivity(tx, user, {
      module: 'products',
      action: 'PRODUCT_DEACTIVATED',
      entityType: 'Product',
      entityId: productId,
      entityRef: product.title,
      reason: reason ?? undefined,
    });
  });
  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
}

/**
 * Activates a product (RecordStatus INACTIVE -> ACTIVE). Its stock items are
 * re-enabled; deliberately deactivated VARIANTS stay deactivated — that is a
 * per-variant decision this command never overrides. (Restoring an ARCHIVED
 * product is the separate restore command above.)
 */
export async function activateProduct(user: SessionUser, productId: string): Promise<void> {
  await withTransaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true, status: true, title: true } });
    if (!product) throw new NotFoundError('Product');
    if (product.status !== 'INACTIVE') return;
    await tx.product.update({ where: { id: productId }, data: { status: 'ACTIVE', version: { increment: 1 } } });
    await tx.stockItem.updateMany({ where: { productId }, data: { isActive: true } });
    await recordActivity(tx, user, {
      module: 'products',
      action: 'PRODUCT_ACTIVATED',
      entityType: 'Product',
      entityId: productId,
      entityRef: product.title,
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
