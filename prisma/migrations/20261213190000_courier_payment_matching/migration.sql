-- Preserve the last reconciliation counts while moving unmatched row details to an API-only view.
ALTER TABLE "CourierPayment"
  ADD COLUMN "matchedOrderCount" INTEGER,
  ADD COLUMN "unmatchedOrderCount" INTEGER;

UPDATE "CourierPayment" AS payment
SET
  "matchedOrderCount" = (
    SELECT COUNT(*)::INTEGER
    FROM "OrderPaymentAssociation" AS association
    WHERE association."courierPaymentId" = payment."id"
      AND association."isActive" = TRUE
  ),
  "unmatchedOrderCount" = (
    SELECT COUNT(*)::INTEGER
    FROM "CourierPaymentUnmatched" AS unmatched
    WHERE unmatched."courierPaymentId" = payment."id"
      AND unmatched."resolvedAt" IS NULL
  ),
  "totalOrderCount" = COALESCE(
    payment."totalOrderCount",
    (
      SELECT COUNT(*)::INTEGER
      FROM "OrderPaymentAssociation" AS association
      WHERE association."courierPaymentId" = payment."id"
        AND association."isActive" = TRUE
    ) + (
      SELECT COUNT(*)::INTEGER
      FROM "CourierPaymentUnmatched" AS unmatched
      WHERE unmatched."courierPaymentId" = payment."id"
        AND unmatched."resolvedAt" IS NULL
    )
  );

-- Payment detail payloads may include unmatched courier consignment data too.
UPDATE "CourierPayment" SET "rawPayload" = NULL;

-- Unmatched courier orders are shown only from the detail endpoint and are never retained in local tables.
DROP TABLE "CourierPaymentUnmatched";
