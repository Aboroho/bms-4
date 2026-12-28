import 'server-only';

import { prisma } from '@/lib/db';
import { withTransaction, isUniqueConstraintError } from '@/lib/db-utils';
import { getMediaContext } from '@/features/media/server';
import { removeReferencesForSource, syncBannerReferences } from '@/features/media/server';
import { ConflictError, NotFoundError, ValidationError } from '@/lib/errors';
import { isValidImageUrl } from '@/lib/storage';
import { sanitizeEcommerceHtml, isSafeBannerUrl, normalizePageSlug } from '@/features/ecommerce/domain/policies/content';
import { assertPermission } from '../queries/site-admin-queries';
import type { SessionUser } from '@/lib/auth/session';

/**
 * CMS-managed storefront content (§8 static pages, §9 banners).
 *
 * Every operation is site-scoped: the siteId from the (permission-checked)
 * admin request is part of every where-clause, so a page/banner id from
 * another site can never be read or mutated through this site (IDOR guard).
 * Content is sanitized server-side on write; banner URLs are validated.
 */

// ---------------------------------------------------------------- pages (§8)

export type UpsertPageInput = {
  siteId: string;
  pageId?: string;
  slug: string;
  title: string;
  content: string;
  seoTitle?: string | null;
  seoDescription?: string | null;
  isPublished?: boolean;
};

export async function listEcommercePagesAdmin(user: SessionUser, siteId: string) {
  assertPermission(user, 'ecommerce.view');
  await requireSite(siteId);
  const pages = await prisma.ecommercePage.findMany({
    where: { siteId },
    orderBy: { updatedAt: 'desc' },
  });
  return pages.map((page) => ({ ...page, publishedAt: page.publishedAt?.toISOString() ?? null, createdAt: page.createdAt.toISOString(), updatedAt: page.updatedAt.toISOString() }));
}

export async function upsertEcommercePage(user: SessionUser, input: UpsertPageInput) {
  assertPermission(user, 'ecommerce.manage');
  await requireSite(input.siteId);
  const slug = normalizePageSlug(input.slug);
  if (!slug) throw new ValidationError('Provide a valid page slug (letters, numbers and hyphens).');
  const title = input.title.trim();
  if (title.length < 2 || title.length > 200) throw new ValidationError('Page title must be 2–200 characters.');
  const content = sanitizeEcommerceHtml(input.content ?? '');
  if (!content.trim()) throw new ValidationError('Page content cannot be empty.');

  const data = {
    slug,
    title,
    content,
    seoTitle: input.seoTitle?.trim() || null,
    seoDescription: input.seoDescription?.trim() || null,
    updatedByName: user.name.slice(0, 150),
  };
  try {
    if (input.pageId) {
      const existing = await prisma.ecommercePage.findFirst({ where: { id: input.pageId, siteId: input.siteId } });
      if (!existing) throw new NotFoundError('Page');
      const isPublished = input.isPublished ?? existing.isPublished;
      const updated = await prisma.ecommercePage.update({
        where: { id: existing.id },
        data: {
          ...data,
          isPublished,
          publishedAt: isPublished ? (existing.publishedAt ?? new Date()) : null,
        },
      });
      return updated;
    }
    const created = await prisma.ecommercePage.create({
      data: {
        siteId: input.siteId,
        ...data,
        isPublished: input.isPublished ?? false,
        publishedAt: input.isPublished ? new Date() : null,
        createdByName: user.name.slice(0, 150),
      },
    });
    return created;
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ConflictError('A page with this slug already exists on this site.');
    throw error;
  }
}

export async function setEcommercePagePublished(user: SessionUser, siteId: string, pageId: string, isPublished: boolean) {
  assertPermission(user, 'ecommerce.manage');
  const existing = await prisma.ecommercePage.findFirst({ where: { id: pageId, siteId } });
  if (!existing) throw new NotFoundError('Page');
  return prisma.ecommercePage.update({
    where: { id: existing.id },
    data: { isPublished, publishedAt: isPublished ? (existing.publishedAt ?? new Date()) : null, updatedByName: user.name.slice(0, 150) },
  });
}

