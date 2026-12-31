import 'server-only';

import { requireStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { processOrderSpreadsheetOutbox, spreadsheetSyncBacklog } from '../services/sync-worker';

/**
 * Bounded, permission-checked manual drain of ONE store's spreadsheet-sync
 * outbox ("Sync queued orders now" in the manager dialog).
 *
 * This reuses the EXACT worker machinery the cron endpoint uses — same
 * leased claims, same advisory locks, same generation guards — restricted
 * to the selected store via the worker's store filter and bounded by a
 * small batch and a short deadline so a server action never runs long.
 * The external scheduler remains responsible for automatic recurring
 * synchronization; this only makes the pipeline verifiable on demand.
 */
export async function processSpreadsheetOutboxNow(
  user: SessionUser,
  storeId: string,
): Promise<{ claimed: number; completed: number; failed: number; conflicts: number; parked: number; deferred: number; backlog: number }> {
  requireStorePermission(user, storeId, 'orders.spreadsheet.manage');
  const result = await processOrderSpreadsheetOutbox({
    storeId,
    limit: 10,
    leaseSeconds: 60,
    deadlineAtMs: Date.now() + 20_000,
  });
  const backlog = await spreadsheetSyncBacklog(storeId);
  return { ...result, backlog };
}
