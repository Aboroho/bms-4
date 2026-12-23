import { defineConfig } from 'prisma/config';
import { loadEnv } from './scripts/env.mjs';

loadEnv();

const connectionString = process.env.DATABASE_URL;
if (connectionString) {
  const protocol = new URL(connectionString).protocol;
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use the PostgreSQL postgresql:// or postgres:// scheme.');
  }
}

/**
 * Prisma 7.x configuration.
 *
 * Migrate/introspection commands take the connection from `datasource.url`
 * (Prisma 7.x removed the `adapter`/`engine: 'js'` config keys — the migrate
 * engine is driven by the `schema-engine` binary, overridable offline via the
 * `PRISMA_SCHEMA_ENGINE_BINARY` environment variable; the npm scripts point it
 * at scripts/schema-engine.mjs, a WASM-engine-backed replacement that runs
 * through the same catalog-type-safe driver adapter stack as the app runtime).
 *
 * A missing DATABASE_URL is not rejected here so that `prisma generate` and
 * `--help` work without credentials; database commands fail with a clear
 * "Connection url is empty" error instead.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: connectionString },
});
