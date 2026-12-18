-- Keep the placed date intact. Hold until is a separate nullable business date.
ALTER TABLE "Order" ADD COLUMN "holdUntil" TIMESTAMPTZ(3);
CREATE INDEX "Order_status_holdUntil_idx" ON "Order"("status", "holdUntil");

CREATE TYPE "OrderLabelType" AS ENUM ('DANGER', 'ATTENTION', 'POSITIVE', 'GENERAL');
CREATE TYPE "OrderLabelSource" AS ENUM ('MANUAL', 'SYSTEM');

CREATE TABLE "OrderLabel" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "text" VARCHAR(100) NOT NULL,
    "normalizedText" VARCHAR(100) NOT NULL,
    "type" "OrderLabelType" NOT NULL,
    "source" "OrderLabelSource" NOT NULL DEFAULT 'MANUAL',
    "createdById" TEXT,
    "createdByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderLabel_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OrderLabel_orderId_normalizedText_key" ON "OrderLabel"("orderId", "normalizedText");
CREATE INDEX "OrderLabel_orderId_createdAt_idx" ON "OrderLabel"("orderId", "createdAt");

ALTER TABLE "OrderLabel"
  ADD CONSTRAINT "OrderLabel_orderId_fkey"
  FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Order detail caches include labels. Invalidate them in the same transaction as label writes.
CREATE TRIGGER bms_order_cache_order_label
  AFTER INSERT OR UPDATE OR DELETE ON "OrderLabel"
  FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger();
