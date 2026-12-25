import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createAttribute, createCategory, createStore, createUserContext, resetDatabase, unique, stockIn } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { deleteProductPermanently, getProductDeletionCheck } from '@/features/catalogue/application/commands/delete-product';
import { evaluateProductDeletion, deletionBlockers } from '@/features/catalogue/domain/product-deletion';
import { isDomainError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Permanent product deletion.
 *
 * Covers the four things that make this command safe: the permission is
 * enforced on the server, an unassociated product really does go, every
 * protected association individually blocks the deletion, and no business
 * history is ever removed as a side effect.
 */

let prisma: PrismaClient;
let admin: SessionUser & { __roleId: string };
let deleter: SessionUser & { __roleId: string };
let viewerOnly: SessionUser & { __roleId: string };
let storeId: string;

/** A valid `createProduct` payload; only the fields a test cares about are overridden. */
function productInput(categoryId: string, baseSku: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    title,
    baseSku,
    productType: 'REGULAR' as const,
    categoryId,
    brandId: null,
    description: null,
    sellingPrice: '1500.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
    ...overrides,
  };
}

async function makeProduct(title = unique('Product')): Promise<{ id: string; baseSku: string; stockItemId: string }> {
  const category = await createCategory(prisma);
  const baseSku = unique('DEL').toUpperCase();
  const { id } = await createProduct(admin, productInput(category.id, baseSku, title) as never);
  const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: id }, select: { id: true } });
  return { id, baseSku, stockItemId: stockItem.id };
}

async function blockerCodesFor(productId: string): Promise<string[]> {
  const check = await getProductDeletionCheck(admin, productId);
  return check.blockers.map((blocker) => blocker.code);
}

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  const store = await createStore(prisma, unique('DeleteStore'));
  storeId = store.id;
  admin = (await createUserContext(prisma, { isSuperAdmin: true, storeIds: [storeId] })) as never;
  // Holds products.delete plus everything products.view needs.
  deleter = (await createUserContext(prisma, { permissions: ['products.view', 'products.delete'], storeIds: [storeId] })) as never;
  viewerOnly = (await createUserContext(prisma, { permissions: ['products.view'], storeIds: [storeId] })) as never;
});

describe('product deletion domain rules', () => {
  it('reports a product with no associations as deletable', () => {
    const verdict = evaluateProductDeletion({});
    expect(verdict.eligible).toBe(true);
    expect(verdict.blockers).toEqual([]);
    expect(verdict.message).toMatch(/can be permanently deleted/i);
  });

  it('turns every non-zero count into a readable blocker and ignores zeroes', () => {
    expect(deletionBlockers({ ORDER_HISTORY: 0, TRANSFER_HISTORY: 2 })).toEqual([
      { code: 'TRANSFER_HISTORY', label: '2 stock transfer lines', count: 2 },
    ]);
    const verdict = evaluateProductDeletion({ ECOMMERCE_REVIEWS: 1 });
    expect(verdict.eligible).toBe(false);
    expect(verdict.message).toContain('1 customer product review');
    expect(verdict.message).toMatch(/Archive it instead/i);
  });
});

