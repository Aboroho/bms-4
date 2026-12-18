import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const productionDatabase = 'bms_prod';
const connectionString = `postgresql://test:test@127.0.0.1:59998/${productionDatabase}?schema=public`;

describe('database command production-target guards', () => {
  it('development migration refuses a production-named target before connecting', () => {
    const result = spawnSync(process.execPath, ['scripts/db-migrate-dev.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'development',
        DATABASE_URL: connectionString,
      },
    });

    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    expect(result.status).not.toBe(0);
    expect(output).toContain('Refusing to run development migrations against a production-named database.');
    expect(output).not.toMatch(/ECONNREFUSED|connection timeout/i);
  });
});
