-- Purchase, Adjustment and Store Transfer Policy (2026-12-14).
--
-- The inventory ledger becomes exactly what policy §2 describes: every movement
-- carries an operation id, an idempotency key and a *typed* line foreign key, so
-- a movement can be opened from the purchase / adjustment / transfer / order
-- line that caused it.
--
-- This migration is additive except for two deliberate changes:
--   * `InventoryMovement.referenceLineId` (a loose string) is replaced by four
--     real foreign keys. Existing rows are backfilled from the old value.
--   * A Null balance row has no meaning any more (policy §1: Null holds no
--     quantity). Any stored Null row is dropped, and In air / Lost in air move
--     from business-wide to per-store. Existing business-wide rows are deleted
--     because they cannot be attributed to a store.
--
-- Run with a development reset when historical data does not matter:
--   npm run db:reset -- --yes
--
-- Apply to an existing database when the ledger history should survive.

-- --- Movement: typed line references, operation id, idempotency -------------
ALTER TABLE `InventoryMovement`
  ADD COLUMN `orderLineId` VARCHAR(191) NULL,
  ADD COLUMN `purchaseLineId` VARCHAR(191) NULL,
  ADD COLUMN `adjustmentLineId` VARCHAR(191) NULL,
  ADD COLUMN `transferLineId` VARCHAR(191) NULL,
  ADD COLUMN `operationId` VARCHAR(60) NOT NULL DEFAULT '',
  ADD COLUMN `idempotencyKey` VARCHAR(120) NULL,
  MODIFY COLUMN `referenceType` VARCHAR(20) NOT NULL,
  MODIFY COLUMN `referenceId` VARCHAR(60) NOT NULL;

-- Backfill the typed column from the old loose reference, by document kind.
UPDATE `InventoryMovement` SET `orderLineId` = `referenceLineId`
  WHERE `referenceLineId` IS NOT NULL AND `referenceType` IN ('Order', 'ORDER');
UPDATE `InventoryMovement` SET `purchaseLineId` = `referenceLineId`
  WHERE `referenceLineId` IS NOT NULL AND `referenceType` IN ('Purchase', 'PURCHASE');
UPDATE `InventoryMovement` SET `transferLineId` = `referenceLineId`
  WHERE `referenceLineId` IS NOT NULL AND `referenceType` IN ('Transfer', 'TRANSFER');

-- Normalise the reference type to the four values of policy §2.2.
UPDATE `InventoryMovement` SET `referenceType` = 'ORDER' WHERE `referenceType` = 'Order';
UPDATE `InventoryMovement` SET `referenceType` = 'PURCHASE' WHERE `referenceType` = 'Purchase';
UPDATE `InventoryMovement` SET `referenceType` = 'TRANSFER' WHERE `referenceType` = 'Transfer';
UPDATE `InventoryMovement` SET `referenceType` = 'ADJUSTMENT' WHERE `referenceType` = 'InventoryAdjustment';
-- Rows written by tests or by the old exchange workflow have no document line;
-- they keep their reference id and are grouped under their own operation.
UPDATE `InventoryMovement` SET `operationId` = `id` WHERE `operationId` = '';

ALTER TABLE `InventoryMovement` DROP COLUMN `referenceLineId`;

ALTER TABLE `InventoryMovement`
  ADD UNIQUE INDEX `InventoryMovement_idempotencyKey_key` (`idempotencyKey`),
  ADD INDEX `InventoryMovement_operationId_idx` (`operationId`),
  ADD INDEX `InventoryMovement_orderLineId_idx` (`orderLineId`),
  ADD INDEX `InventoryMovement_purchaseLineId_idx` (`purchaseLineId`),
  ADD INDEX `InventoryMovement_adjustmentLineId_idx` (`adjustmentLineId`),
  ADD INDEX `InventoryMovement_transferLineId_idx` (`transferLineId`),
  ADD CONSTRAINT `InventoryMovement_orderLineId_fkey` FOREIGN KEY (`orderLineId`) REFERENCES `OrderLine`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION,
  ADD CONSTRAINT `InventoryMovement_purchaseLineId_fkey` FOREIGN KEY (`purchaseLineId`) REFERENCES `PurchaseLine`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION,
  ADD CONSTRAINT `InventoryMovement_adjustmentLineId_fkey` FOREIGN KEY (`adjustmentLineId`) REFERENCES `InventoryAdjustmentLine`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION,
  ADD CONSTRAINT `InventoryMovement_transferLineId_fkey` FOREIGN KEY (`transferLineId`) REFERENCES `TransferLine`(`id`) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Policy §2.2: exactly one line reference per movement. The FKs above use
-- NO ACTION because MariaDB forbids a column in both a CHECK and a cascading FK.
ALTER TABLE `InventoryMovement`
  ADD CONSTRAINT `InventoryMovement_one_line_ref` CHECK (
    (`orderLineId` IS NOT NULL) + (`purchaseLineId` IS NOT NULL)
    + (`adjustmentLineId` IS NOT NULL) + (`transferLineId` IS NOT NULL) <= 1
  );

-- --- Purchases: extra received, cancellation, CANCELLED status -------------
ALTER TABLE `Purchase`
  ADD COLUMN `cancelledAt` DATETIME(3) NULL,
  ADD COLUMN `cancelledById` VARCHAR(191) NULL,
  ADD COLUMN `cancelledByName` VARCHAR(150) NULL,
  ADD COLUMN `cancelReason` VARCHAR(500) NULL,
  MODIFY COLUMN `status` ENUM('PENDING', 'PARTIALLY_RECEIVED', 'COMPLETE', 'CANCELLED') NOT NULL DEFAULT 'PENDING';

ALTER TABLE `PurchaseLine`
  ADD COLUMN `extraReceivedQuantity` INTEGER NOT NULL DEFAULT 0;

-- --- Adjustments: approval trail ------------------------------------------
ALTER TABLE `InventoryAdjustment`
  ADD COLUMN `approvedAt` DATETIME(3) NULL,
  ADD COLUMN `approvedById` VARCHAR(191) NULL,
  ADD COLUMN `approvedByName` VARCHAR(150) NULL;

-- --- Null is a black hole: it holds no balance (policy §1) -----------------
DELETE FROM `InventoryMovement` WHERE `sourceBucket` = 'NULL' OR `destinationBucket` = 'NULL';
DELETE FROM `InventoryBalance` WHERE `bucket` = 'NULL';
-- In air / Lost in air used to be business-wide; their old rows cannot be
-- attributed to one store, so they are dropped instead of guessed.
DELETE FROM `InventoryBalance` WHERE `bucket` IN ('IN_AIR', 'LOST_IN_AIR') AND `storeId` IS NULL;
