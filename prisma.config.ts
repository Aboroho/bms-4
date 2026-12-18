import { defineConfig } from 'prisma/config';
import { loadEnv } from './scripts/env.mjs';

loadEnv();

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is required for Prisma database operations.');
}
const protocol = new URL(connectionString).protocol;
if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
  throw new Error('DATABASE_URL must use the PostgreSQL postgresql:// or postgres:// scheme.');
}

/**
 * Keep Prisma CLI migrations on the classic native schema engine. The Prisma 6
 * JavaScript schema-engine adapter path is still experimental and can panic on
 * migrate commands. The application uses @prisma/adapter-pg independently via
 * its Prisma Client setup; application startup never applies schema changes.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  engine: 'classic',
  datasource: { url: connectionString },
});
