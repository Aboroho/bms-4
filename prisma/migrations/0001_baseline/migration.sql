CREATE TABLE `User` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `email` VARCHAR(191) NOT NULL,
  `username` VARCHAR(60) NOT NULL,
  `phone` VARCHAR(30) NULL,
  `image` VARCHAR(500) NULL,
  `emailVerified` BOOLEAN NOT NULL DEFAULT false,
  `isActive` BOOLEAN NOT NULL DEFAULT true,
  `isSystem` BOOLEAN NOT NULL DEFAULT false,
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
  UNIQUE INDEX `uq_User_username` (`username`)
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
  UNIQUE INDEX `uq_Session_token` (`token`)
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
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Verification` (
  `id` VARCHAR(191) NOT NULL,
  `identifier` VARCHAR(191) NOT NULL,
  `value` VARCHAR(191) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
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
  UNIQUE INDEX `uq_RolePermission_roleId_permissionId` (`roleId`, `permissionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `UserStore` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `isPrimary` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_UserStore_userId_storeId` (`userId`, `storeId`)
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
CREATE TABLE `DocumentSequence` (
  `id` VARCHAR(30) NOT NULL,
  `current` INTEGER NOT NULL DEFAULT 0,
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
  UNIQUE INDEX `uq_Category_slug` (`slug`)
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
  UNIQUE INDEX `uq_AttributeValue_attributeId_value` (`attributeId`, `value`)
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
  UNIQUE INDEX `uq_Product_baseSku` (`baseSku`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ProductImage` (
  `id` VARCHAR(191) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `url` VARCHAR(1000) NOT NULL,
  `alt` VARCHAR(200) NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`)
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
  `purchaseCost` DECIMAL(14,2) NULL,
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
  UNIQUE INDEX `uq_ProductVariant_barcode` (`barcode`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `ProductVariantAttribute` (
  `id` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `attributeId` VARCHAR(191) NOT NULL,
  `attributeValueId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_ProductVariantAttribute_variantId_attributeId` (`variantId`, `attributeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `BusinessBalance` (
  `id` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `bucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `quantity` INTEGER NOT NULL DEFAULT 0,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_BusinessBalance_variantId_bucket` (`variantId`, `bucket`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `StoreBalance` (
  `id` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `bucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `quantity` INTEGER NOT NULL DEFAULT 0,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_StoreBalance_variantId_storeId_bucket` (`variantId`, `storeId`, `bucket`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `InventoryMovement` (
  `id` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `toVariantId` VARCHAR(191) NOT NULL,
  `fromBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `toBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `fromStoreId` VARCHAR(191) NULL,
  `toStoreId` VARCHAR(191) NULL,
  `quantity` INTEGER NOT NULL,
  `referenceType` ENUM('PURCHASE', 'PURCHASE_RECEIPT', 'TRANSFER', 'ADJUSTMENT', 'ORDER', 'ORDER_LINE', 'EXCHANGE') NOT NULL,
  `referenceId` VARCHAR(40) NOT NULL,
  `referenceNumber` VARCHAR(40) NULL,
  `referenceLineId` VARCHAR(40) NULL,
  `reason` VARCHAR(500) NOT NULL,
  `reversalOfId` VARCHAR(40) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NOT NULL,
  `isSystem` BOOLEAN NOT NULL DEFAULT false,
  `operationKey` VARCHAR(120) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Vendor` (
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
  UNIQUE INDEX `uq_Vendor_code` (`code`),
  UNIQUE INDEX `uq_Vendor_name` (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Purchase` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `vendorId` VARCHAR(191) NULL,
  `vendorName` VARCHAR(200) NOT NULL,
  `purchaseDate` DATETIME(3) NOT NULL,
  `invoiceNo` VARCHAR(100) NULL,
  `status` ENUM('PENDING', 'PARTIALLY_RECEIVED', 'COMPLETE') NOT NULL DEFAULT 'PENDING',
  `note` VARCHAR(1000) NULL,
  `createdById` VARCHAR(191) NULL,
  `createdByName` VARCHAR(150) NULL,
  `completedAt` DATETIME(3) NULL,
  `completedById` VARCHAR(191) NULL,
  `completedByName` VARCHAR(150) NULL,
  `idempotencyKey` VARCHAR(80) NULL,
  `version` INTEGER NOT NULL DEFAULT 0,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  `storeId` VARCHAR(191) NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Purchase_code` (`code`),
  UNIQUE INDEX `uq_Purchase_idempotencyKey` (`idempotencyKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `PurchaseLine` (
  `id` VARCHAR(191) NOT NULL,
  `purchaseId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `orderedQuantity` INTEGER NOT NULL,
  `receivedQuantity` INTEGER NOT NULL DEFAULT 0,
  `lostQuantity` INTEGER NOT NULL DEFAULT 0,
  `unitCost` DECIMAL(14,2) NULL,
  `snapshotTitle` VARCHAR(200) NOT NULL,
  `snapshotVariantLabel` VARCHAR(200) NULL,
  `snapshotSku` VARCHAR(80) NOT NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `metadata` JSON NULL,
  PRIMARY KEY (`id`)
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
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_PurchaseReceipt_code` (`code`),
  UNIQUE INDEX `uq_PurchaseReceipt_idempotencyKey` (`idempotencyKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `PurchaseReceiptLine` (
  `id` VARCHAR(191) NOT NULL,
  `receiptId` VARCHAR(191) NOT NULL,
  `purchaseLineId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `unitCost` DECIMAL(14,2) NULL,
  `snapshotTitle` VARCHAR(200) NOT NULL,
  `snapshotSku` VARCHAR(80) NOT NULL,
  `metadata` JSON NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Transfer` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `fromStoreId` VARCHAR(191) NOT NULL,
  `toStoreId` VARCHAR(191) NOT NULL,
  `transferDate` DATETIME(3) NOT NULL,
  `status` ENUM('POSTED', 'REVERSED') NOT NULL DEFAULT 'POSTED',
  `note` VARCHAR(500) NULL,
  `createdById` VARCHAR(191) NULL,
  `createdByName` VARCHAR(150) NULL,
  `reversedAt` DATETIME(3) NULL,
  `reversedById` VARCHAR(191) NULL,
  `reversedByName` VARCHAR(150) NULL,
  `reversalReason` VARCHAR(500) NULL,
  `reversalOfId` VARCHAR(40) NULL,
  `idempotencyKey` VARCHAR(80) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Transfer_code` (`code`),
  UNIQUE INDEX `uq_Transfer_idempotencyKey` (`idempotencyKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `TransferLine` (
  `id` VARCHAR(191) NOT NULL,
  `transferId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `snapshotTitle` VARCHAR(200) NOT NULL,
  `snapshotSku` VARCHAR(80) NOT NULL,
  `snapshotVariantLabel` VARCHAR(200) NULL,
  `metadata` JSON NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Adjustment` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `adjustmentDate` DATETIME(3) NOT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `status` ENUM('DRAFT', 'POSTED', 'REVERSED') NOT NULL DEFAULT 'DRAFT',
  `notes` VARCHAR(1000) NULL,
  `createdById` VARCHAR(191) NULL,
  `createdByName` VARCHAR(150) NULL,
  `postedAt` DATETIME(3) NULL,
  `postedById` VARCHAR(191) NULL,
  `postedByName` VARCHAR(150) NULL,
  `approvedById` VARCHAR(191) NULL,
  `approvedByName` VARCHAR(150) NULL,
  `reversedAt` DATETIME(3) NULL,
  `reversedById` VARCHAR(191) NULL,
  `reversedByName` VARCHAR(150) NULL,
  `reversalReason` VARCHAR(500) NULL,
  `idempotencyKey` VARCHAR(80) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_Adjustment_code` (`code`),
  UNIQUE INDEX `uq_Adjustment_idempotencyKey` (`idempotencyKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `AdjustmentLine` (
  `id` VARCHAR(191) NOT NULL,
  `adjustmentId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `fromBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `toBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `quantity` INTEGER NOT NULL,
  `note` VARCHAR(500) NULL,
  `snapshotTitle` VARCHAR(200) NOT NULL,
  `snapshotSku` VARCHAR(80) NOT NULL,
  `snapshotVariantLabel` VARCHAR(200) NULL,
  PRIMARY KEY (`id`)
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
  UNIQUE INDEX `uq_Customer_code` (`code`)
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
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `Order` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `channel` ENUM('FACEBOOK', 'IN_STORE', 'OTHER') NOT NULL DEFAULT 'FACEBOOK',
  `storeId` VARCHAR(191) NOT NULL,
  `orderDate` DATETIME(3) NOT NULL,
  `derivedStatus` ENUM('DRAFT', 'PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST', 'CANCELLED', 'PD_PROCESSING', 'PX_PROCESSING', 'PARTIALLY_EXCHANGED', 'PARTIALLY_DELIVERED', 'MIXED') NOT NULL DEFAULT 'PENDING',
  `courierStatus` ENUM('NOT_BOOKED', 'BOOKED', 'IN_TRANSIT', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED', 'UNKNOWN') NOT NULL DEFAULT 'NOT_BOOKED',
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
  UNIQUE INDEX `uq_Order_idempotencyKey` (`idempotencyKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `OrderLine` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `productTitle` VARCHAR(200) NOT NULL,
  `variantLabel` VARCHAR(200) NULL,
  `sku` VARCHAR(80) NOT NULL,
  `imageUrl` VARCHAR(1000) NULL,
  `listPrice` DECIMAL(14,2) NOT NULL,
  `attributesSnapshot` JSON NULL,
  `quantity` INTEGER NOT NULL,
  `unitPrice` DECIMAL(14,2) NOT NULL,
  `discountType` VARCHAR(10) NULL,
  `discountValue` DECIMAL(14,2) NULL,
  `lineDiscount` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `lineTotal` DECIMAL(14,2) NOT NULL,
  `status` ENUM('PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `sourceLineId` VARCHAR(191) NULL,
  `exchangeOfLineId` VARCHAR(191) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `OrderStatusHistory` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `scope` VARCHAR(10) NOT NULL DEFAULT 'ORDER',
  `orderLineId` VARCHAR(40) NULL,
  `fromStatus` VARCHAR(40) NULL,
  `toStatus` VARCHAR(40) NOT NULL,
  `quantity` INTEGER NULL,
  `reason` VARCHAR(500) NULL,
  `note` VARCHAR(500) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `isSystem` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `OrderExchange` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(30) NOT NULL,
  `originalOrderId` VARCHAR(191) NOT NULL,
  `originalLineId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `replacementOrderId` VARCHAR(191) NULL,
  `status` ENUM('PROCESSING', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'PROCESSING',
  `reason` VARCHAR(500) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorName` VARCHAR(150) NULL,
  `completedAt` DATETIME(3) NULL,
  `completedById` VARCHAR(191) NULL,
  `completedByName` VARCHAR(150) NULL,
  `cancelledAt` DATETIME(3) NULL,
  `cancelledReason` VARCHAR(500) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_OrderExchange_code` (`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `CourierAccount` (
  `id` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(40) NOT NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT false,
  `isDefault` BOOLEAN NOT NULL DEFAULT false,
  `apiKey` VARCHAR(500) NULL,
  `secretKey` VARCHAR(500) NULL,
  `baseUrl` VARCHAR(300) NULL,
  `webhookSecret` VARCHAR(300) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_CourierAccount_provider` (`provider`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `CourierBooking` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(40) NOT NULL,
  `consignmentId` VARCHAR(80) NULL,
  `trackingCode` VARCHAR(80) NULL,
  `trackingUrl` VARCHAR(300) NULL,
  `status` ENUM('NOT_BOOKED', 'BOOKED', 'IN_TRANSIT', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED', 'UNKNOWN') NOT NULL DEFAULT 'BOOKED',
  `recipientName` VARCHAR(150) NOT NULL,
  `recipientPhone` VARCHAR(30) NOT NULL,
  `recipientAddress` VARCHAR(500) NOT NULL,
  `codAmount` DECIMAL(14,2) NOT NULL,
  `note` VARCHAR(500) NULL,
  `requestPayload` JSON NULL,
  `responsePayload` JSON NULL,
  `submittedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `submittedById` VARCHAR(191) NULL,
  `submittedByName` VARCHAR(150) NULL,
  `cancelledAt` DATETIME(3) NULL,
  `cancelledReason` VARCHAR(500) NULL,
  `metadata` JSON NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `CourierStatusEvent` (
  `id` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(40) NOT NULL,
  `eventKey` VARCHAR(160) NOT NULL,
  `orderId` VARCHAR(191) NULL,
  `bookingId` VARCHAR(40) NULL,
  `eventType` VARCHAR(80) NULL,
  `normalizedStatus` ENUM('NOT_BOOKED', 'BOOKED', 'IN_TRANSIT', 'DELIVERED', 'PARTIAL_DELIVERED', 'RETURNED', 'CANCELLED', 'UNKNOWN') NULL,
  `payload` JSON NOT NULL,
  `signatureValid` BOOLEAN NOT NULL DEFAULT false,
  `processingResult` VARCHAR(500) NULL,
  `receivedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `processedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_CourierStatusEvent_provider_eventKey` (`provider`, `eventKey`)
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
  PRIMARY KEY (`id`)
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
  `isResolved` BOOLEAN NOT NULL DEFAULT false,
  `resolvedAt` DATETIME(3) NULL,
  `metadata` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE TABLE `IdempotencyKey` (
  `id` VARCHAR(191) NOT NULL,
  `key` VARCHAR(120) NOT NULL,
  `scope` VARCHAR(60) NOT NULL,
  `resultRef` VARCHAR(60) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `uq_IdempotencyKey_key` (`key`)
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
ALTER TABLE `BusinessBalance` ADD CONSTRAINT `fk_BusinessBalance_variant` FOREIGN KEY (`variantId`) REFERENCES `ProductVariant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `StoreBalance` ADD CONSTRAINT `fk_StoreBalance_variant` FOREIGN KEY (`variantId`) REFERENCES `ProductVariant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `StoreBalance` ADD CONSTRAINT `fk_StoreBalance_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_variant` FOREIGN KEY (`variantId`) REFERENCES `ProductVariant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_toVariant` FOREIGN KEY (`toVariantId`) REFERENCES `ProductVariant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_fromStore` FOREIGN KEY (`fromStoreId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `fk_InventoryMovement_toStore` FOREIGN KEY (`toStoreId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Purchase` ADD CONSTRAINT `fk_Purchase_vendor` FOREIGN KEY (`vendorId`) REFERENCES `Vendor`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Purchase` ADD CONSTRAINT `fk_Purchase_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseLine` ADD CONSTRAINT `fk_PurchaseLine_purchase` FOREIGN KEY (`purchaseId`) REFERENCES `Purchase`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PurchaseLine` ADD CONSTRAINT `fk_PurchaseLine_variant` FOREIGN KEY (`variantId`) REFERENCES `ProductVariant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceipt` ADD CONSTRAINT `fk_PurchaseReceipt_purchase` FOREIGN KEY (`purchaseId`) REFERENCES `Purchase`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceipt` ADD CONSTRAINT `fk_PurchaseReceipt_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceiptLine` ADD CONSTRAINT `fk_PurchaseReceiptLine_receipt` FOREIGN KEY (`receiptId`) REFERENCES `PurchaseReceipt`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceiptLine` ADD CONSTRAINT `fk_PurchaseReceiptLine_variant` FOREIGN KEY (`variantId`) REFERENCES `ProductVariant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Transfer` ADD CONSTRAINT `fk_Transfer_fromStore` FOREIGN KEY (`fromStoreId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Transfer` ADD CONSTRAINT `fk_Transfer_toStore` FOREIGN KEY (`toStoreId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `TransferLine` ADD CONSTRAINT `fk_TransferLine_transfer` FOREIGN KEY (`transferId`) REFERENCES `Transfer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `TransferLine` ADD CONSTRAINT `fk_TransferLine_variant` FOREIGN KEY (`variantId`) REFERENCES `ProductVariant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Adjustment` ADD CONSTRAINT `fk_Adjustment_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AdjustmentLine` ADD CONSTRAINT `fk_AdjustmentLine_adjustment` FOREIGN KEY (`adjustmentId`) REFERENCES `Adjustment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AdjustmentLine` ADD CONSTRAINT `fk_AdjustmentLine_variant` FOREIGN KEY (`variantId`) REFERENCES `ProductVariant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CustomerAddress` ADD CONSTRAINT `fk_CustomerAddress_customer` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Order` ADD CONSTRAINT `fk_Order_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Order` ADD CONSTRAINT `fk_Order_customer` FOREIGN KEY (`customerId`) REFERENCES `Customer`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrderLine` ADD CONSTRAINT `fk_OrderLine_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `OrderLine` ADD CONSTRAINT `fk_OrderLine_variant` FOREIGN KEY (`variantId`) REFERENCES `ProductVariant`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrderLine` ADD CONSTRAINT `fk_OrderLine_sourceLine` FOREIGN KEY (`sourceLineId`) REFERENCES `OrderLine`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `OrderStatusHistory` ADD CONSTRAINT `fk_OrderStatusHistory_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `OrderExchange` ADD CONSTRAINT `fk_OrderExchange_originalOrder` FOREIGN KEY (`originalOrderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrderExchange` ADD CONSTRAINT `fk_OrderExchange_replacementOrder` FOREIGN KEY (`replacementOrderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CourierBooking` ADD CONSTRAINT `fk_CourierBooking_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CourierStatusEvent` ADD CONSTRAINT `fk_CourierStatusEvent_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Notification` ADD CONSTRAINT `fk_Notification_store` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Notification` ADD CONSTRAINT `fk_Notification_order` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

