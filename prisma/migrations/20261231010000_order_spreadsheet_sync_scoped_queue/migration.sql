-- Destination-scoped outbox rows plus a parking state for failures that
-- cannot recover by retrying (permanent, attention-required, conflicts)
ALTER TABLE "OrderSpreadsheetSyncOutbox" ADD COLUMN "scopeKey" TEXT NOT NULL DEFAULT '';
-- "Last successfully written code" must be representable as absent when
-- an order was never successfully synced to a destination
ALTER TABLE "OrderSpreadsheetSyncState" ALTER COLUMN "lastSyncedOrderCode" DROP NOT NULL;
ALTER TABLE "OrderSpreadsheetSyncOutbox" ADD COLUMN "parkedAt" TIMESTAMPTZ(3);
ALTER TABLE "OrderSpreadsheetSyncOutbox" ADD COLUMN "parkReason" VARCHAR(80);
ALTER TABLE "OrderSpreadsheetSyncOutbox" DROP CONSTRAINT "OrderSpreadsheetSyncOutbox_pkey";
ALTER TABLE "OrderSpreadsheetSyncOutbox" ADD CONSTRAINT "OrderSpreadsheetSyncOutbox_pkey" PRIMARY KEY ("orderId", "scopeKey");
CREATE INDEX "OrderSpreadsheetSyncOutbox_scopeKey_idx" ON "OrderSpreadsheetSyncOutbox"("scopeKey");

-- A workbook worksheet has at most one BMS owner across all stores
DROP INDEX IF EXISTS "OrderSpreadsheetDestination_profileId_spreadsheetId_workshe_key";
CREATE UNIQUE INDEX "OrderSpreadsheetDestination_spreadsheetId_worksheetId_key" ON "OrderSpreadsheetDestination"("spreadsheetId", "worksheetId");

-- The normal-change enqueue now writes the all-destinations scope row and
-- clears any park, because a fresh order change always deserves a fresh
-- attempt (the worker re-parks if the failure persists)
CREATE OR REPLACE FUNCTION bms_enqueue_order_spreadsheet_sync(p_order_id TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS E'
DECLARE
    v_store_id TEXT\073
BEGIN
    IF p_order_id IS NULL OR p_order_id = '''' THEN
        RETURN\073
    END IF\073
    SELECT "storeId" INTO v_store_id FROM "Order" WHERE "id" = p_order_id\073
    IF NOT FOUND THEN
        RETURN\073
    END IF\073
    IF NOT EXISTS (
        SELECT 1
        FROM "OrderSpreadsheetProfile" AS p
        WHERE p."storeId" = v_store_id
          AND p."enabled" = true
          AND EXISTS (
              SELECT 1 FROM "OrderSpreadsheetDestination" AS d
              WHERE d."profileId" = p."id" AND d."isEnabled" = true
          )
    ) THEN
        RETURN\073
    END IF\073
    INSERT INTO "OrderSpreadsheetSyncOutbox" (
        "orderId", "scopeKey", "generation", "processedGeneration", "isPending",
        "createdAt", "updatedAt"
    ) VALUES (
        p_order_id, '''', 1, 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    )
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
        "updatedAt" = CURRENT_TIMESTAMP\073
END\073
';
