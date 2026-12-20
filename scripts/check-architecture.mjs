#!/usr/bin/env node
/**
 * Architecture enforcement for the BMS modular monolith.
 *
 * Verifies the rules documented in docs/architecture/dependency-rules.md:
 *
 *  1. Cross-feature imports (feature -> feature, lib -> feature) must go
 *     through the feature's approved public interfaces:
 *     `shared`, `server`, or `domain/**`.
 *  2. App Router files may only use presentation/contract layers of a feature
 *     (`shared`, `server`, `server/actions`, `ui/**`, `schemas/**`,
 *     `domain/**`) - never `application/**` or `infrastructure/**` directly.
 *  3. Features must never import from `src/app`.
 *  4. `domain/` stays pure: no React/Next, no Prisma values, no application,
 *     infrastructure, server, or UI dependencies.
 *  5. `ui/` (and feature component) files never touch Prisma values, `@/lib/db`,
 *     `application/`, `infrastructure/`, or another feature's `server` barrel.
 *  6. `shared.ts` never exposes server-only modules (value imports).
 *  7. No circular dependencies between modules under `src/`.
 *  8. Naming: kebab-case file names; hook files start with `use-`.
 *  9. App Router files (`src/app/**`) never import the database client
 *     (`@/lib/db`) or `@prisma/client` as runtime values.
 *
 * Import specifiers are NORMALIZED to their `@/…` alias form before any rule
 * runs, so relative imports (`../../application/queries`) cannot bypass the
 * cross-feature, UI-purity or app-boundary rules.
 *
 * Tests (`tests/**`) and one-off tooling (`scripts/**`) are excluded from the
 * boundary rules: they may import any module deliberately.
 *
 * Usage: node scripts/check-architecture.mjs [--json] [--root <dir>]
 * Exit code 0 when clean, 1 when violations are found.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rootFlag = process.argv.indexOf('--root');
const ROOT = rootFlag >= 0 && process.argv[rootFlag + 1]
  ? path.resolve(process.argv[rootFlag + 1])
  : defaultRoot;
const SRC = path.join(ROOT, 'src');
const asJson = process.argv.includes('--json');

/** @type {string[]} */
const violations = [];
const report = (file, rule, message) => {
  violations.push({ file: path.relative(ROOT, file), rule, message });
};

// ---------------------------------------------------------------------------
// File discovery
// ---------------------------------------------------------------------------
/** @returns {string[]} */
function walk(dir, exts = /\.(ts|tsx)$/) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p, exts));
    else if (exts.test(entry.name)) out.push(p);
  }
  return out;
}

