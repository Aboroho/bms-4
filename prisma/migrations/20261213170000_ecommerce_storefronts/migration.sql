-- Ecommerce storefront schema. All orders remain in the existing Order and inventory policy.
-- The only shared enum extension is the additive WEBSITE channel value.
ALTER TABLE `Order` MODIFY `channel` ENUM('FACEBOOK', 'IN_STORE', 'OTHER', 'WEBSITE') NOT NULL DEFAULT 'FACEBOOK';

CREATE TABLE `EcommerceSite` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `slug` VARCHAR(100) NOT NULL,
  `publicBaseUrl` VARCHAR(500) NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_EcommerceSite_slug` (`slug`),
  INDEX `idx_EcommerceSite_isActive` (`isActive`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceSiteConfig` (
  `siteId` VARCHAR(191) NOT NULL,
  `defaultStoreId` VARCHAR(191) NULL,
  `currency` CHAR(3) NOT NULL DEFAULT 'BDT',
  `codEnabled` BOOLEAN NOT NULL DEFAULT true,
  `guestCheckoutEnabled` BOOLEAN NOT NULL DEFAULT true,
  `defaultDeliveryCharge` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `freeShippingThreshold` DECIMAL(14,2) NULL,
  `shippingRules` JSON NOT NULL,
  `catalogMode` ENUM('ALL_ACTIVE', 'SELECTED') NOT NULL DEFAULT 'ALL_ACTIVE',
  `metaFeedEnabled` BOOLEAN NOT NULL DEFAULT false,
  `metaFeedTitle` VARCHAR(150) NULL,
  `metaFeedDescription` VARCHAR(500) NULL,
  `trackingWebhookUrl` VARCHAR(1000) NULL,
  `trackingWebhookSecret` TEXT NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`siteId`),
  INDEX `idx_EcommerceSiteConfig_defaultStoreId` (`defaultStoreId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceSiteStore` (
  `siteId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `acceptsOrders` BOOLEAN NOT NULL DEFAULT true,
  `publishesInventory` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`siteId`, `storeId`),
  INDEX `idx_EcommerceSiteStore_storeId` (`storeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceSiteProduct` (
  `siteId` VARCHAR(191) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `isPublished` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`siteId`, `productId`),
  INDEX `idx_EcommerceSiteProduct_productId_isPublished` (`productId`, `isPublished`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceApiCredential` (
  `id` VARCHAR(191) NOT NULL,
  `siteId` VARCHAR(191) NOT NULL,
  `label` VARCHAR(80) NOT NULL,
  `keyPrefix` VARCHAR(32) NOT NULL,
  `secretHash` CHAR(64) NOT NULL,
  `secretCiphertext` TEXT NULL,
  `scopes` JSON NOT NULL,
  `isTest` BOOLEAN NOT NULL DEFAULT false,
  `createdById` VARCHAR(60) NULL,
  `createdByName` VARCHAR(150) NULL,
  `expiresAt` DATETIME(3) NULL,
  `revokedAt` DATETIME(3) NULL,
  `lastUsedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_EcommerceApiCredential_keyPrefix` (`keyPrefix`),
  UNIQUE INDEX `uq_EcommerceApiCredential_secretHash` (`secretHash`),
  INDEX `idx_EcommerceApiCredential_siteId_revokedAt` (`siteId`, `revokedAt`),
  INDEX `idx_EcommerceApiCredential_siteId_isTest_createdById` (`siteId`, `isTest`, `createdById`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceCustomerAccount` (
  `id` VARCHAR(191) NOT NULL,
  `siteId` VARCHAR(191) NOT NULL,
  `customerId` VARCHAR(191) NOT NULL,
  `email` VARCHAR(191) NULL,
  `phone` VARCHAR(30) NULL,
  `passwordHash` VARCHAR(255) NOT NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_EcommerceCustomerAccount_siteId_customerId` (`siteId`, `customerId`),
  UNIQUE INDEX `uq_EcommerceCustomerAccount_siteId_email` (`siteId`, `email`),
  UNIQUE INDEX `uq_EcommerceCustomerAccount_siteId_phone` (`siteId`, `phone`),
  UNIQUE INDEX `uq_EcommerceCustomerAccount_id_siteId` (`id`, `siteId`),
  INDEX `idx_EcommerceCustomerAccount_siteId_isActive` (`siteId`, `isActive`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceCustomerSession` (
  `id` VARCHAR(191) NOT NULL,
  `siteId` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(191) NOT NULL,
  `tokenHash` CHAR(64) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `revokedAt` DATETIME(3) NULL,
  `lastUsedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_EcommerceCustomerSession_tokenHash` (`tokenHash`),
  INDEX `idx_EcommerceCustomerSession_siteId_accountId_expiresAt` (`siteId`, `accountId`, `expiresAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceOrder` (
  `id` VARCHAR(191) NOT NULL,
  `siteId` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `customerAccountId` VARCHAR(191) NULL,
  `externalOrderId` VARCHAR(120) NULL,
  `requestHash` CHAR(64) NULL,
  `isTest` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_EcommerceOrder_orderId` (`orderId`),
  UNIQUE INDEX `uq_EcommerceOrder_siteId_externalOrderId` (`siteId`, `externalOrderId`),
  INDEX `idx_EcommerceOrder_siteId_customerAccountId_createdAt` (`siteId`, `customerAccountId`, `createdAt`),
  INDEX `idx_EcommerceOrder_siteId_isTest_createdAt` (`siteId`, `isTest`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceIdempotencyRecord` (
  `siteId` VARCHAR(191) NOT NULL,
  `key` VARCHAR(120) NOT NULL,
  `requestHash` CHAR(64) NOT NULL,
  `orderId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`siteId`, `key`),
  UNIQUE INDEX `uq_EcommerceIdempotencyRecord_orderId` (`orderId`),
  INDEX `idx_EcommerceIdempotencyRecord_siteId_createdAt` (`siteId`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceTrackingLog` (
  `id` VARCHAR(191) NOT NULL,
  `siteId` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `sourceId` VARCHAR(160) NOT NULL,
  `eventType` VARCHAR(60) NOT NULL,
  `payload` JSON NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `nextAttemptAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `leaseToken` VARCHAR(60) NULL,
  `leaseExpiresAt` DATETIME(3) NULL,
  `lastHttpStatus` INTEGER NULL,
  `lastError` VARCHAR(500) NULL,
  `deliveredAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_EcommerceTrackingLog_sourceId` (`sourceId`),
  INDEX `idx_EcommerceTrackingLog_siteId_status_nextAttemptAt` (`siteId`, `status`, `nextAttemptAt`),
  INDEX `idx_EcommerceTrackingLog_status_leaseExpiresAt` (`status`, `leaseExpiresAt`),
  INDEX `idx_EcommerceTrackingLog_orderId_createdAt` (`orderId`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `EcommerceSiteConfig` ADD CONSTRAINT `fk_EcommerceSiteConfig_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceSiteConfig` ADD CONSTRAINT `fk_EcommerceSiteConfig_defaultStore` FOREIGN KEY (`defaultStoreId`) REFERENCES `Store`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `EcommerceSiteStore` ADD CONSTRAINT `fk_EcommerceSiteStore_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceSiteStore` ADD CONSTRAINT `fk_EcommerceSiteStore_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceSiteProduct` ADD CONSTRAINT `fk_EcommerceSiteProduct_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceSiteProduct` ADD CONSTRAINT `fk_EcommerceSiteProduct_product` FOREIGN KEY (`productId`) REFERENCES `Product`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceApiCredential` ADD CONSTRAINT `fk_EcommerceApiCredential_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceCustomerAccount` ADD CONSTRAINT `fk_EcommerceCustomerAccount_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceCustomerAccount` ADD CONSTRAINT `fk_EcommerceCustomerAccount_customer` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceCustomerSession` ADD CONSTRAINT `fk_EcommerceCustomerSession_account` FOREIGN KEY (`accountId`, `siteId`) REFERENCES `EcommerceCustomerAccount`(`id`, `siteId`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceOrder` ADD CONSTRAINT `fk_EcommerceOrder_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `EcommerceOrder` ADD CONSTRAINT `fk_EcommerceOrder_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceOrder` ADD CONSTRAINT `fk_EcommerceOrder_customerAccount` FOREIGN KEY (`customerAccountId`) REFERENCES `EcommerceCustomerAccount`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `EcommerceIdempotencyRecord` ADD CONSTRAINT `fk_EcommerceIdempotencyRecord_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceIdempotencyRecord` ADD CONSTRAINT `fk_EcommerceIdempotencyRecord_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `EcommerceTrackingLog` ADD CONSTRAINT `fk_EcommerceTrackingLog_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceTrackingLog` ADD CONSTRAINT `fk_EcommerceTrackingLog_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
