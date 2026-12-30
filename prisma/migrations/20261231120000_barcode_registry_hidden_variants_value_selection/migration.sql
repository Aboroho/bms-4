-- Race-safe barcode registry, hidden variants and persisted attribute-value selections.
-- Read the CREATE TABLE statements as one atomic step. No existing row is deleted.
CREATE TABLE "BarcodeRegistry" (
    "barcode" CHAR(13) NOT NULL,
    "stockItemId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BarcodeRegistry_pkey" PRIMARY KEY ("barcode")
);
CREATE UNIQUE INDEX "BarcodeRegistry_stockItemId_key" ON "BarcodeRegistry"("stockItemId");
ALTER TABLE "BarcodeRegistry" ADD CONSTRAINT "BarcodeRegistry_stockItemId_fkey" FOREIGN KEY ("stockItemId") REFERENCES "StockItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill every barcode already in circulation. A variant and its linked
-- stock item are one sellable identity, so their shared barcode registers once.
INSERT INTO "BarcodeRegistry" ("barcode", "stockItemId")
SELECT si."barcode", si."id" FROM "StockItem" si WHERE si."barcode" IS NOT NULL
ON CONFLICT DO NOTHING;
INSERT INTO "BarcodeRegistry" ("barcode", "stockItemId")
SELECT pv."barcode", si."id" FROM "ProductVariant" pv
JOIN "StockItem" si ON si."variantId" = pv."id"
WHERE pv."barcode" IS NOT NULL
ON CONFLICT DO NOTHING;

ALTER TABLE "ProductVariant" ADD COLUMN "hiddenAt" TIMESTAMPTZ(3);

-- Persisted attribute-value selection. Existing products keep their current
-- behaviour: a value is selected exactly when an existing variant uses it,
-- which is what the edit form derived from the variant rows before this column
-- existed. Rows without such a reference stay selected=false.
ALTER TABLE "ProductAttributeValue" ADD COLUMN "selected" BOOLEAN NOT NULL DEFAULT false;
UPDATE "ProductAttributeValue" AS pav
SET "selected" = true
WHERE EXISTS (
    SELECT 1
    FROM "ProductVariantAttribute" pva
    JOIN "ProductVariant" pv ON pv."id" = pva."variantId"
    JOIN "ProductAttribute" pa ON pa."id" = pav."productAttributeId"
        AND pa."productId" = pv."productId"
        AND pa."attributeId" = pva."attributeId"
    WHERE pva."attributeValueId" = pav."attributeValueId"
);
