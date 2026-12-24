-- Product catalogue improvements: rich description content, customer-facing
-- dimensions, country of origin, warranty, category-scoped product attributes
-- and reusable category size guides. All changes are additive and existing
-- rows keep their data with safe defaults.

-- CreateEnum
CREATE TYPE "CategoryAttributeInputType" AS ENUM ('TEXT', 'SELECT');

-- AlterTable: Product (all nullable additions — existing rows unaffected)
ALTER TABLE "Product" ADD COLUMN "descriptionContent" JSONB;
ALTER TABLE "Product" ADD COLUMN "descriptionHtml" TEXT;
ALTER TABLE "Product" ADD COLUMN "productLengthMm" INTEGER;
ALTER TABLE "Product" ADD COLUMN "productWidthMm" INTEGER;
ALTER TABLE "Product" ADD COLUMN "productHeightMm" INTEGER;
ALTER TABLE "Product" ADD COLUMN "capacityMl" INTEGER;
ALTER TABLE "Product" ADD COLUMN "strapDropMm" INTEGER;
ALTER TABLE "Product" ADD COLUMN "countryOfOrigin" VARCHAR(80);
ALTER TABLE "Product" ADD COLUMN "warrantyMonths" INTEGER;
ALTER TABLE "Product" ADD COLUMN "warrantyDetails" VARCHAR(500);
ALTER TABLE "Product" ADD COLUMN "sizeGuideOverride" JSONB;

-- CreateTable: reusable category-scoped product attributes
CREATE TABLE "CategoryAttribute" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "inputType" "CategoryAttributeInputType" NOT NULL DEFAULT 'TEXT',
    "isFilterable" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CategoryAttribute_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CategoryAttributeOption" (
    "id" TEXT NOT NULL,
    "categoryAttributeId" TEXT NOT NULL,
    "value" VARCHAR(100) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CategoryAttributeOption_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProductCategoryAttribute" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "categoryAttributeId" TEXT NOT NULL,
    "optionId" TEXT,
    "value" VARCHAR(200) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductCategoryAttribute_pkey" PRIMARY KEY ("id")
);

-- CreateTable: reusable category-level size guides
CREATE TABLE "CategorySizeGuide" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "title" VARCHAR(150),
    "notes" VARCHAR(500),
    "chart" JSONB NOT NULL,
    "updatedByName" VARCHAR(150),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CategorySizeGuide_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CategoryAttribute_categoryId_name_key" ON "CategoryAttribute"("categoryId", "name");
CREATE INDEX "CategoryAttribute_categoryId_position_idx" ON "CategoryAttribute"("categoryId", "position");
CREATE UNIQUE INDEX "CategoryAttributeOption_categoryAttributeId_value_key" ON "CategoryAttributeOption"("categoryAttributeId", "value");
CREATE INDEX "CategoryAttributeOption_categoryAttributeId_idx" ON "CategoryAttributeOption"("categoryAttributeId");
CREATE UNIQUE INDEX "ProductCategoryAttribute_productId_categoryAttributeId_key" ON "ProductCategoryAttribute"("productId", "categoryAttributeId");
CREATE INDEX "ProductCategoryAttribute_categoryAttributeId_value_idx" ON "ProductCategoryAttribute"("categoryAttributeId", "value");
CREATE UNIQUE INDEX "CategorySizeGuide_categoryId_key" ON "CategorySizeGuide"("categoryId");

-- AddForeignKey
ALTER TABLE "CategoryAttribute" ADD CONSTRAINT "CategoryAttribute_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CategoryAttributeOption" ADD CONSTRAINT "CategoryAttributeOption_categoryAttributeId_fkey" FOREIGN KEY ("categoryAttributeId") REFERENCES "CategoryAttribute"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductCategoryAttribute" ADD CONSTRAINT "ProductCategoryAttribute_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductCategoryAttribute" ADD CONSTRAINT "ProductCategoryAttribute_categoryAttributeId_fkey" FOREIGN KEY ("categoryAttributeId") REFERENCES "CategoryAttribute"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductCategoryAttribute" ADD CONSTRAINT "ProductCategoryAttribute_optionId_fkey" FOREIGN KEY ("optionId") REFERENCES "CategoryAttributeOption"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "CategorySizeGuide" ADD CONSTRAINT "CategorySizeGuide_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE CASCADE ON UPDATE CASCADE;
