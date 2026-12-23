import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DEFAULT_GENERATION_DATABASE_URL = 'postgresql://prisma-generate:prisma-generate@127.0.0.1:5432/prisma_generate?schema=public';
const configuredDatabaseUrl = process.env.DATABASE_URL?.trim();

if (configuredDatabaseUrl) {
  let protocol;
  try {
    protocol = new URL(configuredDatabaseUrl).protocol;
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL URL to generate Prisma Client.');
  }
  if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use PostgreSQL to generate Prisma Client.');
  }
} else {
  // Client generation reads schema metadata but does not connect to PostgreSQL.
  // Supply a valid provider URL so `npm ci` and `npm run db:generate` work
  // without runtime credentials, and so an unrelated .env.local cannot select
  // a different datasource provider.
  process.env.DATABASE_URL = DEFAULT_GENERATION_DATABASE_URL;
}

const prismaCli = fileURLToPath(new URL('../node_modules/prisma/build/index.js', import.meta.url));
const schemaEngineBinary = fileURLToPath(new URL('./schema-engine.mjs', import.meta.url));
const result = spawnSync(process.execPath, [prismaCli, 'generate'], {
  env: {
    ...process.env,
    PRISMA_CLI_QUERY_ENGINE_TYPE: process.env.PRISMA_CLI_QUERY_ENGINE_TYPE ?? 'client',
    // Prisma 7 resolves/downloads the native schema-engine binary before
    // generate; point it at the offline WASM-backed replacement instead.
    PRISMA_SCHEMA_ENGINE_BINARY: process.env.PRISMA_SCHEMA_ENGINE_BINARY ?? schemaEngineBinary,
  },
  stdio: 'inherit',
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
