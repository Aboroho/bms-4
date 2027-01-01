-- Forward-only, additive: engine-managed row generation for spreadsheet destinations.
-- Existing rows keep NULL (legacy one-row-per-order mode) — no data is
-- rewritten, removed, or reset — sync state, destinations, and outbox
-- rows are untouched.

-- AddNullableColumns
ALTER TABLE "OrderSpreadsheetDestination" ADD COLUMN "keyColumnIndex" INTEGER;
ALTER TABLE "OrderSpreadsheetDestination" ADD COLUMN "rowGeneration" JSONB;
