-- Courier webhook audit trail.
--
-- Additive only: existing courier events, consignments, orders and delivery
-- logs keep their rows and stay readable. New columns are nullable so rows
-- written before this migration render without them.

-- CreateEnum
CREATE TYPE "WebhookAuthentication" AS ENUM ('NOT_CHECKED', 'VERIFIED', 'INVALID_SIGNATURE', 'MISSING_CREDENTIALS');

-- CreateEnum
CREATE TYPE "WebhookRequestOutcome" AS ENUM ('PENDING', 'PROCESSED', 'DUPLICATE', 'UNMATCHED', 'CONFLICT', 'REJECTED', 'FAILED');

-- AlterTable: provider facts separate from the redacted payload copy.
ALTER TABLE "CourierEvent"
    ADD COLUMN "rawStatus" VARCHAR(80),
    ADD COLUMN "consignmentId" VARCHAR(80),
    ADD COLUMN "invoice" VARCHAR(80),
    ADD COLUMN "trackingCode" VARCHAR(80),
    ADD COLUMN "providerOccurredAt" TIMESTAMPTZ(3);

-- AlterTable: link a delivery-history entry back to the event that produced it.
ALTER TABLE "OrderDeliveryLog" ADD COLUMN "courierEventId" TEXT;

-- CreateTable
CREATE TABLE "CourierWebhookRequest" (
    "id" TEXT NOT NULL,
    "provider" VARCHAR(40) NOT NULL,
    "endpoint" VARCHAR(160) NOT NULL,
    "httpMethod" VARCHAR(10) NOT NULL,
    "contentType" VARCHAR(150),
    "userAgent" VARCHAR(300),
    "idempotencyKey" VARCHAR(200),
    "remoteIp" VARCHAR(64),
    "contentLength" INTEGER,
    "headers" JSONB,
    "authentication" "WebhookAuthentication" NOT NULL DEFAULT 'NOT_CHECKED',
    "authorizationProvided" BOOLEAN NOT NULL DEFAULT false,
    "signatureProvided" BOOLEAN NOT NULL DEFAULT false,
    "rawBody" TEXT,
    "rawBodyHash" VARCHAR(64),
    "bodyTruncated" BOOLEAN NOT NULL DEFAULT false,
    "bodyBytes" INTEGER,
    "jsonParsed" BOOLEAN NOT NULL DEFAULT false,
    "parseError" VARCHAR(500),
    "providerEventId" VARCHAR(120),
    "eventType" VARCHAR(60),
    "consignmentId" VARCHAR(80),
    "invoice" VARCHAR(80),
    "courierEventId" TEXT,
    "orderId" TEXT,
    "outcome" "WebhookRequestOutcome" NOT NULL DEFAULT 'PENDING',
    "httpStatus" INTEGER NOT NULL DEFAULT 0,
    "message" VARCHAR(500),
    "errorCode" VARCHAR(60),
    "changeSummary" JSONB,
    "processingStartedAt" TIMESTAMPTZ(3),
    "processingFinishedAt" TIMESTAMPTZ(3),
    "durationMs" INTEGER,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourierWebhookRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CourierEvent_provider_receivedAt_idx" ON "CourierEvent"("provider", "receivedAt");

-- CreateIndex
CREATE INDEX "CourierEvent_processed_idx" ON "CourierEvent"("processed");

-- CreateIndex
CREATE INDEX "CourierEvent_consignmentId_idx" ON "CourierEvent"("consignmentId");

-- CreateIndex
CREATE INDEX "CourierEvent_invoice_idx" ON "CourierEvent"("invoice");

-- CreateIndex
CREATE INDEX "OrderDeliveryLog_courierEventId_idx" ON "OrderDeliveryLog"("courierEventId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_provider_receivedAt_idx" ON "CourierWebhookRequest"("provider", "receivedAt");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_receivedAt_idx" ON "CourierWebhookRequest"("receivedAt");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_outcome_receivedAt_idx" ON "CourierWebhookRequest"("outcome", "receivedAt");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_courierEventId_idx" ON "CourierWebhookRequest"("courierEventId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_orderId_idx" ON "CourierWebhookRequest"("orderId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_providerEventId_idx" ON "CourierWebhookRequest"("providerEventId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_idempotencyKey_idx" ON "CourierWebhookRequest"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_consignmentId_idx" ON "CourierWebhookRequest"("consignmentId");

-- CreateIndex
CREATE INDEX "CourierWebhookRequest_invoice_idx" ON "CourierWebhookRequest"("invoice");

-- AddForeignKey
ALTER TABLE "OrderDeliveryLog" ADD CONSTRAINT "OrderDeliveryLog_courierEventId_fkey" FOREIGN KEY ("courierEventId") REFERENCES "CourierEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierWebhookRequest" ADD CONSTRAINT "CourierWebhookRequest_courierEventId_fkey" FOREIGN KEY ("courierEventId") REFERENCES "CourierEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourierWebhookRequest" ADD CONSTRAINT "CourierWebhookRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;
