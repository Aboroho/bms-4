import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/**
 * PostgreSQL tests run only through the guarded `npm run test:integration`
 * command, which prepares the dedicated test database before starting Vitest.
 */
export default defineConfig({
  // The app tsconfig keeps `jsx: preserve` for Next; shared feature barrels
  // (e.g. `@/features/orders/shared`) re-export `ui/*.tsx` modules, so the React
  // plugin must compile JSX before Vite's import analysis sees it. Without it
  // every integration file that imports a shared barrel fails to load at all
  // (same rationale as vitest.config.ts and vitest.ui.config.mts).
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      'server-only': path.resolve(__dirname, 'tests/server-only-stub.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/integration/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    fileParallelism: false,
  },
});
