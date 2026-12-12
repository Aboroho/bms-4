-- Add barcode support for sellable variants (ProductVariant + StockItem mirror) and
-- a sequence table for atomic EAN-13 allocation.
--
-- Deployment order:
--   1. Apply this migration.
--   2. Run: node scripts/backfill-barcodes.mjs          (dry-run / review)
--      then: node scripts/backfill-barcodes.mjs --apply  (assigns missing barcodes)
--   3. Verify: node scripts/backfill-barcodes.mjs        (should report 0 missing)
--
-- ProductVariant.barcode is nullable in the schema for safe rollout on existing data.
-- Application code assigns a barcode on every new variant/create path; the backfill
-- fills legacy rows. After backfill is verified, a follow-up migration can enforce
-- NOT NULL on ProductVariant.barcode if desired.

ALTER TABLE `ProductVariant`
  ADD COLUMN `barcode` CHAR(13) NULL;

ALTER TABLE `StockItem`
  ADD COLUMN `barcode` CHAR(13) NULL;

CREATE TABLE `BarcodeSequence` (
  `id` VARCHAR(30) NOT NULL,
  `counter` INTEGER NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE UNIQUE INDEX `ProductVariant_barcode_key` ON `ProductVariant`(`barcode`);
CREATE UNIQUE INDEX `StockItem_barcode_key` ON `StockItem`(`barcode`);
