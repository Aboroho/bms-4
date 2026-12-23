-- ---------------------------------------------------------------------------
-- Permission-system adoption for an EXISTING database (no reset).
-- ---------------------------------------------------------------------------
-- Purpose: bring a database that was created from the pre-permission migration
-- history (20261213160000_postgresql_current_baseline … 20261221130000) onto
-- the Phase-2 permission schema WITHOUT losing business rows.
--
-- Fresh databases do NOT need this file: run the single baseline migration
-- `prisma/migrations/20261219120000_init/migration.sql` instead.
--
-- How to apply: `prisma migrate deploy` cannot run in every environment (the
-- JS schema engine is not wired for deploy everywhere), so this script is
-- applied as one direct SQL batch (e.g. psql -f, or a node pg multi-statement
-- transaction). Afterwards run `npm run db:seed:dev` (or the production seed),
-- which synchronises the 145-key catalogue and re-creates the SYSTEM role
-- templates and demo/production assignments.
--
-- The script is written to be re-runnable where PostgreSQL allows it: object
-- creation uses IF EXISTS / IF NOT EXISTS guards, so a partially applied run
-- can be replayed. The two seed-time NOT NULL columns (CourierAccount.storeId,
-- CourierPayment.storeId) are added nullable, backfilled, then locked.
-- ---------------------------------------------------------------------------

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "PermissionScope" AS ENUM ('GLOBAL', 'STORE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "PermissionRisk" AS ENUM ('STANDARD', 'ELEVATED', 'SYSTEM');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- DropForeignKey (legacy assignment tables and retired User columns)
ALTER TABLE "User" DROP CONSTRAINT IF EXISTS "User_roleId_fkey";
ALTER TABLE "User" DROP CONSTRAINT IF EXISTS "User_primaryStoreId_fkey";
ALTER TABLE "UserStore" DROP CONSTRAINT IF EXISTS "UserStore_userId_fkey";
ALTER TABLE "UserStore" DROP CONSTRAINT IF EXISTS "UserStore_storeId_fkey";
ALTER TABLE "UserOrderStore" DROP CONSTRAINT IF EXISTS "UserOrderStore_userId_fkey";
ALTER TABLE "UserOrderStore" DROP CONSTRAINT IF EXISTS "UserOrderStore_storeId_fkey";
ALTER TABLE "UserStockViewStore" DROP CONSTRAINT IF EXISTS "UserStockViewStore_userId_fkey";
ALTER TABLE "UserStockViewStore" DROP CONSTRAINT IF EXISTS "UserStockViewStore_storeId_fkey";

-- DropIndex (replaced by store-scoped uniqueness below)
DROP INDEX IF EXISTS "User_roleId_idx";
DROP INDEX IF EXISTS "CourierAccount_provider_key";
DROP INDEX IF EXISTS "CourierPayment_provider_paymentId_key";

-- AlterTable: User gains the Global-Role link and the Super Administrator flag
ALTER TABLE "User"
  DROP COLUMN IF EXISTS "primaryStoreId",
  DROP COLUMN IF EXISTS "roleId",
  ADD COLUMN IF NOT EXISTS "globalRoleId" TEXT,
  ADD COLUMN IF NOT EXISTS "isSuperAdmin" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable: Role is now scoped; administrator-ness lives on the User
ALTER TABLE "Role"
  DROP COLUMN IF EXISTS "isAdministrator",
  ADD COLUMN IF NOT EXISTS "scope" "PermissionScope" NOT NULL DEFAULT 'STORE';

-- AlterTable: Permission rows mirror the catalogue metadata
ALTER TABLE "Permission"
  DROP COLUMN IF EXISTS "adminOnly",
  ADD COLUMN IF NOT EXISTS "description" VARCHAR(500) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "riskLevel" "PermissionRisk" NOT NULL DEFAULT 'STANDARD',
  ADD COLUMN IF NOT EXISTS "scope" "PermissionScope" NOT NULL DEFAULT 'STORE';

-- AlterTable: courier entities become store-scoped.
-- storeId is added NULLABLE first and locked to NOT NULL after the backfill so
-- the script works on a database that already holds accounts/payments.
ALTER TABLE "CourierAccount"
  ADD COLUMN IF NOT EXISTS "storeId" TEXT;

ALTER TABLE "CourierEvent"
  ADD COLUMN IF NOT EXISTS "storeId" TEXT;

ALTER TABLE "CourierWebhookRequest"
  ADD COLUMN IF NOT EXISTS "courierAccountId" TEXT,
  ADD COLUMN IF NOT EXISTS "storeId" TEXT;

ALTER TABLE "CourierPayment"
  ADD COLUMN IF NOT EXISTS "courierAccountId" TEXT,
  ADD COLUMN IF NOT EXISTS "storeId" TEXT;

-- Backfill: historical courier payments follow the store of the order they
-- were matched to. A payment that never matched falls back to the oldest
-- active store so the NOT NULL lock cannot fail on legacy rows.
UPDATE "CourierPayment" AS payment
SET "storeId" = COALESCE(
  (
    SELECT "order"."storeId"
    FROM "OrderPaymentAssociation" AS association
    JOIN "Order" AS "order" ON "order"."id" = association."orderId"
    WHERE association."courierPaymentId" = payment."id"
    ORDER BY association."createdAt" DESC
    LIMIT 1
  ),
  (SELECT "id" FROM "Store" WHERE "isActive" ORDER BY "createdAt" ASC LIMIT 1)
)
WHERE payment."storeId" IS NULL;

-- Backfill: historical courier accounts were business-wide. Attach each one to
-- the store of its most recent payment when that can be determined; otherwise
-- the oldest active store. The legacy one-account-per-provider rule keeps the
-- new (storeId, provider) uniqueness satisfiable.
UPDATE "CourierAccount" AS account
SET "storeId" = COALESCE(
  (
    SELECT payment."storeId"
    FROM "CourierPayment" AS payment
    WHERE payment."provider" = account."provider"
      AND payment."storeId" IS NOT NULL
    ORDER BY payment."createdAt" DESC
    LIMIT 1
  ),
  (SELECT "id" FROM "Store" WHERE "isActive" ORDER BY "createdAt" ASC LIMIT 1)
)
WHERE account."storeId" IS NULL;

-- Lock the backfilled columns.
ALTER TABLE "CourierAccount" ALTER COLUMN "storeId" SET NOT NULL;
ALTER TABLE "CourierPayment" ALTER COLUMN "storeId" SET NOT NULL;

-- DropTable: legacy assignment tables
DROP TABLE IF EXISTS "UserStore";
DROP TABLE IF EXISTS "UserOrderStore";
DROP TABLE IF EXISTS "UserStockViewStore";

-- CreateTable: per-store role assignments
CREATE TABLE IF NOT EXISTS "UserStoreRole" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserStoreRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable: per-store print document configuration
CREATE TABLE IF NOT EXISTS "StorePrintDocumentSetting" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "documentType" VARCHAR(40) NOT NULL,
    "configuration" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StorePrintDocumentSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UserStoreRole_storeId_idx" ON "UserStoreRole"("storeId");
CREATE INDEX IF NOT EXISTS "UserStoreRole_roleId_idx" ON "UserStoreRole"("roleId");
CREATE UNIQUE INDEX IF NOT EXISTS "UserStoreRole_userId_storeId_key" ON "UserStoreRole"("userId", "storeId");
CREATE INDEX IF NOT EXISTS "StorePrintDocumentSetting_documentType_idx" ON "StorePrintDocumentSetting"("documentType");
CREATE UNIQUE INDEX IF NOT EXISTS "StorePrintDocumentSetting_storeId_documentType_key" ON "StorePrintDocumentSetting"("storeId", "documentType");
CREATE INDEX IF NOT EXISTS "User_globalRoleId_idx" ON "User"("globalRoleId");
CREATE INDEX IF NOT EXISTS "Role_scope_idx" ON "Role"("scope");
CREATE INDEX IF NOT EXISTS "CourierAccount_storeId_idx" ON "CourierAccount"("storeId");
CREATE UNIQUE INDEX IF NOT EXISTS "CourierAccount_storeId_provider_key" ON "CourierAccount"("storeId", "provider");
CREATE INDEX IF NOT EXISTS "CourierPayment_storeId_idx" ON "CourierPayment"("storeId");
CREATE INDEX IF NOT EXISTS "CourierPayment_courierAccountId_idx" ON "CourierPayment"("courierAccountId");
CREATE UNIQUE INDEX IF NOT EXISTS "CourierPayment_storeId_provider_paymentId_key" ON "CourierPayment"("storeId", "provider", "paymentId");

-- AddForeignKey
ALTER TABLE "User" DROP CONSTRAINT IF EXISTS "User_globalRoleId_fkey";
ALTER TABLE "User" ADD CONSTRAINT "User_globalRoleId_fkey" FOREIGN KEY ("globalRoleId") REFERENCES "Role"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "UserStoreRole" DROP CONSTRAINT IF EXISTS "UserStoreRole_userId_fkey";
ALTER TABLE "UserStoreRole" ADD CONSTRAINT "UserStoreRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserStoreRole" DROP CONSTRAINT IF EXISTS "UserStoreRole_storeId_fkey";
ALTER TABLE "UserStoreRole" ADD CONSTRAINT "UserStoreRole_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserStoreRole" DROP CONSTRAINT IF EXISTS "UserStoreRole_roleId_fkey";
ALTER TABLE "UserStoreRole" ADD CONSTRAINT "UserStoreRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StorePrintDocumentSetting" DROP CONSTRAINT IF EXISTS "StorePrintDocumentSetting_storeId_fkey";
ALTER TABLE "StorePrintDocumentSetting" ADD CONSTRAINT "StorePrintDocumentSetting_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourierAccount" DROP CONSTRAINT IF EXISTS "CourierAccount_storeId_fkey";
ALTER TABLE "CourierAccount" ADD CONSTRAINT "CourierAccount_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourierEvent" DROP CONSTRAINT IF EXISTS "CourierEvent_storeId_fkey";
ALTER TABLE "CourierEvent" ADD CONSTRAINT "CourierEvent_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CourierWebhookRequest" DROP CONSTRAINT IF EXISTS "CourierWebhookRequest_storeId_fkey";
ALTER TABLE "CourierWebhookRequest" ADD CONSTRAINT "CourierWebhookRequest_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CourierWebhookRequest" DROP CONSTRAINT IF EXISTS "CourierWebhookRequest_courierAccountId_fkey";
ALTER TABLE "CourierWebhookRequest" ADD CONSTRAINT "CourierWebhookRequest_courierAccountId_fkey" FOREIGN KEY ("courierAccountId") REFERENCES "CourierAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CourierPayment" DROP CONSTRAINT IF EXISTS "CourierPayment_storeId_fkey";
ALTER TABLE "CourierPayment" ADD CONSTRAINT "CourierPayment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourierPayment" DROP CONSTRAINT IF EXISTS "CourierPayment_courierAccountId_fkey";
ALTER TABLE "CourierPayment" ADD CONSTRAINT "CourierPayment_courierAccountId_fkey" FOREIGN KEY ("courierAccountId") REFERENCES "CourierAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;