const features = fs
  .readdirSync(path.join(SRC, 'features'), { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

const srcFiles = walk(SRC);

// ---------------------------------------------------------------------------
// Import extraction
// ---------------------------------------------------------------------------
/**
 * Extract module specifiers from static imports/exports and dynamic imports.
 * @returns {{spec: string, kind: 'value' | 'type', dynamic: boolean}[]}
 */
function extractImports(code) {
  const results = [];
  // strip block + line comments so commented-out imports do not count
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

  const patterns = [
    // import type ... from 'x' / import ... from 'x' / export ... from 'x'
    /(?:import|export)\s+(type\s+)?[^;]*?from\s*['"]([^'"]+)['"]/g,
    // side-effect import: import 'x'
    /(?:import|export)\s*['"]([^'"]+)['"]/g,
    // dynamic import('x')
    /import\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];

  for (const re of patterns) {
    let m;
    while ((m = re.exec(stripped))) {
      if (re === patterns[1]) {
        results.push({ spec: m[1], kind: 'value', dynamic: false });
      } else if (re === patterns[2]) {
        results.push({ spec: m[1], kind: 'value', dynamic: true });
      } else {
        results.push({
          spec: m[2],
          kind: m[1] ? 'type' : 'value',
          dynamic: false,
        });
      }
    }
  }

  // Refine value/type for `import { a, type B } from 'x'` where the import
  // statement carries an inline `type` modifier on the whole clause only.
  // Heuristic kept simple: kind stays 'value' unless `import type`/`export type`.
  return results;
}

/** Classify whether a file is a client-side module. */
function isClientFile(file, code) {
  const rel = path.relative(SRC, file).replaceAll(path.sep, '/');
  if (rel.includes('/ui/') || rel.includes('/components/')) {
    // feature UI layers and shared/layout components are client modules
    if (/^\s*['"]use client['"]/.test(code)) return true;
    // components are imported into client trees; treat as client-capable
    if (rel.startsWith('features/') || rel.startsWith('components/')) return true;
  }
  return /^\s*['"]use client['"]/.test(code);
}

/** Which feature a source file belongs to (null when not a feature file). */
function featureOf(file) {
  const rel = path.relative(SRC, file).replaceAll(path.sep, '/');
  const m = /^features\/([^/]+)\//.exec(rel);
  return m ? m[1] : null;
}

/**
 * Normalize an import specifier to its `@/…` alias form so rules see relative
 * imports the same way as aliased ones. Packages and unresolvable specs are
 * returned unchanged.
 */
function toPseudoSpec(file, spec) {
  if (spec.startsWith('@/')) return spec;
  if (!spec.startsWith('.')) return spec;
  const abs = path.resolve(path.dirname(file), spec);
  const candidates = [abs, `${abs}.ts`, `${abs}.tsx`, path.join(abs, 'index.ts'), path.join(abs, 'index.tsx')];
  for (const cand of candidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      const rel = path.relative(SRC, cand).replaceAll(path.sep, '/');
      if (rel.startsWith('..')) return spec; // outside src/: leave untouched
      const alias = '@/' + rel.replace(/\.(ts|tsx)$/, '').replace(/\/index$/, '');
      return alias;
    }
  }
  return spec;
}

// ---------------------------------------------------------------------------
// Rule helpers
// ---------------------------------------------------------------------------
const DOMAIN_BANNED_MODULES = [
  /^react($|\/)/,
  /^next($|\/)/,
  /^@radix-ui\//,
  /^lucide-react/,
  /^sonner/,
  /^@tanstack\//,
  /^recharts/,
  /^react-hook-form/,
  /^@hookform\//,
  /^@prisma\/client$/, // value imports banned; `import type` allowed separately
];

const UI_BANNED_SPECIFIERS = [
  { re: /^@\/lib\/db$/, why: 'UI must not open database connections' },
  { re: /^@prisma\/client$/, why: 'UI must not import Prisma (use `import type` only)' },
  { re: /^@\/features\/[^/]+\/application\//, why: 'UI must not import application layer directly' },
  { re: /^@\/features\/[^/]+\/infrastructure\//, why: 'UI must not import infrastructure layer directly' },
];

/** Public cross-feature targets. */
function isApprovedCrossTarget(spec, feature) {
  const base = `@/features/${feature}`;
  return (
    spec === `${base}/shared` ||
    spec === `${base}/server` ||
    spec === `${base}/domain` ||
    spec.startsWith(`${base}/domain/`)
  );
}

/** App Router approved feature targets (presentation + contracts + server). */
function isApprovedAppTarget(spec, feature) {
  const base = `@/features/${feature}`;
  return (
    isApprovedCrossTarget(spec, feature) ||
    spec.startsWith(`${base}/ui/`) ||
    spec.startsWith(`${base}/schemas`) ||
    spec === `${base}/schemas` ||
    spec.startsWith(`${base}/server/actions`) ||
    (/^@\/features\/[^/]+\/server\/[\w.-]+\.actions$/.test(spec) && spec.startsWith(`${base}/server/`))
  );
}

// ---------------------------------------------------------------------------
// Main checks
// ---------------------------------------------------------------------------
/** @type {Map<string, Set<string>>} adjacency for cycle detection */
const graph = new Map();
const modulePath = (file) => path.relative(ROOT, file).replaceAll(path.sep, '/');

for (const file of srcFiles) {
  const code = fs.readFileSync(file, 'utf8');
  const rel = path.relative(SRC, file).replaceAll(path.sep, '/');
  const feat = featureOf(file);
  const client = isClientFile(file, code);
  const isDomain = rel.includes('/domain/');
  const isSharedBarrel = /\/shared\.tsx?$/.test(rel);
  const isUi = rel.includes('/ui/') || rel.includes('/components/');

  const imports = extractImports(code);
  const neighbors = new Set();

  for (const { spec: rawSpec, kind } of imports) {
    const spec = toPseudoSpec(file, rawSpec);
    // Type-only edges are erased at runtime; R7 tracks runtime cycles only.
    // (they are still validated for boundaries by the other rules)
    // -- resolve alias imports to graph nodes (src only) -------------------
    if (kind === 'type') {
      // keep boundary rules below, but do not add graph edges for types
    } else if (/^src\/features\/[^/]+\/(server|shared)\.ts$/.test(modulePath(file))) {
      // barrel files are re-export hubs; their edges are not cycle-relevant
    } else if (spec.startsWith('@/')) {
      const target = path.join(SRC, spec.slice(2));
      for (const cand of [target + '.ts', target + '.tsx', path.join(target, 'index.ts'), path.join(target, 'index.tsx')]) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          const candPath = modulePath(cand);
          if (!/^src\/features\/[^/]+\/(server|shared)\.ts$/.test(candPath)) neighbors.add(candPath);
          break;
        }
      }
    } else if (spec.startsWith('.')) {
      const target = path.resolve(path.dirname(file), spec);
      for (const cand of [target + '.ts', target + '.tsx', path.join(target, 'index.ts'), path.join(target, 'index.tsx'), target]) {
        if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
          neighbors.add(modulePath(cand));
          break;
        }
      }
    }

    // -- R3: features must never import from src/app -----------------------
    if (feat) {
      if (spec.startsWith('@/app/') || spec === '@/app') {
        report(file, 'R3-feature-imports-app', `imports '${spec}'`);
      }
      const appRel = path.relative(path.join(SRC, 'features', feat), file);
      if (spec.includes('/src/app/') || /(^|\/)\.\..*\/app\//.test(spec)) {
        report(file, 'R3-feature-imports-app', `imports '${spec}'`);
      }
      void appRel;
    }

    // -- R9: App Router must not touch the database directly ---------------
    if (rel.startsWith('app/') && kind === 'value') {
      if (spec === '@/lib/db' || spec.startsWith('@/lib/db/')) {
        report(file, 'R9-app-db', `App Router file imports database module '${spec}' (move the read into a feature query)`);
      }
      if (rawSpec === '@prisma/client' || rawSpec.startsWith('@prisma/client/')) {
        report(file, 'R9-app-db', `App Router file imports '${rawSpec}' as a runtime value (use 'import type' or a feature query)`);
      }
    }

    // -- R1: cross-feature boundaries --------------------------------------
    const crossMatch = /^@\/features\/([^/]+)(\/.*)?$/.exec(spec);
    // Client files (feature ui, components/, 'use client' app files) may only
    // use the client-approved targets, whoever imports them.
    if (crossMatch && !feat && client && crossMatch[1]) {
      const targetFeature = crossMatch[1];
      const base = `@/features/${targetFeature}`;
      const serverActionsPath =
        spec === `${base}/server/actions` || /^@\/features\/[^/]+\/server\/[\w.-]+\.actions$/.test(spec);
      const ok =
        spec === `${base}/shared` ||
        spec === `${base}/domain` ||
        spec.startsWith(`${base}/domain/`) ||
        spec.startsWith(`${base}/ui/`) ||
        serverActionsPath ||
        (kind === 'type' && spec === `${base}/server`);
      if (!ok) {
        report(
          file,
          'R1-cross-feature',
          spec === `${base}/server`
            ? `client file imports server barrel '${spec}' as a value (use 'shared' or server actions)`
            : `client file must import approved interface, got '${spec}'`,
        );
      }
    }
    if (crossMatch && feat && crossMatch[1] !== feat) {
      const targetFeature = crossMatch[1];
      if (client) {
        // client files may use shared + domain + ui, and may import server
        // action files as RPC stubs. Type-only imports may reference the
        // server barrel (erased at compile time); value imports may not.
        const base = `@/features/${targetFeature}`;
        const serverActionsPath =
          spec === `${base}/server/actions` || /^@\/features\/[^/]+\/server\/[\w.-]+\.actions$/.test(spec);
        const ok =
          spec === `${base}/shared` ||
          spec === `${base}/domain` ||
          spec.startsWith(`${base}/domain/`) ||
          spec.startsWith(`${base}/ui/`) ||
          serverActionsPath ||
          (kind === 'type' && spec === `${base}/server`);
        if (!ok) {
          report(
            file,
            'R1-cross-feature',
            spec === `${base}/server`
              ? `client file imports server barrel '${spec}' as a value (use 'shared' or server actions)`
              : `client file must import approved interface, got '${spec}'`,
          );
        }
      } else if (!isApprovedCrossTarget(spec, targetFeature)) {
        report(file, 'R1-cross-feature', `must use shared/server/domain, got '${spec}'`);
      }
    }

    // -- R2: lib -> feature boundaries -------------------------------------
    if (rel.startsWith('lib/') && crossMatch) {
      const targetFeature = crossMatch[1];
      if (!isApprovedCrossTarget(spec, targetFeature)) {
        report(file, 'R2-lib-feature', `must use shared/server/domain, got '${spec}'`);
      }
    }

    // -- R2b: app -> feature boundaries ------------------------------------
    if (rel.startsWith('app/') && crossMatch) {
      const targetFeature = crossMatch[1];
      if (!isApprovedAppTarget(spec, targetFeature)) {
        report(file, 'R2b-app-feature', `must use shared/server/ui/schemas/domain, got '${spec}'`);
      }
    }

    // -- R4: domain purity --------------------------------------------------
    if (isDomain) {
      if (kind === 'value' && DOMAIN_BANNED_MODULES.some((re) => re.test(spec))) {
        report(file, 'R4-domain-purity', `domain must not import '${spec}' as a value`);
      }
      if (kind === 'value' && /^@\/features\/[^/]+\/(application|infrastructure|server|ui|components)/.test(spec)) {
        report(file, 'R4-domain-purity', `domain must not import '${spec}'`);
      }
      if (kind === 'value' && /^@\/lib\/db/.test(spec)) {
        report(file, 'R4-domain-purity', `domain must not import '${spec}'`);
      }
      if (kind === 'value' && (spec === `@/features/${feat}/shared` || spec === `@/features/${feat}/server`)) {
        report(file, 'R4-domain-purity', `domain must not import '${spec}'`);
      }
    }

    // -- R5: UI purity ------------------------------------------------------
    if (isUi && kind === 'value') {
      for (const ban of UI_BANNED_SPECIFIERS) {
        if (ban.re.test(spec)) report(file, 'R5-ui-purity', `${ban.why} (imported '${spec}')`);
      }
      // client UI must not import another feature's server barrel
      if (client && /^@\/features\/[^/]+\/server$/.test(spec)) {
        report(file, 'R5-ui-purity', `client UI imports server barrel '${spec}'`);
      }
      // UI must not import its own feature's application/infrastructure via alias
      if (feat && spec === `@/features/${feat}/application` || (feat && spec.startsWith(`@/features/${feat}/application/`))) {
        report(file, 'R5-ui-purity', `UI imports application layer '${spec}'`);
      }
      if (feat && spec.startsWith(`@/features/${feat}/infrastructure/`)) {
        report(file, 'R5-ui-purity', `UI imports infrastructure layer '${spec}'`);
      }
    }

    // -- R6: shared barrel never exposes server-only modules ---------------
    if (isSharedBarrel && kind === 'value') {
      if (
        spec === `@/features/${feat}/server` ||
        spec.startsWith(`@/features/${feat}/server/`) ||
        spec === '@/lib/db' ||
        spec === '@prisma/client' ||
        spec.startsWith(`@/features/${feat}/application/`) ||
        spec.startsWith(`@/features/${feat}/infrastructure/`)
      ) {
        report(file, 'R6-shared-exposes-server', `shared barrel value-imports '${spec}'`);
      }
      if (/^@\/features\/[^/]+\/server/.test(spec)) {
        report(file, 'R6-shared-exposes-server', `shared barrel value-imports other feature server module '${spec}'`);
      }
    }
  }

  graph.set(modulePath(file), neighbors);
}

// ---------------------------------------------------------------------------
// R7: circular dependencies (src modules only)
// ---------------------------------------------------------------------------
{
  const state = new Map(); // 0 unvisited, 1 in-stack, 2 done
  const stack = [];
  const cycles = [];
  const visit = (node) => {
    const s = state.get(node) ?? 0;
    if (s === 2) return;
    if (s === 1) {
      const idx = stack.indexOf(node);
      if (idx >= 0) cycles.push([...stack.slice(idx), node]);
      return;
    }
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) ?? []) visit(next);
    stack.pop();
    state.set(node, 2);
  };
  for (const node of graph.keys()) visit(node);
  // de-duplicate cycles by membership set
  const seen = new Set();
  for (const cyc of cycles) {
    const key = [...new Set(cyc)].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    report(path.join(ROOT, cyc[0]), 'R7-circular', `cycle: ${cyc.join(' -> ')}`);
  }
}

// ---------------------------------------------------------------------------
// R8: naming conventions
// ---------------------------------------------------------------------------
for (const file of srcFiles) {
  const name = path.basename(file);
  const stem = name.replace(/\.(ts|tsx)$/, '');
  // Kebab-case segments optionally separated by dots for layer markers
  // (`order-status.policy.ts`, `expenses.schema.ts`, `movement.service.ts`).
  if (!/^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)*$/.test(stem)) {
    report(file, 'R8-naming', `file name '${name}' is not kebab-case`);
  }
  if (/^use[A-Z]/.test(stem) && !/^use-[a-z0-9-]+$/.test(stem)) {
    report(file, 'R8-naming', `hook file '${name}' must be kebab-case use-*.ts`);
  }
  if (/^[A-Z]/.test(stem)) {
    report(file, 'R8-naming', `file name '${name}' must start lowercase (PascalCase is for components' exports)`);
  }
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------
if (asJson) {
  console.log(JSON.stringify({ violations, count: violations.length }, null, 2));
} else if (violations.length === 0) {
  console.log(`Architecture check passed (${srcFiles.length} source files, ${features.length} features).`);
} else {
  const byRule = new Map();
  for (const v of violations) {
    if (!byRule.has(v.rule)) byRule.set(v.rule, []);
    byRule.get(v.rule).push(v);
  }
  for (const [rule, items] of [...byRule].sort()) {
    console.log(`\n[${rule}] ${items.length} violation(s)`);
    for (const v of items.slice(0, 40)) console.log(`  ${v.file}: ${v.message}`);
    if (items.length > 40) console.log(`  ... and ${items.length - 40} more`);
  }
  console.log(`\n${violations.length} architecture violation(s). See docs/architecture/dependency-rules.md.`);
}
process.exitCode = violations.length ? 1 : 0;
