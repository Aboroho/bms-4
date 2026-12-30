import 'server-only';

import { Prisma } from '@prisma/client';
import type { Tx } from '@/lib/db';

/**
 * Application-level enqueue for spreadsheet synchronization. The database
 * triggers (`bms_enqueue_order_spreadsheet_sync`) do this for every ordinary
 * order mutation; this function exists for the explicit paths (historical
 * backfill, manual retry) and for tests. It runs entirely inside the
 * caller's transaction, performs no network I/O, coalesces by generation,
 * and preserves an unexpired worker lease exactly like the trigger.
 */
export async function enqueueOrderSpreadsheetSync(tx: Tx, orderId: string): Promise<boolean> {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { storeId: true } });
  if (!order) return false;
  const profile = await tx.orderSpreadsheetProfile.findFirst({
    where: {
      storeId: order.storeId,
      enabled: true,
      destinations: { some: { isEnabled: true } },
    },
    select: { id: true },
  });
  if (!profile) return false;
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO "OrderSpreadsheetSyncOutbox" (
      "orderId", "generation", "processedGeneration", "isPending", "createdAt", "updatedAt"
    ) VALUES (${orderId}, 1, 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    ON CONFLICT ("orderId") DO UPDATE SET
      "generation" = "OrderSpreadsheetSyncOutbox"."generation" + 1,
      "isPending" = true,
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
