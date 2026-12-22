import 'server-only';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';

import { assertPermission } from '../queries/site-admin-queries';
import type { SessionUser } from '@/lib/auth/session';

export async function retryEcommerceTracking(user: SessionUser, siteId: string, logId: string) {
  assertPermission(user, 'ecommerce.tracking.retry');
  const result = await prisma.ecommerceTrackingLog.updateMany({
    where: { id: logId, siteId, status: { in: ['FAILED', 'RETRY'] } },
    data: { status: 'PENDING', attempts: 0, nextAttemptAt: new Date(), leaseToken: null, leaseExpiresAt: null, lastError: null, lastHttpStatus: null, deliveredAt: null },
  });
  if (!result.count) throw new NotFoundError('Retryable tracking delivery');
  return { logId, queued: true };
}
