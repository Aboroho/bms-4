import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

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
    ]) {
      expect(migration).toContain(`CREATE TABLE \`${table}\``);
    }
    expect(migration).toContain('PRIMARY KEY (`siteId`, `storeId`)');
    expect(migration).toContain('PRIMARY KEY (`siteId`, `productId`)');
    expect(migration).toContain('PRIMARY KEY (`siteId`, `key`)');
    expect(migration).toContain('FOREIGN KEY (`accountId`, `siteId`) REFERENCES `EcommerceCustomerAccount`(`id`, `siteId`)');
  });

  it('includes atomic tracking-lease fields and their lookup index', () => {
    expect(migration).toContain('`leaseToken` VARCHAR(60) NULL');
    expect(migration).toContain('`leaseExpiresAt` DATETIME(3) NULL');
    expect(migration).toContain('INDEX `idx_EcommerceTrackingLog_status_leaseExpiresAt` (`status`, `leaseExpiresAt`)');
  });
});
