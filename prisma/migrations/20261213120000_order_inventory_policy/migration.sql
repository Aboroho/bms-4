-- Order & Inventory Policy Replacement (supply-chain policy §5–§13).
--
-- DESTRUCTIVE BY DESIGN. Every affected table holds no historical value:
--   * Inventory buckets move from 3 fixed columns to a nine-bucket ledger.
--   * Order status becomes derived from line quantities and gains LOST.
--   * Purchases gain lost quantity; transfers post immediately; adjustments
--     become documents; return/exchange sub-tables collapse into line statuses.
--
-- Apply with a full development reset (documented in README):
--   npm run db:reset            # drops & recreates the configured database
--   npm run db:reset -- --yes   # required flag; refuses production URLs
--
-- Deploying to an existing Hostinger database is a reset too: policy tables are
-- dropped and recreated empty.

DROP TABLE IF EXISTS `InventoryStockBalance`;
DROP TABLE IF EXISTS `PurchaseCostHistory`;
DROP TABLE IF EXISTS `ReturnReceipt`;
DROP TABLE IF EXISTS `ReturnInspection`;
DROP TABLE IF EXISTS `ExchangeGoodsReceipt`;

ALTER TABLE `Order` DROP COLUMN `internalStatus`;
ALTER TABLE `Order` DROP COLUMN `stockReservationHeld`;
ALTER TABLE `Order` DROP COLUMN `hasPreorderShortfall`;
ALTER TABLE `Order` ADD COLUMN `status` ENUM('PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST', 'CANCELLED', 'PD_PROCESSING', 'PX_PROCESSING', 'PARTIALLY_EXCHANGED', 'PARTIALLY_DELIVERED', 'MIXED') NOT NULL DEFAULT 'PENDING';

ALTER TABLE `OrderLine` DROP COLUMN `inspectionStatus`;
ALTER TABLE `OrderLine` DROP COLUMN `restockedQuantity`;
ALTER TABLE `OrderLine` DROP COLUMN `damagedQuantity`;
ALTER TABLE `OrderLine` DROP COLUMN `pendingInspectionQuantity`;
ALTER TABLE `OrderLine` DROP COLUMN `inspectedOutcomeAt`;
ALTER TABLE `OrderLine` ADD COLUMN `transitStoreId` VARCHAR(191) NULL;
ALTER TABLE `OrderLine` MODIFY COLUMN `status` ENUM('PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED', 'EXCHANGED', 'DAMAGED', 'LOST', 'CANCELLED') NOT NULL DEFAULT 'PENDING';

ALTER TABLE `Product` DROP COLUMN `purchaseCost`;
ALTER TABLE `ProductVariant` CHANGE COLUMN `purchaseCost` `cost` DECIMAL(14, 2) NULL;
ALTER TABLE `StockItem` DROP COLUMN `averageCost`;

ALTER TABLE `Purchase` DROP COLUMN `supplierName`;
ALTER TABLE `Purchase` DROP COLUMN `supplierContactPerson`;
ALTER TABLE `Purchase` DROP COLUMN `supplierPhone`;
ALTER TABLE `Purchase` DROP COLUMN `supplierEmail`;
ALTER TABLE `Purchase` DROP COLUMN `supplierAddress`;
ALTER TABLE `Purchase` DROP COLUMN `supplierInvoiceNo`;
ALTER TABLE `Purchase` ADD COLUMN `vendorName` VARCHAR(200) NULL;
ALTER TABLE `Purchase` ADD COLUMN `vendorContactPerson` VARCHAR(200) NULL;
ALTER TABLE `Purchase` ADD COLUMN `vendorPhone` VARCHAR(30) NULL;
ALTER TABLE `Purchase` ADD COLUMN `vendorEmail` VARCHAR(191) NULL;
ALTER TABLE `Purchase` ADD COLUMN `vendorAddress` VARCHAR(500) NULL;
ALTER TABLE `Purchase` ADD COLUMN `invoiceNo` VARCHAR(100) NULL;
ALTER TABLE `Purchase` ADD COLUMN `completedAt` DATETIME(3) NULL;
ALTER TABLE `Purchase` ADD COLUMN `completedById` VARCHAR(191) NULL;
ALTER TABLE `Purchase` ADD COLUMN `completedByName` VARCHAR(150) NULL;
ALTER TABLE `Purchase` MODIFY COLUMN `status` ENUM('PENDING', 'PARTIALLY_RECEIVED', 'COMPLETE') NOT NULL DEFAULT 'PENDING';

