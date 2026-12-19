-- Keep courier-payment matching separate from whether a match is included in
-- payment financial summaries. Provider status/dates remain API-owned snapshots.
ALTER TABLE "CourierPayment"
  ADD COLUMN "apiStatus" VARCHAR(80),
  ADD COLUMN "apiStatusLabel" VARCHAR(120),
  ADD COLUMN "apiCreatedAt" TIMESTAMPTZ(3),
  ADD COLUMN "apiReadyAt" TIMESTAMPTZ(3),
  ADD COLUMN "removedOrderCount" INTEGER;

ALTER TABLE "OrderPaymentAssociation"
  ADD COLUMN "isIncluded" BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN "inclusionChangedAt" TIMESTAMPTZ(3),
  ADD COLUMN "inclusionReason" VARCHAR(500),
  ADD COLUMN "inclusionActorId" TEXT,
  ADD COLUMN "inclusionActorName" VARCHAR(150);

-- Migrate explicit removals from the old soft-deactivation model into the new
-- separate inclusion state. Preserve one active relationship if the order has
-- not since been matched to another payment, otherwise leave it as history.
UPDATE "OrderPaymentAssociation"
SET
  "isIncluded" = FALSE,
  "inclusionChangedAt" = COALESCE("replacedAt", "updatedAt"),
  "inclusionReason" = COALESCE("replacedReason", 'Previously removed from courier payment'),
  "inclusionActorId" = "actorId",
  "inclusionActorName" = "actorName"
WHERE "courierPaymentId" IS NOT NULL
  AND "suppressAutomaticMatch" = TRUE;

-- Reactivate only the latest prior exact match when there is no current owner.
-- Restore the old order projection as an excluded match must stay settled and
-- keep its courier collection and deduction values after this migration.
WITH removable AS (
  SELECT
    association."id",
    association."orderId",
    ROW_NUMBER() OVER (
      PARTITION BY association."orderId"
      ORDER BY association."updatedAt" DESC, association."createdAt" DESC, association."id" DESC
    ) AS row_number
  FROM "OrderPaymentAssociation" AS association
  JOIN "Order" AS target_order ON target_order."id" = association."orderId"
  WHERE association."courierPaymentId" IS NOT NULL
    AND association."isActive" = FALSE
    AND association."suppressAutomaticMatch" = TRUE
    AND target_order."channel" <> 'IN_STORE'
    AND NOT EXISTS (
      SELECT 1
      FROM "OrderPaymentAssociation" AS active
      WHERE active."orderId" = association."orderId"
        AND active."isActive" = TRUE
    )
), reactivated AS (
  UPDATE "OrderPaymentAssociation" AS association
  SET
    "isActive" = TRUE,
    "activeOrderId" = removable."orderId",
    "suppressAutomaticMatch" = FALSE,
    "updatedAt" = CURRENT_TIMESTAMP
  FROM removable
  WHERE association."id" = removable."id"
    AND removable.row_number = 1
  RETURNING
    association."orderId",
    association."amount",
    association."allocatedDelivery",
    association."allocatedCod",
    association."allocatedOther",
    association."allocatedDeduction",
    association."allocatedReturn"
)
UPDATE "Order" AS target_order
SET
  "settlementStatus" = 'SETTLED',
  "collectedAmount" = COALESCE(target_order."amountPaid", 0) + reactivated."amount",
  "courierDeductionDelivery" = reactivated."allocatedDelivery",
  "courierDeductionCod" = reactivated."allocatedCod",
  "courierDeductionOther" = CASE
    WHEN reactivated."allocatedOther" IS NULL AND reactivated."allocatedDeduction" = 0 THEN NULL
    ELSE COALESCE(reactivated."allocatedOther", 0) + reactivated."allocatedDeduction"
  END,
  "courierDeductionReturn" = reactivated."allocatedReturn",
  "profitLossAmount" = COALESCE(target_order."amountPaid", 0) + reactivated."amount"
    + CASE
      WHEN target_order."isExchange" = TRUE AND target_order."originalOrderId" IS NOT NULL
      THEN COALESCE(target_order."exchangeItemCost", 0)
      ELSE 0
    END
    - COALESCE(reactivated."allocatedCod", 0)
    - COALESCE(reactivated."allocatedDelivery", 0)
    - COALESCE((
      SELECT SUM(line."productCostSnapshot" * line."quantity")
      FROM "OrderLine" AS line
      WHERE line."orderId" = target_order."id"
        AND line."status" IN ('DELIVERED', 'EXCHANGED', 'EXCHANGE_PROCESSING')
        AND line."quantity" > 0
    ), 0),
  "profitLossResolved" = EXISTS (
    SELECT 1 FROM "OrderLine" AS line WHERE line."orderId" = target_order."id"
  ) AND NOT EXISTS (
    SELECT 1
    FROM "OrderLine" AS line
    WHERE line."orderId" = target_order."id"
      AND line."status" NOT IN ('DELIVERED', 'EXCHANGED', 'EXCHANGE_PROCESSING', 'CANCELLED', 'RETURNED', 'DAMAGED', 'LOST')
  ),
  "resolvedLineItemCost" = COALESCE((
    SELECT SUM(line."productCostSnapshot" * line."quantity")
    FROM "OrderLine" AS line
    WHERE line."orderId" = target_order."id"
      AND line."status" IN ('DELIVERED', 'EXCHANGED', 'EXCHANGE_PROCESSING')
      AND line."quantity" > 0
  ), 0),
  "version" = target_order."version" + 1,
  "updatedAt" = CURRENT_TIMESTAMP
FROM reactivated
WHERE target_order."id" = reactivated."orderId";

UPDATE "CourierPayment" AS payment
SET
  "matchedOrderCount" = (
    SELECT COUNT(*)::INTEGER
    FROM "OrderPaymentAssociation" AS association
    WHERE association."courierPaymentId" = payment."id"
      AND association."isActive" = TRUE
      AND association."isIncluded" = TRUE
  ),
  "removedOrderCount" = (
    SELECT COUNT(*)::INTEGER
    FROM "OrderPaymentAssociation" AS association
    WHERE association."courierPaymentId" = payment."id"
      AND association."isActive" = TRUE
      AND association."isIncluded" = FALSE
  ),
  "totalOrderCount" = COALESCE(
    payment."totalOrderCount",
    (
      SELECT COUNT(*)::INTEGER
      FROM "OrderPaymentAssociation" AS association
      WHERE association."courierPaymentId" = payment."id"
        AND association."isActive" = TRUE
    ) + COALESCE(payment."unmatchedOrderCount", 0)
  );

-- An Accounted courier payment must remain assigned to an Accounting Batch
-- because that batch supplies the required accounting period.
ALTER TABLE "CourierPayment"
  ADD CONSTRAINT "CourierPayment_accounted_requires_batch_check"
  CHECK ("accountingStatus" <> 'ACCOUNTED' OR "accountingBatchId" IS NOT NULL);
