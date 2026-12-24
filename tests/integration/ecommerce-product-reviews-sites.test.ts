import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { getProductReviewsAcrossSites } from '@/features/ecommerce/application/queries/product-reviews-admin';
import {
  getEcommerceProductRatingSummary,
  listEcommerceProductReviews,
  submitEcommerceReview,
} from '@/features/ecommerce/application/commands/reviews';
import { moderateEcommerceReview } from '@/features/ecommerce/application/commands/cms-content';
import { DomainError } from '@/lib/errors';
import type { EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Site-specific product reviews: one product published on TWO storefronts.
 * Ratings, counts, distributions and review lists are computed strictly per
 * (product, site) pair and never combined; public figures count approved
 * reviews only; authorization is enforced server-side for both the admin
 * overview and moderation. Everything reuses the existing
 * EcommerceProductReview system — no second review storage exists.
 */

let prisma: PrismaClient;
let admin: SessionUser & { name: string };
let viewer: SessionUser & { name: string };
let staff: SessionUser & { name: string };
let productId: string;
let siteA: { id: string };
let siteB: { id: string };
let contextA: EcommerceApiContext;
let contextB: EcommerceApiContext;

function apiContext(site: { id: string; name: string; slug: string }): EcommerceApiContext {
  return {
    siteId: site.id,
    isTest: false,
    scopes: new Set(['read', 'write', 'customer'] as const),
    site: {
      id: site.id,
      name: site.name,
      slug: site.slug,
      publicBaseUrl: null,
      isActive: true,
      configuration: null,
      stores: [],
    },
  } as unknown as EcommerceApiContext;
}

async function seedReview(siteId: string, data: { rating: number; status: 'PENDING' | 'APPROVED' | 'REJECTED'; title?: string; authorName: string; verifiedPurchase?: boolean }) {
  return prisma.ecommerceProductReview.create({
    data: {
      siteId,
      productId,
      rating: data.rating,
      title: data.title ?? null,
      body: `Review body by ${data.authorName}`,
      authorName: data.authorName,
      verifiedPurchase: data.verifiedPurchase ?? false,
      status: data.status,
    },
  });
}

beforeAll(() => {
  prisma = createTestClient();
});
afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  viewer = await createUserContext(prisma, { permissions: ['ecommerce.view'] });
  staff = await createUserContext(prisma, { permissions: ['products.view'] });

  const storeId = (await createStore(prisma, 'Review store', { defaultDeliveryCharge: '60.00' })).id;
  const category = await createCategory(prisma);
  const created = await createProduct(admin, {
    title: unique('Reviewed bag'), baseSku: unique('RVW').toUpperCase(), productType: 'REGULAR',
    categoryId: category.id, brandId: null, description: null, sellingPrice: '900.00', discountPrice: null,
    lowStockThreshold: null, isFeatured: false, primaryImage: null, images: [], seoTitle: null, seoDescription: null,
    attributeIds: [], variants: [],
  } as never);
  productId = created.id;

  const siteARow = await prisma.ecommerceSite.create({
    data: {
      name: 'Shop Alpha', slug: unique('shop-alpha'), isActive: true,
      configuration: { create: { currency: 'BDT', orderStoreId: storeId } },
      stores: { create: { storeId } },
      products: { create: [{ productId, isPublished: true }] },
    },
  });
  const siteBRow = await prisma.ecommerceSite.create({
    data: {
      name: 'Shop Beta', slug: unique('shop-beta'), isActive: true,
      configuration: { create: { currency: 'BDT', orderStoreId: storeId } },
      stores: { create: { storeId } },
      products: { create: [{ productId, isPublished: true }] },
    },
  });
  siteA = { id: siteARow.id };
  siteB = { id: siteBRow.id };
  contextA = apiContext({ id: siteARow.id, name: siteARow.name, slug: siteARow.slug });
  contextB = apiContext({ id: siteBRow.id, name: siteBRow.name, slug: siteBRow.slug });
});

