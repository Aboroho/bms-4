-- Purchase receipt draft/confirmed lifecycle (additive)
-- confirmedAt = null        -> draft receipt awaiting confirmation (no ledger effect yet)
-- confirmedAt is not null   -> confirmed, immutable receipt
-- deletedAt is not null     -> soft-deleted receipt kept as history

ALTER TABLE "PurchaseReceipt" ADD COLUMN "confirmedAt" TIMESTAMPTZ(3);
ALTER TABLE "PurchaseReceipt" ADD COLUMN "confirmedById" TEXT;
ALTER TABLE "PurchaseReceipt" ADD COLUMN "confirmedByName" VARCHAR(150);

-- Backfill: every receipt created before this lifecycle existed posted its
-- inventory movements and received quantities immediately on creation, so it
-- must remain a confirmed receipt after deployment. The historical receiving
-- date and receiver identity are the best available confirmation audit data
-- below. Soft-deleted receipts keep their deletion state and no movements are
-- created here, and no received quantities change either
UPDATE "PurchaseReceipt"
SET "confirmedAt" = "receivedAt",
    "confirmedById" = "receivedById",
    "confirmedByName" = "receivedByName"
WHERE "confirmedAt" IS NULL;

CREATE INDEX "PurchaseReceipt_purchaseId_confirmedAt_idx" ON "PurchaseReceipt"("purchaseId", "confirmedAt");
