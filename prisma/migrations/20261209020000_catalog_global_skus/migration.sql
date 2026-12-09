-- Reserve product and variant SKUs in one case-insensitive catalog-wide namespace.
-- Backfill existing rows first. A product base SKU may be shared only with a variant
-- belonging to the same product; cross-product collisions intentionally fail migration
-- before CatalogSku is created so the conflicting legacy SKUs can be corrected.
SET NAMES utf8mb4;

CREATE TEMPORARY TABLE `_CatalogSkuBackfill` (
  `sku` VARCHAR(80) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NULL,
  PRIMARY KEY (`sku`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `_CatalogSkuBackfill` (`sku`, `productId`, `variantId`)
SELECT p.`baseSku`, p.`id`, v.`id`
FROM `Product` p
LEFT JOIN `Variant` v
  ON v.`productId` = p.`id` AND v.`sku` = p.`baseSku`
UNION ALL
SELECT v.`sku`, v.`productId`, v.`id`
FROM `Variant` v
WHERE NOT EXISTS (
  SELECT 1
  FROM `Product` p
  WHERE p.`id` = v.`productId` AND p.`baseSku` = v.`sku`
);

CREATE TABLE `CatalogSku` (
  `id` VARCHAR(191) NOT NULL,
  `sku` VARCHAR(80) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `CatalogSku_sku_key` (`sku`),
  UNIQUE INDEX `CatalogSku_variantId_key` (`variantId`),
  INDEX `CatalogSku_productId_idx` (`productId`),
  CONSTRAINT `CatalogSku_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `Product` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `CatalogSku_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `Variant` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

INSERT INTO `CatalogSku` (`id`, `sku`, `productId`, `variantId`, `createdAt`)
SELECT
  CONCAT('legacy_', LOWER(SUBSTRING(SHA2(CONCAT(UPPER(`sku`), ':', `productId`), 256), 1, 32))),
  `sku`, `productId`, `variantId`, CURRENT_TIMESTAMP(3)
FROM `_CatalogSkuBackfill`;

DROP TEMPORARY TABLE `_CatalogSkuBackfill`;
