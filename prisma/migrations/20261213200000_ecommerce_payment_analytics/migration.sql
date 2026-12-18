-- Site-scoped bKash payment attempts and privacy-minimized browser analytics.
-- Existing Ecommerce orders remain COD/unpaid by default, and no provider credentials
-- or plaintext tracking keys are introduced by this migration.

CREATE TYPE "EcommercePaymentMethod" AS ENUM ('COD', 'BKASH');
CREATE TYPE "EcommercePaymentEnvironment" AS ENUM ('SANDBOX', 'PRODUCTION');
CREATE TYPE "EcommercePaymentStatus" AS ENUM ('UNPAID', 'INITIATING', 'PENDING', 'VERIFYING', 'PAID', 'FAILED', 'CANCELLED', 'EXPIRED', 'REVIEW');
CREATE TYPE "EcommercePaymentProvider" AS ENUM ('BKASH');

ALTER TABLE "EcommerceOrder"
    ADD COLUMN "paymentMethod" "EcommercePaymentMethod" NOT NULL DEFAULT 'COD',
    ADD COLUMN "paymentStatus" "EcommercePaymentStatus" NOT NULL DEFAULT 'UNPAID';

CREATE UNIQUE INDEX "EcommerceOrder_orderId_siteId_key" ON "EcommerceOrder"("orderId", "siteId");
CREATE INDEX "EcommerceOrder_siteId_paymentStatus_createdAt_idx" ON "EcommerceOrder"("siteId", "paymentStatus", "createdAt");

CREATE TABLE "EcommercePaymentConfig" (
    "siteId" TEXT NOT NULL,
    "bkashEnabled" BOOLEAN NOT NULL DEFAULT false,
    "bkashEnvironment" "EcommercePaymentEnvironment" NOT NULL DEFAULT 'SANDBOX',
    "bkashAppKeyEncrypted" TEXT,
    "bkashAppSecretEncrypted" TEXT,
    "bkashUsernameEncrypted" TEXT,
    "bkashPasswordEncrypted" TEXT,
    "bkashAccessTokenEncrypted" TEXT,
    "bkashRefreshTokenEncrypted" TEXT,
    "bkashAccessTokenExpiresAt" TIMESTAMPTZ(3),
    "bkashRefreshTokenExpiresAt" TIMESTAMPTZ(3),
    "bkashTokenLeaseToken" VARCHAR(60),
    "bkashTokenLeaseExpiresAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "EcommercePaymentConfig_pkey" PRIMARY KEY ("siteId"),
    CONSTRAINT "EcommercePaymentConfig_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "EcommerceBkashTokenBudget" (
    "applicationKeyHash" CHAR(64) NOT NULL,
    "environment" "EcommercePaymentEnvironment" NOT NULL,
    "windowStartedAt" TIMESTAMPTZ(3) NOT NULL,
    "callsInWindow" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "EcommerceBkashTokenBudget_pkey" PRIMARY KEY ("applicationKeyHash", "environment")
);

CREATE TABLE "EcommercePayment" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "provider" "EcommercePaymentProvider" NOT NULL DEFAULT 'BKASH',
    "status" "EcommercePaymentStatus" NOT NULL DEFAULT 'INITIATING',
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'BDT',
    "merchantInvoiceNumber" VARCHAR(120) NOT NULL,
    "providerPaymentId" VARCHAR(120),
    "providerTransactionId" VARCHAR(80),
    "callbackSignatureHash" CHAR(64),
    "callbackStateHash" CHAR(64) NOT NULL,
    "statusTokenHash" CHAR(64) NOT NULL,
    "redirectUrlEncrypted" TEXT,
    "returnOrigin" VARCHAR(500) NOT NULL,
    "returnPath" VARCHAR(500) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "verifiedAt" TIMESTAMPTZ(3),
    "lastError" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "EcommercePayment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EcommercePayment_orderId_siteId_fkey" FOREIGN KEY ("orderId", "siteId") REFERENCES "EcommerceOrder"("orderId", "siteId") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "EcommercePayment_merchantInvoiceNumber_key" ON "EcommercePayment"("merchantInvoiceNumber");
CREATE UNIQUE INDEX "EcommercePayment_providerPaymentId_key" ON "EcommercePayment"("providerPaymentId");
CREATE UNIQUE INDEX "EcommercePayment_providerTransactionId_key" ON "EcommercePayment"("providerTransactionId");
CREATE UNIQUE INDEX "EcommercePayment_callbackStateHash_key" ON "EcommercePayment"("callbackStateHash");
CREATE UNIQUE INDEX "EcommercePayment_statusTokenHash_key" ON "EcommercePayment"("statusTokenHash");
CREATE UNIQUE INDEX "EcommercePayment_siteId_orderId_key" ON "EcommercePayment"("siteId", "orderId");
CREATE INDEX "EcommercePayment_siteId_status_expiresAt_idx" ON "EcommercePayment"("siteId", "status", "expiresAt");
CREATE INDEX "EcommercePayment_orderId_createdAt_idx" ON "EcommercePayment"("orderId", "createdAt");

CREATE TABLE "EcommerceAnalyticsConfig" (
    "siteId" TEXT NOT NULL,
    "publicTokenHash" CHAR(64),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "EcommerceAnalyticsConfig_pkey" PRIMARY KEY ("siteId"),
    CONSTRAINT "EcommerceAnalyticsConfig_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "EcommerceAnalyticsConfig_publicTokenHash_key" ON "EcommerceAnalyticsConfig"("publicTokenHash");

CREATE TABLE "EcommerceVisitorSession" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "visitorHash" CHAR(64) NOT NULL,
    "sessionHash" CHAR(64) NOT NULL,
    "firstSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "EcommerceVisitorSession_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EcommerceVisitorSession_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "EcommerceSite"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "EcommerceVisitorSession_siteId_sessionHash_key" ON "EcommerceVisitorSession"("siteId", "sessionHash");
CREATE INDEX "EcommerceVisitorSession_siteId_expiresAt_idx" ON "EcommerceVisitorSession"("siteId", "expiresAt");
CREATE INDEX "EcommerceVisitorSession_siteId_firstSeenAt_idx" ON "EcommerceVisitorSession"("siteId", "firstSeenAt");
