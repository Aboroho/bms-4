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
  `orderStoreId` VARCHAR(191) NULL,
  `allowLowStockOrders` BOOLEAN NOT NULL DEFAULT true,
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
  `feedTokenHash` CHAR(64) NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`siteId`),
  UNIQUE INDEX `uq_EcommerceSiteConfig_feedTokenHash` (`feedTokenHash`),
  INDEX `idx_EcommerceSiteConfig_orderStoreId` (`orderStoreId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceSiteStore` (
  `siteId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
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
CREATE TABLE `EcommerceTrackingConfig` (
  `siteId` VARCHAR(191) NOT NULL,
  `metaEnabled` BOOLEAN NOT NULL DEFAULT false,
  `metaPixelId` VARCHAR(100) NULL,
  `metaAccessTokenEncrypted` TEXT NULL,
  `googleEnabled` BOOLEAN NOT NULL DEFAULT false,
  `googleMeasurementId` VARCHAR(100) NULL,
  `googleApiSecretEncrypted` TEXT NULL,
  `tiktokEnabled` BOOLEAN NOT NULL DEFAULT false,
  `tiktokPixelId` VARCHAR(100) NULL,
  `tiktokAccessTokenEncrypted` TEXT NULL,
  `eventToggles` JSON NULL,
  `dataMapping` JSON NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`siteId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceTrackingEvent` (
  `id` VARCHAR(191) NOT NULL,
  `siteId` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NULL,
  `platform` VARCHAR(20) NOT NULL,
  `eventName` VARCHAR(60) NOT NULL,
  `eventId` VARCHAR(160) NOT NULL,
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
  UNIQUE INDEX `uq_EcommerceTrackingEvent_siteId_platform_eventName_eventId` (`siteId`, `platform`, `eventName`, `eventId`),
  INDEX `idx_EcommerceTrackingEvent_siteId_status_nextAttemptAt` (`siteId`, `status`, `nextAttemptAt`),
  INDEX `idx_EcommerceTrackingEvent_platform_status_nextAttemptAt` (`platform`, `status`, `nextAttemptAt`),
  INDEX `idx_EcommerceTrackingEvent_orderId_createdAt` (`orderId`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceCart` (
  `id` VARCHAR(191) NOT NULL,
  `siteId` VARCHAR(191) NOT NULL,
  `customerAccountId` VARCHAR(191) NULL,
  `tokenHash` CHAR(64) NOT NULL,
  `items` JSON NOT NULL,
  `couponCode` VARCHAR(80) NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_EcommerceCart_tokenHash` (`tokenHash`),
  INDEX `idx_EcommerceCart_siteId_customerAccountId_expiresAt` (`siteId`, `customerAccountId`, `expiresAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `EcommerceCoupon` (
  `id` VARCHAR(191) NOT NULL,
  `siteId` VARCHAR(191) NOT NULL,
  `code` VARCHAR(80) NOT NULL,
  `discountType` VARCHAR(10) NOT NULL,
  `discountValue` DECIMAL(14,2) NOT NULL,
  `minSubtotal` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `startsAt` DATETIME(3) NULL,
  `expiresAt` DATETIME(3) NULL,
  `maxUses` INTEGER NULL,
  `usageCount` INTEGER NOT NULL DEFAULT 0,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_EcommerceCoupon_siteId_code` (`siteId`, `code`),
  INDEX `idx_EcommerceCoupon_siteId_isActive_expiresAt` (`siteId`, `isActive`, `expiresAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `EcommerceSiteConfig` ADD CONSTRAINT `fk_EcommerceSiteConfig_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceSiteConfig` ADD CONSTRAINT `fk_EcommerceSiteConfig_orderStore` FOREIGN KEY (`orderStoreId`) REFERENCES `Store`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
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
ALTER TABLE `EcommerceTrackingConfig` ADD CONSTRAINT `fk_EcommerceTrackingConfig_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceTrackingEvent` ADD CONSTRAINT `fk_EcommerceTrackingEvent_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceTrackingEvent` ADD CONSTRAINT `fk_EcommerceTrackingEvent_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `EcommerceCart` ADD CONSTRAINT `fk_EcommerceCart_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `EcommerceCart` ADD CONSTRAINT `fk_EcommerceCart_customerAccount` FOREIGN KEY (`customerAccountId`) REFERENCES `EcommerceCustomerAccount`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `EcommerceCoupon` ADD CONSTRAINT `fk_EcommerceCoupon_site` FOREIGN KEY (`siteId`) REFERENCES `EcommerceSite`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
