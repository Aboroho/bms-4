import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Spec 13 consolidated the migration history into one fresh baseline. The
// legacy data backfills these tests used to inspect shipped once against the
// old database and are gone; what must survive is the END STATE they produced:
// audited per-row inclusion, one active match per order, and money kept in the
// collection/charge ledger instead of aggregate allocation columns.
const baseline = readFileSync('prisma/migrations/20261001000000_first_production_baseline/migration.sql', 'utf8');
const schema = readFileSync('prisma/schema.prisma', 'utf8');

describe('courier payment inclusion end state', () => {
  it('represents legacy removals as audited exclusions without discarding their exact match', () => {
    expect(baseline).toContain('"isIncluded" BOOLEAN NOT NULL DEFAULT true');
    expect(baseline).toContain('"inclusionChangedAt" TIMESTAMPTZ(3)');
    expect(baseline).toContain('"inclusionReason" VARCHAR(500)');
    expect(baseline).toContain('"inclusionActorId" TEXT');
    expect(baseline).toContain('"inclusionActorName" VARCHAR(150)');
    expect(baseline).toContain('"suppressAutomaticMatch" BOOLEAN NOT NULL DEFAULT false');
    // The exact match stays attached: one active courier payment per order.
    expect(baseline).toContain('CREATE UNIQUE INDEX "OrderPaymentAssociation_activeOrderId_key"');
  });

  it('keeps the unmatched-detail snapshot and per-payment counters', () => {
    expect(baseline).toContain('"unmatchedRows" JSONB');
    expect(baseline).toContain('"matchedOrderCount" INTEGER');
    expect(baseline).toContain('"removedOrderCount" INTEGER');
    expect(baseline).toContain('"unmatchedOrderCount" INTEGER');
  });

  it('stores authoritative money in the OrderCollection/OrderCharge ledger', () => {
    expect(baseline).toContain('CREATE TABLE "OrderCollection"');
    expect(baseline).toContain('CREATE TABLE "OrderCharge"');
    // The association holds only the matched order balance — never a P/L.
    expect(schema).toContain('The authoritative collected/charge amounts live in OrderCollection/OrderCharge');
    // Aggregate deduction-allocation storage is gone for good.
    expect(baseline).not.toContain('"allocatedDeductions"');
    expect(baseline).not.toContain('"allocationNote"');
  });
});
