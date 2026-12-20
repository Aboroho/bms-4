import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/**
 * Dedicated performance suite (Stage 11).
 *
 * Separate from unit/UI/integration/E2E: it runs against a disposable
 * PostgreSQL database (its name must contain "perf" or "test"), turns the query
 * profiler on so budgets can count DB round trips, and asserts query-count and
 * wall-clock budgets instead of exact milliseconds.
 *
 *   PERF_DATABASE_URL=postgresql://... npx vitest run --config vitest.perf.config.ts
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      'server-only': path.resolve(__dirname, 'tests/server-only-stub.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/perf/**/*.test.ts'],
    setupFiles: ['tests/setup.ts', 'tests/perf/setup.ts'],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    pool: 'forks',
    fileParallelism: false,
    env: {
      DATABASE_QUERY_PROFILING: 'true',
      DATABASE_SLOW_QUERY_MS: '1000',
    },
  },
});
