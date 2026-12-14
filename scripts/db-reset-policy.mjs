#!/usr/bin/env node
/**
 * Rebuilds a development database from the current schema.
 *
 * The policy change altered policy-related tables (bucket scope on balances,
 * positive movement quantities, transfer/purchase status values). Existing rows
 * in those tables have no value, so the supported procedure is a full rebuild
 * rather than a data migration.
 *
 *   node scripts/db-reset-policy.mjs --dev --confirm
 *
 * Both flags are required. `--dev` refuses to run when NODE_ENV is production,
 * and `--confirm` refuses to run by accident. The database name must also end
 * in `_dev` (or be listed in POLICY_RESET_DB explicitly) so a typo cannot point
 * this at a live database.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const args = new Set(process.argv.slice(2));

if (!args.has('--dev') || !args.has('--confirm')) {
  console.error(
    'Refusing to reset.\n\n' +
      'This drops and rebuilds a database. Run it as:\n\n' +
      '  node scripts/db-reset-policy.mjs --dev --confirm\n',
  );
  process.exit(1);
}
if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to reset: NODE_ENV=production.');
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set.');
  process.exit(1);
}
const database = new URL(url).pathname.slice(1);
const allowed = (process.env.POLICY_RESET_DB ?? '').split(',').map((value) => value.trim()).filter(Boolean);
if (!database.endsWith('_dev') && !allowed.includes(database)) {
  console.error(`Refusing to reset "${database}": the name must end in _dev or be listed in POLICY_RESET_DB.`);
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, '..');
console.log(`Rebuilding ${database} …`);
execFileSync(process.execPath, [path.join(root, 'scripts', 'db-reset.mjs'), '--dev'], {
  stdio: 'inherit',
  env: process.env,
});
execFileSync(process.execPath, [path.join(root, 'scripts', 'apply-policy-constraints.mjs')], {
  stdio: 'inherit',
  env: process.env,
});
console.log('Reset complete.');
