-- Batches confirmed before PACKAGED became a line status already recorded the
-- order-level Packaged state. Bring their active line statuses into alignment.
-- historical inventory movements remain unchanged and are detected at dispatch.
UPDATE "OrderLine" AS line
SET "status" = 'PACKAGED'::"OrderLineStatus"
FROM "Order" AS ord
WHERE ord."id" = line."orderId"
  AND ord."status" = 'PACKAGED'::"OrderStatus"
  AND line."status" = 'READY_TO_DISPATCH'::"OrderLineStatus";
