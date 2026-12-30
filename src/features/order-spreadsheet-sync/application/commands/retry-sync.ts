import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { NotFoundError } from '@/lib/errors';
import { requireStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Manual retry: makes the store's queued orders claimable immediately
 * (clears leases/backoff) without bumping generations — destinations that
 * already succeeded for the current generation+configuration are skipped
 * by the worker, so a retry never duplicates successful rows.
 */
export async function retryFailedSync(
  user: SessionUser,
  input: { storeId: string; destinationId?: string | null },
): Promise<{ requeued: number }> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');
  if (input.destinationId) {
    const destination = await prisma.orderSpreadsheetDestination.findUnique({
      where: { id: input.destinationId },
      select: { profile: { select: { storeId: true } } },
    });
    if (!destination || destination.profile.storeId !== input.storeId) {
      throw new NotFoundError('Spreadsheet destination');
    }
  }
  const requeued = await prisma.$executeRaw(Prisma.sql`
    UPDATE "OrderSpreadsheetSyncOutbox" AS queue
    SET "isPending" = true,
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
    FROM "Order" AS o
    WHERE o."id" = queue."orderId" AND o."storeId" = ${input.storeId}
  `);
  await recordActivity(prisma, user, {
    module: 'orders',
    action: 'SPREADSHEET_SYNC_RETRY',
    entityType: 'OrderSpreadsheetDestination',
    entityId: input.destinationId ?? undefined,
    storeId: input.storeId,
    afterData: { requeued },
  });
  return { requeued };
}
