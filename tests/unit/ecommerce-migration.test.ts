import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const schema = readFileSync('prisma/schema.prisma', 'utf8');
const migration = readFileSync('prisma/migrations/20261213170000_ecommerce_storefronts/migration.sql', 'utf8');

describe('Ecommerce storefront migration', () => {
  it('adds the website channel without rebuilding or changing existing order policy tables', () => {
    expect(migration).toContain("ALTER TABLE `Order` MODIFY `channel` ENUM('FACEBOOK', 'IN_STORE', 'OTHER', 'WEBSITE') NOT NULL DEFAULT 'FACEBOOK';");
    expect(migration).not.toMatch(/DROP TABLE|TRUNCATE|DELETE FROM/i);
  });

  it('creates all site-scoped tables with composite primary keys and foreign keys', () => {
    for (const table of [
      'EcommerceSite', 'EcommerceSiteConfig', 'EcommerceSiteStore', 'EcommerceSiteProduct',
      'EcommerceApiCredential', 'EcommerceCustomerAccount', 'EcommerceCustomerSession',
      'EcommerceOrder', 'EcommerceIdempotencyRecord', 'EcommerceTrackingLog',
      'EcommerceCart', 'EcommerceCoupon', 'EcommerceTrackingConfig', 'EcommerceTrackingEvent',
    ]) {
      expect(migration).toContain(`CREATE TABLE \`${table}\``);
    }
    expect(migration).toContain('PRIMARY KEY (`siteId`, `storeId`)');
    expect(migration).toContain('PRIMARY KEY (`siteId`, `productId`)');
    expect(migration).toContain('PRIMARY KEY (`siteId`, `key`)');
    expect(migration).toContain('FOREIGN KEY (`accountId`, `siteId`) REFERENCES `EcommerceCustomerAccount`(`id`, `siteId`)');
  });

  it('keeps composite primary keys identical between the Prisma schema and SQL migration', () => {
    const compositeKeys = [
      { model: 'EcommerceSiteStore', table: 'EcommerceSiteStore', fields: ['siteId', 'storeId'] },
      { model: 'EcommerceSiteProduct', table: 'EcommerceSiteProduct', fields: ['siteId', 'productId'] },
      { model: 'EcommerceIdempotencyRecord', table: 'EcommerceIdempotencyRecord', fields: ['siteId', 'key'] },
    ];
    for (const { model, table, fields } of compositeKeys) {
      const modelStart = schema.indexOf(`model ${model} {`);
      const modelEnd = schema.indexOf('\n}', modelStart);
      const modelBlock = schema.slice(modelStart, modelEnd);
      expect(modelBlock).toContain(`@@id([${fields.join(', ')}])`);
      const tableStart = migration.indexOf('CREATE TABLE `' + table + '`');
      const tableEnd = migration.indexOf(') DEFAULT CHARACTER SET', tableStart);
      const tableDdl = migration.slice(tableStart, tableEnd);
      const keyColumns = fields.map((field) => '`' + field + '`').join(', ');
      expect(tableDdl).toContain(`PRIMARY KEY (${keyColumns})`);
    }
  });

  it('includes the configured order store, low-stock policy and dedicated hashed feed token', () => {
    expect(migration).toContain('`orderStoreId` VARCHAR(191) NULL');
    expect(migration).toContain('`allowLowStockOrders` BOOLEAN NOT NULL DEFAULT true');
    expect(migration).toContain('`feedTokenHash` CHAR(64) NULL');
    expect(migration).toContain('UNIQUE INDEX `uq_EcommerceSiteConfig_feedTokenHash` (`feedTokenHash`)');
    expect(migration).toContain('fk_EcommerceSiteConfig_orderStore');
    expect(migration).not.toMatch(/defaultStoreId|acceptsOrders|publishesInventory/);
  });

  it('includes tracking provider configuration/events, carts and coupons', () => {
    expect(migration).toContain('`metaAccessTokenEncrypted` TEXT NULL');
    expect(migration).toContain('UNIQUE INDEX `uq_EcommerceTrackingEvent_siteId_platform_eventName_eventId`');
    expect(migration).toContain('`tokenHash` CHAR(64) NOT NULL');
    expect(migration).toContain('`usageCount` INTEGER NOT NULL DEFAULT 0');
    expect(migration).toContain('fk_EcommerceTrackingEvent_order');
    expect(migration).toContain('fk_EcommerceCart_customerAccount');
  });

  it('includes atomic webhook-tracking lease fields and their lookup index', () => {
    expect(migration).toContain('`leaseToken` VARCHAR(60) NULL');
    expect(migration).toContain('`leaseExpiresAt` DATETIME(3) NULL');
    expect(migration).toContain('INDEX `idx_EcommerceTrackingLog_status_leaseExpiresAt` (`status`, `leaseExpiresAt`)');
  });
});
