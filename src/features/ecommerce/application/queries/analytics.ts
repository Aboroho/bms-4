import 'server-only';

import { randomBytes } from 'node:crypto';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { sha256, type EcommerceApiContext } from '@/features/ecommerce/infrastructure/credentials';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';


const VISITOR_SESSION_TTL_MS = 5 * 60_000;

function requireEcommercePermission(user: SessionUser, permission: 'ecommerce.manage' | 'ecommerce.analytics.view' | 'ecommerce.tracking.view') {
  if (!user.isSuperAdmin && !can(user, permission)) {
    throw new ForbiddenError(`You need the "${permission}" permission to perform this action.`);
  }
}

export async function issueEcommercePublicTrackingToken(user: SessionUser, siteId: string) {
  requireEcommercePermission(user, 'ecommerce.manage');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true, name: true } });
  if (!site) throw new NotFoundError('Ecommerce site');

  const token = `ec_track_${randomBytes(32).toString('base64url')}`;
  await withTransaction(async (tx) => {
    const existing = await tx.ecommerceAnalyticsConfig.findUnique({ where: { siteId }, select: { publicTokenHash: true } });
    await tx.ecommerceAnalyticsConfig.upsert({
      where: { siteId },
      create: { siteId, publicTokenHash: sha256(token) },
      update: { publicTokenHash: sha256(token), version: { increment: 1 } },
    });
    await recordActivity(tx, user, {
      module: 'ecommerce',
      action: 'PUBLIC_TRACKING_TOKEN_ROTATE',
      entityType: 'EcommerceSite',
      entityId: siteId,
      beforeData: { configured: Boolean(existing?.publicTokenHash) },
      afterData: { configured: true },
      reason: 'A publishable browser tracking key was rotated; plaintext is shown once and is not audited.',
    });
  });
  return { token, shownOnce: true };
}

export async function getEcommercePublicTrackingTokenStatus(user: SessionUser, siteId: string) {
  requireEcommercePermission(user, 'ecommerce.tracking.view');
  const config = await prisma.ecommerceAnalyticsConfig.findUnique({ where: { siteId }, select: { publicTokenHash: true } });
  if (!await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true } })) throw new NotFoundError('Ecommerce site');
  return { configured: Boolean(config?.publicTokenHash) };
}

export function assertEcommerceStorefrontOrigin(request: Request, context: EcommerceApiContext) {
  const origin = request.headers.get('origin');
  const publicBaseUrl = context.site.publicBaseUrl;
  if (!origin || !publicBaseUrl) throw new ValidationError('A configured storefront origin is required for public tracking.');
  try {
    if (new URL(origin).origin !== new URL(publicBaseUrl).origin) {
      throw new ValidationError('Public tracking requests must come from this site’s configured storefront origin.');
    }
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError('The storefront origin is invalid.');
  }
}

export async function recordEcommerceVisitorHeartbeat(
  context: EcommerceApiContext,
  request: Request,
  input: { visitorId: string; sessionId: string },
) {
  assertEcommerceStorefrontOrigin(request, context);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + VISITOR_SESSION_TTL_MS);
  const visitorHash = sha256(input.visitorId);
  const sessionHash = sha256(input.sessionId);
  await prisma.ecommerceVisitorSession.upsert({
    where: { siteId_sessionHash: { siteId: context.siteId, sessionHash } },
    create: { siteId: context.siteId, visitorHash, sessionHash, firstSeenAt: now, lastSeenAt: now, expiresAt },
    update: { visitorHash, lastSeenAt: now, expiresAt },
  });
  return { accepted: true, expiresInSeconds: Math.floor(VISITOR_SESSION_TTL_MS / 1000) };
}

export async function getEcommerceSiteAnalytics(user: SessionUser, siteId: string, days: number) {
  requireEcommercePermission(user, 'ecommerce.analytics.view');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true, name: true } });
  if (!site) throw new NotFoundError('Ecommerce site');

  const now = new Date();
  const effectiveDays = Number.isFinite(days) ? Math.max(1, Math.min(Math.trunc(days), 90)) : 30;
  const from = new Date(now.getTime() - effectiveDays * 24 * 60 * 60_000);
  const orderWhere = {
    createdAt: { gte: from, lte: now },
    ecommerceOrder: { siteId, isTest: false },
  } as const;
  const midnight = new Date(now);
  midnight.setUTCHours(0, 0, 0, 0);

  const [orderCount, orderValue, paidAtOrder, collected, cancelledOrders, topProducts, liveVisitors, todayVisitors, paymentStates] = await Promise.all([
    prisma.order.count({ where: orderWhere }),
    // The collectable amount is a record, not an Order column.
    prisma.orderCollectable.aggregate({ where: { order: { is: orderWhere } }, _sum: { amount: true } }),
    prisma.orderCollection.aggregate({
      where: { order: { is: orderWhere }, source: { not: 'COURIER' } },
      _sum: { amount: true },
    }),
    prisma.orderCollection.aggregate({ where: { order: { is: orderWhere } }, _sum: { amount: true } }),
    prisma.order.count({ where: { ...orderWhere, status: 'CANCELLED' } }),
    prisma.orderLine.groupBy({
      by: ['sku', 'productTitle'],
      where: { order: orderWhere },
      _sum: { quantity: true, lineTotal: true },
      orderBy: { _sum: { lineTotal: 'desc' } },
      take: 10,
    }),
    prisma.ecommerceVisitorSession.count({ where: { siteId, expiresAt: { gt: now } } }),
    prisma.ecommerceVisitorSession.count({ where: { siteId, firstSeenAt: { gte: midnight } } }),
    prisma.ecommerceOrder.groupBy({
      by: ['paymentStatus'],
      where: { siteId, isTest: false, createdAt: { gte: from, lte: now } },
      _count: { _all: true },
    }),
  ]);

  return {
    site,
    range: { from: from.toISOString(), to: now.toISOString(), days: effectiveDays },
    orders: {
      count: orderCount,
      cancelled: cancelledOrders,
      orderValue: String(orderValue._sum.amount ?? '0.00'),
      paidAtOrder: String(paidAtOrder._sum.amount ?? '0.00'),
      collected: String(collected._sum.amount ?? '0.00'),
    },
    visitors: { liveSessions: liveVisitors, sessionsToday: todayVisitors },
    payments: Object.fromEntries(paymentStates.map((entry) => [entry.paymentStatus, entry._count._all])),
    topProducts: topProducts.map((entry) => ({
      sku: entry.sku,
      title: entry.productTitle,
      quantity: entry._sum.quantity ?? 0,
      orderValue: String(entry._sum.lineTotal ?? '0.00'),
    })),
  };
}

export async function pruneEcommerceVisitorSessions(limit = 1000) {
  const expired = await prisma.ecommerceVisitorSession.findMany({
    where: { expiresAt: { lte: new Date() } },
    orderBy: { expiresAt: 'asc' },
    take: Math.max(1, Math.min(limit, 5000)),
    select: { id: true },
  });
  if (!expired.length) return 0;
  const result = await prisma.ecommerceVisitorSession.deleteMany({ where: { id: { in: expired.map((entry) => entry.id) }, expiresAt: { lte: new Date() } } });
  return result.count;
}
