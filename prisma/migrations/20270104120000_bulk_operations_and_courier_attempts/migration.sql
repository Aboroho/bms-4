CREATE TYPE "BulkOperationType" AS ENUM ('CONFIRM_ALL', 'DISPATCH_ALL', 'COURIER_ALL');
CREATE TYPE "BulkOperationStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED');
CREATE TYPE "BulkOperationCandidateState" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'UNKNOWN');
CREATE TYPE "CourierBookingAttemptState" AS ENUM ('SUBMITTING', 'SUCCEEDED', 'FAILED', 'UNKNOWN');

CREATE TABLE "BulkOperation" (
  "id" TEXT NOT NULL,
  "type" "BulkOperationType" NOT NULL,
  "status" "BulkOperationStatus" NOT NULL DEFAULT 'PENDING',
  "storeId" TEXT,
  "storeIds" JSONB NOT NULL,
  "provider" VARCHAR(40),
  "consignmentIds" JSONB,
  "initiatedById" TEXT NOT NULL,
  "initiatedByName" VARCHAR(150) NOT NULL,
  "candidateCount" INTEGER NOT NULL DEFAULT 0,
  "successCount" INTEGER NOT NULL DEFAULT 0,
  "failureCount" INTEGER NOT NULL DEFAULT 0,
  "skippedCount" INTEGER NOT NULL DEFAULT 0,
  "unknownCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "completedAt" TIMESTAMPTZ(3),
  CONSTRAINT "BulkOperation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BulkOperationCandidate" (
  "id" TEXT NOT NULL,
  "operationId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "orderCode" VARCHAR(30) NOT NULL,
  "state" "BulkOperationCandidateState" NOT NULL DEFAULT 'PENDING',
  "reason" VARCHAR(1000),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "claimedAt" TIMESTAMPTZ(3),
  "processedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "BulkOperationCandidate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CourierBookingAttempt" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "provider" VARCHAR(40) NOT NULL,
  "invoice" VARCHAR(150) NOT NULL,
  "state" "CourierBookingAttemptState" NOT NULL DEFAULT 'SUBMITTING',
  "consignmentId" VARCHAR(80),
  "trackingCode" VARCHAR(80),
  "requestPayload" JSONB,
  "responsePayload" JSONB,
  "error" VARCHAR(1000),
  "actorId" TEXT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  "completedAt" TIMESTAMPTZ(3),
  CONSTRAINT "CourierBookingAttempt_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BulkOperationCandidate_operationId_orderId_key" ON "BulkOperationCandidate"("operationId", "orderId");
CREATE INDEX "BulkOperationCandidate_operationId_state_idx" ON "BulkOperationCandidate"("operationId", "state");
CREATE INDEX "BulkOperationCandidate_orderId_idx" ON "BulkOperationCandidate"("orderId");
CREATE INDEX "BulkOperation_status_createdAt_idx" ON "BulkOperation"("status", "createdAt");
CREATE INDEX "BulkOperation_initiatedById_createdAt_idx" ON "BulkOperation"("initiatedById", "createdAt");
CREATE INDEX "CourierBookingAttempt_orderId_createdAt_idx" ON "CourierBookingAttempt"("orderId", "createdAt");
CREATE INDEX "CourierBookingAttempt_state_createdAt_idx" ON "CourierBookingAttempt"("state", "createdAt");

ALTER TABLE "BulkOperationCandidate" ADD CONSTRAINT "BulkOperationCandidate_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "BulkOperation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BulkOperationCandidate" ADD CONSTRAINT "BulkOperationCandidate_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CourierBookingAttempt" ADD CONSTRAINT "CourierBookingAttempt_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
