-- Generic approval engine for agent-proposed changes.
-- Forward-only additive change. The approval tables are independent of all
-- business tables, so existing production data is preserved untouched.
-- (Corrected before first deployment: the unused assertion-nonce table was
-- removed, and agent authentication is a single dedicated service API key.)

-- CreateEnum
CREATE TYPE "ApprovalRequestStatus" AS ENUM ('PENDING', 'PARTIALLY_APPROVED', 'APPROVED', 'REJECTED', 'EXPIRED', 'APPLYING', 'APPLIED', 'PARTIALLY_APPLIED', 'FAILED', 'CANCELLED');
CREATE TYPE "ApprovalItemStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'APPLYING', 'APPLIED', 'FAILED', 'CONFLICTED', 'EXPIRED', 'CANCELLED');
CREATE TYPE "ApprovalEventType" AS ENUM ('REQUEST_CREATED', 'ITEM_APPROVED', 'ITEM_REJECTED', 'BATCH_APPROVED', 'BATCH_REJECTED', 'REQUEST_EXPIRED', 'REQUEST_CANCELLED', 'APPLICATION_STARTED', 'APPLICATION_SUCCEEDED', 'APPLICATION_FAILED', 'VERSION_CONFLICT', 'PERMISSION_DENIED', 'EXECUTION_RECLAIMED', 'EXECUTION_UNCERTAIN');

-- CreateTable
CREATE TABLE "ApprovalRequest" (
    "id" TEXT NOT NULL,
    "reference" VARCHAR(30) NOT NULL,
    "feature" VARCHAR(60) NOT NULL,
    "actionType" VARCHAR(80) NOT NULL,
    "source" VARCHAR(20) NOT NULL,
    "status" "ApprovalRequestStatus" NOT NULL DEFAULT 'PENDING',
    "requestedById" VARCHAR(60) NOT NULL,
    "requestedByLabel" VARCHAR(200),
    "idempotencyKey" VARCHAR(120),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "decidedById" VARCHAR(60),
    "decidedAt" TIMESTAMPTZ(3),
    "completedAt" TIMESTAMPTZ(3),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ApprovalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalItem" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "targetEntityType" VARCHAR(60) NOT NULL,
    "targetEntityId" VARCHAR(191) NOT NULL,
    "actionType" VARCHAR(80) NOT NULL,
    "title" VARCHAR(300),
    "proposedPayload" JSONB NOT NULL,
    "originalSnapshot" JSONB,
    "preview" JSONB,
    "expectedVersion" INTEGER,
    "expectedFingerprint" VARCHAR(128),
    "proposalHash" VARCHAR(128) NOT NULL,
    "status" "ApprovalItemStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" VARCHAR(60),
    "decidedAt" TIMESTAMPTZ(3),
    "appliedById" VARCHAR(60),
    "appliedAt" TIMESTAMPTZ(3),
    "executionResult" JSONB,
    "failureCode" VARCHAR(60),
    "failureReason" VARCHAR(500),
    "metadata" JSONB,
    "executionAttemptToken" VARCHAR(64),
    "executionStartedAt" TIMESTAMPTZ(3),
    "executionLeaseExpiresAt" TIMESTAMPTZ(3),
    "executionAttempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ApprovalItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalEvent" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "itemId" TEXT,
    "type" "ApprovalEventType" NOT NULL,
    "actorType" VARCHAR(20) NOT NULL,
    "actorId" VARCHAR(60),
    "correlationId" VARCHAR(80),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalRequest_reference_key" ON "ApprovalRequest"("reference");
CREATE UNIQUE INDEX "ApprovalRequest_idempotencyKey_key" ON "ApprovalRequest"("idempotencyKey");
CREATE INDEX "ApprovalRequest_status_expiresAt_idx" ON "ApprovalRequest"("status", "expiresAt");
CREATE INDEX "ApprovalRequest_requestedById_createdAt_idx" ON "ApprovalRequest"("requestedById", "createdAt");
CREATE INDEX "ApprovalRequest_feature_actionType_idx" ON "ApprovalRequest"("feature", "actionType");
CREATE INDEX "ApprovalItem_requestId_idx" ON "ApprovalItem"("requestId");
CREATE INDEX "ApprovalItem_targetEntityType_targetEntityId_idx" ON "ApprovalItem"("targetEntityType", "targetEntityId");
CREATE INDEX "ApprovalItem_status_idx" ON "ApprovalItem"("status");
CREATE INDEX "ApprovalItem_status_executionLeaseExpiresAt_idx" ON "ApprovalItem"("status", "executionLeaseExpiresAt");
CREATE INDEX "ApprovalEvent_requestId_createdAt_idx" ON "ApprovalEvent"("requestId", "createdAt");
CREATE INDEX "ApprovalEvent_itemId_idx" ON "ApprovalEvent"("itemId");
CREATE INDEX "ApprovalEvent_type_createdAt_idx" ON "ApprovalEvent"("type", "createdAt");

-- AddForeignKey
ALTER TABLE "ApprovalItem" ADD CONSTRAINT "ApprovalItem_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ApprovalRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ApprovalEvent" ADD CONSTRAINT "ApprovalEvent_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ApprovalRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ApprovalEvent" ADD CONSTRAINT "ApprovalEvent_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ApprovalItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