describe('permission enforcement', () => {
  it('refuses a caller without products.delete, even though they can view products', async () => {
    const product = await makeProduct();
    await expect(deleteProductPermanently(viewerOnly, product.id)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    // The product is untouched.
    expect(await prisma.product.findUnique({ where: { id: product.id } })).not.toBeNull();
  });

  it('reports permitted: false so the UI never offers the Delete control', async () => {
    const product = await makeProduct();
    const check = await getProductDeletionCheck(viewerOnly, product.id);
    expect(check.permitted).toBe(false);
    expect(check.eligible).toBe(false);
    // It is still honest about WHY it is eligible-or-not underneath.
    expect(check.blockers).toEqual([]);
  });

  it('allows a caller holding products.delete', async () => {
    const product = await makeProduct();
    const check = await getProductDeletionCheck(deleter, product.id);
    expect(check.permitted).toBe(true);
    expect(check.eligible).toBe(true);
    await expect(deleteProductPermanently(deleter, product.id)).resolves.toMatchObject({ baseSku: product.baseSku });
    expect(await prisma.product.findUnique({ where: { id: product.id } })).toBeNull();
  });
});

describe('safe deletion of an unassociated product', () => {
  it('deletes the product together with only its own catalogue data', async () => {
    const category = await createCategory(prisma);
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
    const baseSku = unique('SAFE').toUpperCase();
    const { id } = await createProduct(
      admin,
      productInput(category.id, baseSku, 'Deletable bag', {
        productType: 'VARIANT',
        sellingPrice: '2000.00',
        attributeIds: [colour.id],
        specifications: [{ label: 'Material', value: 'Leather' }],
        tags: [{ label: 'bag' }, { label: 'leather' }],
        variants: colour.values.map((value, index) => ({
          sku: `${baseSku}-${index}`,
          label: value.value,
          attributeValueIds: { [colour.id]: value.id },
          sellingPrice: '2000.00',
          cost: '900.00',
          isActive: true,
        })),
      }) as never,
    );

    const before = {
      variants: await prisma.productVariant.count({ where: { productId: id } }),
      stockItems: await prisma.stockItem.count({ where: { productId: id } }),
      specifications: await prisma.productSpecification.count({ where: { productId: id } }),
      tags: await prisma.productTag.count({ where: { productId: id } }),
      attributes: await prisma.productAttribute.count({ where: { productId: id } }),
    };
    expect(before.variants).toBe(2);
    expect(before.stockItems).toBe(2);
    expect(before.specifications).toBe(1);
    expect(before.tags).toBe(2);
    expect(before.attributes).toBe(1);

    await deleteProductPermanently(admin, id, 'Created by mistake');

    expect(await prisma.product.findUnique({ where: { id } })).toBeNull();
    expect(await prisma.productVariant.count({ where: { productId: id } })).toBe(0);
    expect(await prisma.stockItem.count({ where: { productId: id } })).toBe(0);
    expect(await prisma.productSpecification.count({ where: { productId: id } })).toBe(0);
    expect(await prisma.productTag.count({ where: { productId: id } })).toBe(0);
    expect(await prisma.productAttribute.count({ where: { productId: id } })).toBe(0);

    // Shared catalogue definitions are NEVER deleted with a product.
    expect(await prisma.category.findUnique({ where: { id: category.id } })).not.toBeNull();
    expect(await prisma.attribute.findUnique({ where: { id: colour.id } })).not.toBeNull();
    expect(await prisma.attributeValue.count({ where: { attributeId: colour.id } })).toBe(2);

    // The deletion itself is recorded.
    const log = await prisma.activityLog.findFirst({ where: { entityId: id, action: 'PRODUCT_DELETED' } });
    expect(log).not.toBeNull();
    expect(log?.reason).toBe('Created by mistake');
  });
});

describe('every protected association blocks deletion', () => {
  it('blocks on order history and keeps the order line intact', async () => {
    const product = await makeProduct();
    const customer = await prisma.customer.create({ data: { code: unique('CUS').toUpperCase().slice(0, 25), name: 'Delete Customer', primaryPhone: unique('017').slice(0, 20) } });
    const order = await prisma.order.create({
      data: {
        code: unique('ORD').toUpperCase().slice(0, 25),
        storeId,
        orderDate: new Date(),
        customerId: customer.id,
        customerName: 'Delete Customer',
        status: 'PENDING',
        lines: {
          create: [
            {
              stockItemId: product.stockItemId,
              sku: product.baseSku,
              productTitle: 'Line',
              productType: 'REGULAR',
              listPrice: 1500,
              quantity: 1,
              unitPrice: 1500,
              lineTotal: 1500,
            },
          ],
        },
      } as never,
    });
    expect(await blockerCodesFor(product.id)).toContain('ORDER_HISTORY');
    await expect(deleteProductPermanently(admin, product.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await prisma.orderLine.count({ where: { orderId: order.id } })).toBe(1);
    expect(await prisma.product.findUnique({ where: { id: product.id } })).not.toBeNull();
  });

  it('blocks on purchase history', async () => {
    const product = await makeProduct();
    const supplier = await prisma.supplier.create({ data: { code: unique('SUP').toUpperCase().slice(0, 25), name: 'Delete Supplier' } });
    const purchase = await prisma.purchase.create({
      data: {
        code: unique('PUR').toUpperCase().slice(0, 25),
        storeId,
        purchaseDate: new Date(),
        vendorId: supplier.id,
        status: 'PENDING',
        lines: {
          create: [{ stockItemId: product.stockItemId, orderedQuantity: 1, unitCost: 1000, snapshotTitle: 'Line', snapshotSku: product.baseSku }],
        },
      } as never,
    });
    expect(await blockerCodesFor(product.id)).toContain('PURCHASE_HISTORY');
    await expect(deleteProductPermanently(admin, product.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await prisma.purchaseLine.count({ where: { purchaseId: purchase.id } })).toBe(1);
  });

  it('blocks on transfer history', async () => {
    const product = await makeProduct();
    const destination = await createStore(prisma, unique('DeleteDest'));
    const transfer = await prisma.transfer.create({
      data: {
        code: unique('TRF').toUpperCase().slice(0, 25),
        fromStoreId: storeId,
        toStoreId: destination.id,
        transferDate: new Date(),
        status: 'POSTED',
        lines: { create: [{ stockItemId: product.stockItemId, quantity: 1, snapshotTitle: 'Line', snapshotSku: product.baseSku }] },
      } as never,
    });
    expect(await blockerCodesFor(product.id)).toContain('TRANSFER_HISTORY');
    await expect(deleteProductPermanently(admin, product.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await prisma.transferLine.count({ where: { transferId: transfer.id } })).toBe(1);
  });

  it('blocks on inventory movements and on inventory balances', async () => {
    const product = await makeProduct();
    await stockIn(prisma, { storeId, stockItemId: product.stockItemId, quantity: 4 });
    const codes = await blockerCodesFor(product.id);
    expect(codes).toContain('INVENTORY_MOVEMENTS');
    expect(codes).toContain('INVENTORY_BALANCES');

    const movementsBefore = await prisma.inventoryMovement.count({ where: { stockItemId: product.stockItemId } });
    expect(movementsBefore).toBeGreaterThan(0);

    await expect(deleteProductPermanently(admin, product.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // The ledger is append-only and completely untouched by the refusal.
    expect(await prisma.inventoryMovement.count({ where: { stockItemId: product.stockItemId } })).toBe(movementsBefore);
    expect(await prisma.product.findUnique({ where: { id: product.id } })).not.toBeNull();
  });

  it('blocks on ecommerce site publication, which would otherwise CASCADE away', async () => {
    const product = await makeProduct();
    const site = await prisma.ecommerceSite.create({
      data: { name: unique('Site').slice(0, 140), slug: unique('site').toLowerCase().slice(0, 90), isActive: true },
    });
    await prisma.ecommerceSiteProduct.create({ data: { siteId: site.id, productId: product.id, isPublished: true } });

    expect(await blockerCodesFor(product.id)).toContain('ECOMMERCE_PUBLICATION');
    await expect(deleteProductPermanently(admin, product.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    // Without this guard the schema's onDelete: Cascade would have removed it.
    expect(await prisma.ecommerceSiteProduct.count({ where: { productId: product.id } })).toBe(1);
  });

  it('blocks on customer product reviews, which would otherwise CASCADE away', async () => {
    const product = await makeProduct();
    const site = await prisma.ecommerceSite.create({
      data: { name: unique('Site').slice(0, 140), slug: unique('site').toLowerCase().slice(0, 90), isActive: true },
    });
    await prisma.ecommerceProductReview.create({
      data: { siteId: site.id, productId: product.id, rating: 5, body: 'Excellent', authorName: 'A Customer', status: 'APPROVED' } as never,
    });

    expect(await blockerCodesFor(product.id)).toContain('ECOMMERCE_REVIEWS');
    await expect(deleteProductPermanently(admin, product.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await prisma.ecommerceProductReview.count({ where: { productId: product.id } })).toBe(1);
  });

  it('blocks on customer wishlist associations, which would otherwise CASCADE away', async () => {
    const product = await makeProduct();
    const site = await prisma.ecommerceSite.create({
      data: { name: unique('Site').slice(0, 140), slug: unique('site').toLowerCase().slice(0, 90), isActive: true },
    });
    const wishlist = await prisma.ecommerceWishlist.create({
      data: { siteId: site.id, guestTokenHash: unique('hash').padEnd(64, '0').slice(0, 64) } as never,
    });
    await prisma.ecommerceWishlistItem.create({ data: { wishlistId: wishlist.id, productId: product.id } });

    expect(await blockerCodesFor(product.id)).toContain('ECOMMERCE_WISHLIST');
    await expect(deleteProductPermanently(admin, product.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await prisma.ecommerceWishlistItem.count({ where: { productId: product.id } })).toBe(1);
  });

  it('blocks on rack records', async () => {
    const product = await makeProduct();
    const rack = await prisma.inventoryRack.create({ data: { storeId, number: Math.floor(Math.random() * 100000) } });
    await prisma.rackStock.create({ data: { rackId: rack.id, stockItemId: product.stockItemId, quantity: 1 } as never });

    expect(await blockerCodesFor(product.id)).toContain('RACK_RECORDS');
    await expect(deleteProductPermanently(admin, product.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await prisma.rackStock.count({ where: { stockItemId: product.stockItemId } })).toBe(1);
  });

  it('explains every blocker in one readable message', async () => {
    const product = await makeProduct('Protected product');
    await stockIn(prisma, { storeId, stockItemId: product.stockItemId, quantity: 2 });
    const site = await prisma.ecommerceSite.create({
      data: { name: unique('Site').slice(0, 140), slug: unique('site').toLowerCase().slice(0, 90), isActive: true },
    });
    await prisma.ecommerceSiteProduct.create({ data: { siteId: site.id, productId: product.id, isPublished: true } });

    const error = await deleteProductPermanently(admin, product.id).catch((caught) => caught);
    expect(isDomainError(error)).toBe(true);
    expect((error as Error).message).toMatch(/stock movement/i);
    expect((error as Error).message).toMatch(/ecommerce site publication/i);
    expect((error as Error).message).toMatch(/Archive it instead/i);
  });
});

describe('concurrency safety', () => {
  it('refuses the deletion when a protected association is created in the same window', async () => {
    /*
     * The dangerous window is between the association check and the delete. The
     * command takes a `FOR UPDATE` lock on the product row first, which
     * conflicts with the `FOR KEY SHARE` lock PostgreSQL takes when inserting a
     * review, wishlist item or site publication — the three relations declared
     * `onDelete: Cascade`. Here the association is created concurrently with the
     * delete and the two are raced; whatever the interleaving, the invariant
     * that must hold is that the review still exists afterwards.
     */
    const product = await makeProduct('Race product');
    const site = await prisma.ecommerceSite.create({
      data: { name: unique('Site').slice(0, 140), slug: unique('site').toLowerCase().slice(0, 90), isActive: true },
    });

    const results = await Promise.allSettled([
      deleteProductPermanently(admin, product.id),
      prisma.ecommerceProductReview.create({
        data: { siteId: site.id, productId: product.id, rating: 4, body: 'Concurrent review', authorName: 'Racer', status: 'APPROVED' } as never,
      }),
    ]);

    const reviews = await prisma.ecommerceProductReview.count({ where: { productId: product.id } });
    const productRow = await prisma.product.findUnique({ where: { id: product.id } });

    if (reviews > 0) {
      // The association won the race: the product must still be there, and the
      // deletion must have been refused rather than cascade-deleting the review.
      expect(productRow).not.toBeNull();
      expect(results[0]!.status).toBe('rejected');
    } else {
      // The deletion won: the concurrent insert must have FAILED rather than
      // being silently accepted and then cascade-deleted.
      expect(productRow).toBeNull();
      expect(results[1]!.status).toBe('rejected');
    }
  });

  it('serialises two concurrent deletions so exactly one wins', async () => {
    const product = await makeProduct('Double delete');
    const results = await Promise.allSettled([
      deleteProductPermanently(admin, product.id),
      deleteProductPermanently(admin, product.id),
    ]);
    const fulfilled = results.filter((result) => result.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);
    expect(await prisma.product.findUnique({ where: { id: product.id } })).toBeNull();
  });
});

describe('archive stays a reversible lifecycle operation', () => {
  it('keeps archive and restore working and never deletes the product', async () => {
    const product = await makeProduct('Archive me');
    const { archiveProduct, restoreProduct } = await import('@/features/catalogue/application/commands/product-lifecycle');

    await archiveProduct(admin, product.id, 'Discontinued for now');
    const archived = await prisma.product.findUnique({ where: { id: product.id } });
    expect(archived?.status).toBe('ARCHIVED');
    expect(archived?.archivedAt).not.toBeNull();

    await restoreProduct(admin, product.id);
    const restored = await prisma.product.findUnique({ where: { id: product.id } });
    expect(restored?.status).toBe('ACTIVE');
    expect(restored?.archivedAt).toBeNull();
    expect(await prisma.stockItem.count({ where: { productId: product.id } })).toBe(1);
  });
});
