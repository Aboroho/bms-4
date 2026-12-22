import { defineConfig } from 'prisma/config';
import { PrismaPg } from '@prisma/adapter-pg';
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
 * The JavaScript schema engine (`schema_engine_bg.wasm`) runs migrate commands
 * through the `@prisma/adapter-pg` driver adapter instead of the native
 * `schema-engine` binary, which has to be downloaded from binaries.prisma.sh at
 * install time. Deployments that already mirror that binary may switch back to
 * `engine: 'classic'` with a `datasource` block; the generated SQL is the same.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  experimental: { adapter: true },
  engine: 'js',
  adapter: async () => new PrismaPg({ connectionString }),
});
