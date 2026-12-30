import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { recordActivity } from '@/lib/activity';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { requireStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Manual retry of failed synchronizations.
 *
 * Destination-scoped: requeues ONLY orders whose last attempt to that
 * destination failed (SyncState.lastError), as destination-targeted queue
 * rows — other destinations are never touched, and destinations that
 * already succeeded for the current generation+configuration are skipped
 * by the worker, so a retry can never duplicate a successful row. Retrying
 * also revives parked rows (permanent/attention/conflict failures wait
 * here until a human fixes the cause and retries, or adjusts configuration).
 *
 * Store-wide retry applies the same rule per enabled destination.
 * Disabled destinations/profiles are never retried: re-enable first.
 */
export async function retryFailedSync(
  user: SessionUser,
  input: { storeId: string; destinationId?: string | null },
): Promise<{ requeued: number }> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');

  let destinationIds: string[];
  if (input.destinationId) {
    const destination = await prisma.orderSpreadsheetDestination.findUnique({
      where: { id: input.destinationId },
      select: { isEnabled: true, profile: { select: { storeId: true, enabled: true } } },
    });
    if (!destination || destination.profile.storeId !== input.storeId) {
      throw new NotFoundError('Spreadsheet destination');
    }
    if (!destination.isEnabled || !destination.profile.enabled) {
      throw new ValidationError('Enable that destination before retrying its failed orders.');
    }
    destinationIds = [input.destinationId];
  } else {
    const profile = await prisma.orderSpreadsheetProfile.findUnique({
      where: { storeId: input.storeId },
      select: {
        enabled: true,
        destinations: { where: { isEnabled: true }, select: { id: true } },
      },
    });
    if (!profile?.enabled) {
      throw new ValidationError('Spreadsheet sync is not enabled for this store. Enable it before retrying.');
    }
    destinationIds = profile.destinations.map((d) => d.id);
  }

  let requeued = 0;
  for (const destinationId of destinationIds) {
    requeued += await prisma.$executeRaw(Prisma.sql`
      INSERT INTO "OrderSpreadsheetSyncOutbox" (
        "orderId", "scopeKey", "generation", "processedGeneration", "isPending", "attempts", "createdAt", "updatedAt"
      )
      SELECT state."orderId", ${destinationId}, 1, 0, true, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
      FROM "OrderSpreadsheetSyncState" AS state
      JOIN "Order" AS o ON o."id" = state."orderId"
      WHERE state."destinationId" = ${destinationId}
        AND state."lastError" IS NOT NULL
        AND o."storeId" = ${input.storeId}
      ON CONFLICT ("orderId", "scopeKey") DO UPDATE SET
        "generation" = "OrderSpreadsheetSyncOutbox"."generation" + 1,
        "isPending" = true,
        "parkedAt" = NULL,
        "parkReason" = NULL,
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "lastError" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
    `);
  }

  await recordActivity(prisma, user, {
    module: 'orders',
    action: 'SPREADSHEET_SYNC_RETRY',
    entityType: 'OrderSpreadsheetDestination',
    entityId: input.destinationId ?? undefined,
    storeId: input.storeId,
    afterData: { requeued, destinationId: input.destinationId ?? null },
  });
  return { requeued };
}
