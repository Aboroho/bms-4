-- AlterTable
ALTER TABLE `CourierAccount` ADD COLUMN `paymentApiPath` VARCHAR(300) NULL;

-- AlterTable
ALTER TABLE `CourierPayment` ADD COLUMN `dueBills` INTEGER NULL,
    ADD COLUMN `method` VARCHAR(40) NULL,
    ADD COLUMN `paidBills` INTEGER NULL,
    ADD COLUMN `verificationError` VARCHAR(500) NULL,
    MODIFY `status` ENUM('UNPAID', 'UNVERIFIED', 'PAID', 'PARTIAL', 'CANCELLED_PAYMENT') NOT NULL DEFAULT 'PAID';

-- AlterTable
ALTER TABLE `ExchangeLink` ADD COLUMN `actorId` VARCHAR(191) NULL,
    ADD COLUMN `actorName` VARCHAR(150) NULL,
    ADD COLUMN `goodsReceivedByName` VARCHAR(150) NULL;

-- AlterTable
ALTER TABLE `InventoryAdjustment` ADD COLUMN `overrideReason` VARCHAR(500) NULL;

-- AlterTable
ALTER TABLE `InventoryMovement` MODIFY `movementType` ENUM('PURCHASE_RECEIPT', 'SALE', 'SALE_RETURN', 'RETURN_RECEIPT', 'INSPECTION_RESTOCK', 'INSPECTION_DAMAGE', 'ADJUSTMENT_IN', 'ADJUSTMENT_OUT', 'DAMAGE_WRITE_OFF', 'TRANSFER_OUT', 'TRANSFER_IN', 'RESERVATION', 'RESERVATION_RELEASE', 'EXCHANGE_OUT', 'EXCHANGE_GOODS_RECEIVED') NOT NULL;

-- AlterTable
ALTER TABLE `OrderLine` ADD COLUMN `inspectedOutcomeAt` DATETIME(3) NULL,
    ADD COLUMN `splitFromPosition` INTEGER NULL;

-- AlterTable
ALTER TABLE `OrderPaymentAssociation` ADD COLUMN `allocatedDeduction` DECIMAL(14, 2) NOT NULL DEFAULT 0,
    ADD COLUMN `matchedBy` VARCHAR(20) NOT NULL DEFAULT 'MANUAL';

-- AlterTable
ALTER TABLE `Purchase` ADD COLUMN `supplierId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `PurchaseCostHistory` MODIFY `source` ENUM('MANUAL', 'INITIAL', 'PURCHASE') NOT NULL DEFAULT 'MANUAL';

-- AlterTable
ALTER TABLE `Refund` MODIFY `reasonKind` ENUM('RETURNED_ITEM', 'PRICE_ADJUSTMENT', 'EXCHANGE_SETTLEMENT', 'EXCHANGE_GOODS_NOT_RETURNED', 'OTHER') NOT NULL;

-- AlterTable
ALTER TABLE `ReturnEntry` ADD COLUMN `inspectedById` VARCHAR(191) NULL,
    ADD COLUMN `inspectedByName` VARCHAR(150) NULL;

-- AlterTable
ALTER TABLE `StockItem` ADD COLUMN `averageCost` DECIMAL(14, 2) NULL;

-- CreateTable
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

    UNIQUE INDEX `Supplier_code_key`(`code`),
    INDEX `Supplier_isActive_idx`(`isActive`),
    INDEX `Supplier_name_idx`(`name`),
    UNIQUE INDEX `Supplier_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CourierPaymentUnmatched` (
    `id` VARCHAR(191) NOT NULL,
    `courierPaymentId` VARCHAR(191) NOT NULL,
    `reference` VARCHAR(80) NOT NULL,
    `collectedAmount` DECIMAL(14, 2) NULL,
    `deliveryCharge` DECIMAL(14, 2) NULL,
    `codCharge` DECIMAL(14, 2) NULL,
    `otherCharge` DECIMAL(14, 2) NULL,
    `resolvedAt` DATETIME(3) NULL,
    `resolvedOrderId` VARCHAR(191) NULL,
    `resolvedActorName` VARCHAR(150) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CourierPaymentUnmatched_courierPaymentId_idx`(`courierPaymentId`),
    UNIQUE INDEX `CourierPaymentUnmatched_courierPaymentId_reference_key`(`courierPaymentId`, `reference`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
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

    UNIQUE INDEX `ReportExport_token_key`(`token`),
    INDEX `ReportExport_userId_createdAt_idx`(`userId`, `createdAt`),
    INDEX `ReportExport_status_idx`(`status`),
    INDEX `ReportExport_createdAt_idx`(`createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `Purchase_supplierId_idx` ON `Purchase`(`supplierId`);

-- AddForeignKey
ALTER TABLE `Purchase` ADD CONSTRAINT `Purchase_supplierId_fkey` FOREIGN KEY (`supplierId`) REFERENCES `Supplier`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `OrderLine` ADD CONSTRAINT `OrderLine_sourceOrderLineId_fkey` FOREIGN KEY (`sourceOrderLineId`) REFERENCES `OrderLine`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CourierPaymentUnmatched` ADD CONSTRAINT `CourierPaymentUnmatched_courierPaymentId_fkey` FOREIGN KEY (`courierPaymentId`) REFERENCES `CourierPayment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
