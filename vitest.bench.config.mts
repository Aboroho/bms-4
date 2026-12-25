import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/**
 * Benchmark harness runner.
 *
 * `scripts/audit/benchmark.ts` is a measurement tool, not a test: it asserts
 * nothing. It is executed through Vitest purely so it inherits the repository's
 * module aliases (`@` -> src, `server-only` -> the test stub) and TypeScript
 * handling, which a bare `tsx` run cannot provide for modules that reach the
 * shared UI barrels.
 *
 *   BENCH_DATABASE_URL=postgresql://... npx vitest run --config vitest.bench.config.mts
 */
export default defineConfig({
  // Same reason as vitest.integration.config.ts: shared feature barrels
  // re-export `ui/*.tsx` modules, so JSX must be compiled before import
  // analysis sees it.
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      'server-only': path.resolve(import.meta.dirname, 'tests/server-only-stub.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['scripts/audit/benchmark.bench.ts'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 600_000,
    hookTimeout: 600_000,
    pool: 'forks',
    fileParallelism: false,
    env: {
      DATABASE_QUERY_PROFILING: 'true',
      DATABASE_SLOW_QUERY_MS: '100000',
      // The whole point of the audit is that nothing hides behind a cache.
      DB_QUERY_CACHE_ENABLED: 'false',
      REDIS_URL: '',
    },
  },
});
