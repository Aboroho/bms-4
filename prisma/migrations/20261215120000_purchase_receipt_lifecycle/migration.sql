-- Purchase receipt item edits and soft deletion (policy §3.5–§3.7).
-- Receipt headers and lines are retained as history. Their delete metadata is
-- set instead of deleting records; inventory is changed only through the
-- append-only movement ledger in the same application transaction.

ALTER TABLE `PurchaseReceipt`
  ADD COLUMN `deletedAt` DATETIME(3) NULL,
  ADD COLUMN `deletedById` VARCHAR(191) NULL,
  ADD COLUMN `deletedByName` VARCHAR(150) NULL,
  ADD COLUMN `deleteReason` VARCHAR(500) NULL,
  ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  DROP INDEX `PurchaseReceipt_purchaseId_idx`,
  ADD INDEX `PurchaseReceipt_purchaseId_deletedAt_idx` (`purchaseId`, `deletedAt`);

ALTER TABLE `PurchaseReceiptLine`
  ADD COLUMN `deletedAt` DATETIME(3) NULL,
  ADD COLUMN `deletedById` VARCHAR(191) NULL,
  ADD COLUMN `deletedByName` VARCHAR(150) NULL,
  ADD COLUMN `deleteReason` VARCHAR(500) NULL,
  ADD COLUMN `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  DROP INDEX `PurchaseReceiptLine_receiptId_idx`,
  ADD INDEX `PurchaseReceiptLine_receiptId_deletedAt_idx` (`receiptId`, `deletedAt`);

-- Before this migration, receipt corrections were movement reversals while the
-- receipt line continued to show the original quantity. Make the quantity on
-- each active receipt item reflect the net received amount; the original value
-- remains auditable in the immutable movement rows. Purchase-cancellation
-- reversals do not reduce the historical receipt quantity.
UPDATE `PurchaseReceiptLine` AS receiptLine
JOIN (
  SELECT `receiptLineId`, SUM(`quantity`) AS `correctedQuantity`
  FROM `InventoryMovement`
  WHERE `receiptLineId` IS NOT NULL
    AND `reversesMovementId` IS NOT NULL
    AND (`reason` IS NULL OR `reason` NOT LIKE 'Cancel purchase:%')
  GROUP BY `receiptLineId`
) AS corrections ON corrections.`receiptLineId` = receiptLine.`id`
SET
  receiptLine.`lineTotal` = ROUND(
    receiptLine.`unitCost` * GREATEST(receiptLine.`quantity` - corrections.`correctedQuantity`, 0),
    2
  ),
  receiptLine.`deletedAt` = CASE
    WHEN GREATEST(receiptLine.`quantity` - corrections.`correctedQuantity`, 0) = 0
      THEN COALESCE(receiptLine.`deletedAt`, CURRENT_TIMESTAMP(3))
    ELSE receiptLine.`deletedAt`
  END,
  receiptLine.`deleteReason` = CASE
    WHEN GREATEST(receiptLine.`quantity` - corrections.`correctedQuantity`, 0) = 0
      THEN COALESCE(receiptLine.`deleteReason`, 'Receipt quantity fully corrected before receipt lifecycle audit')
    ELSE receiptLine.`deleteReason`
  END,
  receiptLine.`deletedByName` = CASE
    WHEN GREATEST(receiptLine.`quantity` - corrections.`correctedQuantity`, 0) = 0
      THEN COALESCE(receiptLine.`deletedByName`, 'Historical correction')
    ELSE receiptLine.`deletedByName`
  END,
  receiptLine.`quantity` = GREATEST(receiptLine.`quantity` - corrections.`correctedQuantity`, 0),
  receiptLine.`updatedAt` = CURRENT_TIMESTAMP(3);

-- Purchase movements are anchored to their purchase line. Receipt-related
-- movements additionally retain the exact receipt-line link. Older receipt
-- movements had one link or the other, so copy the authoritative purchase-line
-- FK from the receipt item before enforcing the stronger shape.
-- Replace the old mutually-exclusive shape with a transitional check that
-- permits both purchaseLineId and receiptLineId while existing receipt rows are
-- backfilled. If the final stricter check cannot be installed, this guard stays.
ALTER TABLE `InventoryMovement`
  DROP CHECK `InventoryMovement_exact_typed_line_ref`,
  ADD CONSTRAINT `InventoryMovement_purchase_line_ref_transition` CHECK (
    (`referenceType` = 'ORDER' AND `orderLineId` IS NOT NULL AND `purchaseLineId` IS NULL AND `receiptLineId` IS NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'PURCHASE' AND `orderLineId` IS NULL AND (`purchaseLineId` IS NOT NULL OR `receiptLineId` IS NOT NULL) AND `adjustmentLineId` IS NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'ADJUSTMENT' AND `orderLineId` IS NULL AND `purchaseLineId` IS NULL AND `receiptLineId` IS NULL AND `adjustmentLineId` IS NOT NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'TRANSFER' AND `orderLineId` IS NULL AND `purchaseLineId` IS NULL AND `receiptLineId` IS NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NOT NULL)
  );

UPDATE `InventoryMovement` AS movement
JOIN `PurchaseReceiptLine` AS receiptLine
  ON receiptLine.`id` = movement.`receiptLineId`
SET movement.`purchaseLineId` = receiptLine.`purchaseLineId`
WHERE movement.`referenceType` = 'PURCHASE'
  AND movement.`purchaseLineId` IS NULL
  AND movement.`receiptLineId` IS NOT NULL;

ALTER TABLE `InventoryMovement`
  ADD CONSTRAINT `InventoryMovement_exact_typed_line_ref` CHECK (
    (`referenceType` = 'ORDER' AND `orderLineId` IS NOT NULL AND `purchaseLineId` IS NULL AND `receiptLineId` IS NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'PURCHASE' AND `orderLineId` IS NULL AND `purchaseLineId` IS NOT NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'ADJUSTMENT' AND `orderLineId` IS NULL AND `purchaseLineId` IS NULL AND `receiptLineId` IS NULL AND `adjustmentLineId` IS NOT NULL AND `transferLineId` IS NULL)
    OR (`referenceType` = 'TRANSFER' AND `orderLineId` IS NULL AND `purchaseLineId` IS NULL AND `receiptLineId` IS NULL AND `adjustmentLineId` IS NULL AND `transferLineId` IS NOT NULL)
  );

ALTER TABLE `InventoryMovement`
  DROP CHECK `InventoryMovement_purchase_line_ref_transition`;
