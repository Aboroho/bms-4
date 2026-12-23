import 'server-only';

import { prisma } from '@/lib/db';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { ApiRequestError } from '@/lib/api/http';
import { type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { enforceEcommerceRateLimit, ECOMMERCE_RATE_LIMITS } from '@/features/ecommerce/infrastructure/rate-limit';
import { sanitizePlainText } from '@/features/ecommerce/domain/policies/content';
import type { EcommerceCustomerIdentity } from './cart';

/**
 * Product reviews & ratings (§5).
 *
 * - Site-scoped; only products published on the site can be reviewed.
 * - rating 1–5, plain-text body/title (markup stripped server-side), author
 *   name required for guests — guests are never forced to create an account.
 * - verifiedPurchase is derived SERVER-SIDE from delivered order lines of the
 *   authenticated customer account (never from client input).
 * - One review per customer account per product per site (unique constraint);
 * - Everything lands as PENDING; only APPROVED reviews are public and counted
 *   in rating summaries. CMS moderators approve/reject.
 */

export type SubmitReviewInput = {
  productId: string;
  rating: number;
  title?: string;
  body: string;
  authorName?: string;
};

/** Delivered statuses that make a customer's order line a verified purchase. */
const DELIVERED_LINE_STATUSES = ['DELIVERED'] as const;

async function findVerifiedDeliveredOrderLine(siteId: string, productId: string, customerId: string): Promise<{ orderId: string } | null> {
  const line = await prisma.orderLine.findFirst({
    where: {
      stockItem: { productId },
      status: { in: [...DELIVERED_LINE_STATUSES] },
      order: { ecommerceOrder: { siteId, customerAccount: { customerId } } },
    },
    select: { orderId: true },
    orderBy: { order: { createdAt: 'desc' } },
  });
  return line ? { orderId: line.orderId } : null;
}

export async function submitEcommerceReview(
  context: EcommerceApiContext,
  input: SubmitReviewInput,
  identity: EcommerceCustomerIdentity | null,
) {
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
    throw new ValidationError('Rating must be a whole number between 1 and 5.');
  }
  const body = sanitizePlainText(input.body ?? '', 2000);
  if (body.length < 3) throw new ValidationError('Please write a short review (at least 3 characters).');
  const title = input.title ? sanitizePlainText(input.title, 200) || null : null;
  const authorName = sanitizePlainText(identity?.name ?? input.authorName ?? '', 150);
  if (authorName.length < 2) throw new ValidationError('Please provide a display name for the review.');

  await enforceEcommerceRateLimit(
    ECOMMERCE_RATE_LIMITS.reviewSubmit,
    `${context.siteId}:${identity ? `acct:${identity.accountId}` : `guest:${authorName.toLowerCase()}`}`,
  );

  const published = await prisma.ecommerceSiteProduct.findUnique({
    where: { siteId_productId: { siteId: context.siteId, productId: input.productId } },
    select: { isPublished: true },
  });
  if (!published?.isPublished) throw new NotFoundError('Product');

  // Verified purchase: only from THIS account's delivered lines on THIS site.
  const verified = identity ? await findVerifiedDeliveredOrderLine(context.siteId, input.productId, identity.customerId) : null;

  if (identity) {
    const existing = await prisma.ecommerceProductReview.findUnique({
      where: { siteId_productId_customerAccountId: { siteId: context.siteId, productId: input.productId, customerAccountId: identity.accountId } },
      select: { id: true },
    });
    if (existing) throw new ApiRequestError(409, 'ALREADY_REVIEWED', 'You have already submitted a review for this product.');
  }

  const review = await prisma.ecommerceProductReview.create({
    data: {
      siteId: context.siteId,
      productId: input.productId,
      customerAccountId: identity?.accountId ?? null,
      orderId: verified?.orderId ?? null,
      rating: input.rating,
      title,
      body,
      authorName,
      verifiedPurchase: Boolean(verified),
      status: 'PENDING',
    },
    select: { id: true, status: true, verifiedPurchase: true, createdAt: true },
  });
  return {
    id: review.id,
    status: review.status,
    verifiedPurchase: review.verifiedPurchase,
    createdAt: review.createdAt.toISOString(),
    message: 'Thank you! Your review was received and will appear once it has been approved.',
  };
}

export type PublicReviewSummary = {
  productId: string;
  averageRating: number;
  reviewCount: number;
  /** Count per star 1..5. */
  breakdown: Record<'1' | '2' | '3' | '4' | '5', number>;
};

export async function getEcommerceProductRatingSummary(context: EcommerceApiContext, productId: string): Promise<PublicReviewSummary> {
  const grouped = await prisma.ecommerceProductReview.groupBy({
    by: ['rating'],
    where: { siteId: context.siteId, productId, status: 'APPROVED' },
    _count: { rating: true },
  });
  const breakdown = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
  let total = 0;
  let count = 0;
  for (const row of grouped) {
    breakdown[String(row.rating) as keyof typeof breakdown] = row._count.rating;
    total += row.rating * row._count.rating;
    count += row._count.rating;
  }
  return { productId, averageRating: count ? Math.round((total / count) * 100) / 100 : 0, reviewCount: count, breakdown };
}

/** Approved reviews only — safe DTO, no account/order internals. */
export async function listEcommerceProductReviews(
  context: EcommerceApiContext,
  productId: string,
  options: { page?: number; pageSize?: number } = {},
) {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, options.pageSize ?? 10));
  const published = await prisma.ecommerceSiteProduct.findUnique({
    where: { siteId_productId: { siteId: context.siteId, productId } },
    select: { isPublished: true },
  });
  if (!published?.isPublished) throw new NotFoundError('Product');
  const where = { siteId: context.siteId, productId, status: 'APPROVED' as const };
  const [total, reviews] = await Promise.all([
    prisma.ecommerceProductReview.count({ where }),
    prisma.ecommerceProductReview.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: { id: true, rating: true, title: true, body: true, authorName: true, verifiedPurchase: true, createdAt: true },
    }),
  ]);
  const summary = await getEcommerceProductRatingSummary(context, productId);
  return {
    summary,
    reviews: reviews.map((review) => ({ ...review, createdAt: review.createdAt.toISOString() })),
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}

/** Whether the authenticated customer may review this product now (delivered purchase or plain yes). */
export async function getEcommerceReviewEligibility(context: EcommerceApiContext, productId: string, identity: EcommerceCustomerIdentity | null) {
  if (!identity) return { canReview: true, verifiedPurchase: false, alreadyReviewed: false };
  const [existing, verified] = await Promise.all([
    prisma.ecommerceProductReview.findUnique({
      where: { siteId_productId_customerAccountId: { siteId: context.siteId, productId, customerAccountId: identity.accountId } },
      select: { id: true, status: true },
    }),
    findVerifiedDeliveredOrderLine(context.siteId, productId, identity.customerId),
  ]);
  return {
    canReview: !existing,
    alreadyReviewed: Boolean(existing),
    existingStatus: existing?.status ?? null,
    verifiedPurchase: Boolean(verified),
  };
}
