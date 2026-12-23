import 'server-only';

import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { getEcommerceProductRatingSummary } from '../commands/reviews';

/**
 * Public storefront content (§8 pages, §9 banners, §5 review display).
 *
 * Everything is scoped to the AUTHENTICATED SITE of the API credential and
 * returns only published/active/approved records through explicit DTOs — no
 * internal fields (moderation names, authors, schedules internals) leak.
 */

export async function listEcommercePublishedPages(context: EcommerceApiContext) {
  const pages = await prisma.ecommercePage.findMany({
    where: { siteId: context.siteId, isPublished: true },
    orderBy: { title: 'asc' },
    select: { id: true, slug: true, title: true, seoTitle: true, seoDescription: true, publishedAt: true, updatedAt: true },
  });
  return pages.map((page) => ({
    ...page,
    publishedAt: page.publishedAt?.toISOString() ?? null,
    updatedAt: page.updatedAt.toISOString(),
  }));
}

export async function getEcommercePublishedPage(context: EcommerceApiContext, slug: string) {
  const page = await prisma.ecommercePage.findUnique({
    where: { siteId_slug: { siteId: context.siteId, slug: slug.toLowerCase() } },
    select: { id: true, slug: true, title: true, content: true, seoTitle: true, seoDescription: true, isPublished: true, publishedAt: true, updatedAt: true },
  });
  if (!page || !page.isPublished) throw new NotFoundError('Page');
  return {
    id: page.id,
    slug: page.slug,
    title: page.title,
    content: page.content, // sanitized at write time — safe HTML only
    seoTitle: page.seoTitle,
    seoDescription: page.seoDescription,
    publishedAt: page.publishedAt?.toISOString() ?? null,
    updatedAt: page.updatedAt.toISOString(),
  };
}

/** Active banners inside their optional schedule window, ordered for display. */
export async function listEcommerceActiveBanners(context: EcommerceApiContext, placement?: string) {
  const now = new Date();
  const banners = await prisma.ecommerceBanner.findMany({
    where: {
      siteId: context.siteId,
      isActive: true,
      ...(placement ? { placement: placement.toLowerCase() } : {}),
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
      ],
    },
    orderBy: [{ placement: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true, title: true, description: true, imageUrl: true, mobileImageUrl: true,
      altText: true, ctaText: true, ctaUrl: true, placement: true, sortOrder: true,
    },
  });
  return { banners };
}

/** Rating summaries for many products at once (catalogue cards). */
export async function getEcommerceRatingSummaries(context: EcommerceApiContext, productIds: string[]) {
  const ids = [...new Set(productIds)].slice(0, 100);
  const grouped = await prisma.ecommerceProductReview.groupBy({
    by: ['productId', 'rating'],
    where: { siteId: context.siteId, productId: { in: ids }, status: 'APPROVED' },
    _count: { rating: true },
  });
  const map = new Map<string, { total: number; count: number }>();
  for (const row of grouped) {
    const current = map.get(row.productId) ?? { total: 0, count: 0 };
    current.total += row.rating * row._count.rating;
    current.count += row._count.rating;
    map.set(row.productId, current);
  }
  return ids.map((productId) => {
    const entry = map.get(productId);
    return {
      productId,
      averageRating: entry && entry.count ? Math.round((entry.total / entry.count) * 100) / 100 : 0,
      reviewCount: entry?.count ?? 0,
    };
  });
}

export { getEcommerceProductRatingSummary };
