-- Store management lifecycle: soft deletion with audit metadata.
-- Deleted stores keep every associated record but disappear from every
-- selector, scope and operational surface. Permanent deletion (a separate,
-- explicitly confirmed purge) removes the store and its owned data later.
ALTER TABLE "Store" ADD COLUMN "deletedAt" TIMESTAMPTZ(3);
ALTER TABLE "Store" ADD COLUMN "deletedById" TEXT;
ALTER TABLE "Store" ADD COLUMN "deletedByName" VARCHAR(150);

-- Operational queries filter on "deletedAt" IS NULL on every store listing.
CREATE INDEX "Store_deletedAt_idx" ON "Store"("deletedAt");
