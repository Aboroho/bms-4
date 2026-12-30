-- Independent destination-scoped generation tracking plus a snapshot stamp
-- that prevents stale workers from overwriting fresher synchronization state.
-- Both additions are additive and preserve every existing queue/state row.
ALTER TABLE "OrderSpreadsheetSyncState" ADD COLUMN "lastSyncedScopedGeneration" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "OrderSpreadsheetSyncState" ADD COLUMN "lastSyncedOrderUpdatedAt" TIMESTAMPTZ(3);
