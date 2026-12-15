-- Purchase, Adjustment and Store Transfer Policy (2026-12-14).
--
-- The inventory ledger becomes exactly what policy §2 describes: every movement
-- carries an operation id, an idempotency key and a *typed* line foreign key, so
-- a movement can be opened from the purchase / adjustment / transfer / order
-- line that caused it.
--
-- This policy schema is reset-only: do not infer typed line references or
-- rewrite historical movement rows. The previous loose `referenceLineId` is
-- replaced by four real foreign keys, and the strict check below requires every
-- row to already have one matching line. Existing ledgers must not be backfilled;
-- use a deliberate database reset before applying this migration.
--
-- Null has no balance row. In air / Lost in air are now store-scoped. Old
-- unscoped balance projections are discarded because they cannot be attributed
-- to a store; movement history itself remains immutable.
--
-- Run only with an intentional development/test reset when history can be lost:
--   npm run db:reset -- --yes

-- --- Movement: typed line references, operation id, idempotency -------------
ALTER TABLE `InventoryMovement`
  ADD COLUMN `orderLineId` VARCHAR(191) NULL,
  ADD COLUMN `purchaseLineId` VARCHAR(191) NULL,
  ADD COLUMN `adjustmentLineId` VARCHAR(191) NULL,
  ADD COLUMN `transferLineId` VARCHAR(191) NULL,
  ADD COLUMN `operationId` VARCHAR(60) NOT NULL,
  ADD COLUMN `idempotencyKey` VARCHAR(120) NULL,
  MODIFY COLUMN `referenceType` VARCHAR(20) NOT NULL,
  MODIFY COLUMN `referenceId` VARCHAR(60) NOT NULL;

-- Historical movement rows are not mapped, normalized or otherwise rewritten.
-- On a non-empty ledger, the exact typed-line CHECK below must fail rather than
-- inventing a relationship that was not recorded when the movement was posted.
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

-- Policy §2.2: exactly one typed line reference, matching referenceType. The
-- FKs above use NO ACTION because these line references are immutable history.
ALTER TABLE `InventoryMovement`
  ADD CONSTRAINT `InventoryMovement_exact_typed_line_ref` CHECK (
    (`referenceType` = 'ORDER' AND `orderLineId` IS NOT NULL AND `purchaseLineId` IS NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'PURCHASE' AND `orderLineId` IS NULL AND `purchaseLineId` IS NOT NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'ADJUSTMENT' AND `orderLineId` IS NULL AND `purchaseLineId` IS NULL AND `adjustmentLineId` IS NOT NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'TRANSFER' AND `orderLineId` IS NULL AND `purchaseLineId` IS NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NOT NULL)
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
-- Null-side movement history is retained; only an invalid Null balance row is removed.
DELETE FROM `InventoryBalance` WHERE `bucket` = 'NULL';
-- In air / Lost in air used to be business-wide; their old rows cannot be
-- attributed to one store, so they are dropped instead of guessed.
DELETE FROM `InventoryBalance` WHERE `bucket` IN ('IN_AIR', 'LOST_IN_AIR') AND `storeId` IS NULL;