export async function deleteEcommercePage(user: SessionUser, siteId: string, pageId: string) {
  assertPermission(user, 'ecommerce.manage');
  const deleted = await prisma.ecommercePage.deleteMany({ where: { id: pageId, siteId } });
  if (deleted.count !== 1) throw new NotFoundError('Page');
  return { deleted: true };
}

// --------------------------------------------------------------- banners (§9)

export type UpsertBannerInput = {
  siteId: string;
  bannerId?: string;
  title?: string | null;
  description?: string | null;
  imageUrl: string;
  mobileImageUrl?: string | null;
  altText: string;
  ctaText?: string | null;
  ctaUrl?: string | null;
  placement: string;
  sortOrder: number;
  isActive: boolean;
  startsAt?: string | null;
  endsAt?: string | null;
};

export async function listEcommerceBannersAdmin(user: SessionUser, siteId: string) {
  assertPermission(user, 'ecommerce.view');
  await requireSite(siteId);
  const banners = await prisma.ecommerceBanner.findMany({
    where: { siteId },
    orderBy: [{ placement: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
  });
  return banners.map((banner) => ({
    ...banner,
    startsAt: banner.startsAt?.toISOString() ?? null,
    endsAt: banner.endsAt?.toISOString() ?? null,
    createdAt: banner.createdAt.toISOString(),
    updatedAt: banner.updatedAt.toISOString(),
  }));
}

export async function upsertEcommerceBanner(user: SessionUser, input: UpsertBannerInput) {
  assertPermission(user, 'ecommerce.manage');
  await requireSite(input.siteId);
  if (!isValidImageUrl(input.imageUrl)) throw new ValidationError('Provide a valid banner image URL (uploaded image or http(s)).');
  if (input.mobileImageUrl && !isValidImageUrl(input.mobileImageUrl)) throw new ValidationError('Provide a valid mobile image URL (uploaded image or http(s)).');
  const altText = input.altText.trim();
  if (altText.length < 2 || altText.length > 200) throw new ValidationError('Alt text is required (2–200 characters).');
  if (input.ctaUrl && !isSafeBannerUrl(input.ctaUrl)) {
    throw new ValidationError('The CTA URL must be an http(s) address or a site-relative path such as /offers.');
  }
  if (input.ctaText && !input.ctaUrl) throw new ValidationError('A CTA URL is required when CTA text is set.');
  const placement = input.placement.trim().toLowerCase().slice(0, 60) || 'hero';
  const startsAt = input.startsAt ? new Date(input.startsAt) : null;
  const endsAt = input.endsAt ? new Date(input.endsAt) : null;
  if (startsAt && Number.isNaN(startsAt.getTime())) throw new ValidationError('Invalid schedule start date.');
  if (endsAt && Number.isNaN(endsAt.getTime())) throw new ValidationError('Invalid schedule end date.');
  if (startsAt && endsAt && endsAt <= startsAt) throw new ValidationError('The schedule end must be after the start.');

  const data = {
    title: input.title?.trim() || null,
    description: input.description?.trim() || null,
    imageUrl: input.imageUrl.trim(),
    mobileImageUrl: input.mobileImageUrl?.trim() || null,
    altText,
    ctaText: input.ctaText?.trim() || null,
    ctaUrl: input.ctaUrl?.trim() || null,
    placement,
    sortOrder: Math.max(0, Math.floor(input.sortOrder)),
    isActive: input.isActive,
    startsAt,
    endsAt,
    updatedByName: user.name.slice(0, 150),
  };
  const urlConfig = (await getMediaContext()).urlConfig;
  if (input.bannerId) {
    const existing = await prisma.ecommerceBanner.findFirst({ where: { id: input.bannerId, siteId: input.siteId } });
    if (!existing) throw new NotFoundError('Banner');
    return withTransaction(async (tx) => {
      const updated = await tx.ecommerceBanner.update({ where: { id: existing.id }, data });
      await syncBannerReferences(tx, existing.id, urlConfig);
      return updated;
    });
  }
  return withTransaction(async (tx) => {
    const created = await tx.ecommerceBanner.create({ data: { siteId: input.siteId, ...data, createdByName: user.name.slice(0, 150) } });
    await syncBannerReferences(tx, created.id, urlConfig);
    return created;
  });
}

export async function setEcommerceBannerActive(user: SessionUser, siteId: string, bannerId: string, isActive: boolean) {
  assertPermission(user, 'ecommerce.manage');
  const existing = await prisma.ecommerceBanner.findFirst({ where: { id: bannerId, siteId } });
  if (!existing) throw new NotFoundError('Banner');
  return prisma.ecommerceBanner.update({ where: { id: existing.id }, data: { isActive, updatedByName: user.name.slice(0, 150) } });
}

export async function deleteEcommerceBanner(user: SessionUser, siteId: string, bannerId: string) {
  assertPermission(user, 'ecommerce.manage');
  const result = await withTransaction(async (tx) => {
    const deleted = await tx.ecommerceBanner.deleteMany({ where: { id: bannerId, siteId } });
    if (deleted.count !== 1) throw new NotFoundError('Banner');
    await removeReferencesForSource(tx, 'EcommerceBanner', bannerId);
    return { deleted: true };
  });
  return result;
}

// ---------------------------------------------------- review moderation (§5)

export async function listEcommerceReviewsAdmin(user: SessionUser, siteId: string, options: { status?: 'PENDING' | 'APPROVED' | 'REJECTED'; page?: number } = {}) {
  assertPermission(user, 'ecommerce.view');
  await requireSite(siteId);
  const page = Math.max(1, options.page ?? 1);
  const pageSize = 20;
  const where = { siteId, ...(options.status ? { status: options.status } : {}) };
  const [total, reviews] = await Promise.all([
    prisma.ecommerceProductReview.count({ where }),
    prisma.ecommerceProductReview.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true, rating: true, title: true, body: true, authorName: true, verifiedPurchase: true,
        status: true, moderatedByName: true, moderatedAt: true, rejectionReason: true, createdAt: true,
        product: { select: { id: true, title: true } },
      },
    }),
  ]);
  return {
    reviews: reviews.map((review) => ({ ...review, moderatedAt: review.moderatedAt?.toISOString() ?? null, createdAt: review.createdAt.toISOString() })),
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}

