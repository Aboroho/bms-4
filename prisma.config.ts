import { PrismaPg } from '@prisma/adapter-pg';
import { defineConfig } from 'prisma/config';
import { loadEnv } from './scripts/env.mjs';
import { patchPrismaPgCatalogNames } from './scripts/prisma-pg-name-compat.mjs';

loadEnv();

/**
 * Prisma's JavaScript schema engine uses the same PostgreSQL driver adapter as
 * the application. Migrations run only when an operator invokes `prisma migrate dev`
 * during development or `prisma migrate deploy` for release; application startup
 * never applies schema changes.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  engine: 'js',
  experimental: { adapter: true },
  adapter: async () => {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is required for Prisma database operations.');
    }
    const protocol = new URL(connectionString).protocol;
    if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
      throw new Error('DATABASE_URL must use the PostgreSQL postgresql:// or postgres:// scheme.');
    }
    const configuredPoolSize = Number(process.env.DATABASE_POOL_SIZE ?? 5);
    const max = Number.isInteger(configuredPoolSize) && configuredPoolSize > 0 ? configuredPoolSize : 5;
    return patchPrismaPgCatalogNames(new PrismaPg({
      connectionString,
      max,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
    }));
  },
});
