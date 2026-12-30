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
 * Lease safety: a retry NEVER clears an unexpired worker lease. The
 * generation is bumped atomically (so the retry runs right after the active
 * attempt finishes the older generation) while the lease token/until are
 * preserved by CASE; expired leases are cleared and immediately claimable.
 * Such in-flight orders are reported back as `deferred`, not as completed.
 *
 * Store-wide retry applies the same rule per enabled destination.
 * Disabled destinations/profiles are never retried: re-enable first.
 */
export async function retryFailedSync(
  user: SessionUser,
  input: { storeId: string; destinationId?: string | null },
): Promise<{ requeued: number; deferred: number }> {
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
  let deferred = 0;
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
        "leaseToken" = CASE
          WHEN "OrderSpreadsheetSyncOutbox"."leaseUntil" > CURRENT_TIMESTAMP
          THEN "OrderSpreadsheetSyncOutbox"."leaseToken" ELSE NULL END,
        "leaseUntil" = CASE
          WHEN "OrderSpreadsheetSyncOutbox"."leaseUntil" > CURRENT_TIMESTAMP
          THEN "OrderSpreadsheetSyncOutbox"."leaseUntil" ELSE NULL END,
        "lastError" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
    `);
    // Orders whose scoped row is currently leased by a worker: the retry is
    // safely queued behind the active attempt (generation bumped above, lease
    // preserved atomically by the CASE) rather than stealing the lease and
    // racing a duplicate write. Reported separately so the UI never claims
    // such retries already ran.
    const deferredRows = await prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
      SELECT COUNT(*) AS count
      FROM "OrderSpreadsheetSyncOutbox" AS queue
      JOIN "OrderSpreadsheetSyncState" AS state
        ON state."orderId" = queue."orderId" AND state."destinationId" = ${destinationId}
      WHERE queue."scopeKey" = ${destinationId}
        AND queue."leaseUntil" > CURRENT_TIMESTAMP
        AND state."lastError" IS NOT NULL
    `);
    deferred += Number(deferredRows[0]?.count ?? 0);
  }

  await recordActivity(prisma, user, {
    module: 'orders',
    action: 'SPREADSHEET_SYNC_RETRY',
    entityType: 'OrderSpreadsheetDestination',
    entityId: input.destinationId ?? undefined,
    storeId: input.storeId,
    afterData: { requeued, deferred, destinationId: input.destinationId ?? null },
  });
  return { requeued, deferred };
}
