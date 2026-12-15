-- Courier payment reconciliation snapshots, manual provenance, and one active
-- payment association per order.
--
-- Existing, already-verified payments have their old effective amount preserved
-- as the API-reported received total. Unverified/manual entries are left as
-- effective amounts only; totals are never reconstructed from order values.
--
-- The supported repository rollout is `npm run db:migrate`: Prisma db push
-- creates these schema changes, then scripts/migrations/reconcile-courier-payments.mjs
-- applies and validates the data backfill. This SQL is the equivalent for a
-- deployment that applies DDL directly; do not run it after db push has already
-- created these columns and index.

ALTER TABLE `CourierPayment`
  ADD COLUMN `apiTotalCollected` DECIMAL(14, 2) NULL,
  ADD COLUMN `totalCollectedOverride` DECIMAL(14, 2) NULL,
  ADD COLUMN `apiTotalReceived` DECIMAL(14, 2) NULL,
  ADD COLUMN `totalReceivedOverride` DECIMAL(14, 2) NULL,
  ADD COLUMN `totalOrderCount` INTEGER NULL;

UPDATE `CourierPayment`
SET `apiTotalReceived` = `amount`
WHERE `isVerified` = 1 AND `apiTotalReceived` IS NULL;

ALTER TABLE `CourierPaymentUnmatched`
  ADD COLUMN `consignmentId` VARCHAR(80) NULL,
  ADD COLUMN `unmatchedReason` VARCHAR(160) NULL;

ALTER TABLE `OrderPaymentAssociation`
  ADD COLUMN `activeOrderId` VARCHAR(191) NULL,
  ADD COLUMN `courierReference` VARCHAR(80) NULL,
  ADD COLUMN `suppressAutomaticMatch` BOOLEAN NOT NULL DEFAULT false;

-- Older versions could attach an order to more than one live payout. Keep one
-- deterministic association (prefer manual reconciliation, then the newest
-- record); retain all others as inactive history before enforcing uniqueness.
UPDATE `OrderPaymentAssociation` AS `older`
JOIN `OrderPaymentAssociation` AS `newer`
  ON `newer`.`orderId` = `older`.`orderId`
  AND `newer`.`isActive` = 1
  AND `older`.`isActive` = 1
  AND (
    (`newer`.`matchedBy` = 'MANUAL' AND `older`.`matchedBy` <> 'MANUAL')
    OR (
      `newer`.`matchedBy` = 'MANUAL'
      AND `older`.`matchedBy` = 'MANUAL'
      AND (
        `newer`.`createdAt` > `older`.`createdAt`
        OR (`newer`.`createdAt` = `older`.`createdAt` AND `newer`.`id` > `older`.`id`)
      )
    )
    OR (
      `newer`.`matchedBy` <> 'MANUAL'
      AND `older`.`matchedBy` <> 'MANUAL'
      AND (
        `newer`.`createdAt` > `older`.`createdAt`
        OR (`newer`.`createdAt` = `older`.`createdAt` AND `newer`.`id` > `older`.`id`)
      )
    )
  )
SET `older`.`isActive` = 0,
    `older`.`replacedAt` = COALESCE(`older`.`replacedAt`, UTC_TIMESTAMP(3)),
    `older`.`replacedReason` = COALESCE(
      `older`.`replacedReason`,
      'Duplicate active association deactivated during courier-payment reconciliation migration.'
    ),
    `older`.`actorName` = COALESCE(`older`.`actorName`, 'System');

UPDATE `CourierPayment` AS `payment`
LEFT JOIN (
  SELECT `courierPaymentId`,
         SUM(`amount`) AS `matchedAmount`,
         SUM(
           `allocatedDeduction`
           + COALESCE(`allocatedDelivery`, 0)
           + COALESCE(`allocatedCod`, 0)
           + COALESCE(`allocatedOther`, 0)
           + COALESCE(`allocatedReturn`, 0)
         ) AS `allocatedDeductions`
  FROM `OrderPaymentAssociation`
  WHERE `isActive` = 1
  GROUP BY `courierPaymentId`
) AS `active` ON `active`.`courierPaymentId` = `payment`.`id`
SET `payment`.`unallocatedAmount` = GREATEST(ROUND(`payment`.`amount` - COALESCE(`active`.`matchedAmount`, 0), 2), 0),
    `payment`.`allocatedDeductions` = COALESCE(`active`.`allocatedDeductions`, 0);

UPDATE `OrderPaymentAssociation`
SET `activeOrderId` = CASE WHEN `isActive` = 1 THEN `orderId` ELSE NULL END;

CREATE UNIQUE INDEX `OrderPaymentAssociation_activeOrderId_key`
  ON `OrderPaymentAssociation` (`activeOrderId`);