export async function moderateEcommerceReview(user: SessionUser, siteId: string, reviewId: string, decision: { status: 'APPROVED' | 'REJECTED'; rejectionReason?: string }) {
  assertPermission(user, 'ecommerce.manage');
  const review = await prisma.ecommerceProductReview.findFirst({ where: { id: reviewId, siteId } });
  if (!review) throw new NotFoundError('Review');
  if (decision.status === 'REJECTED' && decision.rejectionReason && decision.rejectionReason.length > 300) {
    throw new ValidationError('Rejection reason must be at most 300 characters.');
  }
  return prisma.ecommerceProductReview.update({
    where: { id: review.id },
    data: {
      status: decision.status,
      moderatedByName: user.name.slice(0, 150),
      moderatedAt: new Date(),
      rejectionReason: decision.status === 'REJECTED' ? decision.rejectionReason?.trim() || null : null,
    },
  });
}

export async function deleteEcommerceReview(user: SessionUser, siteId: string, reviewId: string) {
  assertPermission(user, 'ecommerce.manage');
  const deleted = await prisma.ecommerceProductReview.deleteMany({ where: { id: reviewId, siteId } });
  if (deleted.count !== 1) throw new NotFoundError('Review');
  return { deleted: true };
}

async function requireSite(siteId: string) {
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  return site;
}

/** Audit helper shared by CMS server actions (withActivity). */
export { withTransaction };