ALTER TABLE `PurchaseLine` CHANGE COLUMN `quantity` `orderedQuantity` INTEGER NOT NULL;
ALTER TABLE `PurchaseLine` CHANGE COLUMN `plannedUnitCost` `unitCost` DECIMAL(14, 2) NULL;
ALTER TABLE `PurchaseLine` ADD COLUMN `lostQuantity` INTEGER NOT NULL DEFAULT 0;

ALTER TABLE `PurchaseReceiptLine` CHANGE COLUMN `actualUnitCost` `unitCost` DECIMAL(14, 2) NOT NULL;
ALTER TABLE `PurchaseReceiptLine` DROP COLUMN `overQuantity`;

ALTER TABLE `Transfer` MODIFY COLUMN `status` ENUM('POSTED', 'REVERSED') NOT NULL DEFAULT 'POSTED';

ALTER TABLE `ReturnEntry` DROP COLUMN `receivedQuantity`;
ALTER TABLE `ReturnEntry` DROP COLUMN `receivedAt`;
ALTER TABLE `ReturnEntry` DROP COLUMN `inspectedAt`;
ALTER TABLE `ReturnEntry` DROP COLUMN `restockedQuantity`;
ALTER TABLE `ReturnEntry` DROP COLUMN `damagedQuantity`;
ALTER TABLE `ReturnEntry` DROP COLUMN `inspectedById`;
ALTER TABLE `ReturnEntry` DROP COLUMN `inspectedByName`;
ALTER TABLE `ReturnEntry` ADD COLUMN `transitStoreId` VARCHAR(191) NULL;
ALTER TABLE `ReturnEntry` MODIFY COLUMN `reasonKind` ENUM('CUSTOMER_REJECTED', 'WRONG_SIZE', 'DEFECTIVE', 'WRONG_ITEM', 'COURIER_RETURN', 'OTHER') NOT NULL;

ALTER TABLE `ExchangeLink` DROP COLUMN `goodsReceivedQuantity`;
ALTER TABLE `ExchangeLink` DROP COLUMN `goodsRestockedQuantity`;
ALTER TABLE `ExchangeLink` DROP COLUMN `goodsDamagedQuantity`;
ALTER TABLE `ExchangeLink` DROP COLUMN `goodsReceivedAt`;
ALTER TABLE `ExchangeLink` DROP COLUMN `goodsReceivedById`;
ALTER TABLE `ExchangeLink` DROP COLUMN `goodsReceivedByName`;
ALTER TABLE `ExchangeLink` MODIFY COLUMN `status` VARCHAR(20) NOT NULL DEFAULT 'PROCESSING';
ALTER TABLE `ExchangeLink` ADD COLUMN `transitStoreId` VARCHAR(191) NULL;
ALTER TABLE `ExchangeLink` ADD COLUMN `acceptedAt` DATETIME(3) NULL;
ALTER TABLE `ExchangeLink` ADD COLUMN `acceptedById` VARCHAR(191) NULL;
ALTER TABLE `ExchangeLink` ADD COLUMN `acceptedByName` VARCHAR(150) NULL;

-- New policy tables ---------------------------------------------------------

