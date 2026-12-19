-- Keep only the latest unmatched courier rows for each payment.
ALTER TABLE "CourierPayment"
  ADD COLUMN "unmatchedRows" JSONB;

-- Remove only the old manual batch-deduction component from the order projection,
-- keeping any still-reported per-consignment other charge.
UPDATE "Order" AS target_order
SET "courierDeductionOther" = active_association."allocatedOther"
FROM "OrderPaymentAssociation" AS active_association
WHERE active_association."orderId" = target_order."id"
  AND active_association."isActive" = TRUE;

UPDATE "Order" AS target_order
SET "courierDeductionOther" = NULL
WHERE target_order."courierDeductionOther" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "OrderPaymentAssociation" AS active_association
    WHERE active_association."orderId" = target_order."id"
      AND active_association."isActive" = TRUE
  );

-- Manual batch-deduction allocation is no longer part of payment reconciliation.
ALTER TABLE "CourierPayment"
  DROP COLUMN "allocatedDeductions";

ALTER TABLE "OrderPaymentAssociation"
  DROP COLUMN "allocatedDeduction",
  DROP COLUMN "allocationNote";
