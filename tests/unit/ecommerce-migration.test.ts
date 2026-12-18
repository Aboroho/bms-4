import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const schema = readFileSync('prisma/schema.prisma', 'utf8');
const migration = readFileSync('prisma/migrations/20261213160000_postgresql_current_baseline/migration.sql', 'utf8');
const migrationLock = readFileSync('prisma/migrations/migration_lock.toml', 'utf8');

describe('PostgreSQL baseline migration', () => {
  it('is generated from the current Prisma schema and provides a fresh-database bootstrap', () => {
    expect(migration).toContain('Generated from prisma/schema.prisma with Prisma 6.19.3');
    expect(migrationLock).toContain('provider = "postgresql"');
    expect(schema).toContain('provider = "postgresql"');
    expect(migration).toContain('CREATE TYPE "OrderChannel" AS ENUM (\'FACEBOOK\', \'IN_STORE\', \'OTHER\', \'WEBSITE\')');
    expect(migration).toContain('"createdAt" TIMESTAMPTZ(3)');
    expect(migration).toContain('"content" BYTEA');
    expect(migration).toContain('CREATE SCHEMA IF NOT EXISTS "public"');
    expect(migration).not.toMatch(/DROP TABLE|TRUNCATE|DELETE FROM/i);
  });

  it('includes all site-scoped Ecommerce tables and the composite keys/foreign keys', () => {
    for (const table of [
      'EcommerceSite', 'EcommerceSiteConfig', 'EcommerceSiteStore', 'EcommerceSiteProduct',
      'EcommerceApiCredential', 'EcommerceCustomerAccount', 'EcommerceCustomerSession',
      'EcommerceOrder', 'EcommerceIdempotencyRecord', 'EcommerceTrackingLog',
      'EcommerceTrackingConfig', 'EcommerceTrackingEvent', 'EcommerceCart', 'EcommerceCoupon',
    ]) {
      expect(migration).toContain(`CREATE TABLE "${table}"`);
    }
    expect(migration).toContain('CONSTRAINT "EcommerceSiteStore_pkey" PRIMARY KEY ("siteId","storeId")');
    expect(migration).toContain('CONSTRAINT "EcommerceSiteProduct_pkey" PRIMARY KEY ("siteId","productId")');
    expect(migration).toContain('CONSTRAINT "EcommerceIdempotencyRecord_pkey" PRIMARY KEY ("siteId","key")');
    expect(migration).toContain('FOREIGN KEY ("accountId", "siteId") REFERENCES "EcommerceCustomerAccount"("id", "siteId")');
  });

  it('includes site-scoped payment, analytics and privacy-minimized visitor tables in the generated baseline', () => {
    for (const table of ['EcommercePaymentConfig', 'EcommerceBkashTokenBudget', 'EcommercePayment', 'EcommerceAnalyticsConfig', 'EcommerceVisitorSession']) {
      expect(migration).toContain(`CREATE TABLE "${table}"`);
    }
    expect(migration).toContain('CREATE TYPE "EcommercePaymentMethod" AS ENUM (\'COD\', \'BKASH\')');
    expect(migration).toContain('"paymentMethod" "EcommercePaymentMethod" NOT NULL DEFAULT \'COD\'');
    expect(migration).toContain('"paymentStatus" "EcommercePaymentStatus" NOT NULL DEFAULT \'UNPAID\'');
    expect(migration).toContain('FOREIGN KEY ("orderId", "siteId") REFERENCES "EcommerceOrder"("orderId", "siteId") ON DELETE RESTRICT');
    expect(migration).toContain('CREATE UNIQUE INDEX "EcommercePayment_siteId_orderId_key"');
    expect(migration).toContain('"returnOrigin" VARCHAR(500) NOT NULL');
    expect(migration).toContain('CONSTRAINT "EcommerceBkashTokenBudget_pkey" PRIMARY KEY ("applicationKeyHash","environment")');
    expect(migration).toContain('"publicTokenHash" CHAR(64)');
    expect(migration).toContain('"visitorHash" CHAR(64) NOT NULL');
    expect(migration).toContain('"sessionHash" CHAR(64) NOT NULL');
    expect(migration).not.toMatch(/DROP TABLE|TRUNCATE|DELETE FROM/i);
  });

  it('keeps Ecommerce composite primary keys identical between Prisma and SQL', () => {
    const compositeKeys = [
      { model: 'EcommerceSiteStore', fields: ['siteId', 'storeId'] },
      { model: 'EcommerceSiteProduct', fields: ['siteId', 'productId'] },
      { model: 'EcommerceIdempotencyRecord', fields: ['siteId', 'key'] },
    ];
    for (const { model, fields } of compositeKeys) {
      const modelStart = schema.indexOf(`model ${model} {`);
      const modelEnd = schema.indexOf('\n}', modelStart);
      const modelBlock = schema.slice(modelStart, modelEnd);
      expect(modelBlock).toContain(`@@id([${fields.join(', ')}])`);
      const keyColumns = fields.map((field) => `"${field}"`).join(',');
      expect(migration).toContain(`CONSTRAINT "${model}_pkey" PRIMARY KEY (${keyColumns})`);
    }
  });

  it('preserves site configuration, hashed feed tokens, tracking, cart and coupon policy', () => {
    expect(migration).toContain('"orderStoreId" TEXT');
    expect(migration).toContain('"allowLowStockOrders" BOOLEAN NOT NULL DEFAULT true');
    expect(migration).toContain('"feedTokenHash" CHAR(64)');
    expect(migration).toContain('CREATE UNIQUE INDEX "EcommerceSiteConfig_feedTokenHash_key"');
    expect(migration).toContain('"metaAccessTokenEncrypted" TEXT');
    expect(migration).toContain('CREATE UNIQUE INDEX "EcommerceTrackingEvent_siteId_platform_eventName_eventId_key"');
    expect(migration).toContain('"tokenHash" CHAR(64) NOT NULL');
    expect(migration).toContain('"usageCount" INTEGER NOT NULL DEFAULT 0');
    expect(migration).toContain('"leaseToken" VARCHAR(60)');
    expect(migration).toContain('"leaseExpiresAt" TIMESTAMPTZ(3)');
    expect(migration).toContain('CREATE INDEX "EcommerceTrackingLog_status_leaseExpiresAt_idx"');
  });

  it('retains database-only inventory, Ready Parcel and cache-outbox policies', () => {
    expect(migration).toContain('CONSTRAINT "InventoryMovement_exact_typed_line_ref" CHECK');
    expect(migration).toContain('"referenceType" = \'PURCHASE\'');
    expect(migration).toContain('"receiptLineId" IS NULL');
    expect(migration).toContain('CREATE UNIQUE INDEX "ReadyParcelBatch_one_unfinished_per_store"');
    expect(migration).toContain('WHERE "status" IN (\'IN_PROGRESS\', \'PAUSED\')');
    expect(migration).toContain('CREATE OR REPLACE FUNCTION bms_order_cache_row_trigger()');
    expect(migration).toContain('CREATE TRIGGER bms_order_cache_order');
  });

  it('keeps semicolons out of SQL line comments so the JavaScript migration adapter does not split comments into statements', () => {
    const migrationFiles = readdirSync('prisma/migrations', { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `prisma/migrations/${entry.name}/migration.sql`);
    const commentSemicolons = migrationFiles.flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, index) => {
          const commentStart = line.indexOf('--');
          return commentStart >= 0 && line.indexOf(';', commentStart) >= 0
            ? [`${file}:${index + 1}: ${line.trim()}`]
            : [];
        }),
    );
    expect(commentSemicolons).toEqual([]);
  });
});
