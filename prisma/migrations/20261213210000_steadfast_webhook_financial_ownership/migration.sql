ALTER TABLE "Order"
  ADD COLUMN "courierCollectedAmount" DECIMAL(14, 2);

ALTER TABLE "CourierPayment"
  ADD COLUMN "apiCharges" DECIMAL(14, 2);

ALTER TABLE "CourierConsignment"
  ADD COLUMN "trackingMessage" VARCHAR(1000),
  ADD COLUMN "webhookUpdatedAt" TIMESTAMPTZ(3);

-- Payment ID resyncs previously copied association details into order-owned
-- collection/charge projections. Keep the API detail on the association and
-- remove only the exact legacy total-collection projection when identifiable.
-- Order delivery/COD/other/return deductions had no manual editor before this
-- migration, so active courier-payment matches must not keep those API values as
-- order-owned charges (the delivery-charge editor will require an explicit value).
WITH active_payment_orders AS (
  SELECT
    association."orderId",
    association."amount",
    association."courierCollectedAmount"
  FROM "OrderPaymentAssociation" AS association
  WHERE association."isActive" = TRUE
    AND association."courierPaymentId" IS NOT NULL
)
UPDATE "Order" AS target_order
SET
  "collectedAmount" = CASE
    WHEN target_order."collectedAmount" IS NOT DISTINCT FROM (
      COALESCE(target_order."amountPaid", 0)
        + COALESCE(active_payment_orders."courierCollectedAmount", active_payment_orders."amount")
    )
      THEN COALESCE(target_order."amountPaid", 0)
    ELSE target_order."collectedAmount"
  END,
  "courierDeductionDelivery" = NULL,
  "courierDeductionCod" = NULL,
  "courierDeductionOther" = NULL,
  "courierDeductionReturn" = NULL,
  "version" = target_order."version" + 1,
  "updatedAt" = CURRENT_TIMESTAMP
FROM active_payment_orders
WHERE target_order."id" = active_payment_orders."orderId"
  AND (
    target_order."courierDeductionDelivery" IS NOT NULL
    OR target_order."courierDeductionCod" IS NOT NULL
    OR target_order."courierDeductionOther" IS NOT NULL
    OR target_order."courierDeductionReturn" IS NOT NULL
    OR (
      target_order."collectedAmount" IS NOT DISTINCT FROM (
        COALESCE(target_order."amountPaid", 0)
          + COALESCE(active_payment_orders."courierCollectedAmount", active_payment_orders."amount")
      )
      AND target_order."collectedAmount" IS DISTINCT FROM COALESCE(target_order."amountPaid", 0)
    )
  );

-- Backfill order-owned financial projections only from previously accepted
-- Steadfast webhook metadata. Payment ID API association values are deliberately
-- not copied into Order.courierCollectedAmount or Order.courierDeductionDelivery.
WITH steadfast_reports AS (
  SELECT
    consignment."orderId",
    CASE
      WHEN BTRIM(consignment."metadata"->>'reportedCodAmount') ~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
        THEN BTRIM(consignment."metadata"->>'reportedCodAmount')::DECIMAL(14, 2)
      ELSE NULL
    END AS "reportedCodAmount",
    CASE
      WHEN BTRIM(consignment."metadata"->>'reportedDeliveryCharge') ~ '^[0-9]{1,12}(\.[0-9]{1,2})?$'
        THEN BTRIM(consignment."metadata"->>'reportedDeliveryCharge')::DECIMAL(14, 2)
      ELSE NULL
    END AS "reportedDeliveryCharge"
  FROM "CourierConsignment" AS consignment
  WHERE consignment."provider" = 'steadfast'
    AND jsonb_typeof(consignment."metadata") = 'object'
), valid_reports AS (
  SELECT *
  FROM steadfast_reports
  WHERE "reportedCodAmount" IS NOT NULL OR "reportedDeliveryCharge" IS NOT NULL
)
UPDATE "Order" AS target_order
SET
  "courierCollectedAmount" = COALESCE(valid_reports."reportedCodAmount", target_order."courierCollectedAmount"),
  "collectedAmount" = CASE
    WHEN valid_reports."reportedCodAmount" IS NOT NULL
      THEN COALESCE(target_order."amountPaid", 0) + valid_reports."reportedCodAmount"
    ELSE target_order."collectedAmount"
  END,
  "courierDeductionDelivery" = COALESCE(valid_reports."reportedDeliveryCharge", target_order."courierDeductionDelivery"),
  "version" = target_order."version" + 1,
  "updatedAt" = CURRENT_TIMESTAMP
FROM valid_reports
WHERE target_order."id" = valid_reports."orderId"
  AND (
    (valid_reports."reportedCodAmount" IS NOT NULL AND (
      target_order."courierCollectedAmount" IS DISTINCT FROM valid_reports."reportedCodAmount"
      OR target_order."collectedAmount" IS DISTINCT FROM (
        COALESCE(target_order."amountPaid", 0) + valid_reports."reportedCodAmount"
      )
    ))
    OR (valid_reports."reportedDeliveryCharge" IS NOT NULL AND
      target_order."courierDeductionDelivery" IS DISTINCT FROM valid_reports."reportedDeliveryCharge")
  );

-- Preserve the latest message already stored in webhook/poll metadata for the new order-detail projection.
UPDATE "CourierConsignment"
SET "trackingMessage" = LEFT(BTRIM("metadata"->>'latestTrackingMessage'), 1000)
WHERE "trackingMessage" IS NULL
  AND jsonb_typeof("metadata") = 'object'
  AND NULLIF(BTRIM("metadata"->>'latestTrackingMessage'), '') IS NOT NULL;
