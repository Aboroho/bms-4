import 'server-only';

import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { removeReferencesForSource } from '@/features/media/server';
import { CACHE_DOMAINS, invalidateCacheDomainsAfterCommit } from '@/lib/cache';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import {
  evaluateProductDeletion,
  type ProductDeletionCounts,
  type ProductDeletionEligibility,
} from '@/features/catalogue/domain/product-deletion';

/**
 * Permanent product deletion.
 *
 * This is deliberately *not* archive. Archive is the reversible lifecycle
 * operation that already exists; this command physically removes a product and
 * is only ever reachable for a product that nothing else depends on.
 *
 * Two rules make it safe:
 *
 *  1. **Every protected relation is counted, and a single reference blocks the
 *     deletion.** See `domain/product-deletion.ts` for the list. The counts are
 *     read inside the deleting transaction, immediately before the delete.
 *
 *  2. **The product row is locked `FOR UPDATE` first.** Three protected
 *     relations — ecommerce site publication, product reviews and wishlist
 *     items — are declared `onDelete: Cascade` in the schema. Without the row
 *     lock, a review created by a storefront between the check and the delete
 *     would be cascade-deleted along with the product: exactly the silent loss
 *     of customer history this command exists to prevent. Taking `FOR UPDATE`
 *     on the product conflicts with the `FOR KEY SHARE` lock PostgreSQL takes
 *     on the referenced row when inserting any of those children, so a
 *     concurrent insert either blocks until this transaction commits (and then
 *     fails its foreign-key check, because the product is gone) or commits
 *     first and is seen by the re-check below. Either way nothing is lost.
 *
 * The remaining protected relations (orders, purchases, transfers, movements,
 * adjustments, balances, racks) use restrictive foreign keys, so PostgreSQL
 * itself refuses the delete if one appears in the same window — the check here
 * exists to produce a useful message rather than a database error.
 *
 * What IS deleted with the product is its own catalogue data: images,
 * specifications, tags, product attributes and their selected values,
 * category-attribute values, variants and variant attribute assignments, and
 * the stock items that represent them.
 */

/** Reads every protected-relation count for one product. Read-only. */
export async function readProductDeletionCounts(client: Tx | typeof prisma, productId: string): Promise<ProductDeletionCounts> {
  const stockItemIds = (
    await client.stockItem.findMany({ where: { productId }, select: { id: true } })
  ).map((item) => item.id);

  // A product with no stock items can still be referenced directly by the
  // ecommerce relations, so those are counted unconditionally; the stock-item
  // relations are skipped rather than queried with an empty `in` list.
  const byStockItem = { stockItemId: { in: stockItemIds } };
  const noStockItems = stockItemIds.length === 0;

  const [
    orderLines,
    purchaseLines,
    receiptLines,
    transferLines,
    movements,
    adjustmentLines,
    balances,
    rackStocks,
    rackPending,
    siteProducts,
    reviews,
    wishlistItems,
  ] = await Promise.all([
    noStockItems ? 0 : client.orderLine.count({ where: byStockItem }),
    noStockItems ? 0 : client.purchaseLine.count({ where: byStockItem }),
    noStockItems ? 0 : client.purchaseReceiptLine.count({ where: byStockItem }),
    noStockItems ? 0 : client.transferLine.count({ where: byStockItem }),
    noStockItems ? 0 : client.inventoryMovement.count({ where: byStockItem }),
    noStockItems ? 0 : client.inventoryAdjustmentLine.count({ where: byStockItem }),
    noStockItems ? 0 : client.inventoryBalance.count({ where: byStockItem }),
    noStockItems ? 0 : client.rackStock.count({ where: byStockItem }),
    noStockItems ? 0 : client.rackPending.count({ where: byStockItem }),
    client.ecommerceSiteProduct.count({ where: { productId } }),
    client.ecommerceProductReview.count({ where: { productId } }),
    client.ecommerceWishlistItem.count({ where: { productId } }),
  ]);

  return {
    ORDER_HISTORY: orderLines,
    PURCHASE_HISTORY: purchaseLines,
    RECEIPT_HISTORY: receiptLines,
    TRANSFER_HISTORY: transferLines,
    INVENTORY_MOVEMENTS: movements,
    INVENTORY_ADJUSTMENTS: adjustmentLines,
    INVENTORY_BALANCES: balances,
    RACK_RECORDS: rackStocks + rackPending,
    ECOMMERCE_PUBLICATION: siteProducts,
    ECOMMERCE_REVIEWS: reviews,
    ECOMMERCE_WISHLIST: wishlistItems,
  };
}

