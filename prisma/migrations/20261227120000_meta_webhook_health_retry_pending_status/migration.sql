-- Meta messaging audit fixes:
-- 1. Webhook subscription health is tracked separately from credential validity
--    on CommunicationAccount (webhookStatus/webhookLastError/webhookVerifiedAt).
-- 2. CommunicationMessage retains structured template identity and retry lineage.
-- 3. CommunicationPendingStatus parks delivery/read/failed statuses that arrive
--    before the message row carries the platform's real external id.
-- 4. Backfill: accounts previously marked ERROR solely because the webhook
--    subscription failed (token still valid) become CONNECTED credentials with
--    a recorded webhook failure, so sending is no longer blocked by it.

ALTER TABLE "CommunicationAccount" ADD COLUMN "webhookStatus" VARCHAR(40);
ALTER TABLE "CommunicationAccount" ADD COLUMN "webhookLastError" VARCHAR(500);
ALTER TABLE "CommunicationAccount" ADD COLUMN "webhookVerifiedAt" TIMESTAMPTZ(3);

ALTER TABLE "CommunicationMessage" ADD COLUMN "templateName" VARCHAR(200);
ALTER TABLE "CommunicationMessage" ADD COLUMN "templateLanguageCode" VARCHAR(20);
ALTER TABLE "CommunicationMessage" ADD COLUMN "retriedFromMessageId" VARCHAR(64);

CREATE TABLE "CommunicationPendingStatus" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "externalMessageId" VARCHAR(128) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "failureCode" VARCHAR(60),
    "failureMessage" VARCHAR(500),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationPendingStatus_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CommunicationPendingStatus_accountId_externalMessageId_kind_key" ON "CommunicationPendingStatus"("accountId", "externalMessageId", "kind");

CREATE INDEX "CommunicationPendingStatus_accountId_receivedAt_idx" ON "CommunicationPendingStatus"("accountId", "receivedAt");

ALTER TABLE "CommunicationPendingStatus" ADD CONSTRAINT "CommunicationPendingStatus_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CommunicationAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

UPDATE "CommunicationAccount"
SET "webhookStatus" = 'failed',
    "webhookLastError" = "lastError",
    "connectionStatus" = 'CONNECTED',
    "lastError" = NULL
WHERE "connectionStatus" = 'ERROR' AND "tokenStatus" = 'valid';
