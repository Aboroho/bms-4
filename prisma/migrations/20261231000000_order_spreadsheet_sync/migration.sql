-- CreateEnum
CREATE TYPE "OrderSpreadsheetSyncOutcome" AS ENUM ('SUCCESS', 'FAILURE', 'CONFLICT');

-- CreateEnum
CREATE TYPE "OrderSpreadsheetSyncOperation" AS ENUM ('APPEND', 'UPDATE', 'CONFLICT');

-- CreateTable
CREATE TABLE "OrderSpreadsheetProfile" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OrderSpreadsheetProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderSpreadsheetDestination" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "connectionId" VARCHAR(60) NOT NULL,
    "spreadsheetId" VARCHAR(200) NOT NULL,
    "spreadsheetTitle" VARCHAR(300),
    "worksheetId" INTEGER NOT NULL,
    "worksheetTitle" VARCHAR(300) NOT NULL,
    "headerRow" INTEGER NOT NULL DEFAULT 1,
    "dataStartRow" INTEGER NOT NULL DEFAULT 2,
    "matchingColumnIndex" INTEGER NOT NULL,
    "mappings" JSONB NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT true,
    "configVersion" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OrderSpreadsheetDestination_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderSpreadsheetSyncOutbox" (
    "orderId" TEXT NOT NULL,
    "generation" BIGINT NOT NULL DEFAULT 0,
    "processedGeneration" BIGINT NOT NULL DEFAULT 0,
    "isPending" BOOLEAN NOT NULL DEFAULT false,
    "leaseToken" VARCHAR(60),
    "leaseUntil" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderSpreadsheetSyncOutbox_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "OrderSpreadsheetSyncState" (
    "id" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "lastSyncedOrderCode" VARCHAR(30) NOT NULL,
    "lastSyncedGeneration" BIGINT NOT NULL DEFAULT 0,
    "configVersion" INTEGER NOT NULL DEFAULT 1,
    "lastSyncedAt" TIMESTAMPTZ(3),
    "lastError" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OrderSpreadsheetSyncState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderSpreadsheetSyncLog" (
    "id" TEXT NOT NULL,
    "destinationId" TEXT,
    "orderId" VARCHAR(60),
    "orderCode" VARCHAR(30),
    "storeId" VARCHAR(60),
    "spreadsheetTitle" VARCHAR(300),
    "worksheetTitle" VARCHAR(300),
    "outcome" "OrderSpreadsheetSyncOutcome" NOT NULL,
    "operation" "OrderSpreadsheetSyncOperation" NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "errorCode" VARCHAR(80),
    "errorMessage" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderSpreadsheetSyncLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OrderSpreadsheetProfile_storeId_key" ON "OrderSpreadsheetProfile"("storeId");

-- CreateIndex
CREATE INDEX "OrderSpreadsheetProfile_enabled_idx" ON "OrderSpreadsheetProfile"("enabled");

-- CreateIndex
CREATE INDEX "OrderSpreadsheetDestination_connectionId_idx" ON "OrderSpreadsheetDestination"("connectionId");

-- CreateIndex
CREATE INDEX "OrderSpreadsheetDestination_spreadsheetId_idx" ON "OrderSpreadsheetDestination"("spreadsheetId");

-- CreateIndex
CREATE INDEX "OrderSpreadsheetDestination_profileId_isEnabled_idx" ON "OrderSpreadsheetDestination"("profileId", "isEnabled");

-- CreateIndex
CREATE UNIQUE INDEX "OrderSpreadsheetDestination_profileId_spreadsheetId_workshe_key" ON "OrderSpreadsheetDestination"("profileId", "spreadsheetId", "worksheetId");

-- CreateIndex
CREATE INDEX "OrderSpreadsheetSyncOutbox_isPending_updatedAt_idx" ON "OrderSpreadsheetSyncOutbox"("isPending", "updatedAt");

-- CreateIndex
CREATE INDEX "OrderSpreadsheetSyncOutbox_leaseUntil_idx" ON "OrderSpreadsheetSyncOutbox"("leaseUntil");

-- CreateIndex
CREATE INDEX "OrderSpreadsheetSyncState_orderId_idx" ON "OrderSpreadsheetSyncState"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderSpreadsheetSyncState_destinationId_orderId_key" ON "OrderSpreadsheetSyncState"("destinationId", "orderId");

-- CreateIndex
CREATE INDEX "OrderSpreadsheetSyncLog_destinationId_createdAt_idx" ON "OrderSpreadsheetSyncLog"("destinationId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderSpreadsheetSyncLog_orderId_createdAt_idx" ON "OrderSpreadsheetSyncLog"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderSpreadsheetSyncLog_storeId_createdAt_idx" ON "OrderSpreadsheetSyncLog"("storeId", "createdAt");

-- AddForeignKey
ALTER TABLE "OrderSpreadsheetProfile" ADD CONSTRAINT "OrderSpreadsheetProfile_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderSpreadsheetDestination" ADD CONSTRAINT "OrderSpreadsheetDestination_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "OrderSpreadsheetProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderSpreadsheetSyncState" ADD CONSTRAINT "OrderSpreadsheetSyncState_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "OrderSpreadsheetDestination"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderSpreadsheetSyncState" ADD CONSTRAINT "OrderSpreadsheetSyncState_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderSpreadsheetSyncLog" ADD CONSTRAINT "OrderSpreadsheetSyncLog_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "OrderSpreadsheetDestination"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Transactional outbox triggers for order spreadsheet synchronization.
-- Mirrors the bms_order_cache_* pattern: every order-affecting mutation
-- enqueues (coalesced by generation) in the SAME transaction, but only when
-- the order's store has an enabled profile with at least one enabled
-- destination. An unexpired worker lease is preserved so a concurrent
-- enqueue can never make another worker claim the same order mid-flight,
-- the generation increment still guarantees the newer state is processed.
-- Bodies use E'...' with \073 semicolons like the baseline migration so the
-- Prisma migration splitter keeps each function in one statement.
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
        "orderId", "generation", "processedGeneration", "isPending",
        "createdAt", "updatedAt"
    ) VALUES (
        p_order_id, 1, 0, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
    )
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
        "updatedAt" = CURRENT_TIMESTAMP\073
END\073
';

CREATE OR REPLACE FUNCTION bms_order_spreadsheet_sync_row_trigger()
RETURNS TRIGGER
LANGUAGE plpgsql
AS E'
DECLARE
    v_new JSONB\073
    v_old JSONB\073
    v_order_id TEXT\073
    v_second_order_id TEXT\073
BEGIN
    IF TG_OP <> ''DELETE'' THEN
        v_new := to_jsonb(NEW)\073
    END IF\073
    IF TG_OP <> ''INSERT'' THEN
        v_old := to_jsonb(OLD)\073
    END IF\073
    IF TG_TABLE_NAME = ''Order'' THEN
        v_order_id := COALESCE(v_new ->> ''id'', v_old ->> ''id'')\073
    ELSIF TG_TABLE_NAME = ''ExchangeLink'' THEN
        v_order_id := COALESCE(v_new ->> ''originalOrderId'', v_old ->> ''originalOrderId'')\073
        v_second_order_id := COALESCE(v_new ->> ''exchangeOrderId'', v_old ->> ''exchangeOrderId'')\073
    ELSE
        v_order_id := COALESCE(v_new ->> ''orderId'', v_old ->> ''orderId'')\073
    END IF\073
    PERFORM bms_enqueue_order_spreadsheet_sync(v_order_id)\073
    IF v_second_order_id IS NOT NULL THEN
        PERFORM bms_enqueue_order_spreadsheet_sync(v_second_order_id)\073
    END IF\073
    RETURN NULL\073
END\073
';

CREATE TRIGGER bms_order_spreadsheet_sync_order
    AFTER INSERT OR UPDATE OR DELETE ON "Order"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
CREATE TRIGGER bms_order_spreadsheet_sync_order_line
    AFTER INSERT OR UPDATE OR DELETE ON "OrderLine"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
CREATE TRIGGER bms_order_spreadsheet_sync_consignment
    AFTER INSERT OR UPDATE OR DELETE ON "CourierConsignment"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
CREATE TRIGGER bms_order_spreadsheet_sync_booking_attempt
    AFTER INSERT OR UPDATE OR DELETE ON "CourierBookingAttempt"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
CREATE TRIGGER bms_order_spreadsheet_sync_collectable
    AFTER INSERT OR UPDATE OR DELETE ON "OrderCollectable"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
CREATE TRIGGER bms_order_spreadsheet_sync_collection
    AFTER INSERT OR UPDATE OR DELETE ON "OrderCollection"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
CREATE TRIGGER bms_order_spreadsheet_sync_charge
    AFTER INSERT OR UPDATE OR DELETE ON "OrderCharge"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
CREATE TRIGGER bms_order_spreadsheet_sync_refund
    AFTER INSERT OR UPDATE OR DELETE ON "Refund"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
CREATE TRIGGER bms_order_spreadsheet_sync_return_entry
    AFTER INSERT OR UPDATE OR DELETE ON "ReturnEntry"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
CREATE TRIGGER bms_order_spreadsheet_sync_exchange_link
    AFTER INSERT OR UPDATE OR DELETE ON "ExchangeLink"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
CREATE TRIGGER bms_order_spreadsheet_sync_order_label
    AFTER INSERT OR UPDATE OR DELETE ON "OrderLabel"
    FOR EACH ROW EXECUTE FUNCTION bms_order_spreadsheet_sync_row_trigger();
