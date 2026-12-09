import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';

/**
 * Integration tests run against a real MySQL/MariaDB database (bms_test).
 * DATABASE_URL must point there; the schema is pushed by `npm run db:test:setup`.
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
    connectionLimit: 5,
    timezone: 'Z',
    decimalAsNumber: false,
  });
  return new PrismaClient({ adapter });
}
