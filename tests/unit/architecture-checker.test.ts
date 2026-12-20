import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The architecture checker, proven against controlled fixtures.
 *
 * Fixtures live in tests/fixtures/architecture/{good,bad} as `*.ts.txt` files
 * (so typecheck, eslint and the build never see them). Each run materializes a
 * tree into a temp directory and executes scripts/check-architecture.mjs with
 * --root. The good tree must produce zero violations; the bad tree must prove
 * that every rule R1–R9 fires — including for relative imports that would
 * otherwise bypass alias-based matching.
 */

const CHECKER = join(process.cwd(), 'scripts/check-architecture.mjs');
const FIXTURES = join(process.cwd(), 'tests/fixtures/architecture');

type Violation = { file: string; rule: string; message: string };

function materialize(name: string, dest: string) {
  const src = join(FIXTURES, name);
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (entry.endsWith('.ts.txt') || entry.endsWith('.tsx.txt')) {
        const rel = full.slice(src.length + 1).replace(/\.txt$/, '');
        const out = join(dest, rel);
        cpSync(full, out);
      }
    }
  };
  walk(src);
}

function runChecker(root?: string): { violations: Violation[]; count: number } {
  const args = [CHECKER, '--json'];
  if (root) args.push('--root', root);
  // The checker exits 1 when violations exist — spawnSync keeps the JSON output.
  const result = spawnSync('node', args, { cwd: process.cwd(), encoding: 'utf8' });
  if (result.error) throw result.error;
  return JSON.parse(result.stdout) as { violations: Violation[]; count: number };
}

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe('architecture checker fixtures', () => {
  let good: string;
  let bad: string;

  beforeAll(() => {
    good = mkdtempSync(join(tmpdir(), 'arch-good-'));
    bad = mkdtempSync(join(tmpdir(), 'arch-bad-'));
    tempDirs.push(good, bad);
    materialize('good', good);
    materialize('bad', bad);
  });

  it('accepts a well-formed feature tree (no violations)', () => {
    const result = runChecker(good);
    expect(result.violations).toEqual([]);
    expect(result.count).toBe(0);
  });

  it('rejects every prohibited dependency pattern (R1–R9)', () => {
    const result = runChecker(bad);
    const rules = new Set(result.violations.map((v) => v.rule));
    const expected = [
      'R1-cross-feature', // deep import of another feature's infrastructure
      'R2-lib-feature', // lib reaching into a feature's application layer
      'R2b-app-feature', // App Router reaching into application layer
      'R3-feature-imports-app', // feature importing src/app (relative!)
      'R4-domain-purity', // domain importing the database
      'R5-ui-purity', // UI importing application (relative!) / other server barrel
      'R6-shared-exposes-server', // shared barrel re-exporting server (relative!)
      'R7-circular', // a <-> b cycle
      'R8-naming', // PascalCase file
      'R9-app-db', // App Router importing @/lib/db and @prisma/client (relative + alias)
    ];
    for (const rule of expected) expect(rules.has(rule)).toBe(true);
    // relative-import variants specifically prove normalization works
    const files = result.violations.map((v) => v.file);
    expect(files).toContain('src/app/(dashboard)/bad/relative-page.tsx');
    expect(files).toContain('src/features/demo/ui/widget.tsx');
    expect(files).toContain('src/features/demo/shared.ts');
  });

  it('keeps the real source tree clean', () => {
    const result = runChecker();
    expect(result.violations).toEqual([]);
    expect(result.count).toBe(0);
  });
});
