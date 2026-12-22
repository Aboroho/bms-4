import 'server-only';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';

import { assertPermission } from './site-admin-queries';
import type { SessionUser } from '@/lib/auth/session';

export async function listEcommerceTrackingLogs(user: SessionUser, siteId: string) {
  assertPermission(user, 'ecommerce.tracking.view');
  const site = await prisma.ecommerceSite.findUnique({ where: { id: siteId }, select: { id: true } });
  if (!site) throw new NotFoundError('Ecommerce site');
  const logs = await prisma.ecommerceTrackingLog.findMany({ where: { siteId }, orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, orderId: true, eventType: true, status: true, attempts: true, nextAttemptAt: true, lastHttpStatus: true, lastError: true, deliveredAt: true, createdAt: true } });
  return logs.map((log) => ({ ...log, nextAttemptAt: log.nextAttemptAt.toISOString(), deliveredAt: log.deliveredAt?.toISOString() ?? null, createdAt: log.createdAt.toISOString() }));
}
