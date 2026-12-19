#!/usr/bin/env node
/**
 * Feature barrels + import reroute.
 *
 *   node scripts/refactor/barrels.mjs --generate
 *     Writes src/features/<f>/server.ts (server-only barrel over
 *     application/, infrastructure/, server/) and src/features/<f>/shared.ts
 *     (client-safe barrel over domain/, schemas/, and named ui/ exports).
 *
 *   node scripts/refactor/barrels.mjs --reroute
 *     Rewrites cross-feature imports of deep paths and service/engine shims to
 *     the feature's `server` or `shared` barrel (by target layer), and rewrites
 *     own-feature shim imports to the owning group path from the split
 *     manifests. Keeps `@/features/<f>/ui/**` component paths untouched
 *     (default-export components cannot travel through `export *`).
 *
 *   node scripts/refactor/barrels.mjs --check-remaining
 *     Lists leftover references to shims (dynamic imports, vi.mock, strings).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(ROOT, 'src');
const FEATURES = path.join(SRC, 'features');
const SPLITS = path.join(ROOT, 'scripts', 'refactor', 'splits');

const mode = process.argv[2];
if (!['--generate', '--reroute', '--check-remaining'].includes(mode)) {
  console.error('usage: barrels.mjs --generate | --reroute | --check-remaining');
  process.exit(2);
}

function walk(dir, exts = /\.ts$/) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p, exts));
    else if (exts.test(entry.name)) out.push(p);
  }
  return out;
}

const featureNames = fs
  .readdirSync(FEATURES, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();

// ---------------------------------------------------------------------------
// --generate
// ---------------------------------------------------------------------------
function generate() {
  for (const f of featureNames) {
    const base = path.join(FEATURES, f);
    const serverDirs = ['application', 'infrastructure', 'server'].filter((d) =>
      fs.existsSync(path.join(base, d)),
    );
    const sharedDirs = ['domain', 'schemas', 'ui'].filter((d) => fs.existsSync(path.join(base, d)));

    const serverTargets = [];
    for (const d of serverDirs) {
      for (const file of walk(path.join(base, d))) {
        const rel = './' + path.relative(base, file).replaceAll(path.sep, '/').replace(/\.ts$/, '');
        serverTargets.push(rel);
      }
    }
    const sharedTargets = [];
    for (const d of sharedDirs) {
      for (const file of walk(path.join(base, d))) {
        const rel = './' + path.relative(base, file).replaceAll(path.sep, '/').replace(/\.ts$/, '');
        sharedTargets.push(rel);
      }
    }

    if (serverTargets.length) {
      const body =
        "// Feature server barrel — server-only entry point (commands, queries,\n" +
        "// workflows, infrastructure, actions). Regenerate with scripts/refactor/barrels.mjs --generate.\n" +
        "import 'server-only';\n\n" +
        [...new Set(serverTargets)].sort().map((t) => `export * from '${t}';`).join('\n') +
        '\n';
      fs.writeFileSync(path.join(base, 'server.ts'), body);
    }
    if (sharedTargets.length) {
      const body =
        "// Feature shared barrel — client-safe contracts (domain rules, schemas,\n" +
        "// and named ui exports). Regenerate with scripts/refactor/barrels.mjs --generate.\n" +
        [...new Set(sharedTargets)].sort().map((t) => `export * from '${t}';`).join('\n') +
        '\n';
      fs.writeFileSync(path.join(base, 'shared.ts'), body);
    }
    console.log(`[barrel] ${f}: server=${serverTargets.length} shared=${sharedTargets.length}`);
  }
}

// ---------------------------------------------------------------------------
// manifests: exported name -> owning group path (or __shim__/...)
// ---------------------------------------------------------------------------
function loadManifest(feature) {
  const p = path.join(SPLITS, `${feature}.manifest.json`);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function shimReexportSource(feature, name) {
  // keepInShim names: find `export { ... name ... } from 'src'` in the shim.
  for (const shim of ['service.ts', 'engine.ts']) {
    const p = path.join(FEATURES, feature, shim);
    if (!fs.existsSync(p)) continue;
    const code = fs.readFileSync(p, 'utf8');
    const re = /export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*'([^']+)'/g;
    let m;
    while ((m = re.exec(code))) {
      const names = m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0].trim());
      if (names.includes(name)) return m[2];
    }
  }
  return null;
}

const SHIM_FILES = new Set(['service', 'engine']);

function classify(feature, rest, name, own) {
  // returns { spec, keep? } — spec null means keep the original specifier
  if (rest === 'server' || rest === 'shared') return { keep: true };
  const first = rest.split('/')[0];
  const isShim = SHIM_FILES.has(rest);

  if (isShim) {
    const manifest = loadManifest(feature);
    const target = manifest ? manifest[name] : undefined;
    if (!target) return { keep: true }; // no manifest / unknown name: leave for manual pass
    if (target.startsWith('__shim__/')) {
      const src = shimReexportSource(feature, name);
      if (src && !src.startsWith('@/features/')) return { spec: src };
      if (src) {
        // re-export from another feature path: recurse once on its rest
        const mm = /^@\/features\/([^/]+)\/(.+)$/.exec(src);
        if (mm) return classify(mm[1], mm[2], name, false);
      }
      return { keep: true };
    }
    if (own) return { spec: `@/features/${feature}/${target.replace(/\.ts$/, '')}` };
    const shared = /^(ui|domain|schemas)(\/|$)/.test(target);
    return { spec: `@/features/${feature}/${shared ? 'shared' : 'server'}` };
  }

  // deep path
  if (first === 'ui') return { keep: true }; // component paths stay direct
  if (own) return { keep: true }; // own-feature deep paths stay explicit
  if (first === 'domain' || first === 'schemas') return { spec: `@/features/${feature}/shared` };
  if (first === 'application' || first === 'infrastructure' || first === 'server')
    return { spec: `@/features/${feature}/server` };
  return { keep: true };
}

function parseNames(inner) {
  // 'a, type B, C as D' -> [{name:'a',type:false},{name:'B',type:true},{name:'C',type:false,alias:'D'}]
  return inner
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const type = /^type\s+/.test(s);
      const bare = s.replace(/^type\s+/, '');
      const asMatch = /^(.+?)\s+as\s+(.+)$/.exec(bare);
      return {
        name: asMatch ? asMatch[1].trim() : bare,
        alias: asMatch ? asMatch[2].trim() : null,
        type,
      };
    });
}

function renderNames(names) {
  return names
    .map((n) => {
      let s = n.type ? 'type ' : '';
      s += n.name;
      if (n.alias) s += ` as ${n.alias}`;
      return s;
    })
    .join(', ');
}

// ---------------------------------------------------------------------------
// --reroute
// ---------------------------------------------------------------------------
function reroute() {
  const files = [
    ...walk(SRC, /\.tsx?$/),
    ...walk(path.join(ROOT, 'tests'), /\.tsx?$/),
  ];
  let changedFiles = 0;
  let changedImports = 0;
  const problems = [];

  for (const file of files) {
    const rel = path.relative(ROOT, file).replaceAll(path.sep, '/');
    // never rewrite the barrels or the shims themselves
    if (/^src\/features\/[^/]+\/(server|shared)\.ts$/.test(rel)) continue;
    if (/^src\/features\/[^/]+\/(service|engine)\.ts$/.test(rel)) continue;
    if (/^src\/features\/inventory\/application\/(adjustments|transfers|ready-parcel|racks)\.ts$/.test(rel)) continue;

    let code = fs.readFileSync(file, 'utf8');
    const orig = code;
    const ownMatch = /^src\/features\/([^/]+)\//.exec(rel);
    const own = ownMatch ? ownMatch[1] : null;

    // static + re-export statements with braces
    const stmtRe = /(import|export)\s+(type\s+)?\{([^}]*)\}\s*from\s*'(@\/features\/[^']+)'/g;
    code = code.replace(stmtRe, (whole, kw, stmtType, inner, spec) => {
      const fm = /^@\/features\/([^/]+)\/(.+)$/.exec(spec);
      if (!fm) return whole;
      const [, feature, rest] = fm;
      const names = parseNames(inner);
      if (!names.length) return whole;

      const buckets = new Map(); // spec -> names[]
      let kept = false;
      for (const n of names) {
        const c = classify(feature, rest, n.name, own === feature);
        if (c.keep || !c.spec) {
          kept = true;
          const key = '__keep__';
          if (!buckets.has(key)) buckets.set(key, []);
          buckets.get(key).push(n);
          continue;
        }
        if (!buckets.has(c.spec)) buckets.set(c.spec, []);
        buckets.get(c.spec).push(n);
      }
      if (buckets.size === 1 && buckets.has('__keep__')) return whole;
      changedImports++;

      const statements = [];
      for (const [target, ns] of buckets) {
        const allType = Boolean(stmtType) || ns.every((n) => n.type);
        const specOut = target === '__keep__' ? spec : target;
        if (allType) statements.push(`import type { ${renderNames(ns)} } from '${specOut}';`);
        else statements.push(`import { ${renderNames(ns)} } from '${specOut}';`);
      }
      // keyword 'export' re-export forms: fall back to import when split
      if (kw === 'export' && buckets.size === 1 && !buckets.has('__keep__')) {
        const only = [...buckets.keys()][0];
        return whole.replace(`from '${spec}'`, `from '${only}'`);
      }
      if (kw === 'export') {
        problems.push(`${rel}: export-from split needed for ${spec}`);
        return whole;
      }
      void kept;
      return statements.join('\n');
    });

    // single-name imports without braces: import X from '...' (rare)
    const plainRe = /import\s+([A-Za-z_$][\w$]*)\s+from\s*'(@\/features\/[^']+)'/g;
    code = code.replace(plainRe, (whole, name, spec) => {
      problems.push(`${rel}: default/plain import '${name}' from ${spec} needs manual handling`);
      return whole;
    });

    if (code !== orig) {
      fs.writeFileSync(file, code);
      changedFiles++;
    }
  }
  console.log(`[reroute] ${changedFiles} files, ${changedImports} import statements rewritten`);
  if (problems.length) {
    console.log('[reroute] manual follow-ups:');
    for (const p of problems) console.log('  - ' + p);
  }
}

// ---------------------------------------------------------------------------
// --check-remaining
// ---------------------------------------------------------------------------
function checkRemaining() {
  const files = [...walk(SRC, /\.tsx?$/), ...walk(path.join(ROOT, 'tests'), /\.tsx?$/), ...walk(path.join(ROOT, 'scripts'), /\.(ts|mjs)$/)];
  let n = 0;
  for (const file of files) {
    const code = fs.readFileSync(file, 'utf8');
    const rel = path.relative(ROOT, file).replaceAll(path.sep, '/');
    if (/^src\/features\/[^/]+\/(service|engine)\.ts$/.test(rel)) continue;
    const re = /@\/features\/([a-z-]+)\/(service|engine)['"]/g;
    let m;
    while ((m = re.exec(code))) {
      const line = code.slice(0, m.index).split('\n').length;
      console.log(`${rel}:${line}: ${m[0]}`);
      n++;
    }
  }
  console.log(`${n} remaining shim reference(s)`);
}

if (mode === '--generate') generate();
else if (mode === '--reroute') reroute();
else checkRemaining();
