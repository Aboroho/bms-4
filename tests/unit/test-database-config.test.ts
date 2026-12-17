import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function configuredDatabaseUrl(path: string): string {
  const content = readFileSync(join(process.cwd(), path), 'utf8');
  const match = content.match(/^DATABASE_URL="([^"]+)"$/m);
  if (!match) throw new Error(`${path} must define a quoted DATABASE_URL`);
  return match[1];
}

describe('integration-test database configuration', () => {
  it('uses PostgreSQL test databases in both the local env and its example', () => {
    for (const path of ['.env.test', '.env.test.example']) {
      const url = new URL(configuredDatabaseUrl(path));
      expect(['postgres:', 'postgresql:']).toContain(url.protocol);
      expect(url.pathname).toMatch(/test/i);
    }
  });
});
