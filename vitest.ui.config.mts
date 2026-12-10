import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/**
 * UI tests: real components, jsdom, no database.
 *
 * The order form's create path kept "not working" while every server-side test
 * passed — the failure lived between the DOM and the server action. This config
 * exists so that gap can be driven the way a person drives it: type, click,
 * watch what the component actually calls.
 */
export default defineConfig({
  /*
   * The app's tsconfig sets `jsx: preserve` because Next compiles JSX itself, and
   * Vite honours that, so every .tsx arrives as unparseable source. The React
   * plugin compiles JSX before that setting is ever consulted.
   */
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      'server-only': path.resolve(__dirname, 'tests/server-only-stub.ts'),
    },
  },
  test: {
    environment: 'jsdom',
    include: ['tests/ui/**/*.test.tsx'],
    /*
     * Testing Library unmounts what it rendered between tests by hooking the
     * globals. Without this every render stays in the document and the next
     * test's queries find the previous test's markup instead of its own.
     */
    globals: true,
    setupFiles: ['tests/ui/setup.ts'],
    testTimeout: 20_000,
  },
});
