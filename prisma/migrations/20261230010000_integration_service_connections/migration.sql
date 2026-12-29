-- Service-specific integration connections: every connection now authorizes
-- exactly ONE provider service (for Google: Drive `storage` or Sheets
-- `spreadsheet`) instead of the provider as a whole. Forward-only.
-- Existing rows and their encrypted credentials are preserved and assigned
-- deterministically to a single service (see the UPDATE below) — no second
-- connection is fabricated, so the other service needs its own authorization.

-- AddTableColumn
ALTER TABLE "IntegrationConnection" ADD COLUMN "serviceId" VARCHAR(60) NOT NULL DEFAULT 'storage';
ALTER TABLE "IntegrationOAuthState" ADD COLUMN "serviceId" VARCHAR(60) NOT NULL DEFAULT 'storage';

-- Legacy Google connections authorized Drive and Sheets together and keep
-- both scopes in their recorded grant. A legacy grant that covers only the
-- Sheets API becomes a spreadsheet connection. Everything else (Drive-only
-- grants and the former combined grant) stays a storage connection, and the
-- Sheets service then needs a separate fresh authorization from the user.
-- OAuth state rows are short-lived leftovers and simply default to storage.
UPDATE "IntegrationConnection" SET "serviceId" = 'spreadsheet'
  WHERE "grantedScopes" LIKE '%auth/spreadsheets%' AND "grantedScopes" NOT LIKE '%auth/drive.file%';

-- The application always writes serviceId explicitly from now on.
ALTER TABLE "IntegrationConnection" ALTER COLUMN "serviceId" DROP DEFAULT;
ALTER TABLE "IntegrationOAuthState" ALTER COLUMN "serviceId" DROP DEFAULT;

-- Replace the provider-level partial unique indexes with service-aware ones:
-- the same external account may now hold one active Drive connection and one
-- active Sheets connection per scope, but never two for the same service.
DROP INDEX "IntegrationConnection_business_active_key";
DROP INDEX "IntegrationConnection_store_active_key";

CREATE UNIQUE INDEX "IntegrationConnection_business_active_key"
    ON "IntegrationConnection"("provider", "serviceId", "externalAccountId")
    WHERE "scopeType" = 'BUSINESS' AND "disconnectedAt" IS NULL;

CREATE UNIQUE INDEX "IntegrationConnection_store_active_key"
    ON "IntegrationConnection"("provider", "serviceId", "externalAccountId", "storeId")
    WHERE "scopeType" = 'STORE' AND "disconnectedAt" IS NULL;

-- CreateIndex
CREATE INDEX "IntegrationConnection_provider_serviceId_idx" ON "IntegrationConnection"("provider", "serviceId");
