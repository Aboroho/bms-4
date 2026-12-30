import 'server-only';

import { Prisma } from '@prisma/client';
import type { Tx } from '@/lib/db';

/**
 * Application-level enqueue for spreadsheet synchronization. The database
 * triggers (`bms_enqueue_order_spreadsheet_sync`) do this for every ordinary
 * order mutation (all-destinations scope); this function exists for the
 * explicit paths (historical backfill, manual retry) and for tests. It runs
 * entirely inside the caller's transaction, performs no network I/O,
 * coalesces by generation, preserves an unexpired worker lease exactly like
 * the trigger, and clears any park (fresh intent always deserves an attempt).
 *
 * Scope: `destinationId` omitted/null queues the all-destinations row
 * (scopeKey ''); a destination id queues ONLY that destination's row, and
 * the worker preserves that targeting until the Google write happens.
 */
export async function enqueueOrderSpreadsheetSync(
  tx: Tx,
  orderId: string,
  destinationId?: string | null,
): Promise<boolean> {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { storeId: true } });
  if (!order) return false;

  if (destinationId) {
    const destination = await tx.orderSpreadsheetDestination.findFirst({
      where: {
        id: destinationId,
        isEnabled: true,
        profile: { storeId: order.storeId, enabled: true },
      },
      select: { id: true },
    });
    if (!destination) return false;
  } else {
    const profile = await tx.orderSpreadsheetProfile.findFirst({
      where: {
        storeId: order.storeId,
        enabled: true,
        destinations: { some: { isEnabled: true } },
      },
      select: { id: true },
    });
    if (!profile) return false;
  }

  const scopeKey = destinationId ?? '';
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO "OrderSpreadsheetSyncOutbox" (
      "orderId", "scopeKey", "generation", "processedGeneration", "isPending", "createdAt", "updatedAt"
    ) VALUES (${orderId}, ${scopeKey}, 1, 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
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
  return true;
}

/**
 * Makes parked work for one destination claimable again after a
 * configuration fix (mapping edit) or re-enable. Covers both the
 * destination-scoped rows and all-destination rows parked because of this
 * destination's failure. Generation is deliberately not bumped: the saved
 * configVersion (or the still-newer failed generation) already defeats the
 * worker's already-synced skip for affected orders.
 */
export async function reviveParkedSpreadsheetSyncWork(
  tx: Tx,
  destinationId: string,
): Promise<number> {
  return tx.$executeRaw(Prisma.sql`
    UPDATE "OrderSpreadsheetSyncOutbox" AS queue
    SET "isPending" = true,
        "parkedAt" = NULL,
        "parkReason" = NULL,
        "leaseToken" = NULL,
        "leaseUntil" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
    WHERE queue."parkedAt" IS NOT NULL
      AND (
        queue."scopeKey" = ${destinationId}
        OR (
          queue."scopeKey" = ''
          AND EXISTS (
            SELECT 1 FROM "OrderSpreadsheetSyncState" AS state
            WHERE state."destinationId" = ${destinationId}
              AND state."orderId" = queue."orderId"
              AND state."lastError" IS NOT NULL
          )
        )
      )
  `);
}
