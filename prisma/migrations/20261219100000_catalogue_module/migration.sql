-- Catalogue module: single current-cost source, explicit pricing inheritance,
-- structured content, image capability/priority and replenishment data.
--
-- Data policy for this migration:
--   * ProductVariant.cost is copied to StockItem.currentCost before the column is
--     dropped, so every existing cost survives and keeps its exact value.
--   * Existing product descriptions become the long description, the new short
--     description is backfilled from the first 200 characters of that text so no
--     product information is discarded.
--   * Attribute.supportsImages is enabled for attributes that already carry
--     attribute-value photos, so existing image inheritance keeps working.
--   * ProductAttribute.imagePriority is seeded from the current global attribute
--     order, preserving today's image selection for every existing product.

-- ---------------------------------------------------------------------------
-- Attribute image capability
-- ---------------------------------------------------------------------------
ALTER TABLE "Attribute" ADD COLUMN "supportsImages" BOOLEAN NOT NULL DEFAULT false;

UPDATE "Attribute" a
SET "supportsImages" = true
WHERE EXISTS (
  SELECT 1
  FROM "ProductAttributeValue" pav
  JOIN "ProductAttribute" pa ON pa."id" = pav."productAttributeId"
  WHERE pa."attributeId" = a."id" AND pav."imageUrl" IS NOT NULL
);

-- ---------------------------------------------------------------------------
-- Product-specific attribute image priority
-- ---------------------------------------------------------------------------
ALTER TABLE "ProductAttribute" ADD COLUMN "imagePriority" INTEGER NOT NULL DEFAULT 0;

UPDATE "ProductAttribute" pa
SET "imagePriority" = ranked."rank"
FROM (
  SELECT pa2."id" AS id,
         (ROW_NUMBER() OVER (PARTITION BY pa2."productId" ORDER BY a2."position" ASC, pa2."attributeId" ASC) - 1)::integer AS "rank"
  FROM "ProductAttribute" pa2
  JOIN "Attribute" a2 ON a2."id" = pa2."attributeId"
) AS ranked
WHERE pa."id" = ranked."id";

CREATE INDEX "ProductAttribute_productId_imagePriority_idx" ON "ProductAttribute"("productId", "imagePriority");

-- ---------------------------------------------------------------------------
-- Cost moves to the sellable stock item (one authoritative source per SKU)
-- ---------------------------------------------------------------------------
ALTER TABLE "StockItem" ADD COLUMN "currentCost" DECIMAL(14,2);

UPDATE "StockItem" si
SET "currentCost" = pv."cost"
FROM "ProductVariant" pv
WHERE si."variantId" = pv."id" AND pv."cost" IS NOT NULL;

ALTER TABLE "ProductVariant" DROP COLUMN "cost";

-- ---------------------------------------------------------------------------
-- Explicit variant pricing / threshold overrides
-- ---------------------------------------------------------------------------
ALTER TABLE "ProductVariant" ADD COLUMN "discountDisabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ProductVariant" ADD COLUMN "lowStockThreshold" INTEGER;

-- ---------------------------------------------------------------------------
-- Product content, social, specification and replenishment fields
-- ---------------------------------------------------------------------------
ALTER TABLE "Product" ADD COLUMN "shortDescription" TEXT;
ALTER TABLE "Product" ADD COLUMN "socialTitle" VARCHAR(200);
ALTER TABLE "Product" ADD COLUMN "socialDescription" VARCHAR(400);
ALTER TABLE "Product" ADD COLUMN "socialImage" VARCHAR(1000);
ALTER TABLE "Product" ADD COLUMN "unitOfMeasure" VARCHAR(20);
ALTER TABLE "Product" ADD COLUMN "preferredSupplierId" TEXT;
ALTER TABLE "Product" ADD COLUMN "supplierSku" VARCHAR(120);
ALTER TABLE "Product" ADD COLUMN "reorderLevel" INTEGER;
ALTER TABLE "Product" ADD COLUMN "reorderQuantity" INTEGER;
ALTER TABLE "Product" ADD COLUMN "leadTimeDays" INTEGER;
ALTER TABLE "Product" ADD COLUMN "shippingWeightGrams" INTEGER;
ALTER TABLE "Product" ADD COLUMN "packageLengthMm" INTEGER;
ALTER TABLE "Product" ADD COLUMN "packageWidthMm" INTEGER;
ALTER TABLE "Product" ADD COLUMN "packageHeightMm" INTEGER;

UPDATE "Product"
SET "shortDescription" = LEFT(BTRIM("description"), 200)
WHERE "description" IS NOT NULL AND BTRIM("description") <> '';

CREATE INDEX "Product_preferredSupplierId_idx" ON "Product"("preferredSupplierId");
ALTER TABLE "Product" ADD CONSTRAINT "Product_preferredSupplierId_fkey"
  FOREIGN KEY ("preferredSupplierId") REFERENCES "Supplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ProductSpecification" (
  "id" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "label" VARCHAR(80) NOT NULL,
  "value" VARCHAR(400) NOT NULL,
  "position" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "ProductSpecification_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProductSpecification_productId_label_key" ON "ProductSpecification"("productId", "label");
CREATE INDEX "ProductSpecification_productId_idx" ON "ProductSpecification"("productId");
ALTER TABLE "ProductSpecification" ADD CONSTRAINT "ProductSpecification_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ProductTag" (
  "id" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "label" VARCHAR(60) NOT NULL,
  CONSTRAINT "ProductTag_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ProductTag_productId_label_key" ON "ProductTag"("productId", "label");
CREATE INDEX "ProductTag_productId_idx" ON "ProductTag"("productId");
ALTER TABLE "ProductTag" ADD CONSTRAINT "ProductTag_productId_fkey"
  FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
