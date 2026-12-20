#!/usr/bin/env node
/**
 * Runs the performance suite against a disposable database.
 *
 *   PERF_DATABASE_URL=postgresql://... node scripts/perf/run.mjs
 *
 * The suite truncates tables, so the guard in tests/perf/setup.ts refuses
 * anything that is not clearly a test/perf database.
 */
import { spawnSync } from 'node:child_process';
import { assertDisposableDatabase } from './guard.mjs';

const url = process.env.PERF_DATABASE_URL;
assertDisposableDatabase(url, 'PERF_DATABASE_URL');
const result = spawnSync('npx', ['vitest', 'run', '--config', 'vitest.perf.config.ts'], {
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: url },
});
process.exit(result.status ?? 1);
