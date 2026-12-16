-- Store-scoped physical rack locations, per-rack stock counts, and pending
-- put-away / pull-out work. These are separate from InventoryBalance and the
-- append-only InventoryMovement ledger.
--
-- The supported repository rollout (`npm run db:migrate`) applies this
-- additive schema through Prisma `db push`. This SQL is the equivalent for a
-- deployment that applies DDL directly; do not run it after `db push` has
-- already created these tables.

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
  UNIQUE INDEX `inventory_rack_store_number` (`storeId`, `number`),
  INDEX `InventoryRack_storeId_idx` (`storeId`),
  CONSTRAINT `InventoryRack_storeId_fkey`
    FOREIGN KEY (`storeId`) REFERENCES `Store` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `InventoryRack_updatedById_fkey`
    FOREIGN KEY (`updatedById`) REFERENCES `User` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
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
  UNIQUE INDEX `rack_stock_rack_item` (`rackId`, `stockItemId`),
  INDEX `RackStock_stockItemId_idx` (`stockItemId`),
  CONSTRAINT `RackStock_rackId_fkey`
    FOREIGN KEY (`rackId`) REFERENCES `InventoryRack` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `RackStock_stockItemId_fkey`
    FOREIGN KEY (`stockItemId`) REFERENCES `StockItem` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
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
  UNIQUE INDEX `rack_pending_store_item` (`storeId`, `stockItemId`),
  INDEX `RackPending_stockItemId_idx` (`stockItemId`),
  CONSTRAINT `RackPending_storeId_fkey`
    FOREIGN KEY (`storeId`) REFERENCES `Store` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `RackPending_stockItemId_fkey`
    FOREIGN KEY (`stockItemId`) REFERENCES `StockItem` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
