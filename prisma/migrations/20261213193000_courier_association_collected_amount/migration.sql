-- Keep the courier's explicit per-consignment collection separate from the
-- system-calculated amount due to the courier. Historical rows remain unknown,
-- never backfill this field from an order balance or a COD value.
ALTER TABLE "OrderPaymentAssociation"
  ADD COLUMN "courierCollectedAmount" DECIMAL(14, 2);
