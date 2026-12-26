#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadEnv } from './env.mjs';

loadEnv();
if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to generate or apply a development migration in production; use npm run db:migrate.');
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is required to generate and apply a development migration.');
const databaseUrl = new URL(connectionString);
if (databaseUrl.protocol !== 'postgres:' && databaseUrl.protocol !== 'postgresql:') {
  throw new Error('Development migrations require a PostgreSQL DATABASE_URL.');
}
const databaseName = decodeURIComponent(databaseUrl.pathname.replace(/^\/+/, ''));
if (/(^|[._-])(prod|production)(?:$|[._-])/i.test(databaseName)) {
  throw new Error('Refusing to run development migrations against a production-named database.');
}
const host = databaseUrl.hostname.toLowerCase().replaceAll('[', '').replaceAll(']', '');
if (!new Set(['localhost', '127.0.0.1', '::1']).has(host) && process.env.ALLOW_REMOTE_DEV_MIGRATIONS !== 'YES') {
  throw new Error('Refusing to run development migrations on a non-local database without ALLOW_REMOTE_DEV_MIGRATIONS=YES.');
}

function run(command, args, env = process.env) {
  const child = spawnSync(command, args, { stdio: 'inherit', env });
  if (child.error) throw child.error;
  return child.status ?? 1;
}

const prismaCli = fileURLToPath(new URL('../node_modules/prisma/build/index.js', import.meta.url));
const prismaEnv = {
  ...process.env,
  PRISMA_CLI_QUERY_ENGINE_TYPE: process.env.PRISMA_CLI_QUERY_ENGINE_TYPE ?? 'client',
};
process.exitCode = run(process.execPath, [prismaCli, 'migrate', 'dev', ...process.argv.slice(2)], prismaEnv);