export type ProductDeletionCheck = ProductDeletionEligibility & {
  /** True only when the caller holds `products.delete`; the UI shows Delete on this. */
  permitted: boolean;
};

/**
 * Whether this user may permanently delete this product right now. Used to
 * decide whether the Delete action is offered at all. Never authoritative on
 * its own — the delete command repeats both checks on the server.
 */
export async function getProductDeletionCheck(user: SessionUser, productId: string): Promise<ProductDeletionCheck> {
  const permitted = user.isSuperAdmin || can(user, 'products.delete');
  const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
  if (!product) throw new NotFoundError('Product');
  const counts = await readProductDeletionCounts(prisma, productId);
  const eligibility = evaluateProductDeletion(counts);
  return { ...eligibility, permitted, eligible: permitted && eligibility.eligible };
}

/**
 * Permanently deletes a product that nothing depends on.
 *
 * Authorization, existence and every protected association are re-checked
 * inside the transaction, after taking the product row lock.
 */
export async function deleteProductPermanently(user: SessionUser, productId: string, reason?: string | null): Promise<{ title: string; baseSku: string }> {
  // Authorization is enforced here on the server, whatever the browser showed.
  if (!user.isSuperAdmin && !can(user, 'products.delete')) {
    throw new ForbiddenError('You do not have permission to delete products.');
  }

  const deleted = await withTransaction(async (tx) => {
    /*
     * Lock the product row before reading any association. See the class
     * comment: this is what makes a concurrently created review, wishlist item
     * or site publication safe rather than silently cascade-deleted.
     */
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Product" WHERE "id" = ${productId} FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundError('Product');

    const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true, title: true, baseSku: true, status: true } });
    if (!product) throw new NotFoundError('Product');

    // Re-check every association immediately before deleting, in this transaction.
    const counts = await readProductDeletionCounts(tx, productId);
    const eligibility = evaluateProductDeletion(counts);
    if (!eligibility.eligible) {
      throw new ForbiddenError(eligibility.message);
    }

    const stockItemIds = (await tx.stockItem.findMany({ where: { productId }, select: { id: true } })).map((item) => item.id);
    const variantIds = (await tx.productVariant.findMany({ where: { productId }, select: { id: true } })).map((variant) => variant.id);
    const attributeRows = await tx.productAttribute.findMany({ where: { productId }, select: { id: true } });
    const attributeIds = attributeRows.map((row) => row.id);

    /*
     * Product-owned catalogue data, removed explicitly and in dependency order.
     * Every one of these is owned by this product alone — no shared definition
     * (category, brand, attribute, attribute value, category field) is touched.
     */
    if (attributeIds.length > 0) {
      const attributeValueRowIds = (await tx.productAttributeValue.findMany({ where: { productAttributeId: { in: attributeIds } }, select: { id: true } })).map((row) => row.id);
      if (attributeValueRowIds.length > 0) {
        await removeReferencesForSource(tx, 'ProductAttributeValue', attributeValueRowIds);
      }
      await tx.productAttributeValue.deleteMany({ where: { productAttributeId: { in: attributeIds } } });
    }
    await removeReferencesForSource(tx, 'Product', productId);
    if (variantIds.length > 0) {
      await removeReferencesForSource(tx, 'ProductVariant', variantIds);
    }
    await tx.productAttribute.deleteMany({ where: { productId } });
    await tx.productCategoryAttribute.deleteMany({ where: { productId } });
    await tx.productSpecification.deleteMany({ where: { productId } });
    await tx.productTag.deleteMany({ where: { productId } });
    await tx.productImage.deleteMany({ where: { productId } });
    if (variantIds.length > 0) {
      await tx.productVariantAttribute.deleteMany({ where: { variantId: { in: variantIds } } });
    }
    if (stockItemIds.length > 0) {
      // Balance rows are protected above, so at this point there are none; the
      // delete is explicit so a future schema change cannot silently leave rows.
      await tx.inventoryBalance.deleteMany({ where: { stockItemId: { in: stockItemIds } } });
    }
    // Stock items reference variants, so they go first.
    await tx.stockItem.deleteMany({ where: { productId } });
    await tx.productVariant.deleteMany({ where: { productId } });
    await tx.product.delete({ where: { id: productId } });

    await recordActivity(tx, user, {
      module: 'products',
      action: 'PRODUCT_DELETED',
      entityType: 'Product',
      entityId: productId,
      entityRef: `${product.title} (${product.baseSku})`,
      reason: reason ?? undefined,
    });

    return { title: product.title, baseSku: product.baseSku };
  });

  await invalidateCacheDomainsAfterCommit(CACHE_DOMAINS.ecommercePublicCatalogue);
  return deleted;
}
