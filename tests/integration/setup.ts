import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

/**
 * Integration tests run against the isolated PostgreSQL database (bms_test).
 * DATABASE_URL must point there; the schema is prepared by `npm run db:test:setup`.
 */
export function createTestClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required for integration tests.');
  const protocol = new URL(connectionString).protocol;
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new Error('Integration tests require a PostgreSQL DATABASE_URL.');
  }
  const adapter = new PrismaPg({
    connectionString,
    max: 5,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  });
  return new PrismaClient({ adapter });
}
