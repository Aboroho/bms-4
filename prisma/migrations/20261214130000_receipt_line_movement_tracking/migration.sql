-- Receipt-specific movement references and partial compensating reversals.
--
-- Receipt rows remain immutable. New receipt movements reference their exact
-- PurchaseReceiptLine, and reversal rows carry the same reference plus
-- reversesMovementId. The reversal index is deliberately non-unique so a
-- receipt line can be corrected in multiple safe quantities; services serialize
-- the operation and enforce cumulative reversal <= original movement quantity.
-- No historical movement is rewritten or deleted.

ALTER TABLE `InventoryMovement`
  DROP CHECK `InventoryMovement_exact_typed_line_ref`,
  ADD COLUMN `receiptLineId` VARCHAR(191) NULL,
  DROP INDEX `InventoryMovement_reversesMovementId_key`,
  ADD INDEX `InventoryMovement_receiptLineId_idx` (`receiptLineId`),
  ADD INDEX `InventoryMovement_reversesMovementId_idx` (`reversesMovementId`),
  ADD CONSTRAINT `InventoryMovement_receiptLineId_fkey`
    FOREIGN KEY (`receiptLineId`) REFERENCES `PurchaseReceiptLine`(`id`)
    ON DELETE NO ACTION ON UPDATE NO ACTION,
  ADD CONSTRAINT `InventoryMovement_exact_typed_line_ref` CHECK (
    (`referenceType` = 'ORDER' AND `orderLineId` IS NOT NULL AND `purchaseLineId` IS NULL AND `receiptLineId` IS NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'PURCHASE' AND `orderLineId` IS NULL AND `purchaseLineId` IS NOT NULL AND `receiptLineId` IS NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'PURCHASE' AND `orderLineId` IS NULL AND `purchaseLineId` IS NULL AND `receiptLineId` IS NOT NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'ADJUSTMENT' AND `orderLineId` IS NULL AND `purchaseLineId` IS NULL AND `receiptLineId` IS NULL AND `adjustmentLineId` IS NOT NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'TRANSFER' AND `orderLineId` IS NULL AND `purchaseLineId` IS NULL AND `receiptLineId` IS NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NOT NULL)
  );

ALTER TABLE `PurchaseReceiptLine`
  ADD COLUMN `isExtraReceived` BOOLEAN NOT NULL DEFAULT false,
  ADD UNIQUE INDEX `PurchaseReceiptLine_receiptId_purchaseLineId_key` (`receiptId`, `purchaseLineId`),
  ADD CONSTRAINT `PurchaseReceiptLine_purchaseLineId_fkey`
    FOREIGN KEY (`purchaseLineId`) REFERENCES `PurchaseLine`(`id`)
    ON DELETE NO ACTION ON UPDATE NO ACTION;
