-- Product fields rework (catalogue improvements).
--
-- Drops the product-level inventory/purchasing/shipping facts (unit of
-- measure, preferred supplier relation, supplier SKU, reorder level/quantity,
-- lead time, shipping weight, package dimensions) and adds the actual product
-- weight plus the rich short-description content columns.
--
-- This touches ONLY the "Product" table (and the dropped foreign key/index for
-- the preferred supplier). No inventory, supplier, purchase order or other
-- transactional data is deleted or altered, and the old shipping weight is
-- deliberately NOT migrated into the new weight column.

-- DropForeignKey
ALTER TABLE "Product" DROP CONSTRAINT IF EXISTS "Product_preferredSupplierId_fkey";

-- DropIndex
DROP INDEX IF EXISTS "Product_preferredSupplierId_idx";

-- AlterTable: drop obsolete product-level columns
ALTER TABLE "Product"
  DROP COLUMN IF EXISTS "unitOfMeasure",
  DROP COLUMN IF EXISTS "preferredSupplierId",
  DROP COLUMN IF EXISTS "supplierSku",
  DROP COLUMN IF EXISTS "reorderLevel",
  DROP COLUMN IF EXISTS "reorderQuantity",
  DROP COLUMN IF EXISTS "leadTimeDays",
  DROP COLUMN IF EXISTS "shippingWeightGrams",
  DROP COLUMN IF EXISTS "packageLengthMm",
  DROP COLUMN IF EXISTS "packageWidthMm",
  DROP COLUMN IF EXISTS "packageHeightMm";

-- AlterTable: add the new product weight and rich short-description columns
ALTER TABLE "Product"
  ADD COLUMN IF NOT EXISTS "weightGrams" INTEGER,
  ADD COLUMN IF NOT EXISTS "shortDescriptionContent" JSONB,
  ADD COLUMN IF NOT EXISTS "shortDescriptionHtml" TEXT;
