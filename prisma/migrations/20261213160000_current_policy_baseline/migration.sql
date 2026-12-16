-- Complete initial MySQL schema for the current business policy.
-- Generated from prisma/schema.prisma; the typed-line CHECK below is database-only.
-- Fresh-database baseline. Supported upgrades use npm run db:migrate instead.

CREATE TABLE `User` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `email` VARCHAR(191) NOT NULL,
  `username` VARCHAR(60) NOT NULL,
  `phone` VARCHAR(30) NULL,
  `image` VARCHAR(500) NULL,
  `emailVerified` BOOLEAN NOT NULL DEFAULT false,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `mustChangePassword` BOOLEAN NOT NULL DEFAULT false,
  `themePreference` VARCHAR(20) NULL,
  `lastLoginAt` DATETIME(3) NULL,
  `roleId` VARCHAR(191) NOT NULL,
  `primaryStoreId` VARCHAR(191) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_User_email` (`email`),
  UNIQUE INDEX `uq_User_username` (`username`),
  INDEX `idx_User_roleId` (`roleId`),
  INDEX `idx_User_isActive` (`isActive`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Session` (
  `id` VARCHAR(191) NOT NULL,
  `token` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `ipAddress` VARCHAR(60) NULL,
  `userAgent` VARCHAR(300) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Session_token` (`token`),
  INDEX `idx_Session_userId` (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Account` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(191) NOT NULL,
  `providerId` VARCHAR(60) NOT NULL,
  `accessToken` TEXT NULL,
  `refreshToken` TEXT NULL,
  `idToken` TEXT NULL,
  `accessTokenExpiresAt` DATETIME(3) NULL,
  `refreshTokenExpiresAt` DATETIME(3) NULL,
  `scope` VARCHAR(500) NULL,
  `password` VARCHAR(255) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_Account_userId` (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Verification` (
  `id` VARCHAR(191) NOT NULL,
  `identifier` VARCHAR(191) NOT NULL,
  `value` VARCHAR(191) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_Verification_identifier` (`identifier`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Role` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `description` VARCHAR(500) NULL,
  `isSystem` BOOLEAN NOT NULL DEFAULT false,
  `isAdministrator` BOOLEAN NOT NULL DEFAULT false,
  `version` INTEGER NOT NULL DEFAULT 0,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Role_name` (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Permission` (
  `id` VARCHAR(191) NOT NULL,
  `key` VARCHAR(100) NOT NULL,
  `label` VARCHAR(150) NOT NULL,
  `group` VARCHAR(60) NOT NULL,
  `adminOnly` BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Permission_key` (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `RolePermission` (
  `id` VARCHAR(191) NOT NULL,
  `roleId` VARCHAR(191) NOT NULL,
  `permissionId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_RolePermission_roleId_permissionId` (`roleId`, `permissionId`),
  INDEX `idx_RolePermission_permissionId` (`permissionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `UserStore` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `isPrimary` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_UserStore_userId_storeId` (`userId`, `storeId`),
  INDEX `idx_UserStore_storeId` (`storeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Store` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `type` ENUM('STORE', 'WAREHOUSE') NOT NULL DEFAULT 'STORE',
  `address` VARCHAR(500) NULL,
  `phone` VARCHAR(30) NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Store_code` (`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Employee` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `phone` VARCHAR(30) NULL,
  `email` VARCHAR(191) NULL,
  `address` VARCHAR(500) NULL,
  `designation` VARCHAR(100) NULL,
  `joinDate` DATETIME(3) NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `userId` VARCHAR(191) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Employee_userId` (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `AppSetting` (
  `key` VARCHAR(100) NOT NULL,
  `value` JSON NOT NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `BarcodeSequence` (
  `id` VARCHAR(30) NOT NULL,
  `counter` INTEGER NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Category` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `slug` VARCHAR(180) NOT NULL,
  `parentId` VARCHAR(191) NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Category_slug` (`slug`),
  INDEX `idx_Category_parentId` (`parentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Brand` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `slug` VARCHAR(180) NOT NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Brand_name` (`name`),
  UNIQUE INDEX `uq_Brand_slug` (`slug`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Attribute` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `slug` VARCHAR(120) NOT NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Attribute_slug` (`slug`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `AttributeValue` (
  `id` VARCHAR(191) NOT NULL,
  `attributeId` VARCHAR(191) NOT NULL,
  `value` VARCHAR(100) NOT NULL,
  `slug` VARCHAR(120) NOT NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_AttributeValue_attributeId_value` (`attributeId`, `value`),
  INDEX `idx_AttributeValue_attributeId` (`attributeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Product` (
  `id` VARCHAR(191) NOT NULL,
  `title` VARCHAR(150) NOT NULL,
  `slug` VARCHAR(180) NOT NULL,
  `baseSku` VARCHAR(80) NOT NULL,
  `productType` ENUM('REGULAR', 'VARIANT') NOT NULL,
  `categoryId` VARCHAR(191) NOT NULL,
  `brandId` VARCHAR(191) NULL,
  `description` TEXT NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `isFeatured` BOOLEAN NOT NULL DEFAULT false,
  `sellingPrice` DECIMAL(14,2) NOT NULL,
  `discountPrice` DECIMAL(14,2) NULL,
  `lowStockThreshold` INTEGER NULL,
  `seoTitle` VARCHAR(200) NULL,
  `seoDescription` VARCHAR(400) NULL,
  `primaryImage` VARCHAR(1000) NULL,
  `metadata` JSON NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  `archivedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Product_slug` (`slug`),
  UNIQUE INDEX `uq_Product_baseSku` (`baseSku`),
  INDEX `idx_Product_categoryId` (`categoryId`),
  INDEX `idx_Product_brandId` (`brandId`),
  INDEX `idx_Product_status` (`status`),
  INDEX `idx_Product_productType` (`productType`),
  INDEX `idx_Product_title` (`title`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ProductImage` (
  `id` VARCHAR(191) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `url` VARCHAR(1000) NOT NULL,
  `alt` VARCHAR(200) NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  INDEX `idx_ProductImage_productId` (`productId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ProductAttribute` (
  `id` VARCHAR(191) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `attributeId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_ProductAttribute_productId_attributeId` (`productId`, `attributeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ProductAttributeValue` (
  `id` VARCHAR(191) NOT NULL,
  `productAttributeId` VARCHAR(191) NOT NULL,
  `attributeValueId` VARCHAR(191) NOT NULL,
  `imageUrl` VARCHAR(1000) NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_ProductAttributeValue_productAttributeId_attributeValueId` (`productAttributeId`, `attributeValueId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ProductVariant` (
  `id` VARCHAR(191) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `sku` VARCHAR(80) NOT NULL,
  `barcode` CHAR(13) NULL,
  `label` VARCHAR(200) NOT NULL,
  `cost` DECIMAL(14,2) NULL,
  `sellingPrice` DECIMAL(14,2) NULL,
  `discountPrice` DECIMAL(14,2) NULL,
  `imageUrl` VARCHAR(1000) NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `position` INTEGER NOT NULL DEFAULT 0,
  `metadata` JSON NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_ProductVariant_sku` (`sku`),
  UNIQUE INDEX `uq_ProductVariant_barcode` (`barcode`),
  INDEX `idx_ProductVariant_productId` (`productId`),
  INDEX `idx_ProductVariant_isActive` (`isActive`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ProductVariantAttribute` (
  `id` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `attributeId` VARCHAR(191) NOT NULL,
  `attributeValueId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_ProductVariantAttribute_variantId_attributeId` (`variantId`, `attributeId`),
  INDEX `idx_ProductVariantAttribute_attributeValueId` (`attributeValueId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `StockItem` (
  `id` VARCHAR(191) NOT NULL,
  `sku` VARCHAR(80) NOT NULL,
  `barcode` CHAR(13) NULL,
  `productId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NULL,
  `title` VARCHAR(200) NOT NULL,
  `variantLabel` VARCHAR(200) NULL,
  `listPrice` DECIMAL(14,2) NOT NULL,
  `sellingPrice` DECIMAL(14,2) NOT NULL,
  `discountPrice` DECIMAL(14,2) NULL,
  `imageUrl` VARCHAR(1000) NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `lowStockThreshold` INTEGER NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_StockItem_sku` (`sku`),
  UNIQUE INDEX `uq_StockItem_barcode` (`barcode`),
  UNIQUE INDEX `uq_StockItem_variantId` (`variantId`),
  INDEX `idx_StockItem_productId` (`productId`),
  INDEX `idx_StockItem_isActive` (`isActive`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `InventoryBalance` (
  `id` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NULL,
  `bucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `quantity` INTEGER NOT NULL DEFAULT 0,
  `version` INTEGER NOT NULL DEFAULT 0,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_InventoryBalance_stockItemId_bucket_storeId` (`stockItemId`, `bucket`, `storeId`),
  INDEX `idx_InventoryBalance_bucket_storeId` (`bucket`, `storeId`),
  INDEX `idx_InventoryBalance_storeId` (`storeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `InventoryRack` (
  `id` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `number` INTEGER NOT NULL,
  `updatedById` VARCHAR(191) NULL,
  `updatedByName` VARCHAR(150) NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_InventoryRack_storeId_number` (`storeId`, `number`),
  INDEX `idx_InventoryRack_storeId` (`storeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `RackStock` (
  `id` VARCHAR(191) NOT NULL,
  `rackId` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL DEFAULT 0,
  `version` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_RackStock_rackId_stockItemId` (`rackId`, `stockItemId`),
  INDEX `idx_RackStock_stockItemId` (`stockItemId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `RackPending` (
  `id` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `pendingIn` INTEGER NOT NULL DEFAULT 0,
  `pendingOut` INTEGER NOT NULL DEFAULT 0,
  `version` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_RackPending_storeId_stockItemId` (`storeId`, `stockItemId`),
  INDEX `idx_RackPending_stockItemId` (`stockItemId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `InventoryMovement` (
  `id` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `sourceBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `destinationBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `sourceStoreId` VARCHAR(191) NULL,
  `destinationStoreId` VARCHAR(191) NULL,
  `quantity` INTEGER NOT NULL,
  `movementType` ENUM('PURCHASE_ORDER', 'PURCHASE_RECEIPT', 'PURCHASE_COMPLETION', 'INVENTORY_TRANSFER', 'INVENTORY_ADJUSTMENT', 'ORDER_STATUS', 'EXCHANGE', 'REVERSAL', 'REFERENCE_STOCK') NOT NULL,
  `referenceType` VARCHAR(20) NOT NULL,
  `referenceId` VARCHAR(60) NOT NULL,
  `referenceNumber` VARCHAR(40) NULL,
  `orderLineId` VARCHAR(191) NULL,
  `purchaseLineId` VARCHAR(191) NULL,
  `receiptLineId` VARCHAR(191) NULL,
  `adjustmentLineId` VARCHAR(191) NULL,
  `transferLineId` VARCHAR(191) NULL,
  `operationId` VARCHAR(60) NOT NULL,
  `idempotencyKey` VARCHAR(120) NULL,
  `reason` VARCHAR(500) NULL,
  `reversesMovementId` VARCHAR(60) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `isSystem` BOOLEAN NOT NULL DEFAULT false,
  `sourceAfter` INTEGER NULL,
  `destinationAfter` INTEGER NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_InventoryMovement_idempotencyKey` (`idempotencyKey`),
  INDEX `idx_InventoryMovement_stockItemId_createdAt` (`stockItemId`, `createdAt`),
  INDEX `idx_InventoryMovement_movementType_createdAt` (`movementType`, `createdAt`),
  INDEX `idx_InventoryMovement_referenceType_referenceId` (`referenceType`, `referenceId`),
  INDEX `idx_InventoryMovement_operationId` (`operationId`),
  INDEX `idx_InventoryMovement_orderLineId` (`orderLineId`),
  INDEX `idx_InventoryMovement_purchaseLineId` (`purchaseLineId`),
  INDEX `idx_InventoryMovement_receiptLineId` (`receiptLineId`),
  INDEX `idx_InventoryMovement_reversesMovementId` (`reversesMovementId`),
  INDEX `idx_InventoryMovement_adjustmentLineId` (`adjustmentLineId`),
  INDEX `idx_InventoryMovement_transferLineId` (`transferLineId`),
  INDEX `idx_InventoryMovement_sourceStoreId_createdAt` (`sourceStoreId`, `createdAt`),
  INDEX `idx_InventoryMovement_destinationStoreId_createdAt` (`destinationStoreId`, `createdAt`),
  INDEX `idx_InventoryMovement_createdAt` (`createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `InventoryAdjustment` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `adjustmentDate` DATETIME(3) NOT NULL,
  `reasonKind` ENUM('STOCK_COUNT', 'LOST', 'FOUND', 'SAMPLE_GIFT', 'WRITE_OFF', 'DAMAGE_RECOVERY', 'OTHER') NOT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `note` VARCHAR(500) NULL,
  `status` ENUM('DRAFT', 'POSTED', 'REVERSED') NOT NULL DEFAULT 'DRAFT',
  `reversesAdjustmentId` VARCHAR(60) NULL,
  `postedAt` DATETIME(3) NULL,
  `postedById` VARCHAR(191) NULL,
  `postedByName` VARCHAR(150) NULL,
  `approvedAt` DATETIME(3) NULL,
  `approvedById` VARCHAR(191) NULL,
  `approvedByName` VARCHAR(150) NULL,
  `reversedAt` DATETIME(3) NULL,
  `reversedById` VARCHAR(191) NULL,
  `reversedByName` VARCHAR(150) NULL,
  `reversalReason` VARCHAR(500) NULL,
  `createdById` VARCHAR(191) NULL,
  `createdByName` VARCHAR(150) NULL,
  `idempotencyKey` VARCHAR(80) NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_InventoryAdjustment_code` (`code`),
  UNIQUE INDEX `uq_InventoryAdjustment_reversesAdjustmentId` (`reversesAdjustmentId`),
  UNIQUE INDEX `uq_InventoryAdjustment_idempotencyKey` (`idempotencyKey`),
  INDEX `idx_InventoryAdjustment_storeId_status` (`storeId`, `status`),
  INDEX `idx_InventoryAdjustment_createdAt` (`createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `InventoryAdjustmentLine` (
  `id` VARCHAR(191) NOT NULL,
  `adjustmentId` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `sourceBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `destinationBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'AVAILABLE', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `storeId` VARCHAR(191) NULL,
  `quantity` INTEGER NOT NULL,
  `reason` VARCHAR(500) NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `movementIds` JSON NULL,
  `metadata` JSON NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_InventoryAdjustmentLine_adjustmentId` (`adjustmentId`),
  INDEX `idx_InventoryAdjustmentLine_stockItemId` (`stockItemId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Transfer` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `fromStoreId` VARCHAR(191) NOT NULL,
  `toStoreId` VARCHAR(191) NOT NULL,
  `transferDate` DATETIME(3) NOT NULL,
  `status` ENUM('POSTED', 'REVERSED') NOT NULL DEFAULT 'POSTED',
  `note` VARCHAR(500) NULL,
  `postedAt` DATETIME(3) NULL,
  `postedById` VARCHAR(191) NULL,
  `postedByName` VARCHAR(150) NULL,
  `reversedAt` DATETIME(3) NULL,
  `reversedById` VARCHAR(191) NULL,
  `reversedByName` VARCHAR(150) NULL,
  `reversalReason` VARCHAR(500) NULL,
  `createdById` VARCHAR(191) NULL,
  `createdByName` VARCHAR(150) NULL,
  `idempotencyKey` VARCHAR(80) NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Transfer_code` (`code`),
  UNIQUE INDEX `uq_Transfer_idempotencyKey` (`idempotencyKey`),
  INDEX `idx_Transfer_fromStoreId_status` (`fromStoreId`, `status`),
  INDEX `idx_Transfer_toStoreId_status` (`toStoreId`, `status`),
  INDEX `idx_Transfer_createdAt` (`createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `TransferLine` (
  `id` VARCHAR(191) NOT NULL,
  `transferId` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `snapshotTitle` VARCHAR(200) NOT NULL,
  `snapshotSku` VARCHAR(80) NOT NULL,
  `snapshotVariantLabel` VARCHAR(200) NULL,
  `movementIds` JSON NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_TransferLine_transferId` (`transferId`),
  INDEX `idx_TransferLine_stockItemId` (`stockItemId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Supplier` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `name` VARCHAR(200) NOT NULL,
  `contactPerson` VARCHAR(200) NULL,
  `phone` VARCHAR(30) NULL,
  `email` VARCHAR(191) NULL,
  `address` VARCHAR(500) NULL,
  `note` VARCHAR(1000) NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `createdById` VARCHAR(191) NULL,
  `createdByName` VARCHAR(150) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Supplier_code` (`code`),
  UNIQUE INDEX `uq_Supplier_name` (`name`),
  INDEX `idx_Supplier_isActive` (`isActive`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Purchase` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `status` ENUM('PENDING', 'PARTIALLY_RECEIVED', 'COMPLETE', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `storeId` VARCHAR(191) NOT NULL,
  `purchaseDate` DATETIME(3) NOT NULL,
  `vendorId` VARCHAR(191) NULL,
  `vendorName` VARCHAR(200) NULL,
  `vendorContactPerson` VARCHAR(200) NULL,
  `vendorPhone` VARCHAR(30) NULL,
  `vendorEmail` VARCHAR(191) NULL,
  `vendorAddress` VARCHAR(500) NULL,
  `invoiceNo` VARCHAR(100) NULL,
  `declaredTotal` DECIMAL(14,2) NULL,
  `extraCharge` DECIMAL(14,2) NULL,
  `note` VARCHAR(1000) NULL,
  `createdById` VARCHAR(191) NULL,
  `createdByName` VARCHAR(150) NULL,
  `completedAt` DATETIME(3) NULL,
  `completedById` VARCHAR(191) NULL,
  `completedByName` VARCHAR(150) NULL,
  `cancelledAt` DATETIME(3) NULL,
  `cancelledById` VARCHAR(191) NULL,
  `cancelledByName` VARCHAR(150) NULL,
  `cancelReason` VARCHAR(500) NULL,
  `idempotencyKey` VARCHAR(80) NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Purchase_code` (`code`),
  UNIQUE INDEX `uq_Purchase_idempotencyKey` (`idempotencyKey`),
  INDEX `idx_Purchase_storeId_status` (`storeId`, `status`),
  INDEX `idx_Purchase_status` (`status`),
  INDEX `idx_Purchase_purchaseDate` (`purchaseDate`),
  INDEX `idx_Purchase_vendorId` (`vendorId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `PurchaseLine` (
  `id` VARCHAR(191) NOT NULL,
  `purchaseId` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `orderedQuantity` INTEGER NOT NULL,
  `receivedQuantity` INTEGER NOT NULL DEFAULT 0,
  `lostQuantity` INTEGER NOT NULL DEFAULT 0,
  `extraReceivedQuantity` INTEGER NOT NULL DEFAULT 0,
  `unitCost` DECIMAL(14,2) NULL,
  `snapshotTitle` VARCHAR(200) NOT NULL,
  `snapshotSku` VARCHAR(80) NOT NULL,
  `snapshotVariantLabel` VARCHAR(200) NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `metadata` JSON NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_PurchaseLine_purchaseId` (`purchaseId`),
  INDEX `idx_PurchaseLine_stockItemId` (`stockItemId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `PurchaseReceipt` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `purchaseId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `receivedAt` DATETIME(3) NOT NULL,
  `note` VARCHAR(500) NULL,
  `receivedById` VARCHAR(191) NULL,
  `receivedByName` VARCHAR(150) NULL,
  `idempotencyKey` VARCHAR(80) NULL,
  `metadata` JSON NULL,
  `deletedAt` DATETIME(3) NULL,
  `deletedById` VARCHAR(191) NULL,
  `deletedByName` VARCHAR(150) NULL,
  `deleteReason` VARCHAR(500) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_PurchaseReceipt_code` (`code`),
  UNIQUE INDEX `uq_PurchaseReceipt_idempotencyKey` (`idempotencyKey`),
  INDEX `idx_PurchaseReceipt_purchaseId_deletedAt` (`purchaseId`, `deletedAt`),
  INDEX `idx_PurchaseReceipt_storeId_receivedAt` (`storeId`, `receivedAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `PurchaseReceiptLine` (
  `id` VARCHAR(191) NOT NULL,
  `receiptId` VARCHAR(191) NOT NULL,
  `purchaseLineId` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `isExtraReceived` BOOLEAN NOT NULL DEFAULT false,
  `unitCost` DECIMAL(14,2) NOT NULL,
  `lineTotal` DECIMAL(14,2) NOT NULL,
  `snapshotTitle` VARCHAR(200) NOT NULL,
  `snapshotSku` VARCHAR(80) NOT NULL,
  `metadata` JSON NULL,
  `deletedAt` DATETIME(3) NULL,
  `deletedById` VARCHAR(191) NULL,
  `deletedByName` VARCHAR(150) NULL,
  `deleteReason` VARCHAR(500) NULL,
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_PurchaseReceiptLine_receiptId_purchaseLineId` (`receiptId`, `purchaseLineId`),
  INDEX `idx_PurchaseReceiptLine_receiptId_deletedAt` (`receiptId`, `deletedAt`),
  INDEX `idx_PurchaseReceiptLine_purchaseLineId` (`purchaseLineId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Customer` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `primaryPhone` VARCHAR(30) NULL,
  `altPhone` VARCHAR(30) NULL,
  `email` VARCHAR(191) NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `notes` VARCHAR(1000) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  `archivedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Customer_code` (`code`),
  INDEX `idx_Customer_primaryPhone` (`primaryPhone`),
  INDEX `idx_Customer_altPhone` (`altPhone`),
  INDEX `idx_Customer_name` (`name`),
  INDEX `idx_Customer_status` (`status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `CustomerAddress` (
  `id` VARCHAR(191) NOT NULL,
  `customerId` VARCHAR(191) NOT NULL,
  `label` VARCHAR(80) NULL,
  `addressLine` VARCHAR(500) NOT NULL,
  `district` VARCHAR(100) NOT NULL,
  `upazila` VARCHAR(100) NULL,
  `postCode` VARCHAR(20) NULL,
  `isDefault` BOOLEAN NOT NULL DEFAULT false,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_CustomerAddress_customerId` (`customerId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Order` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `channel` ENUM('FACEBOOK', 'IN_STORE', 'OTHER') NOT NULL DEFAULT 'FACEBOOK',
  `storeId` VARCHAR(191) NOT NULL,
  `orderDate` DATETIME(3) NOT NULL,
  `status` ENUM('PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST', 'CANCELLED', 'PD_PROCESSING', 'PX_PROCESSING', 'PARTIALLY_EXCHANGED', 'PARTIALLY_DELIVERED', 'MIXED') NOT NULL DEFAULT 'PENDING',
  `courierStatus` ENUM('NOT_BOOKED', 'BOOKED', 'IN_TRANSIT', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED', 'UNKNOWN') NOT NULL DEFAULT 'NOT_BOOKED',
  `settlementStatus` ENUM('NOT_APPLICABLE', 'UNSETTLED', 'IN_PAYMENT', 'SETTLED') NOT NULL DEFAULT 'UNSETTLED',
  `customerId` VARCHAR(191) NULL,
  `customerName` VARCHAR(150) NOT NULL,
  `customerPhone` VARCHAR(30) NULL,
  `customerAltPhone` VARCHAR(30) NULL,
  `deliveryAddress` VARCHAR(500) NULL,
  `deliveryDistrict` VARCHAR(100) NULL,
  `deliveryUpazila` VARCHAR(100) NULL,
  `deliveryNote` VARCHAR(500) NULL,
  `internalNote` VARCHAR(1000) NULL,
  `courierNote` VARCHAR(500) NULL,
  `grossAmount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `lineDiscountTotal` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `orderDiscountType` VARCHAR(10) NULL,
  `orderDiscountValue` DECIMAL(14,2) NULL,
  `orderDiscountAmount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `deliveryCharge` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `customerCollectable` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `amountPaid` DECIMAL(14,2) NULL,
  `collectedAmount` DECIMAL(14,2) NULL,
  `refundedAmount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `courierDeductionDelivery` DECIMAL(14,2) NULL,
  `courierDeductionCod` DECIMAL(14,2) NULL,
  `courierDeductionOther` DECIMAL(14,2) NULL,
  `courierDeductionReturn` DECIMAL(14,2) NULL,
  `profitLossAmount` DECIMAL(14,2) NULL,
  `profitLossResolved` BOOLEAN NOT NULL DEFAULT false,
  `resolvedLineItemCost` DECIMAL(14,2) NULL,
  `isPriceOverridden` BOOLEAN NOT NULL DEFAULT false,
  `attentionNeeded` BOOLEAN NOT NULL DEFAULT false,
  `attentionNeededAt` DATETIME(3) NULL,
  `attentionNeededResolvedAt` DATETIME(3) NULL,
  `attentionNeededResolvedById` VARCHAR(60) NULL,
  `attentionNeededResolution` VARCHAR(500) NULL,
  `courierSyncStatus` ENUM('OK', 'REQUIRED', 'RESOLVED') NOT NULL DEFAULT 'OK',
  `courierSyncNote` VARCHAR(1000) NULL,
  `hasIncompleteCost` BOOLEAN NOT NULL DEFAULT false,
  `originalOrderId` VARCHAR(191) NULL,
  `isExchange` BOOLEAN NOT NULL DEFAULT false,
  `createdById` VARCHAR(191) NULL,
  `createdByName` VARCHAR(150) NULL,
  `confirmedAt` DATETIME(3) NULL,
  `dispatchedAt` DATETIME(3) NULL,
  `deliveredAt` DATETIME(3) NULL,
  `cancelledAt` DATETIME(3) NULL,
  `cancelReason` VARCHAR(500) NULL,
  `idempotencyKey` VARCHAR(80) NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Order_code` (`code`),
  UNIQUE INDEX `uq_Order_idempotencyKey` (`idempotencyKey`),
  INDEX `idx_Order_storeId_status` (`storeId`, `status`),
  INDEX `idx_Order_status` (`status`),
  INDEX `idx_Order_channel` (`channel`),
  INDEX `idx_Order_courierStatus` (`courierStatus`),
  INDEX `idx_Order_settlementStatus` (`settlementStatus`),
  INDEX `idx_Order_customerPhone` (`customerPhone`),
  INDEX `idx_Order_orderDate` (`orderDate`),
  INDEX `idx_Order_createdAt` (`createdAt`),
  INDEX `idx_Order_customerId` (`customerId`),
  INDEX `idx_Order_originalOrderId` (`originalOrderId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `OrderLine` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `productTitle` VARCHAR(200) NOT NULL,
  `variantLabel` VARCHAR(200) NULL,
  `sku` VARCHAR(80) NOT NULL,
  `imageUrl` VARCHAR(1000) NULL,
  `productType` ENUM('REGULAR', 'VARIANT') NOT NULL,
  `listPrice` DECIMAL(14,2) NOT NULL,
  `attributesSnapshot` JSON NULL,
  `quantity` INTEGER NOT NULL,
  `unitPrice` DECIMAL(14,2) NOT NULL,
  `isPriceOverridden` BOOLEAN NOT NULL DEFAULT false,
  `discountType` VARCHAR(10) NULL,
  `discountValue` DECIMAL(14,2) NULL,
  `lineDiscount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `lineTotal` DECIMAL(14,2) NOT NULL,
  `status` ENUM('PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `productCostSnapshot` DECIMAL(14,2) NULL,
  `costSnapshotAt` DATETIME(3) NULL,
  `returnedQuantity` INTEGER NOT NULL DEFAULT 0,
  `exchangedQuantity` INTEGER NOT NULL DEFAULT 0,
  `transitStoreId` VARCHAR(191) NULL,
  `sourceOrderLineId` VARCHAR(191) NULL,
  `splitFromPosition` INTEGER NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `idx_OrderLine_orderId` (`orderId`),
  INDEX `idx_OrderLine_stockItemId` (`stockItemId`),
  INDEX `idx_OrderLine_status` (`status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `OrderStatusHistory` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `fromStatus` VARCHAR(40) NULL,
  `toStatus` VARCHAR(40) NOT NULL,
  `scope` VARCHAR(20) NOT NULL DEFAULT 'ORDER',
  `orderLineId` VARCHAR(30) NULL,
  `quantity` INTEGER NULL,
  `reason` VARCHAR(500) NULL,
  `note` VARCHAR(500) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `isSystem` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `idx_OrderStatusHistory_orderId_createdAt` (`orderId`, `createdAt`),
  INDEX `idx_OrderStatusHistory_orderId_orderLineId_createdAt` (`orderId`, `orderLineId`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `OrderDeliveryLog` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `event` VARCHAR(60) NOT NULL,
  `detail` VARCHAR(1000) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `isSystem` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `idx_OrderDeliveryLog_orderId` (`orderId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ReturnEntry` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `orderLineId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `reasonKind` ENUM('CUSTOMER_REJECTED', 'WRONG_SIZE', 'DEFECTIVE', 'WRONG_ITEM', 'COURIER_RETURN', 'OTHER') NOT NULL,
  `note` VARCHAR(500) NULL,
  `status` VARCHAR(30) NOT NULL DEFAULT 'RETURN_PROCESSING',
  `transitStoreId` VARCHAR(191) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_ReturnEntry_code` (`code`),
  INDEX `idx_ReturnEntry_orderId` (`orderId`),
  INDEX `idx_ReturnEntry_orderLineId` (`orderLineId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ExchangeLink` (
  `id` VARCHAR(191) NOT NULL,
  `originalOrderId` VARCHAR(191) NOT NULL,
  `originalLineId` VARCHAR(191) NOT NULL,
  `exchangeOrderId` VARCHAR(191) NULL,
  `quantity` INTEGER NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'PROCESSING',
  `transitStoreId` VARCHAR(191) NULL,
  `acceptedAt` DATETIME(3) NULL,
  `acceptedById` VARCHAR(191) NULL,
  `acceptedByName` VARCHAR(150) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `reversalReason` VARCHAR(500) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_ExchangeLink_originalLineId_exchangeOrderId` (`originalLineId`, `exchangeOrderId`),
  INDEX `idx_ExchangeLink_originalOrderId` (`originalOrderId`),
  INDEX `idx_ExchangeLink_originalLineId` (`originalLineId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Refund` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `orderLineId` VARCHAR(191) NULL,
  `amount` DECIMAL(14,2) NOT NULL,
  `refundDate` DATETIME(3) NOT NULL,
  `method` ENUM('CASH', 'BKASH', 'NAGAD', 'BANK_TRANSFER', 'OTHER') NOT NULL,
  `reasonKind` ENUM('RETURNED_ITEM', 'PRICE_ADJUSTMENT', 'EXCHANGE_SETTLEMENT', 'EXCHANGE_GOODS_NOT_RETURNED', 'OTHER') NOT NULL,
  `note` VARCHAR(500) NULL,
  `isOverride` BOOLEAN NOT NULL DEFAULT false,
  `overrideReason` VARCHAR(500) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `editedAt` DATETIME(3) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Refund_code` (`code`),
  INDEX `idx_Refund_orderId` (`orderId`),
  INDEX `idx_Refund_refundDate` (`refundDate`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `CourierAccount` (
  `id` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(40) NOT NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT false,
  `isDefault` BOOLEAN NOT NULL DEFAULT false,
  `apiKey` VARCHAR(1000) NULL,
  `secretKey` VARCHAR(1000) NULL,
  `baseUrl` VARCHAR(1000) NULL,
  `webhookUrl` VARCHAR(300) NULL,
  `webhookSecret` VARCHAR(1000) NULL,
  `providerFields` JSON NULL,
  `paymentApiPath` VARCHAR(1000) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_CourierAccount_provider` (`provider`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `CourierConsignment` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(40) NOT NULL,
  `consignmentId` VARCHAR(80) NULL,
  `trackingCode` VARCHAR(80) NULL,
  `trackingUrl` VARCHAR(300) NULL,
  `status` VARCHAR(40) NOT NULL DEFAULT 'BOOKED',
  `recipientName` VARCHAR(150) NOT NULL,
  `recipientPhone` VARCHAR(30) NOT NULL,
  `recipientAddress` VARCHAR(500) NOT NULL,
  `codAmount` DECIMAL(14,2) NOT NULL,
  `note` VARCHAR(500) NULL,
  `requestPayload` JSON NULL,
  `responsePayload` JSON NULL,
  `submittedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `submittedById` VARCHAR(191) NULL,
  `cancelledAt` DATETIME(3) NULL,
  `metadata` JSON NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_CourierConsignment_orderId` (`orderId`),
  INDEX `idx_CourierConsignment_consignmentId` (`consignmentId`),
  INDEX `idx_CourierConsignment_trackingCode` (`trackingCode`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `CourierEvent` (
  `id` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(40) NOT NULL,
  `providerEventId` VARCHAR(120) NOT NULL,
  `orderId` VARCHAR(191) NULL,
  `eventType` VARCHAR(60) NOT NULL,
  `normalizedStatus` VARCHAR(40) NULL,
  `payload` JSON NOT NULL,
  `rawBodyHash` VARCHAR(64) NULL,
  `processingResult` VARCHAR(500) NULL,
  `processed` BOOLEAN NOT NULL DEFAULT false,
  `signatureValid` BOOLEAN NOT NULL DEFAULT true,
  `receivedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `processedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_CourierEvent_provider_providerEventId` (`provider`, `providerEventId`),
  INDEX `idx_CourierEvent_orderId` (`orderId`),
  INDEX `idx_CourierEvent_receivedAt` (`receivedAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `CourierStatusOverride` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `CourierPayment` (
  `id` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(40) NOT NULL,
  `paymentId` VARCHAR(80) NOT NULL,
  `status` ENUM('UNPAID', 'UNVERIFIED', 'PAID', 'PARTIAL', 'CANCELLED_PAYMENT') NOT NULL DEFAULT 'PAID',
  `method` VARCHAR(40) NULL,
  `dueBills` INTEGER NULL,
  `paidBills` INTEGER NULL,
  `verificationError` VARCHAR(500) NULL,
  `paidAt` DATETIME(3) NULL,
  `amount` DECIMAL(14,2) NOT NULL,
  `apiTotalCollected` DECIMAL(14,2) NULL,
  `totalCollectedOverride` DECIMAL(14,2) NULL,
  `apiTotalReceived` DECIMAL(14,2) NULL,
  `totalReceivedOverride` DECIMAL(14,2) NULL,
  `totalOrderCount` INTEGER NULL,
  `deliveryCharge` DECIMAL(14,2) NULL,
  `codCharge` DECIMAL(14,2) NULL,
  `otherCharge` DECIMAL(14,2) NULL,
  `returnCharge` DECIMAL(14,2) NULL,
  `allocatedDeductions` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `unallocatedAmount` DECIMAL(14,2) NULL,
  `isVerified` BOOLEAN NOT NULL DEFAULT false,
  `rawPayload` JSON NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_CourierPayment_provider_paymentId` (`provider`, `paymentId`),
  INDEX `idx_CourierPayment_paidAt` (`paidAt`),
  INDEX `idx_CourierPayment_status` (`status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `CourierPaymentUnmatched` (
  `id` VARCHAR(191) NOT NULL,
  `courierPaymentId` VARCHAR(191) NOT NULL,
  `reference` VARCHAR(80) NOT NULL,
  `invoice` VARCHAR(80) NULL,
  `consignmentId` VARCHAR(80) NULL,
  `trackingCode` VARCHAR(80) NULL,
  `unmatchedReason` VARCHAR(160) NULL,
  `collectedAmount` DECIMAL(14,2) NULL,
  `deliveryCharge` DECIMAL(14,2) NULL,
  `codCharge` DECIMAL(14,2) NULL,
  `otherCharge` DECIMAL(14,2) NULL,
  `returnCharge` DECIMAL(14,2) NULL,
  `rawPayload` JSON NULL,
  `resolvedAt` DATETIME(3) NULL,
  `resolvedOrderId` VARCHAR(191) NULL,
  `resolvedActorName` VARCHAR(150) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_CourierPaymentUnmatched_courierPaymentId_reference` (`courierPaymentId`, `reference`),
  INDEX `idx_CourierPaymentUnmatched_courierPaymentId` (`courierPaymentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `OrderPaymentAssociation` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `courierPaymentId` VARCHAR(191) NOT NULL,
  `activeOrderId` VARCHAR(191) NULL,
  `amount` DECIMAL(14,2) NOT NULL,
  `allocatedDelivery` DECIMAL(14,2) NULL,
  `allocatedCod` DECIMAL(14,2) NULL,
  `allocatedOther` DECIMAL(14,2) NULL,
  `allocatedReturn` DECIMAL(14,2) NULL,
  `allocatedDeduction` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `matchedBy` VARCHAR(20) NOT NULL DEFAULT 'MANUAL',
  `courierReference` VARCHAR(80) NULL,
  `allocationNote` VARCHAR(500) NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `suppressAutomaticMatch` BOOLEAN NOT NULL DEFAULT false,
  `replacedAt` DATETIME(3) NULL,
  `replacedReason` VARCHAR(500) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_OrderPaymentAssociation_activeOrderId` (`activeOrderId`),
  INDEX `idx_OrderPaymentAssociation_orderId_isActive` (`orderId`, `isActive`),
  INDEX `idx_OrderPaymentAssociation_courierPaymentId` (`courierPaymentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ActivityLog` (
  `id` VARCHAR(191) NOT NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `isSystem` BOOLEAN NOT NULL DEFAULT false,
  `module` VARCHAR(40) NOT NULL,
  `action` VARCHAR(80) NOT NULL,
  `entityType` VARCHAR(40) NOT NULL,
  `entityId` VARCHAR(60) NULL,
  `entityRef` VARCHAR(80) NULL,
  `reason` VARCHAR(500) NULL,
  `beforeData` JSON NULL,
  `afterData` JSON NULL,
  `storeId` VARCHAR(191) NULL,
  `ipAddress` VARCHAR(60) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `idx_ActivityLog_module_createdAt` (`module`, `createdAt`),
  INDEX `idx_ActivityLog_entityType_entityId` (`entityType`, `entityId`),
  INDEX `idx_ActivityLog_actorId` (`actorId`),
  INDEX `idx_ActivityLog_createdAt` (`createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Notification` (
  `id` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NULL,
  `orderId` VARCHAR(191) NULL,
  `severity` ENUM('INFO', 'WARNING', 'CRITICAL') NOT NULL DEFAULT 'INFO',
  `title` VARCHAR(200) NOT NULL,
  `body` VARCHAR(1000) NULL,
  `link` VARCHAR(300) NULL,
  `code` VARCHAR(80) NULL,
  `requiredPermission` VARCHAR(100) NULL,
  `entityType` VARCHAR(40) NULL,
  `entityId` VARCHAR(60) NULL,
  `isRead` BOOLEAN NOT NULL DEFAULT false,
  `readAt` DATETIME(3) NULL,
  `resolvedAt` DATETIME(3) NULL,
  `isResolved` BOOLEAN NOT NULL DEFAULT false,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `idx_Notification_storeId_isRead` (`storeId`, `isRead`),
  INDEX `idx_Notification_createdAt` (`createdAt`),
  INDEX `idx_Notification_code_entityId` (`code`, `entityId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `IdempotencyKey` (
  `id` VARCHAR(191) NOT NULL,
  `key` VARCHAR(120) NOT NULL,
  `scope` VARCHAR(60) NOT NULL,
  `resultRef` VARCHAR(60) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_IdempotencyKey_key` (`key`),
  INDEX `idx_IdempotencyKey_createdAt` (`createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ReportExport` (
  `id` VARCHAR(191) NOT NULL,
  `token` VARCHAR(60) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `userName` VARCHAR(150) NULL,
  `reportSlug` VARCHAR(60) NOT NULL,
  `title` VARCHAR(200) NOT NULL,
  `format` VARCHAR(10) NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'QUEUED',
  `rangeFrom` VARCHAR(10) NOT NULL,
  `rangeTo` VARCHAR(10) NOT NULL,
  `query` VARCHAR(1000) NULL,
  `rowCount` INTEGER NULL,
  `byteSize` INTEGER NULL,
  `error` VARCHAR(500) NULL,
  `fileName` VARCHAR(200) NULL,
  `content` LONGBLOB NULL,
  `downloadCount` INTEGER NOT NULL DEFAULT 0,
  `completedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_ReportExport_token` (`token`),
  INDEX `idx_ReportExport_userId_createdAt` (`userId`, `createdAt`),
  INDEX `idx_ReportExport_status` (`status`),
  INDEX `idx_ReportExport_createdAt` (`createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `DocumentSequence` (
  `id` VARCHAR(30) NOT NULL,
  `current` INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `User` ADD CONSTRAINT `fk_User_role` FOREIGN KEY (`roleId`) REFERENCES `Role`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `User` ADD CONSTRAINT `fk_User_primaryStore` FOREIGN KEY (`primaryStoreId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `fk_Session_user` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Account` ADD CONSTRAINT `fk_Account_user` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `RolePermission` ADD CONSTRAINT `fk_RolePermission_role` FOREIGN KEY (`roleId`) REFERENCES `Role`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `RolePermission` ADD CONSTRAINT `fk_RolePermission_permission` FOREIGN KEY (`permissionId`) REFERENCES `Permission`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UserStore` ADD CONSTRAINT `fk_UserStore_user` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UserStore` ADD CONSTRAINT `fk_UserStore_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Employee` ADD CONSTRAINT `fk_Employee_user` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Category` ADD CONSTRAINT `fk_Category_parent` FOREIGN KEY (`parentId`) REFERENCES `Category`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AttributeValue` ADD CONSTRAINT `fk_AttributeValue_attribute` FOREIGN KEY (`attributeId`) REFERENCES `Attribute`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Product` ADD CONSTRAINT `fk_Product_category` FOREIGN KEY (`categoryId`) REFERENCES `Category`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Product` ADD CONSTRAINT `fk_Product_brand` FOREIGN KEY (`brandId`) REFERENCES `Brand`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ProductImage` ADD CONSTRAINT `fk_ProductImage_product` FOREIGN KEY (`productId`) REFERENCES `Product`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProductAttribute` ADD CONSTRAINT `fk_ProductAttribute_product` FOREIGN KEY (`productId`) REFERENCES `Product`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProductAttribute` ADD CONSTRAINT `fk_ProductAttribute_attribute` FOREIGN KEY (`attributeId`) REFERENCES `Attribute`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ProductAttributeValue` ADD CONSTRAINT `fk_ProductAttributeValue_productAttribute` FOREIGN KEY (`productAttributeId`) REFERENCES `ProductAttribute`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProductAttributeValue` ADD CONSTRAINT `fk_ProductAttributeValue_attributeValue` FOREIGN KEY (`attributeValueId`) REFERENCES `AttributeValue`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ProductVariant` ADD CONSTRAINT `fk_ProductVariant_product` FOREIGN KEY (`productId`) REFERENCES `Product`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProductVariantAttribute` ADD CONSTRAINT `fk_ProductVariantAttribute_variant` FOREIGN KEY (`variantId`) REFERENCES `ProductVariant`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProductVariantAttribute` ADD CONSTRAINT `fk_ProductVariantAttribute_attributeValue` FOREIGN KEY (`attributeValueId`) REFERENCES `AttributeValue`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `StockItem` ADD CONSTRAINT `fk_StockItem_product` FOREIGN KEY (`productId`) REFERENCES `Product`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `StockItem` ADD CONSTRAINT `fk_StockItem_variant` FOREIGN KEY (`variantId`) REFERENCES `ProductVariant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryBalance` ADD CONSTRAINT `fk_InventoryBalance_stockItem` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryBalance` ADD CONSTRAINT `fk_InventoryBalance_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryRack` ADD CONSTRAINT `fk_InventoryRack_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `InventoryRack` ADD CONSTRAINT `fk_InventoryRack_updatedBy` FOREIGN KEY (`updatedById`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `RackStock` ADD CONSTRAINT `fk_RackStock_rack` FOREIGN KEY (`rackId`) REFERENCES `InventoryRack`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `RackStock` ADD CONSTRAINT `fk_RackStock_stockItem` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `RackPending` ADD CONSTRAINT `fk_RackPending_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `RackPending` ADD CONSTRAINT `fk_RackPending_stockItem` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_stockItem` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_sourceStore` FOREIGN KEY (`sourceStoreId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_destinationStore` FOREIGN KEY (`destinationStoreId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_orderLine` FOREIGN KEY (`orderLineId`) REFERENCES `OrderLine`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_purchaseLine` FOREIGN KEY (`purchaseLineId`) REFERENCES `PurchaseLine`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_receiptLine` FOREIGN KEY (`receiptLineId`) REFERENCES `PurchaseReceiptLine`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_adjustmentLine` FOREIGN KEY (`adjustmentLineId`) REFERENCES `InventoryAdjustmentLine`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_transferLine` FOREIGN KEY (`transferLineId`) REFERENCES `TransferLine`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_reversesMovement` FOREIGN KEY (`reversesMovementId`) REFERENCES `InventoryMovement`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryAdjustment` ADD CONSTRAINT `fk_InventoryAdjustment_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryAdjustmentLine` ADD CONSTRAINT `fk_InventoryAdjustmentLine_adjustment` FOREIGN KEY (`adjustmentId`) REFERENCES `InventoryAdjustment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `InventoryAdjustmentLine` ADD CONSTRAINT `fk_InventoryAdjustmentLine_stockItem` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Transfer` ADD CONSTRAINT `fk_Transfer_fromStore` FOREIGN KEY (`fromStoreId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Transfer` ADD CONSTRAINT `fk_Transfer_toStore` FOREIGN KEY (`toStoreId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `TransferLine` ADD CONSTRAINT `fk_TransferLine_transfer` FOREIGN KEY (`transferId`) REFERENCES `Transfer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TransferLine` ADD CONSTRAINT `fk_TransferLine_stockItem` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Purchase` ADD CONSTRAINT `fk_Purchase_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Purchase` ADD CONSTRAINT `fk_Purchase_vendor` FOREIGN KEY (`vendorId`) REFERENCES `Supplier`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseLine` ADD CONSTRAINT `fk_PurchaseLine_purchase` FOREIGN KEY (`purchaseId`) REFERENCES `Purchase`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PurchaseLine` ADD CONSTRAINT `fk_PurchaseLine_stockItem` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceipt` ADD CONSTRAINT `fk_PurchaseReceipt_purchase` FOREIGN KEY (`purchaseId`) REFERENCES `Purchase`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceipt` ADD CONSTRAINT `fk_PurchaseReceipt_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceiptLine` ADD CONSTRAINT `fk_PurchaseReceiptLine_receipt` FOREIGN KEY (`receiptId`) REFERENCES `PurchaseReceipt`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceiptLine` ADD CONSTRAINT `fk_PurchaseReceiptLine_purchaseLine` FOREIGN KEY (`purchaseLineId`) REFERENCES `PurchaseLine`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE `PurchaseReceiptLine` ADD CONSTRAINT `fk_PurchaseReceiptLine_stockItem` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CustomerAddress` ADD CONSTRAINT `fk_CustomerAddress_customer` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Order` ADD CONSTRAINT `fk_Order_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Order` ADD CONSTRAINT `fk_Order_customer` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Order` ADD CONSTRAINT `fk_Order_originalOrder` FOREIGN KEY (`originalOrderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrderLine` ADD CONSTRAINT `fk_OrderLine_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `OrderLine` ADD CONSTRAINT `fk_OrderLine_stockItem` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrderLine` ADD CONSTRAINT `fk_OrderLine_sourceOrderLine` FOREIGN KEY (`sourceOrderLineId`) REFERENCES `OrderLine`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `OrderStatusHistory` ADD CONSTRAINT `fk_OrderStatusHistory_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `OrderDeliveryLog` ADD CONSTRAINT `fk_OrderDeliveryLog_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ReturnEntry` ADD CONSTRAINT `fk_ReturnEntry_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ReturnEntry` ADD CONSTRAINT `fk_ReturnEntry_orderLine` FOREIGN KEY (`orderLineId`) REFERENCES `OrderLine`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ExchangeLink` ADD CONSTRAINT `fk_ExchangeLink_originalOrder` FOREIGN KEY (`originalOrderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ExchangeLink` ADD CONSTRAINT `fk_ExchangeLink_originalLine` FOREIGN KEY (`originalLineId`) REFERENCES `OrderLine`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ExchangeLink` ADD CONSTRAINT `fk_ExchangeLink_exchangeOrder` FOREIGN KEY (`exchangeOrderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Refund` ADD CONSTRAINT `fk_Refund_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Refund` ADD CONSTRAINT `fk_Refund_orderLine` FOREIGN KEY (`orderLineId`) REFERENCES `OrderLine`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CourierConsignment` ADD CONSTRAINT `fk_CourierConsignment_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CourierEvent` ADD CONSTRAINT `fk_CourierEvent_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CourierPaymentUnmatched` ADD CONSTRAINT `fk_CourierPaymentUnmatched_courierPayment` FOREIGN KEY (`courierPaymentId`) REFERENCES `CourierPayment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `OrderPaymentAssociation` ADD CONSTRAINT `fk_OrderPaymentAssociation_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrderPaymentAssociation` ADD CONSTRAINT `fk_OrderPaymentAssociation_courierPayment` FOREIGN KEY (`courierPaymentId`) REFERENCES `CourierPayment`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Notification` ADD CONSTRAINT `fk_Notification_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Notification` ADD CONSTRAINT `fk_Notification_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- Prisma cannot express the inventory reference-shape invariant in schema.prisma.
ALTER TABLE `InventoryMovement`
  ADD CONSTRAINT `InventoryMovement_exact_typed_line_ref` CHECK (
    (referenceType = 'ORDER' AND orderLineId IS NOT NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NULL AND transferLineId IS NULL)
    OR (referenceType = 'PURCHASE' AND orderLineId IS NULL AND purchaseLineId IS NOT NULL AND adjustmentLineId IS NULL AND transferLineId IS NULL)
    OR (referenceType = 'ADJUSTMENT' AND orderLineId IS NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NOT NULL AND transferLineId IS NULL)
    OR (referenceType = 'TRANSFER' AND orderLineId IS NULL AND purchaseLineId IS NULL AND receiptLineId IS NULL AND adjustmentLineId IS NULL AND transferLineId IS NOT NULL)
  );
