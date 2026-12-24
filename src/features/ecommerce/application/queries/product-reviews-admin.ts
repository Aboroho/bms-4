import 'server-only';
import { prisma } from '@/lib/db';
import { ForbiddenError } from '@/lib/errors';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Per-site review overview for one product, for the Reviews tab on the BMS
 * product details page.
 *
 * Strictly site-specific: every figure below is scoped by BOTH productId and
 * siteId, and a product that is sold on several storefronts gets one fully
 * separated section per site. Ratings and counts are NEVER combined across
 * sites, and no review or moderation information from one site is ever
 * returned in another site's section. This is a read model over the existing
 * EcommerceProductReview system — no second review storage or moderation
 * logic exists; moderation itself stays on the per-site CMS reviews page
 * (/cms/[siteId]/reviews), which each section links to.
 *
 * Authorization is checked here, server-side: viewing requires
 * `ecommerce.view`. The public figures (average rating, review count,
 * distribution) are computed from APPROVED reviews only; the per-status
 * counts and the review list (which includes pending and rejected entries and
 * therefore moderation state) are staff information returned only after that
 * permission check.
 */

export type ProductSiteReview = {
  id: string;
  rating: number;
  title: string | null;
  body: string;
  authorName: string;
  verifiedPurchase: boolean;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  createdAt: string;
};

export type ProductSiteReviewsSection = {
  site: { id: string; name: string; slug: string; isActive: boolean; isPublished: boolean };
  /** Public figures — APPROVED reviews only, exactly what shoppers see. */
  publicSummary: {
    averageRating: number;
    approvedCount: number;
    breakdown: Record<'1' | '2' | '3' | '4' | '5', number>;
  };
  /** Staff-only moderation counts per status for this site. */
  statusCounts: { pending: number; approved: number; rejected: number };
  /** Most recent reviews for THIS site only (all statuses — staff view). */
  reviews: ProductSiteReview[];
  /** Existing per-site moderation page. */
  moderationPath: string;
};

export type ProductReviewsAcrossSites = {
  productId: string;
  sites: ProductSiteReviewsSection[];
};

const REVIEWS_PER_SITE_LIMIT = 50;

export async function getProductReviewsAcrossSites(user: SessionUser, productId: string): Promise<ProductReviewsAcrossSites> {
  if (!(user.isSuperAdmin || can(user, 'ecommerce.view'))) {
    throw new ForbiddenError('You do not have permission to view product reviews.');
  }

  // The sites this product belongs to: existing publication links plus any
  // site that has reviews for it (so a product unpublished after receiving
  // reviews still shows its history to staff).
  const [overrides, reviewSites] = await Promise.all([
    prisma.ecommerceSiteProduct.findMany({
      where: { productId },
      select: { siteId: true, isPublished: true, site: { select: { id: true, name: true, slug: true, isActive: true } } },
    }),
    prisma.ecommerceProductReview.findMany({ where: { productId }, distinct: ['siteId'], select: { siteId: true } }),
  ]);
  const knownSiteIds = new Set(overrides.map((override) => override.siteId));
  const extraSiteIds = reviewSites.map((row) => row.siteId).filter((siteId) => !knownSiteIds.has(siteId));
  const extraSites = extraSiteIds.length
    ? await prisma.ecommerceSite.findMany({ where: { id: { in: extraSiteIds } }, select: { id: true, name: true, slug: true, isActive: true } })
    : [];

  const siteEntries = [
    ...overrides.map((override) => ({ site: override.site, isPublished: override.isPublished })),
    ...extraSites.map((site) => ({ site, isPublished: false })),
  ].sort((a, b) => a.site.name.localeCompare(b.site.name));

  const sites: ProductSiteReviewsSection[] = [];
  for (const entry of siteEntries) {
    const scope = { productId, siteId: entry.site.id } as const;
    const [ratingGroups, statusGroups, reviews] = await Promise.all([
      prisma.ecommerceProductReview.groupBy({ by: ['rating'], where: { ...scope, status: 'APPROVED' }, _count: { rating: true } }),
      prisma.ecommerceProductReview.groupBy({ by: ['status'], where: scope, _count: { status: true } }),
      prisma.ecommerceProductReview.findMany({
        where: scope,
        orderBy: { createdAt: 'desc' },
        take: REVIEWS_PER_SITE_LIMIT,
        select: { id: true, rating: true, title: true, body: true, authorName: true, verifiedPurchase: true, status: true, createdAt: true },
      }),
    ]);

    const breakdown = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
    let total = 0;
    let approvedCount = 0;
    for (const row of ratingGroups) {
      breakdown[String(row.rating) as keyof typeof breakdown] = row._count.rating;
      total += row.rating * row._count.rating;
      approvedCount += row._count.rating;
    }
    const statusCounts = { pending: 0, approved: 0, rejected: 0 };
    for (const row of statusGroups) {
      if (row.status === 'PENDING') statusCounts.pending = row._count.status;
      else if (row.status === 'APPROVED') statusCounts.approved = row._count.status;
      else if (row.status === 'REJECTED') statusCounts.rejected = row._count.status;
    }

    sites.push({
      site: { ...entry.site, isPublished: entry.isPublished },
      publicSummary: {
        averageRating: approvedCount ? Math.round((total / approvedCount) * 100) / 100 : 0,
        approvedCount,
        breakdown,
      },
      statusCounts,
      reviews: reviews.map((review) => ({ ...review, createdAt: review.createdAt.toISOString() })),
      moderationPath: `/cms/${entry.site.id}/reviews`,
    });
  }

  return { productId, sites };
}
