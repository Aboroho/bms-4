-- Initial schema generated from prisma/schema.prisma.
-- Subsequent changes should be created with `prisma migrate dev`.
SET NAMES utf8mb4;

CREATE TABLE `User` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `email` VARCHAR(191) NOT NULL,
  `emailVerified` BOOLEAN NOT NULL DEFAULT FALSE,
  `image` TEXT NULL,
  `phone` VARCHAR(32) NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT TRUE,
  `roleId` VARCHAR(191) NULL,
  `primaryStoreId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `User_email_key` (`email`),
  INDEX `User_roleId_idx` (`roleId`),
  INDEX `User_primaryStoreId_idx` (`primaryStoreId`),
  INDEX `User_isActive_name_idx` (`isActive`, `name`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Session` (
  `id` VARCHAR(191) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `token` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  `ipAddress` VARCHAR(64) NULL,
  `userAgent` TEXT NULL,
  `userId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Session_token_key` (`token`),
  INDEX `Session_userId_idx` (`userId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Account` (
  `id` VARCHAR(191) NOT NULL,
  `accountId` VARCHAR(191) NOT NULL,
  `providerId` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `accessToken` TEXT NULL,
  `refreshToken` TEXT NULL,
  `idToken` TEXT NULL,
  `accessTokenExpiresAt` DATETIME(3) NULL,
  `refreshTokenExpiresAt` DATETIME(3) NULL,
  `scope` TEXT NULL,
  `password` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Account_providerId_accountId_key` (`providerId`, `accountId`),
  INDEX `Account_userId_idx` (`userId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Verification` (
  `id` VARCHAR(191) NOT NULL,
  `identifier` VARCHAR(191) NOT NULL,
  `value` TEXT NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `Verification_identifier_idx` (`identifier`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Role` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `description` VARCHAR(500) NULL,
  `isSystem` BOOLEAN NOT NULL DEFAULT FALSE,
  `isAdministrator` BOOLEAN NOT NULL DEFAULT FALSE,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Role_name_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `RolePermission` (
  `roleId` VARCHAR(191) NOT NULL,
  `key` VARCHAR(80) NOT NULL,
  PRIMARY KEY (`roleId`, `key`),
  INDEX `RolePermission_key_idx` (`key`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Store` (
  `id` VARCHAR(191) NOT NULL,
  `code` VARCHAR(32) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `type` ENUM('STORE', 'WAREHOUSE') NOT NULL DEFAULT 'STORE',
  `address` TEXT NULL,
  `phone` VARCHAR(32) NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Store_code_key` (`code`),
  INDEX `Store_status_name_idx` (`status`, `name`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `UserStore` (
  `userId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`userId`, `storeId`),
  INDEX `UserStore_storeId_idx` (`storeId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Employee` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `phone` VARCHAR(32) NULL,
  `email` VARCHAR(191) NULL,
  `address` TEXT NULL,
  `designation` VARCHAR(100) NULL,
  `joinDate` DATETIME(3) NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `userId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Employee_userId_key` (`userId`),
  INDEX `Employee_status_name_idx` (`status`, `name`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Category` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `slug` VARCHAR(120) NOT NULL,
  `description` TEXT NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `parentId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Category_slug_key` (`slug`),
  INDEX `Category_parentId_status_idx` (`parentId`, `status`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Brand` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Brand_name_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Attribute` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(100) NOT NULL,
  `code` VARCHAR(32) NOT NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Attribute_name_key` (`name`),
  UNIQUE INDEX `Attribute_code_key` (`code`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AttributeValue` (
  `id` VARCHAR(191) NOT NULL,
  `attributeId` VARCHAR(191) NOT NULL,
  `value` VARCHAR(100) NOT NULL,
  `code` VARCHAR(32) NOT NULL,
  `sortOrder` INTEGER NOT NULL DEFAULT 0,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  PRIMARY KEY (`id`),
  UNIQUE INDEX `AttributeValue_attributeId_value_key` (`attributeId`, `value`),
  UNIQUE INDEX `AttributeValue_attributeId_code_key` (`attributeId`, `code`),
  INDEX `AttributeValue_attributeId_status_sortOrder_idx` (`attributeId`, `status`, `sortOrder`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ProductAttribute` (
  `productId` VARCHAR(191) NOT NULL,
  `attributeId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`productId`, `attributeId`),
  INDEX `ProductAttribute_attributeId_idx` (`attributeId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Product` (
  `id` VARCHAR(191) NOT NULL,
  `title` VARCHAR(150) NOT NULL,
  `slug` VARCHAR(180) NOT NULL,
  `baseSku` VARCHAR(80) NOT NULL,
  `description` TEXT NULL,
  `categoryId` VARCHAR(191) NULL,
  `brandId` VARCHAR(191) NULL,
  `sellingPrice` DECIMAL(12,2) NOT NULL,
  `discountPrice` DECIMAL(12,2) NULL,
  `currentCost` DECIMAL(12,2) NULL,
  `primaryImageUrl` VARCHAR(2048) NULL,
  `seoTitle` VARCHAR(180) NULL,
  `seoDescription` VARCHAR(320) NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `archivedAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Product_slug_key` (`slug`),
  UNIQUE INDEX `Product_baseSku_key` (`baseSku`),
  INDEX `Product_title_idx` (`title`),
  INDEX `Product_categoryId_status_idx` (`categoryId`, `status`),
  INDEX `Product_brandId_status_idx` (`brandId`, `status`),
  INDEX `Product_status_createdAt_idx` (`status`, `createdAt`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Variant` (
  `id` VARCHAR(191) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `sku` VARCHAR(80) NOT NULL,
  `label` VARCHAR(240) NOT NULL,
  `sellingPrice` DECIMAL(12,2) NULL,
  `discountPrice` DECIMAL(12,2) NULL,
  `costMode` ENUM('INHERIT', 'OVERRIDE') NOT NULL DEFAULT 'INHERIT',
  `currentCost` DECIMAL(12,2) NULL,
  `imageUrl` VARCHAR(2048) NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `archivedAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `lowStockThreshold` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Variant_sku_key` (`sku`),
  INDEX `Variant_productId_status_idx` (`productId`, `status`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `VariantAttributeValue` (
  `variantId` VARCHAR(191) NOT NULL,
  `attributeValueId` VARCHAR(191) NOT NULL,
  PRIMARY KEY (`variantId`, `attributeValueId`),
  INDEX `VariantAttributeValue_attributeValueId_idx` (`attributeValueId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `CatalogImage` (
  `id` VARCHAR(191) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `url` VARCHAR(2048) NOT NULL,
  `alt` VARCHAR(255) NULL,
  `sortOrder` INTEGER NOT NULL DEFAULT 0,
  `isPrimary` BOOLEAN NOT NULL DEFAULT FALSE,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `CatalogImage_productId_sortOrder_idx` (`productId`, `sortOrder`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `VariantCostHistory` (
  `id` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `previous` DECIMAL(12,2) NULL,
  `next` DECIMAL(12,2) NULL,
  `reason` VARCHAR(500) NULL,
  `actorId` VARCHAR(191) NULL,
  `changedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `VariantCostHistory_variantId_changedAt_idx` (`variantId`, `changedAt`),
  INDEX `VariantCostHistory_actorId_idx` (`actorId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `StoreInventory` (
  `storeId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `onHand` INTEGER NOT NULL DEFAULT 0,
  `reserved` INTEGER NOT NULL DEFAULT 0,
  `pendingInspection` INTEGER NOT NULL DEFAULT 0,
  `damaged` INTEGER NOT NULL DEFAULT 0,
  `version` INTEGER NOT NULL DEFAULT 0,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`storeId`, `variantId`),
  INDEX `StoreInventory_variantId_storeId_idx` (`variantId`, `storeId`),
  INDEX `StoreInventory_storeId_onHand_reserved_idx` (`storeId`, `onHand`, `reserved`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `InventoryMovement` (
  `id` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `bucket` ENUM('ON_HAND', 'RESERVED', 'PENDING_INSPECTION', 'DAMAGED', 'IN_TRANSIT') NOT NULL,
  `type` ENUM('PURCHASE_RECEIPT', 'ADJUSTMENT', 'TRANSFER_OUT', 'TRANSFER_IN', 'DISPATCH', 'RETURN_RECEIPT', 'RETURN_RESTOCK', 'RETURN_DAMAGE', 'EXCHANGE_RECEIPT', 'RESERVATION', 'RESERVATION_RELEASE', 'RESERVATION_OVERRIDE') NOT NULL,
  `quantity` INTEGER NOT NULL,
  `resultingBalance` INTEGER NULL,
  `referenceType` VARCHAR(50) NULL,
  `referenceId` VARCHAR(191) NULL,
  `reason` VARCHAR(120) NULL,
  `note` VARCHAR(1000) NULL,
  `actorId` VARCHAR(191) NULL,
  `actorLabel` VARCHAR(150) NOT NULL DEFAULT 'System',
  `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `InventoryMovement_storeId_occurredAt_idx` (`storeId`, `occurredAt`),
  INDEX `InventoryMovement_variantId_storeId_occurredAt_idx` (`variantId`, `storeId`, `occurredAt`),
  INDEX `InventoryMovement_type_occurredAt_idx` (`type`, `occurredAt`),
  INDEX `InventoryMovement_referenceType_referenceId_idx` (`referenceType`, `referenceId`),
  INDEX `InventoryMovement_actorId_idx` (`actorId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Supplier` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `contactPerson` VARCHAR(150) NULL,
  `phone` VARCHAR(32) NULL,
  `email` VARCHAR(191) NULL,
  `address` TEXT NULL,
  `note` TEXT NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `Supplier_name_idx` (`name`),
  INDEX `Supplier_status_createdAt_idx` (`status`, `createdAt`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Purchase` (
  `id` VARCHAR(191) NOT NULL,
  `number` VARCHAR(32) NOT NULL,
  `supplierId` VARCHAR(191) NOT NULL,
  `supplierNameSnapshot` VARCHAR(150) NOT NULL,
  `supplierPhoneSnapshot` VARCHAR(32) NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `purchasedAt` DATETIME(3) NOT NULL,
  `invoiceNumber` VARCHAR(100) NULL,
  `note` TEXT NULL,
  `status` ENUM('PENDING', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `idempotencyKey` VARCHAR(191) NOT NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Purchase_number_key` (`number`),
  UNIQUE INDEX `Purchase_idempotencyKey_key` (`idempotencyKey`),
  INDEX `Purchase_supplierId_purchasedAt_idx` (`supplierId`, `purchasedAt`),
  INDEX `Purchase_storeId_status_purchasedAt_idx` (`storeId`, `status`, `purchasedAt`),
  INDEX `Purchase_createdById_idx` (`createdById`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `PurchaseLine` (
  `id` VARCHAR(191) NOT NULL,
  `purchaseId` VARCHAR(191) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `productTitle` VARCHAR(150) NOT NULL,
  `variantLabel` VARCHAR(240) NOT NULL,
  `sku` VARCHAR(80) NOT NULL,
  `quantityOrdered` INTEGER NOT NULL,
  `quantityReceived` INTEGER NOT NULL DEFAULT 0,
  `plannedUnitCost` DECIMAL(12,2) NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `PurchaseLine_purchaseId_variantId_key` (`purchaseId`, `variantId`),
  INDEX `PurchaseLine_variantId_purchaseId_idx` (`variantId`, `purchaseId`),
  INDEX `PurchaseLine_productId_idx` (`productId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `PurchaseReceipt` (
  `id` VARCHAR(191) NOT NULL,
  `purchaseId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `receivedAt` DATETIME(3) NOT NULL,
  `note` VARCHAR(1000) NULL,
  `receiverId` VARCHAR(191) NOT NULL,
  `idempotencyKey` VARCHAR(191) NOT NULL,
  `requestHash` VARCHAR(64) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `PurchaseReceipt_idempotencyKey_key` (`idempotencyKey`),
  INDEX `PurchaseReceipt_purchaseId_receivedAt_idx` (`purchaseId`, `receivedAt`),
  INDEX `PurchaseReceipt_storeId_receivedAt_idx` (`storeId`, `receivedAt`),
  INDEX `PurchaseReceipt_receiverId_idx` (`receiverId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `PurchaseReceiptLine` (
  `id` VARCHAR(191) NOT NULL,
  `receiptId` VARCHAR(191) NOT NULL,
  `purchaseLineId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `actualUnitCost` DECIMAL(12,2) NOT NULL,
  `lineTotal` DECIMAL(12,2) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `PurchaseReceiptLine_purchaseLineId_idx` (`purchaseLineId`),
  INDEX `PurchaseReceiptLine_variantId_receiptId_idx` (`variantId`, `receiptId`),
  INDEX `PurchaseReceiptLine_receiptId_idx` (`receiptId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Customer` (
  `id` VARCHAR(191) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `phone` VARCHAR(32) NULL,
  `normalizedPhone` VARCHAR(32) NULL,
  `alternatePhone` VARCHAR(32) NULL,
  `normalizedAltPhone` VARCHAR(32) NULL,
  `note` TEXT NULL,
  `status` ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') NOT NULL DEFAULT 'ACTIVE',
  `version` INTEGER NOT NULL DEFAULT 1,
  `homeStoreId` VARCHAR(191) NULL,
  `createdById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `Customer_normalizedPhone_idx` (`normalizedPhone`),
  INDEX `Customer_normalizedAltPhone_idx` (`normalizedAltPhone`),
  INDEX `Customer_name_idx` (`name`),
  INDEX `Customer_status_createdAt_idx` (`status`, `createdAt`),
  INDEX `Customer_homeStoreId_status_createdAt_idx` (`homeStoreId`, `status`, `createdAt`),
  INDEX `Customer_createdById_idx` (`createdById`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `CustomerAddress` (
  `id` VARCHAR(191) NOT NULL,
  `customerId` VARCHAR(191) NOT NULL,
  `label` VARCHAR(80) NULL,
  `addressLine` TEXT NOT NULL,
  `district` VARCHAR(100) NOT NULL,
  `area` VARCHAR(100) NULL,
  `additionalInfo` TEXT NULL,
  `isDefault` BOOLEAN NOT NULL DEFAULT FALSE,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `CustomerAddress_customerId_isDefault_idx` (`customerId`, `isDefault`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Order` (
  `id` VARCHAR(191) NOT NULL,
  `number` VARCHAR(32) NOT NULL,
  `orderAt` DATETIME(3) NOT NULL,
  `channel` ENUM('FACEBOOK', 'IN_STORE', 'OTHER') NOT NULL,
  `status` ENUM('PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'PARTIALLY_EXCHANGED', 'EXCHANGED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `courierStatus` ENUM('UNKNOWN', 'PENDING', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURNED', 'CANCELLED', 'FAILED') NOT NULL DEFAULT 'UNKNOWN',
  `settlementStatus` ENUM('NOT_APPLICABLE', 'UNSETTLED', 'IN_PAYMENT', 'SETTLED') NOT NULL DEFAULT 'UNSETTLED',
  `storeId` VARCHAR(191) NOT NULL,
  `customerId` VARCHAR(191) NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `customerNameSnapshot` VARCHAR(150) NULL,
  `phoneSnapshot` VARCHAR(32) NULL,
  `alternatePhoneSnapshot` VARCHAR(32) NULL,
  `addressSnapshot` TEXT NULL,
  `districtSnapshot` VARCHAR(100) NULL,
  `areaSnapshot` VARCHAR(100) NULL,
  `internalNote` TEXT NULL,
  `courierNote` TEXT NULL,
  `lineDiscountTotal` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `grossProductAmount` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `orderDiscountType` ENUM('FIXED', 'PERCENT') NULL,
  `orderDiscountValue` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `orderDiscountAmount` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `netProductAmount` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `deliveryCharge` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `customerCollectable` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `amountPaid` DECIMAL(12,2) NULL,
  `courierProvider` VARCHAR(60) NULL,
  `consignmentId` VARCHAR(191) NULL,
  `trackingCode` VARCHAR(191) NULL,
  `trackingUrl` VARCHAR(2048) NULL,
  `courierSyncRequired` BOOLEAN NOT NULL DEFAULT FALSE,
  `lineResolutionNeeded` BOOLEAN NOT NULL DEFAULT FALSE,
  `exchangedGoodsReceived` BOOLEAN NOT NULL DEFAULT TRUE,
  `version` INTEGER NOT NULL DEFAULT 1,
  `idempotencyKey` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `Order_number_key` (`number`),
  UNIQUE INDEX `Order_idempotencyKey_key` (`idempotencyKey`),
  INDEX `Order_storeId_status_orderAt_idx` (`storeId`, `status`, `orderAt`),
  INDEX `Order_customerId_orderAt_idx` (`customerId`, `orderAt`),
  INDEX `Order_createdById_idx` (`createdById`),
  INDEX `Order_phoneSnapshot_idx` (`phoneSnapshot`),
  INDEX `Order_consignmentId_idx` (`consignmentId`),
  INDEX `Order_courierStatus_orderAt_idx` (`courierStatus`, `orderAt`),
  INDEX `Order_settlementStatus_orderAt_idx` (`settlementStatus`, `orderAt`),
  INDEX `Order_channel_orderAt_idx` (`channel`, `orderAt`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `OrderLine` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `productId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `productTitle` VARCHAR(150) NOT NULL,
  `variantLabel` VARCHAR(240) NOT NULL,
  `sku` VARCHAR(80) NOT NULL,
  `imageUrl` VARCHAR(2048) NULL,
  `listPriceSnapshot` DECIMAL(12,2) NOT NULL,
  `unitPrice` DECIMAL(12,2) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `lineDiscountType` ENUM('FIXED', 'PERCENT') NULL,
  `lineDiscountValue` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `lineDiscountAmount` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `lineTotal` DECIMAL(12,2) NOT NULL,
  `orderDiscountAllocation` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `productCostSnapshot` DECIMAL(12,2) NULL,
  `status` ENUM('PENDING', 'CONFIRMED', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'RETURNED', 'DAMAGED', 'EXCHANGE_PROCESSING', 'EXCHANGED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `inspectionStatus` ENUM('NOT_REQUIRED', 'PENDING', 'RESTOCKED', 'DAMAGED') NOT NULL DEFAULT 'NOT_REQUIRED',
  `deliveredAt` DATETIME(3) NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  INDEX `OrderLine_orderId_status_idx` (`orderId`, `status`),
  INDEX `OrderLine_variantId_status_idx` (`variantId`, `status`),
  INDEX `OrderLine_productId_idx` (`productId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `OrderWarning` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `type` ENUM('COURIER_SYNC_REQUIRED', 'LINE_RESOLUTION_NEEDED', 'COURIER_CONFLICT', 'PRE_ORDER_SHORTFALL', 'PENDING_INSPECTION', 'EXCHANGED_GOODS_NOT_RECEIVED', 'INCOMPLETE_COST', 'UNMATCHED_PAYMENT', 'PAYMENT_DISCREPANCY', 'NEGATIVE_STOCK') NOT NULL,
  `message` VARCHAR(500) NOT NULL,
  `isResolved` BOOLEAN NOT NULL DEFAULT FALSE,
  `resolution` VARCHAR(500) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `resolvedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `OrderWarning_orderId_isResolved_idx` (`orderId`, `isResolved`),
  INDEX `OrderWarning_type_isResolved_createdAt_idx` (`type`, `isResolved`, `createdAt`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `CourierEvent` (
  `id` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(60) NOT NULL,
  `providerEventId` VARCHAR(191) NULL,
  `dedupeKey` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NULL,
  `consignmentId` VARCHAR(191) NULL,
  `eventType` VARCHAR(100) NOT NULL,
  `normalizedStatus` ENUM('UNKNOWN', 'PENDING', 'PICKED_UP', 'IN_TRANSIT', 'DELIVERED', 'PARTIALLY_DELIVERED', 'RETURNED', 'CANCELLED', 'FAILED') NULL,
  `occurredAt` DATETIME(3) NULL,
  `rawEvent` JSON NOT NULL,
  `signatureValid` BOOLEAN NULL,
  `processed` BOOLEAN NOT NULL DEFAULT FALSE,
  `processingResult` VARCHAR(500) NULL,
  `receivedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `CourierEvent_provider_dedupeKey_key` (`provider`, `dedupeKey`),
  INDEX `CourierEvent_provider_providerEventId_idx` (`provider`, `providerEventId`),
  INDEX `CourierEvent_orderId_receivedAt_idx` (`orderId`, `receivedAt`),
  INDEX `CourierEvent_processed_receivedAt_idx` (`processed`, `receivedAt`),
  INDEX `CourierEvent_consignmentId_idx` (`consignmentId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `CourierConfiguration` (
  `id` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(60) NOT NULL,
  `isActive` BOOLEAN NOT NULL DEFAULT FALSE,
  `isDefault` BOOLEAN NOT NULL DEFAULT FALSE,
  `encryptedApiKey` TEXT NULL,
  `encryptedApiSecret` TEXT NULL,
  `baseUrl` VARCHAR(2048) NULL,
  `encryptedWebhookSecret` TEXT NULL,
  `lastTestedAt` DATETIME(3) NULL,
  `lastTestResult` VARCHAR(500) NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `CourierConfiguration_provider_key` (`provider`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `StoreTransfer` (
  `id` VARCHAR(191) NOT NULL,
  `number` VARCHAR(32) NOT NULL,
  `sourceStoreId` VARCHAR(191) NOT NULL,
  `destinationStoreId` VARCHAR(191) NOT NULL,
  `status` ENUM('DRAFT', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
  `note` TEXT NULL,
  `reason` VARCHAR(500) NULL,
  `createdById` VARCHAR(191) NOT NULL,
  `sentAt` DATETIME(3) NULL,
  `receivedAt` DATETIME(3) NULL,
  `receivedById` VARCHAR(191) NULL,
  `idempotencyKey` VARCHAR(191) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `StoreTransfer_number_key` (`number`),
  UNIQUE INDEX `StoreTransfer_idempotencyKey_key` (`idempotencyKey`),
  INDEX `StoreTransfer_sourceStoreId_status_createdAt_idx` (`sourceStoreId`, `status`, `createdAt`),
  INDEX `StoreTransfer_destinationStoreId_status_createdAt_idx` (`destinationStoreId`, `status`, `createdAt`),
  INDEX `StoreTransfer_createdById_idx` (`createdById`),
  INDEX `StoreTransfer_receivedById_idx` (`receivedById`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `TransferLine` (
  `id` VARCHAR(191) NOT NULL,
  `transferId` VARCHAR(191) NOT NULL,
  `variantId` VARCHAR(191) NOT NULL,
  `skuSnapshot` VARCHAR(80) NOT NULL,
  `labelSnapshot` VARCHAR(240) NOT NULL,
  `quantitySent` INTEGER NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `TransferLine_transferId_variantId_key` (`transferId`, `variantId`),
  INDEX `TransferLine_variantId_idx` (`variantId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ReturnRecord` (
  `id` VARCHAR(191) NOT NULL,
  `orderLineId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `reason` ENUM('CUSTOMER_REJECTED', 'WRONG_SIZE', 'DEFECTIVE', 'WRONG_ITEM', 'COURIER_RETURN_NOT_RECEIVED', 'OTHER') NOT NULL,
  `note` VARCHAR(1000) NULL,
  `receivedAt` DATETIME(3) NULL,
  `restockedQty` INTEGER NOT NULL DEFAULT 0,
  `damagedQty` INTEGER NOT NULL DEFAULT 0,
  `inspectedAt` DATETIME(3) NULL,
  `inspectedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `ReturnRecord_orderLineId_createdAt_idx` (`orderLineId`, `createdAt`),
  INDEX `ReturnRecord_receivedAt_idx` (`receivedAt`),
  INDEX `ReturnRecord_inspectedById_idx` (`inspectedById`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ExchangeLink` (
  `id` VARCHAR(191) NOT NULL,
  `originalOrderId` VARCHAR(191) NOT NULL,
  `exchangeOrderId` VARCHAR(191) NOT NULL,
  `originalLineId` VARCHAR(191) NOT NULL,
  `quantity` INTEGER NOT NULL,
  `goodsReceivedQty` INTEGER NOT NULL DEFAULT 0,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `ExchangeLink_originalOrderId_idx` (`originalOrderId`),
  INDEX `ExchangeLink_exchangeOrderId_idx` (`exchangeOrderId`),
  INDEX `ExchangeLink_originalLineId_idx` (`originalLineId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Refund` (
  `id` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NOT NULL,
  `amount` DECIMAL(12,2) NOT NULL,
  `method` ENUM('CASH', 'BKASH', 'NAGAD', 'BANK_TRANSFER', 'OTHER') NOT NULL,
  `reason` ENUM('RETURNED_ITEM', 'PRICE_ADJUSTMENT', 'EXCHANGE_SETTLEMENT', 'OTHER') NOT NULL,
  `note` VARCHAR(1000) NULL,
  `refundedAt` DATETIME(3) NOT NULL,
  `lineId` VARCHAR(191) NULL,
  `recordedById` VARCHAR(191) NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `Refund_orderId_refundedAt_idx` (`orderId`, `refundedAt`),
  INDEX `Refund_storeId_refundedAt_idx` (`storeId`, `refundedAt`),
  INDEX `Refund_recordedById_idx` (`recordedById`),
  INDEX `Refund_lineId_idx` (`lineId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `CourierPayment` (
  `id` VARCHAR(191) NOT NULL,
  `provider` VARCHAR(60) NOT NULL,
  `paymentId` VARCHAR(191) NOT NULL,
  `amount` DECIMAL(12,2) NOT NULL,
  `deliveryDeduction` DECIMAL(12,2) NULL,
  `codDeduction` DECIMAL(12,2) NULL,
  `otherDeduction` DECIMAL(12,2) NULL,
  `aggregateDeductions` DECIMAL(12,2) NULL,
  `allocatedDeductions` DECIMAL(12,2) NOT NULL DEFAULT 0,
  `state` ENUM('PENDING', 'PAID', 'FAILED') NOT NULL DEFAULT 'PENDING',
  `syncState` ENUM('NEW', 'UPDATED', 'UNMATCHED', 'FAILED', 'VERIFIED') NOT NULL DEFAULT 'NEW',
  `paidAt` DATETIME(3) NULL,
  `rawData` JSON NULL,
  `note` VARCHAR(1000) NULL,
  `recordedById` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `CourierPayment_provider_paymentId_key` (`provider`, `paymentId`),
  INDEX `CourierPayment_state_paidAt_idx` (`state`, `paidAt`),
  INDEX `CourierPayment_syncState_createdAt_idx` (`syncState`, `createdAt`),
  INDEX `CourierPayment_recordedById_idx` (`recordedById`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `PaymentAssociation` (
  `id` VARCHAR(191) NOT NULL,
  `paymentId` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `active` BOOLEAN NOT NULL DEFAULT TRUE,
  `reason` VARCHAR(500) NULL,
  `associatedBy` VARCHAR(191) NULL,
  `associatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `deactivatedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `PaymentAssociation_orderId_active_idx` (`orderId`, `active`),
  INDEX `PaymentAssociation_paymentId_active_idx` (`paymentId`, `active`),
  INDEX `PaymentAssociation_associatedBy_idx` (`associatedBy`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DeductionAllocation` (
  `id` VARCHAR(191) NOT NULL,
  `paymentId` VARCHAR(191) NOT NULL,
  `orderId` VARCHAR(191) NOT NULL,
  `amount` DECIMAL(12,2) NOT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `actorId` VARCHAR(191) NOT NULL,
  `allocatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `DeductionAllocation_paymentId_idx` (`paymentId`),
  INDEX `DeductionAllocation_orderId_idx` (`orderId`),
  INDEX `DeductionAllocation_actorId_idx` (`actorId`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ActivityLog` (
  `id` VARCHAR(191) NOT NULL,
  `actorId` VARCHAR(191) NULL,
  `actorLabel` VARCHAR(150) NOT NULL DEFAULT 'System',
  `module` ENUM('AUTH', 'USERS', 'ROLES', 'STORES', 'CATALOG', 'INVENTORY', 'TRANSFERS', 'PURCHASING', 'SUPPLIERS', 'CUSTOMERS', 'ORDERS', 'COURIER', 'RETURNS', 'EXCHANGES', 'REFUNDS', 'PAYMENTS', 'REPORTS', 'SETTINGS') NOT NULL,
  `recordType` VARCHAR(80) NOT NULL,
  `recordId` VARCHAR(191) NOT NULL,
  `action` VARCHAR(100) NOT NULL,
  `reason` VARCHAR(1000) NULL,
  `before` JSON NULL,
  `after` JSON NULL,
  `ipAddress` VARCHAR(64) NULL,
  `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `ActivityLog_module_occurredAt_idx` (`module`, `occurredAt`),
  INDEX `ActivityLog_actorId_occurredAt_idx` (`actorId`, `occurredAt`),
  INDEX `ActivityLog_recordType_recordId_occurredAt_idx` (`recordType`, `recordId`, `occurredAt`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `IdempotencyKey` (
  `id` VARCHAR(191) NOT NULL,
  `key` VARCHAR(191) NOT NULL,
  `operation` VARCHAR(80) NOT NULL,
  `actorId` VARCHAR(191) NOT NULL,
  `requestHash` VARCHAR(64) NOT NULL,
  `resultRecordId` VARCHAR(191) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `IdempotencyKey_key_key` (`key`),
  INDEX `IdempotencyKey_actorId_operation_createdAt_idx` (`actorId`, `operation`, `createdAt`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `DocumentSequence` (
  `name` VARCHAR(32) NOT NULL,
  `value` INTEGER NOT NULL DEFAULT 0,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `GeneralSettings` (
  `id` INTEGER NOT NULL DEFAULT 1,
  `businessName` VARCHAR(150) NOT NULL DEFAULT 'Sole & Carry',
  `businessAddress` TEXT NULL,
  `businessPhone` VARCHAR(32) NULL,
  `businessEmail` VARCHAR(191) NULL,
  `businessLogoUrl` VARCHAR(2048) NULL,
  `currency` VARCHAR(3) NOT NULL DEFAULT 'BDT',
  `timezone` VARCHAR(40) NOT NULL DEFAULT 'Asia/Dhaka',
  `lowStockThreshold` INTEGER NOT NULL DEFAULT 5,
  `orderAttentionHours` INTEGER NOT NULL DEFAULT 24,
  `dateFormat` VARCHAR(60) NOT NULL DEFAULT 'dd MMM yyyy, hh:mm a',
  `adjustmentReasons` JSON NULL,
  `refundMethods` JSON NULL,
  `refundReasons` JSON NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `Notification` (
  `id` VARCHAR(191) NOT NULL,
  `userId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NULL,
  `title` VARCHAR(160) NOT NULL,
  `body` VARCHAR(500) NOT NULL,
  `href` VARCHAR(2048) NULL,
  `readAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `Notification_userId_readAt_createdAt_idx` (`userId`, `readAt`, `createdAt`),
  INDEX `Notification_storeId_createdAt_idx` (`storeId`, `createdAt`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Add foreign keys after table creation so self and cross references are available.
ALTER TABLE `User` ADD CONSTRAINT `User_roleId_fkey` FOREIGN KEY (`roleId`) REFERENCES `Role` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `User` ADD CONSTRAINT `User_primaryStoreId_fkey` FOREIGN KEY (`primaryStoreId`) REFERENCES `Store` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Session` ADD CONSTRAINT `Session_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Account` ADD CONSTRAINT `Account_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `RolePermission` ADD CONSTRAINT `RolePermission_roleId_fkey` FOREIGN KEY (`roleId`) REFERENCES `Role` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UserStore` ADD CONSTRAINT `UserStore_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `UserStore` ADD CONSTRAINT `UserStore_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Employee` ADD CONSTRAINT `Employee_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Category` ADD CONSTRAINT `Category_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `Category` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AttributeValue` ADD CONSTRAINT `AttributeValue_attributeId_fkey` FOREIGN KEY (`attributeId`) REFERENCES `Attribute` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ProductAttribute` ADD CONSTRAINT `ProductAttribute_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `Product` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ProductAttribute` ADD CONSTRAINT `ProductAttribute_attributeId_fkey` FOREIGN KEY (`attributeId`) REFERENCES `Attribute` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Product` ADD CONSTRAINT `Product_categoryId_fkey` FOREIGN KEY (`categoryId`) REFERENCES `Category` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Product` ADD CONSTRAINT `Product_brandId_fkey` FOREIGN KEY (`brandId`) REFERENCES `Brand` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Variant` ADD CONSTRAINT `Variant_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `Product` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `VariantAttributeValue` ADD CONSTRAINT `VariantAttributeValue_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `Variant` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `VariantAttributeValue` ADD CONSTRAINT `VariantAttributeValue_attributeValueId_fkey` FOREIGN KEY (`attributeValueId`) REFERENCES `AttributeValue` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CatalogImage` ADD CONSTRAINT `CatalogImage_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `Product` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `VariantCostHistory` ADD CONSTRAINT `VariantCostHistory_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `Variant` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `VariantCostHistory` ADD CONSTRAINT `VariantCostHistory_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `StoreInventory` ADD CONSTRAINT `StoreInventory_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `StoreInventory` ADD CONSTRAINT `StoreInventory_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `Variant` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `InventoryMovement_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `InventoryMovement_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `Variant` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `InventoryMovement` ADD CONSTRAINT `InventoryMovement_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Purchase` ADD CONSTRAINT `Purchase_supplierId_fkey` FOREIGN KEY (`supplierId`) REFERENCES `Supplier` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Purchase` ADD CONSTRAINT `Purchase_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Purchase` ADD CONSTRAINT `Purchase_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseLine` ADD CONSTRAINT `PurchaseLine_purchaseId_fkey` FOREIGN KEY (`purchaseId`) REFERENCES `Purchase` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseLine` ADD CONSTRAINT `PurchaseLine_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `Product` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseLine` ADD CONSTRAINT `PurchaseLine_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `Variant` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceipt` ADD CONSTRAINT `PurchaseReceipt_purchaseId_fkey` FOREIGN KEY (`purchaseId`) REFERENCES `Purchase` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceipt` ADD CONSTRAINT `PurchaseReceipt_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceipt` ADD CONSTRAINT `PurchaseReceipt_receiverId_fkey` FOREIGN KEY (`receiverId`) REFERENCES `User` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceiptLine` ADD CONSTRAINT `PurchaseReceiptLine_receiptId_fkey` FOREIGN KEY (`receiptId`) REFERENCES `PurchaseReceipt` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceiptLine` ADD CONSTRAINT `PurchaseReceiptLine_purchaseLineId_fkey` FOREIGN KEY (`purchaseLineId`) REFERENCES `PurchaseLine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PurchaseReceiptLine` ADD CONSTRAINT `PurchaseReceiptLine_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `Variant` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Customer` ADD CONSTRAINT `Customer_homeStoreId_fkey` FOREIGN KEY (`homeStoreId`) REFERENCES `Store` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `Customer` ADD CONSTRAINT `Customer_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `CustomerAddress` ADD CONSTRAINT `CustomerAddress_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `Customer` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Order` ADD CONSTRAINT `Order_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Order` ADD CONSTRAINT `Order_customerId_fkey` FOREIGN KEY (`customerId`) REFERENCES `Customer` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Order` ADD CONSTRAINT `Order_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrderLine` ADD CONSTRAINT `OrderLine_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrderLine` ADD CONSTRAINT `OrderLine_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `Product` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrderLine` ADD CONSTRAINT `OrderLine_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `Variant` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `OrderWarning` ADD CONSTRAINT `OrderWarning_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CourierEvent` ADD CONSTRAINT `CourierEvent_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `StoreTransfer` ADD CONSTRAINT `StoreTransfer_sourceStoreId_fkey` FOREIGN KEY (`sourceStoreId`) REFERENCES `Store` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `StoreTransfer` ADD CONSTRAINT `StoreTransfer_destinationStoreId_fkey` FOREIGN KEY (`destinationStoreId`) REFERENCES `Store` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `StoreTransfer` ADD CONSTRAINT `StoreTransfer_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `User` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `StoreTransfer` ADD CONSTRAINT `StoreTransfer_receivedById_fkey` FOREIGN KEY (`receivedById`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `TransferLine` ADD CONSTRAINT `TransferLine_transferId_fkey` FOREIGN KEY (`transferId`) REFERENCES `StoreTransfer` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `TransferLine` ADD CONSTRAINT `TransferLine_variantId_fkey` FOREIGN KEY (`variantId`) REFERENCES `Variant` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ReturnRecord` ADD CONSTRAINT `ReturnRecord_orderLineId_fkey` FOREIGN KEY (`orderLineId`) REFERENCES `OrderLine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ReturnRecord` ADD CONSTRAINT `ReturnRecord_inspectedById_fkey` FOREIGN KEY (`inspectedById`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ExchangeLink` ADD CONSTRAINT `ExchangeLink_originalOrderId_fkey` FOREIGN KEY (`originalOrderId`) REFERENCES `Order` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ExchangeLink` ADD CONSTRAINT `ExchangeLink_exchangeOrderId_fkey` FOREIGN KEY (`exchangeOrderId`) REFERENCES `Order` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ExchangeLink` ADD CONSTRAINT `ExchangeLink_originalLineId_fkey` FOREIGN KEY (`originalLineId`) REFERENCES `OrderLine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Refund` ADD CONSTRAINT `Refund_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Refund` ADD CONSTRAINT `Refund_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Refund` ADD CONSTRAINT `Refund_recordedById_fkey` FOREIGN KEY (`recordedById`) REFERENCES `User` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Refund` ADD CONSTRAINT `Refund_lineId_fkey` FOREIGN KEY (`lineId`) REFERENCES `OrderLine` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CourierPayment` ADD CONSTRAINT `CourierPayment_recordedById_fkey` FOREIGN KEY (`recordedById`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `PaymentAssociation` ADD CONSTRAINT `PaymentAssociation_paymentId_fkey` FOREIGN KEY (`paymentId`) REFERENCES `CourierPayment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PaymentAssociation` ADD CONSTRAINT `PaymentAssociation_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `PaymentAssociation` ADD CONSTRAINT `PaymentAssociation_associatedBy_fkey` FOREIGN KEY (`associatedBy`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `DeductionAllocation` ADD CONSTRAINT `DeductionAllocation_paymentId_fkey` FOREIGN KEY (`paymentId`) REFERENCES `CourierPayment` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeductionAllocation` ADD CONSTRAINT `DeductionAllocation_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeductionAllocation` ADD CONSTRAINT `DeductionAllocation_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `ActivityLog` ADD CONSTRAINT `ActivityLog_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `IdempotencyKey` ADD CONSTRAINT `IdempotencyKey_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `User` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `Notification` ADD CONSTRAINT `Notification_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User` (`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Notification` ADD CONSTRAINT `Notification_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
