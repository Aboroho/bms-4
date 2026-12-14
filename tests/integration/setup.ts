import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';

/**
 * Integration tests run against a real MySQL/MariaDB database (bms_test),
 * prepared by `npm run db:test:setup` (baseline migration + production seed).
 * The seeded roles/permissions/administrator stay in place; `resetDatabase`
 * clears transactional data between suites.
 */
export function createTestClient(): PrismaClient {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required for integration tests.');
  const parsed = new URL(url);
  const adapter = new PrismaMariaDb({
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, ''),
    connectionLimit: 10,
    timezone: 'Z',
    decimalAsNumber: false,
  });
  return new PrismaClient({ adapter });
}

export const testClient = createTestClient();