describe('review isolation between two sites for the same product', () => {
  it('the admin overview returns one fully separated section per site, never combined figures', async () => {
    // Site A: two approved (5★ + 3★), one pending. Site B: one approved (1★), one rejected.
    await seedReview(siteA.id, { rating: 5, status: 'APPROVED', authorName: 'Alice', verifiedPurchase: true });
    await seedReview(siteA.id, { rating: 3, status: 'APPROVED', authorName: 'Bob' });
    await seedReview(siteA.id, { rating: 4, status: 'PENDING', authorName: 'Cara' });
    await seedReview(siteB.id, { rating: 1, status: 'APPROVED', authorName: 'Dan' });
    await seedReview(siteB.id, { rating: 2, status: 'REJECTED', authorName: 'Eva' });

    const overview = await getProductReviewsAcrossSites(viewer, productId);
    expect(overview.sites).toHaveLength(2);
    const a = overview.sites.find((section) => section.site.id === siteA.id)!;
    const b = overview.sites.find((section) => section.site.id === siteB.id)!;

    // Site A figures: average of 5 and 3 only — pending never counted, and
    // site B's 1★ never leaks in.
    expect(a.publicSummary).toEqual({ averageRating: 4, approvedCount: 2, breakdown: { '1': 0, '2': 0, '3': 1, '4': 0, '5': 1 } });
    expect(a.statusCounts).toEqual({ pending: 1, approved: 2, rejected: 0 });
    expect(a.reviews).toHaveLength(3);
    expect(a.reviews.every((review) => review.authorName !== 'Dan' && review.authorName !== 'Eva')).toBe(true);

    // Site B figures: average 1 from its single approved review — site A's
    // reviews and moderation state are invisible here.
    expect(b.publicSummary).toEqual({ averageRating: 1, approvedCount: 1, breakdown: { '1': 1, '2': 0, '3': 0, '4': 0, '5': 0 } });
    expect(b.statusCounts).toEqual({ pending: 0, approved: 1, rejected: 1 });
    expect(b.reviews.map((review) => review.authorName).sort()).toEqual(['Dan', 'Eva']);
    expect(b.moderationPath).toBe(`/cms/${siteB.id}/reviews`);
  });

  it('public rating summaries are per site and approved-only', async () => {
    await seedReview(siteA.id, { rating: 5, status: 'APPROVED', authorName: 'Alice' });
    await seedReview(siteA.id, { rating: 4, status: 'PENDING', authorName: 'Pending Pat' });
    await seedReview(siteA.id, { rating: 1, status: 'REJECTED', authorName: 'Rejected Rita' });
    await seedReview(siteB.id, { rating: 2, status: 'APPROVED', authorName: 'Dan' });

    const summaryA = await getEcommerceProductRatingSummary(contextA, productId);
    expect(summaryA).toEqual({ productId, averageRating: 5, reviewCount: 1, breakdown: { '1': 0, '2': 0, '3': 0, '4': 0, '5': 1 } });
    const summaryB = await getEcommerceProductRatingSummary(contextB, productId);
    expect(summaryB).toEqual({ productId, averageRating: 2, reviewCount: 1, breakdown: { '1': 0, '2': 1, '3': 0, '4': 0, '5': 0 } });

    // The public review list exposes only approved reviews of THIS site.
    const listA = await listEcommerceProductReviews(contextA, productId);
    expect(listA.reviews.map((review) => review.authorName)).toEqual(['Alice']);
    expect(listA.summary.reviewCount).toBe(1);
  });

  it('public review lists reject products that are not published on the requesting site', async () => {
    // A third site that does not publish the product can never read reviews.
    const storeId = (await createStore(prisma, 'Gamma store', { defaultDeliveryCharge: '60.00' })).id;
    const gamma = await prisma.ecommerceSite.create({
      data: {
        name: 'Shop Gamma', slug: unique('shop-gamma'), isActive: true,
        configuration: { create: { currency: 'BDT', orderStoreId: storeId } },
        stores: { create: { storeId } },
      },
    });
    const contextGamma = apiContext({ id: gamma.id, name: gamma.name, slug: gamma.slug });
    await seedReview(siteA.id, { rating: 5, status: 'APPROVED', authorName: 'Alice' });
    await expect(listEcommerceProductReviews(contextGamma, productId)).rejects.toThrow(DomainError);
    // Submitting a review through a site that does not publish the product is
    // rejected the same way.
    await expect(
      submitEcommerceReview(contextGamma, { productId, rating: 5, body: 'Great product', authorName: 'Zed' }, null),
    ).rejects.toThrow(DomainError);
  });

  it('submitted reviews land as pending on the submitting site only and count nowhere publicly until approved', async () => {
    await submitEcommerceReview(contextA, { productId, rating: 4, body: 'Really sturdy bag', authorName: 'Grace' }, null);
    const stored = await prisma.ecommerceProductReview.findMany({ where: { productId } });
    expect(stored).toHaveLength(1);
    expect(stored[0]?.siteId).toBe(siteA.id);
    expect(stored[0]?.status).toBe('PENDING');
    expect((await getEcommerceProductRatingSummary(contextA, productId)).reviewCount).toBe(0);
    expect((await getEcommerceProductRatingSummary(contextB, productId)).reviewCount).toBe(0);

    // Approval happens per site through the existing moderation command.
    await moderateEcommerceReview(admin, siteA.id, stored[0]!.id, { status: 'APPROVED' });
    expect((await getEcommerceProductRatingSummary(contextA, productId)).reviewCount).toBe(1);
    expect((await getEcommerceProductRatingSummary(contextB, productId)).reviewCount).toBe(0);
  });
});

describe('authorization for review visibility and moderation', () => {
  it('a user without ecommerce.view cannot read the per-site overview', async () => {
    await expect(getProductReviewsAcrossSites(staff, productId)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('ecommerce.view staff can read the overview, but moderation additionally needs ecommerce.manage', async () => {
    const review = await seedReview(siteA.id, { rating: 3, status: 'PENDING', authorName: 'Hank' });
    const overview = await getProductReviewsAcrossSites(viewer, productId);
    expect(overview.sites.find((section) => section.site.id === siteA.id)?.statusCounts.pending).toBe(1);
    await expect(moderateEcommerceReview(viewer, siteA.id, review.id, { status: 'APPROVED' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('moderation is site-scoped: approving through the wrong site id finds nothing', async () => {
    const review = await seedReview(siteA.id, { rating: 3, status: 'PENDING', authorName: 'Ivy' });
    await expect(moderateEcommerceReview(admin, siteB.id, review.id, { status: 'APPROVED' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const untouched = await prisma.ecommerceProductReview.findUniqueOrThrow({ where: { id: review.id } });
    expect(untouched.status).toBe('PENDING');
  });

  it('a product with reviews but no publication link still shows its history to staff', async () => {
    await prisma.ecommerceSiteProduct.delete({ where: { siteId_productId: { siteId: siteB.id, productId } } });
    await seedReview(siteB.id, { rating: 5, status: 'APPROVED', authorName: 'Jo' });
    const overview = await getProductReviewsAcrossSites(admin, productId);
    const b = overview.sites.find((section) => section.site.id === siteB.id)!;
    expect(b.site.isPublished).toBe(false);
    expect(b.publicSummary.approvedCount).toBe(1);
  });
});
