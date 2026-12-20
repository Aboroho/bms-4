import { beforeAll } from 'vitest';

/**
 * Performance-suite guard.
 *
 * The suite truncates and re-seeds data, so it only ever talks to a disposable
 * database: the documented application port (55439) is rejected, and the
 * database name must contain "perf" or "test".
 */
beforeAll(() => {
  const url = process.env.DATABASE_URL ?? '';
  if (!url) throw new Error('Performance suite needs DATABASE_URL (or PERF_DATABASE_URL)');
  if (url.includes(':55439')) throw new Error('Performance suite refuses the documented application database on port 55439');
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!/(perf|test)/i.test(name)) {
    throw new Error(`Performance suite needs a disposable database (name contains "perf" or "test"), got "${name}"`);
  }
});