CREATE TABLE `InventoryBalance` (
  `id` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `storeId` VARCHAR(191) NULL,
  `bucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `quantity` INTEGER NOT NULL DEFAULT 0,
  `version` INTEGER NOT NULL DEFAULT 0,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `balance_variant_bucket_store` (`stockItemId`, `bucket`, `storeId`),
  INDEX `InventoryBalance_bucket_storeId_idx` (`bucket`, `storeId`),
  INDEX `InventoryBalance_storeId_idx` (`storeId`),
  CONSTRAINT `InventoryBalance_stockItemId_fkey` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `InventoryBalance_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `InventoryMovement` (
  `id` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `sourceBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `destinationBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `sourceStoreId` VARCHAR(191) NULL,
  `destinationStoreId` VARCHAR(191) NULL,
  `quantity` INTEGER NOT NULL,
  `movementType` ENUM('PURCHASE_ORDER', 'PURCHASE_RECEIPT', 'PURCHASE_COMPLETION', 'INVENTORY_TRANSFER', 'INVENTORY_ADJUSTMENT', 'ORDER_STATUS', 'EXCHANGE', 'REVERSAL', 'REFERENCE_STOCK') NOT NULL,
  `referenceType` VARCHAR(40) NOT NULL,
  `referenceId` VARCHAR(60) NOT NULL,
  `referenceNumber` VARCHAR(40) NULL,
  `referenceLineId` VARCHAR(60) NULL,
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
  UNIQUE INDEX `InventoryMovement_reversesMovementId_key` (`reversesMovementId`),
  INDEX `InventoryMovement_stockItemId_createdAt_idx` (`stockItemId`, `createdAt`),
  INDEX `InventoryMovement_movementType_createdAt_idx` (`movementType`, `createdAt`),
  INDEX `InventoryMovement_referenceType_referenceId_idx` (`referenceType`, `referenceId`),
  INDEX `InventoryMovement_sourceStoreId_createdAt_idx` (`sourceStoreId`, `createdAt`),
  INDEX `InventoryMovement_destinationStoreId_createdAt_idx` (`destinationStoreId`, `createdAt`),
  INDEX `InventoryMovement_createdAt_idx` (`createdAt`),
  CONSTRAINT `InventoryMovement_stockItemId_fkey` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `InventoryMovement_sourceStoreId_fkey` FOREIGN KEY (`sourceStoreId`) REFERENCES `Store`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `InventoryMovement_destinationStoreId_fkey` FOREIGN KEY (`destinationStoreId`) REFERENCES `Store`(`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `InventoryMovement_reversesMovementId_fkey` FOREIGN KEY (`reversesMovementId`) REFERENCES `InventoryMovement`(`id`) ON DELETE SET NULL ON UPDATE CASCADE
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
  UNIQUE INDEX `InventoryAdjustment_code_key` (`code`),
  UNIQUE INDEX `InventoryAdjustment_reversesAdjustmentId_key` (`reversesAdjustmentId`),
  UNIQUE INDEX `InventoryAdjustment_idempotencyKey_key` (`idempotencyKey`),
  INDEX `InventoryAdjustment_storeId_status_idx` (`storeId`, `status`),
  INDEX `InventoryAdjustment_createdAt_idx` (`createdAt`),
  CONSTRAINT `InventoryAdjustment_storeId_fkey` FOREIGN KEY (`storeId`) REFERENCES `Store`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `InventoryAdjustmentLine` (
  `id` VARCHAR(191) NOT NULL,
  `adjustmentId` VARCHAR(191) NOT NULL,
  `stockItemId` VARCHAR(191) NOT NULL,
  `sourceBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `destinationBucket` ENUM('NULL', 'IN_AIR', 'LOST_IN_AIR', 'ON_HAND', 'BOOKED', 'INCOMING_TRANSIT', 'OUTGOING_TRANSIT', 'DAMAGED', 'COMPLETE', 'LOST') NOT NULL,
  `storeId` VARCHAR(191) NULL,
  `quantity` INTEGER NOT NULL,
  `reason` VARCHAR(500) NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `movementIds` JSON NULL,
  `metadata` JSON NULL,
  PRIMARY KEY (`id`),
  INDEX `InventoryAdjustmentLine_adjustmentId_idx` (`adjustmentId`),
  INDEX `InventoryAdjustmentLine_stockItemId_idx` (`stockItemId`),
  CONSTRAINT `InventoryAdjustmentLine_adjustmentId_fkey` FOREIGN KEY (`adjustmentId`) REFERENCES `InventoryAdjustment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `InventoryAdjustmentLine_stockItemId_fkey` FOREIGN KEY (`stockItemId`) REFERENCES `StockItem`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
