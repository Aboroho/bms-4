import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  // The app tsconfig keeps `jsx: preserve` for Next; shared feature barrels
  // re-export ui/*.tsx, so the React plugin must compile JSX before Vite's
  // import analysis sees it (same rationale as vitest.ui.config.mts).
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // `server-only` is a Next.js marker module; in tests it resolves to an
      // empty stub so server modules can be imported directly.
      'server-only': path.resolve(__dirname, 'tests/server-only-stub.ts'),
    },
  },
  test: {
    environment: 'node',
    // Keep the default suite database-free; integration tests run only through
    // the guarded `npm run test:integration` command.
    include: ['tests/unit/**/*.test.ts'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    pool: 'forks',
    fileParallelism: false,
  },
});
