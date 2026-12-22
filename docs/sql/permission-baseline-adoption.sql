-- CreateEnum
CREATE TYPE "PermissionScope" AS ENUM ('GLOBAL', 'STORE');

-- CreateEnum
CREATE TYPE "PermissionRisk" AS ENUM ('STANDARD', 'ELEVATED', 'SYSTEM');

-- DropForeignKey
ALTER TABLE "User" DROP CONSTRAINT "User_roleId_fkey";

-- DropForeignKey
ALTER TABLE "User" DROP CONSTRAINT "User_primaryStoreId_fkey";

-- DropForeignKey
ALTER TABLE "UserStore" DROP CONSTRAINT "UserStore_userId_fkey";

-- DropForeignKey
ALTER TABLE "UserStore" DROP CONSTRAINT "UserStore_storeId_fkey";

-- DropForeignKey
ALTER TABLE "UserOrderStore" DROP CONSTRAINT "UserOrderStore_userId_fkey";

-- DropForeignKey
ALTER TABLE "UserOrderStore" DROP CONSTRAINT "UserOrderStore_storeId_fkey";

-- DropForeignKey
ALTER TABLE "UserStockViewStore" DROP CONSTRAINT "UserStockViewStore_userId_fkey";

-- DropForeignKey
ALTER TABLE "UserStockViewStore" DROP CONSTRAINT "UserStockViewStore_storeId_fkey";

-- DropIndex
DROP INDEX "User_roleId_idx";

-- DropIndex
DROP INDEX "CourierAccount_provider_key";

-- DropIndex
DROP INDEX "CourierPayment_provider_paymentId_key";

-- AlterTable
ALTER TABLE "User" DROP COLUMN "primaryStoreId",
DROP COLUMN "roleId",
ADD COLUMN     "globalRoleId" TEXT,
ADD COLUMN     "isSuperAdmin" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Role" DROP COLUMN "isAdministrator",
ADD COLUMN     "scope" "PermissionScope" NOT NULL DEFAULT 'STORE';

-- AlterTable
ALTER TABLE "Permission" DROP COLUMN "adminOnly",
ADD COLUMN     "description" VARCHAR(500) NOT NULL DEFAULT '',
ADD COLUMN     "riskLevel" "PermissionRisk" NOT NULL DEFAULT 'STANDARD',
ADD COLUMN     "scope" "PermissionScope" NOT NULL DEFAULT 'STORE';

-- AlterTable
ALTER TABLE "CourierAccount" ADD COLUMN     "storeId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "CourierEvent" ADD COLUMN     "storeId" TEXT;

-- AlterTable
ALTER TABLE "CourierWebhookRequest" ADD COLUMN     "courierAccountId" TEXT,
ADD COLUMN     "storeId" TEXT;

-- AlterTable
ALTER TABLE "CourierPayment" ADD COLUMN     "courierAccountId" TEXT,
ADD COLUMN     "storeId" TEXT NOT NULL;

-- DropTable
DROP TABLE "UserStore";

-- DropTable
DROP TABLE "UserOrderStore";

-- DropTable
DROP TABLE "UserStockViewStore";

-- CreateTable
CREATE TABLE "UserStoreRole" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserStoreRole_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StorePrintDocumentSetting" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "documentType" VARCHAR(40) NOT NULL,
    "configuration" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StorePrintDocumentSetting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UserStoreRole_storeId_idx" ON "UserStoreRole"("storeId");

-- CreateIndex
CREATE INDEX "UserStoreRole_roleId_idx" ON "UserStoreRole"("roleId");

-- CreateIndex
CREATE UNIQUE INDEX "UserStoreRole_userId_storeId_key" ON "UserStoreRole"("userId", "storeId");

-- CreateIndex
CREATE INDEX "StorePrintDocumentSetting_documentType_idx" ON "StorePrintDocumentSetting"("documentType");

-- CreateIndex
CREATE UNIQUE INDEX "StorePrintDocumentSetting_storeId_documentType_key" ON "StorePrintDocumentSetting"("storeId", "documentType");

-- CreateIndex
CREATE INDEX "User_globalRoleId_idx" ON "User"("globalRoleId");

-- CreateIndex
CREATE INDEX "Role_scope_idx" ON "Role"("scope");

-- CreateIndex
CREATE INDEX "CourierAccount_storeId_idx" ON "CourierAccount"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "CourierAccount_storeId_provider_key" ON "CourierAccount"("storeId", "provider");

-- CreateIndex
CREATE INDEX "CourierPayment_storeId_idx" ON "CourierPayment"("storeId");

-- CreateIndex
CREATE INDEX "CourierPayment_courierAccountId_idx" ON "CourierPayment"("courierAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "CourierPayment_storeId_provider_paymentId_key" ON "CourierPayment"("storeId", "provider", "paymentId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_globalRoleId_fkey" FOREIGN KEY ("globalRoleId") REFERENCES "Role"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserStoreRole" ADD CONSTRAINT "UserStoreRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserStoreRole" ADD CONSTRAINT "UserStoreRole_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserStoreRole" ADD CONSTRAINT "UserStoreRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StorePrintDocumentSetting" ADD CONSTRAINT "StorePrintDocumentSetting_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierAccount" ADD CONSTRAINT "CourierAccount_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierEvent" ADD CONSTRAINT "CourierEvent_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierWebhookRequest" ADD CONSTRAINT "CourierWebhookRequest_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierWebhookRequest" ADD CONSTRAINT "CourierWebhookRequest_courierAccountId_fkey" FOREIGN KEY ("courierAccountId") REFERENCES "CourierAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierPayment" ADD CONSTRAINT "CourierPayment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierPayment" ADD CONSTRAINT "CourierPayment_courierAccountId_fkey" FOREIGN KEY ("courierAccountId") REFERENCES "CourierAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

