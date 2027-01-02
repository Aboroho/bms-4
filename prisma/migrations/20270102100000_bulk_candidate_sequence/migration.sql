-- Durable bulk operations: persist the canonical execution sequence per candidate (additive)
-- The canonical order sequence is Order.createdAt ASC, then Order.orderDate ASC, then Order.id ASC
-- Every durable operation now stores that position explicitly so processing claims, result pages,
-- and resumed runs all follow one shared sequence instead of candidate row timestamps or ids

ALTER TABLE "BulkOperationCandidate" ADD COLUMN "sequence" INTEGER;

-- Backfill: number the candidates of every existing operation by the canonical sequence of
-- their orders. The candidate id is a final safety tiebreaker only, since operationId plus
-- orderId is already unique. Rows whose order row has vanished (cascade deletion window)
-- keep their relative position by candidate id and remain fully functional
WITH ordered AS (
  SELECT
    c."id" AS candidate_id,
    ROW_NUMBER() OVER (
      PARTITION BY c."operationId"
      ORDER BY o."createdAt" ASC, o."orderDate" ASC, o."id" ASC, c."id" ASC
    ) AS position
  FROM "BulkOperationCandidate" c
  LEFT JOIN "Order" o ON o."id" = c."orderId"
)
UPDATE "BulkOperationCandidate"
SET "sequence" = ordered.position
FROM ordered
WHERE "BulkOperationCandidate"."id" = ordered.candidate_id;

ALTER TABLE "BulkOperationCandidate" ALTER COLUMN "sequence" SET NOT NULL;

CREATE UNIQUE INDEX "BulkOperationCandidate_operationId_sequence_key"
  ON "BulkOperationCandidate"("operationId", "sequence");
