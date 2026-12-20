import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = readFileSync('prisma/migrations/20261213192000_courier_payment_inclusion_and_api_fields/migration.sql', 'utf8');
const collectionMigration = readFileSync('prisma/migrations/20261213193000_courier_association_collected_amount/migration.sql', 'utf8');
const unmatchedMigration = readFileSync('prisma/migrations/20261213200000_persist_unmatched_courier_details_remove_manual_deduction_allocation/migration.sql', 'utf8');
const ownershipMigration = readFileSync('prisma/migrations/20261213210000_steadfast_webhook_financial_ownership/migration.sql', 'utf8');

describe('courier payment inclusion migration', () => {
  it('backfills legacy removals as audited exclusions without discarding their exact match', () => {
    expect(migration).toContain('ADD COLUMN "isIncluded" BOOLEAN NOT NULL DEFAULT TRUE');
    expect(migration).toContain('"inclusionReason" = COALESCE("replacedReason", \'Previously removed from courier payment\')');
    expect(migration).toContain('"inclusionActorId" = "actorId"');
    expect(migration).toContain('"inclusionActorName" = "actorName"');
    expect(migration).toContain('ROW_NUMBER() OVER (');
    expect(migration).toContain('AND NOT EXISTS (');
    expect(migration).toContain('"isActive" = TRUE');
    expect(migration).toContain('"activeOrderId" = removable."orderId"');
  });

  it('stores only explicit per-consignment collection and leaves historical values unknown', () => {
    expect(collectionMigration).toContain('ADD COLUMN "courierCollectedAmount" DECIMAL(14, 2)');
    expect(collectionMigration).not.toContain('UPDATE "OrderPaymentAssociation"');
    expect(collectionMigration).toContain('never backfill this field from an order balance or a COD value');
  });

  it('restores the order projection for reactivated excluded matches and protects payment counts', () => {
    expect(migration).toContain('"settlementStatus" = \'SETTLED\'');
    expect(migration).toContain('"collectedAmount" = COALESCE(target_order."amountPaid", 0) + reactivated."amount"');
    expect(migration).toContain('"courierDeductionDelivery" = reactivated."allocatedDelivery"');
    expect(migration).toContain('"courierDeductionCod" = reactivated."allocatedCod"');
    expect(migration).toContain('"profitLossAmount" = COALESCE(target_order."amountPaid", 0) + reactivated."amount"');
    expect(migration).toContain('"resolvedLineItemCost" = COALESCE((');
    expect(migration).toContain('"matchedOrderCount" = (');
    expect(migration).toContain('"removedOrderCount" = (');
    expect(migration).toContain('"isIncluded" = TRUE');
    expect(migration).toContain('"isIncluded" = FALSE');
    expect(migration).toContain('"accountingStatus" <> \'ACCOUNTED\' OR "accountingBatchId" IS NOT NULL');
  });

  it('stores the latest unmatched detail snapshot and removes aggregate deduction-allocation storage', () => {
    expect(unmatchedMigration).toContain('ADD COLUMN "unmatchedRows" JSONB');
    expect(unmatchedMigration).toContain('SET "courierDeductionOther" = active_association."allocatedOther"');
    expect(unmatchedMigration).toContain('DROP COLUMN "allocatedDeductions"');
    expect(unmatchedMigration).toContain('DROP COLUMN "allocatedDeduction"');
    expect(unmatchedMigration).toContain('DROP COLUMN "allocationNote"');
    expect(unmatchedMigration).not.toContain('DROP COLUMN "allocatedDelivery"');
    expect(unmatchedMigration).not.toContain('DROP COLUMN "allocatedCod"');
  });

  it('separates order collection, payment-level API charges, and webhook tracking fields', () => {
    expect(ownershipMigration).toContain('ADD COLUMN "courierCollectedAmount" DECIMAL(14, 2)');
    expect(ownershipMigration).toContain('ADD COLUMN "apiCharges" DECIMAL(14, 2)');
    expect(ownershipMigration).toContain('ADD COLUMN "trackingMessage" VARCHAR(1000)');
    expect(ownershipMigration).toContain('ADD COLUMN "webhookUpdatedAt" TIMESTAMPTZ(3)');
    expect(ownershipMigration).toContain('metadata"->>\'latestTrackingMessage\'');
  });
});
