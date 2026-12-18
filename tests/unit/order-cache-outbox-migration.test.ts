import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = join(process.cwd(), 'prisma/migrations/20261213160000_postgresql_current_baseline/migration.sql');
const migration = readFileSync(migrationPath, 'utf8');
const normalizedMigration = migration.replaceAll("''", "'");
const holdUntilLabelsMigration = readFileSync(join(process.cwd(), 'prisma/migrations/20261213180000_order_labels_hold_until/migration.sql'), 'utf8');

const triggerTables = [
  'Order',
  'Customer',
  'Store',
  'OrderLine',
  'OrderStatusHistory',
  'OrderDeliveryLog',
  'CourierConsignment',
  'CourierEvent',
  'CourierStatusOverride',
  'ReturnEntry',
  'ExchangeLink',
  'Refund',
  'OrderPaymentAssociation',
  'CourierPayment',
  'EcommerceOrder',
  'EcommerceTrackingLog',
  'EcommerceTrackingEvent',
  'EcommerceSite',
];

describe('order cache outbox migration coverage', () => {
  it('installs transaction-triggered outbox coverage for every cached relationship table', () => {
    for (const table of triggerTables) {
      expect(normalizedMigration).toMatch(new RegExp(`ON \\"${table}\\"\\s+FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger`));
    }
    expect(normalizedMigration).toContain('CREATE TABLE "OrderCacheOutbox"');
    expect(normalizedMigration).toContain('ON CONFLICT ("orderId") DO UPDATE SET');
    expect(normalizedMigration).toContain('"generation" = "OrderCacheOutbox"."generation" + 1');
    expect(normalizedMigration).toContain('SELECT NOT EXISTS (SELECT 1 FROM "Order" WHERE "id" = p_order_id)');
  });

  it('invalidates cached order details when labels are inserted, updated, or removed', () => {
    expect(holdUntilLabelsMigration).toContain('CREATE TABLE "OrderLabel"');
    expect(holdUntilLabelsMigration).toMatch(/AFTER INSERT OR UPDATE OR DELETE ON "OrderLabel"\s+FOR EACH ROW EXECUTE FUNCTION bms_order_cache_row_trigger/);
    expect(holdUntilLabelsMigration).toContain('"holdUntil" TIMESTAMPTZ(3)');
  });

  it('fans out exchange, order-line, courier-payment, customer, store, and Ecommerce-site dependencies', () => {
    expect(normalizedMigration).toContain("TG_TABLE_NAME = 'ExchangeLink'");
    expect(normalizedMigration).toContain("v_old ->> 'originalOrderId'");
    expect(normalizedMigration).toContain("v_old ->> 'exchangeOrderId'");
    expect(normalizedMigration).toContain('child."originalOrderId" IN (v_old ->> \'id\', v_new ->> \'id\')');
    expect(normalizedMigration).toContain("TG_TABLE_NAME = 'OrderLine'");
    expect(normalizedMigration).toContain('parent."originalOrderId"');
    expect(normalizedMigration).toContain('FROM "OrderPaymentAssociation" AS association');
    expect(normalizedMigration).toContain('association."courierPaymentId" IN');
    expect(normalizedMigration).toContain("TG_TABLE_NAME = 'Customer'");
    expect(normalizedMigration).toContain('WHERE "customerId" = v_id');
    expect(normalizedMigration).toContain("TG_TABLE_NAME = 'Store'");
    expect(normalizedMigration).toContain('WHERE "storeId" = v_id');
    expect(normalizedMigration).toContain("TG_TABLE_NAME = 'EcommerceSite'");
    expect(normalizedMigration).toContain('FROM "EcommerceOrder" AS ecommerce');
  });
});
