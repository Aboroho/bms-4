-- Durable, resumable Ready Parcel batches with stable membership, frozen picks,
-- actor audit and immutable completed snapshots.

ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'PACKAGED' AFTER 'READY_TO_DISPATCH';

CREATE TYPE "ReadyParcelBatchStatus" AS ENUM ('IN_PROGRESS', 'PAUSED', 'COMPLETED', 'DISCARDED');
CREATE TYPE "ReadyParcelDecision" AS ENUM ('UNPROCESSED', 'PACKAGED', 'SKIPPED');

CREATE TABLE "ReadyParcelBatch" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "status" "ReadyParcelBatchStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "currentSequence" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT NOT NULL,
    "createdByName" VARCHAR(150) NOT NULL,
    "resumedById" TEXT,
    "resumedByName" VARCHAR(150),
    "completedAt" TIMESTAMPTZ(3),
    "confirmedById" TEXT,
    "confirmedByName" VARCHAR(150),
    "pausedAt" TIMESTAMPTZ(3),
    "discardedAt" TIMESTAMPTZ(3),
    "discardedById" TEXT,
    "discardedByName" VARCHAR(150),
    "snapshot" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "ReadyParcelBatch_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ReadyParcelBatch_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "ReadyParcelBatchOrder" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "decision" "ReadyParcelDecision" NOT NULL DEFAULT 'UNPROCESSED',
    "orderSnapshot" JSONB NOT NULL,
    "savedAllocation" JSONB,
    "suggestion" JSONB NOT NULL,
    "movementIds" JSONB,
    "rackMutations" JSONB,
    "decisionAt" TIMESTAMPTZ(3),
    "decisionById" TEXT,
    "decisionByName" VARCHAR(150),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "ReadyParcelBatchOrder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ReadyParcelBatchOrder_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ReadyParcelBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ReadyParcelBatchOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "ready_parcel_batch_sequence" UNIQUE ("batchId", "sequence"),
    CONSTRAINT "ready_parcel_batch_order" UNIQUE ("batchId", "orderId")
);

CREATE TABLE "ReadyParcelBatchEvent" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "eventType" VARCHAR(40) NOT NULL,
    "sequence" INTEGER,
    "fromDecision" VARCHAR(20),
    "toDecision" VARCHAR(20),
    "actorId" TEXT,
    "actorName" VARCHAR(150) NOT NULL,
    "detail" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReadyParcelBatchEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ReadyParcelBatchEvent_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ReadyParcelBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "Order"
    ADD COLUMN "readyParcelRackOutBatchId" TEXT,
    ADD COLUMN "packagedAt" TIMESTAMPTZ(3),
    ADD COLUMN "packagedById" TEXT,
    ADD COLUMN "packagedByName" VARCHAR(150),
    ADD CONSTRAINT "Order_readyParcelRackOutBatchId_fkey"
        FOREIGN KEY ("readyParcelRackOutBatchId") REFERENCES "ReadyParcelBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "ReadyParcelBatch_storeId_status_createdAt_idx" ON "ReadyParcelBatch"("storeId", "status", "createdAt");
CREATE INDEX "ReadyParcelBatch_status_completedAt_idx" ON "ReadyParcelBatch"("status", "completedAt");
CREATE INDEX "ReadyParcelBatchOrder_orderId_batchId_idx" ON "ReadyParcelBatchOrder"("orderId", "batchId");
CREATE INDEX "ReadyParcelBatchOrder_batchId_decision_idx" ON "ReadyParcelBatchOrder"("batchId", "decision");
CREATE INDEX "ReadyParcelBatchEvent_batchId_createdAt_idx" ON "ReadyParcelBatchEvent"("batchId", "createdAt");
CREATE INDEX "ReadyParcelBatchEvent_eventType_createdAt_idx" ON "ReadyParcelBatchEvent"("eventType", "createdAt");
CREATE INDEX "Order_readyParcelRackOutBatchId_idx" ON "Order"("readyParcelRackOutBatchId");

-- Paused and in-progress are both unfinished. A batch must be completed or
-- explicitly discarded before another one can be started for the same store.
CREATE UNIQUE INDEX "ReadyParcelBatch_one_unfinished_per_store"
    ON "ReadyParcelBatch"("storeId")
    WHERE "status" IN ('IN_PROGRESS', 'PAUSED');
