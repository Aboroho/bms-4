/**
 * Split a large feature module into cohesive sub-modules.
 *
 * Usage:
 *   node scripts/refactor/split-module.mjs scripts/refactor/splits/<name>.json [--apply]
 *
 * Spec format:
 * {
 *   "feature": "catalogue",
 *   "source": "service.ts",              // relative to src/features/<feature>
 *   "groups": [
 *     { "path": "application/commands/create-product.ts", "exports": ["createProduct"] },
 *     { "path": "application/queries/product-detail.ts",  "exports": ["getProductDetail"] }
 *   ],
 *   "helpers": { "uniqueSlug": "application/commands/create-product.ts" },
 *   "keepInShim": ["recordIdempotencyResult"]
 * }
 *
 * Behaviour:
 *  - Uses the TypeScript parser to cut top-level statements out of `source`.
 *  - Each exported name must be assigned to exactly one group.
 *  - Non-exported helpers are assigned to the first group that references them
 *    (overridable via `helpers`); helpers referenced by several groups are
 *    exported and imported by the others.
 *  - Imports are distributed per group based on identifier usage; side-effect
 *    imports (e.g. `import 'server-only'`) are kept in every group.
 *  - Cross-group references become relative imports.
 *  - `source` is replaced by a re-export shim so existing importers keep
 *    working until the barrel phase reroutes them.
 *  - Files under application/, infrastructure/ and server/ get an
 *    `import 'server-only'` marker when the source had one (or always for
 *    application/infrastructure - see below).
 *
 * The script fails loudly when an exported name is unassigned or a helper
 * cannot be placed, so every decision stays explicit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APPLY = process.argv.includes('--apply');
const specPath = process.argv[2];
if (!specPath) {
  console.error('usage: split-module.mjs <spec.json> [--apply] | --exports <feature>/<source>');
  process.exit(2);
}

// --exports mode: list top-level exported names of a module (spec writing aid)
if (specPath === '--exports') {
  const target = process.argv[3];
  const abs = path.join(ROOT, 'src/features', target);
  const text = fs.readFileSync(abs, 'utf8');
  const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  for (const stmt of sf.statements) {
    const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) ?? [] : [];
    const isExport = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const el of stmt.exportClause.elements) console.log(`reexport\t${el.name.text}`);
      continue;
    }
    if (!isExport) continue;
    if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name) {
      const kind = ts.isTypeAliasDeclaration(stmt) || ts.isInterfaceDeclaration(stmt) ? 'type' : ts.isFunctionDeclaration(stmt) ? 'function' : 'other';
      const async = ts.isFunctionDeclaration(stmt) && stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ? ' async' : '';
      console.log(`${kind}\t${stmt.name.text}${async}\tL${sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1}`);
    } else if (ts.isVariableStatement(stmt)) {
      for (const d of stmt.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) console.log(`var\t${d.name.text}\tL${sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1}`);
      }
    }
  }
  process.exit(0);
}

const spec = JSON.parse(fs.readFileSync(path.resolve(ROOT, specPath), 'utf8'));
const featureDir = path.join(ROOT, 'src/features', spec.feature);
const sourcePath = path.join(featureDir, spec.source);
const sourceText = fs.readFileSync(sourcePath, 'utf8');

const sourceFile = ts.createSourceFile(
  sourcePath,
  sourceText,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TS,
);

const lineStarts = sourceFile.getLineStarts();
const lineOf = (pos) => {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (lineStarts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};

/** Leading comment lines directly attached to a statement. */
function leadingText(stmt) {
  const start = stmt.getStart(sourceFile);
  const startLine = lineOf(start);
  const lines = sourceText.split('\n');
  let first = startLine;
  while (first > 0) {
    const prev = lines[first - 1];
    if (/^\s*(\/\/|\/\*|\*|\*\/)/.test(prev)) first--;
    else break;
  }
  return lines.slice(first, startLine).join('\n');
}

function stmtText(stmt) {
  const lead = leadingText(stmt);
  const body = sourceText.slice(stmt.getStart(sourceFile), stmt.end);
  return lead ? `${lead}\n${body}` : body;
}

// ---------------------------------------------------------------------------
// Inventory top-level statements
// ---------------------------------------------------------------------------
/** @type {{stmt: any, kind: string, text: string, exported: string[], exportedKinds: Record<string,string>, defined: string[]}[]} */
const items = [];
const importDecls = [];

for (const stmt of sourceFile.statements) {
  const text = stmtText(stmt);
  if (ts.isImportDeclaration(stmt)) {
    importDecls.push({ stmt, text });
    continue;
  }
  const exported = [];
  const exportedKinds = {};

  const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) ?? [] : [];
  const isExport = mods.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

  if (ts.isExportDeclaration(stmt) && !stmt.exportClause === false && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
    for (const el of stmt.exportClause.elements) {
      exported.push(el.name.text);
      exportedKinds[el.name.text] = 'unknown';
    }
    if (stmt.moduleSpecifier) {
      // re-export from another module: treat as a keeper candidate
      items.push({ stmt, kind: 'reexport', text, exported, exportedKinds, defined: [], moduleSpecifier: stmt.moduleSpecifier.text });
      continue;
    }
  } else if (ts.isExportAssignment(stmt)) {
    console.error('export default is not supported');
    process.exit(1);
  }

  let kind = 'other';
  let definedNames = [];
  if (ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt)) {
    kind = ts.isFunctionDeclaration(stmt) ? 'function'
      : ts.isClassDeclaration(stmt) ? 'class'
      : ts.isInterfaceDeclaration(stmt) ? 'interface'
      : ts.isTypeAliasDeclaration(stmt) ? 'type'
      : 'enum';
    if (stmt.name) definedNames = [stmt.name.text];
  } else if (ts.isVariableStatement(stmt)) {
    kind = 'variable';
    for (const d of stmt.declarationList.declarations) {
      const collect = (name) => {
        if (ts.isIdentifier(name)) definedNames.push(name.text);
        else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
          for (const b of name.elements) if (b.name && ts.isIdentifier(b.name)) definedNames.push(b.name.text);
        }
      };
      collect(d.name);
    }
  } else if (ts.isModuleDeclaration(stmt)) {
    kind = 'module';
  }

  if (isExport && definedNames.length && !ts.isExportDeclaration(stmt)) {
    for (const n of definedNames) {
      exported.push(n);
      exportedKinds[n] = kind === 'type' || kind === 'interface' ? 'type' : kind === 'variable' ? 'unknown' : kind;
    }
  }
  if (!isExport && definedNames.length && !ts.isExportDeclaration(stmt)) {
    // plain helper - remember its type for `export` promotion later
    kind = kind; // defined kind already set
  }

  items.push({ stmt, kind, text, exported, exportedKinds, defined: definedNames, isExport });
}

// ---------------------------------------------------------------------------
// Assign groups
// ---------------------------------------------------------------------------
const groups = spec.groups.map((g) => ({ ...g, stmts: [], imports: [] }));
const nameToGroup = new Map();
for (const g of groups) {
  for (const name of g.exports) {
    if (nameToGroup.has(name)) {
      console.error(`duplicate export assignment: ${name}`);
      process.exit(1);
    }
    nameToGroup.set(name, g.path);
  }
}
const keepInShim = new Set(spec.keepInShim ?? []);
const helperOverride = spec.helpers ?? {};

function promoteExport(text) {
  const declLine = text.split('\n').find((l) => /^(async )?(function|const|let|var|class|type|interface|enum|abstract)\b/.test(l)) ?? '';
  if (/^export\b/.test(declLine)) return text;
  return text.replace(
    /^((?:async )?(?:function|const|let|var|class|type|interface|enum|abstract)\b)/m,
    'export $1',
  );
}

const unassigned = [];
let helperItems = [];
for (const item of items) {
  if (item.kind === 'reexport') {
    const targets = item.exported.filter((n) => keepInShim.has(n));
    if (targets.length === item.exported.length) continue; // fully kept in shim
    unassigned.push(`re-export ${item.exported.join(',')} (partially keepInShim)`);
    continue;
  }
  if (item.exported.length) {
    for (const name of item.exported) {
      if (keepInShim.has(name)) continue;
      const g = nameToGroup.get(name);
      if (!g) {
        unassigned.push(`export ${name} (${item.kind})`);
        continue;
      }
      const group = groups.find((x) => x.path === g);
      if (!group.stmts.includes(item)) group.stmts.push(item);
    }
    continue;
  }
  if (item.kind === 'other' || item.kind === 'module') {
    groups[0].stmts.push(item);
    continue;
  }
  helperItems.push(item);
}

if (unassigned.length) {
  console.error('unassigned statements:');
  for (const u of unassigned) console.error('  - ' + u);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Forced placement of non-exported statements (`include` in the spec): pin a
// helper into a specific group and promote it so other groups can import it.
// ---------------------------------------------------------------------------
for (const g of groups) {
  for (const name of g.include ?? []) {
    const idx = helperItems.findIndex((i) => i.defined.includes(name));
    if (idx === -1) {
      const known = items.find((i) => i.defined.includes(name));
      console.error(known ? `include '${name}' is not assignable (kind=${known.kind}); use group exports` : `include '${name}' not found`);
      process.exit(1);
    }
    const [item] = helperItems.splice(idx, 1);
    item.text = promoteExport(item.text);
    item.exported.push(name);
    item.exportedKinds[name] = item.kind;
    item.promoted = true;
    if (!g.stmts.includes(item)) g.stmts.push(item);
    g.exports.push(name);
    nameToGroup.set(name, g.path);
  }
}

// ---------------------------------------------------------------------------
// Helper placement (reference-graph fixpoint).
//
// groupSet(H) = every group whose statements reference H, propagated through
// helper->helper references. This is order-independent: a helper used only by
// other helpers still ends up in the groups that (transitively) need it.
// A helper lands in the first group of its set (spec order); sets spanning
// several groups promote it to an export so the others can import it.
// Explicit `helpers` overrides pin the home group.
// ---------------------------------------------------------------------------

const helperByName = new Map(helperItems.map((i) => [i.defined[0], i]));
const groupSet = new Map(helperItems.map((i) => [i.defined[0], new Set()]));

// Seed from already-placed (exported) statements.
for (const g of groups) {
  for (const s of g.stmts) {
    for (const [name, set] of groupSet) {
      if (s === helperByName.get(name)) continue;
      if (new RegExp(`\\b${name}\\b`).test(s.text)) set.add(g);
    }
  }
}
// Propagate through helper -> helper references until stable.
for (let i = 0; i < helperItems.length + 2; i++) {
  let changed = false;
  for (const h of helperItems) {
    const hName = h.defined[0];
    for (const k of helperItems) {
      if (k === h) continue;
      if (!new RegExp(`\\b${hName}\\b`).test(k.text)) continue;
      for (const g of groupSet.get(k.defined[0])) {
        if (!groupSet.get(hName).has(g)) {
          groupSet.get(hName).add(g);
          changed = true;
        }
      }
    }
  }
  if (!changed) break;
}

// Assign each helper to its home group; promote to exported when needed.
for (const item of helperItems) {
  const name = item.defined[0];
  const set = groupSet.get(name);
  const explicit = helperOverride[name];
  let home;
  if (explicit) {
    home = groups.find((g) => g.path === explicit);
    if (!home) {
      console.error(`helper override for ${name} points at unknown group ${explicit}`);
      process.exit(1);
    }
  } else {
    home = groups.find((g) => set.has(g)) ?? groups[0];
  }
  home.stmts.push(item);
  const neededElsewhere = [...set].some((g) => g !== home);
  if (neededElsewhere) {
    item.text = promoteExport(item.text);
    item.promoted = true;
    item.isExport = true;
    nameToGroup.set(name, home.path);
    if (!home.exports.includes(name)) home.exports.push(name);
    item.exportedKinds[name] = item.kind === 'type' || item.kind === 'interface' ? 'type' : item.kind === 'function' || item.kind === 'class' || item.kind === 'enum' ? item.kind : 'unknown';
  }
}

// ---------------------------------------------------------------------------
// Distribute imports
// ---------------------------------------------------------------------------
function importSpecifiers(decl) {
  const clause = decl.importClause;
  if (!clause) return null; // side-effect
  const out = [];
  if (clause.name) out.push({ text: clause.name.text, typeOnly: clause.isTypeOnly === true, kind: 'default' });
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamedImports(bindings)) {
    for (const el of bindings.elements) {
      const local = el.name.text;
      const original = el.propertyName ? el.propertyName.text : el.name.text;
      out.push({
        local,
        original,
        typeOnly: clause.isTypeOnly === true || el.isTypeOnly === true,
        kind: 'named',
      });
    }
  } else if (bindings && ts.isNamespaceImport(bindings)) {
    out.push({ text: bindings.name.text, typeOnly: clause.isTypeOnly === true, kind: 'namespace' });
  }
  return out;
}

function renderImport(decl, keep) {
  const clause = decl.importClause;
  const modPath = decl.moduleSpecifier.text;
  if (!clause) return `import '${modPath}';`;
  const parts = [];
  if (clause.name && keep.has(clause.name.text)) parts.push(clause.name.text);
  const bindings = clause.namedBindings;
  if (bindings && ts.isNamedImports(bindings)) {
    const els = bindings.elements.filter((el) => keep.has(el.name.text));
    if (els.length) {
      const inner = els
        .map((el) => {
          const original = el.propertyName ? el.propertyName.text : el.name.text;
          const alias = el.propertyName ? ` as ${el.name.text}` : '';
          const t = el.isTypeOnly ? 'type ' : '';
          return `${t}${original}${alias}`;
        })
        .join(', ');
      parts.push(`{ ${inner} }`);
    }
  } else if (bindings && ts.isNamespaceImport(bindings) && keep.has(bindings.name.text)) {
    parts.push(`* as ${bindings.name.text}`);
  }
  if (!parts.length) return null;
  const typeOnly = clause.isTypeOnly && !clause.name && !(bindings && ts.isNamedImports(bindings) && bindings.elements.some((e) => !e.isTypeOnly));
  // `import type` only when the whole clause is type-only and we keep no values
  const prefix = clause.isTypeOnly ? 'import type ' : 'import ';
  void typeOnly;
  return `${prefix}${parts.join(', ')} from '${modPath}';`;
}

// Strip comments before identifier scanning so doc-comment mentions do not
// keep unused imports alive.
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

// Identifier-use test that ignores comments and object/type property keys
// (`money: true`, `money?: boolean`) so property-name matches don't force
// unused imports.
function mentions(text, name) {
  let t = stripComments(text);
  t = t.replace(new RegExp(`[{,]\\s*${name}\\s*:\\??`, 'g'), ' ');
  t = t.replace(new RegExp(`^\\s*${name}\\s*:\\??`, 'gm'), ' ');
  return new RegExp(`\\b${name}\\b`).test(t);
}

// Figure out which specifiers each group needs (based on the final statement
// assignment, which is already done).
for (const decl of importDecls) {
  const specifiers = importSpecifiers(decl.stmt);
  if (!specifiers) {
    // side-effect import: every group
    for (const g of groups) g.imports.push({ decl, keep: null, text: decl.text });
    continue;
  }
  const keptBy = new Map(); // group -> Set(local names)
  for (const spec of specifiers) {
    const local = spec.kind === 'named' ? spec.local : spec.text;
    const users = groups.filter((g) => mentions(g.stmts.map((s) => s.text).join("\n"), local));
    if (users.length === 0) {
      console.log(`  (dropped unused import '${local}' from ${decl.stmt.moduleSpecifier.text})`);
      continue;
    }
    for (const g of users) {
      if (!keptBy.has(g)) keptBy.set(g, new Set());
      keptBy.get(g).add(local);
    }
  }
  for (const [g, keep] of keptBy) {
    const text = renderImport(decl.stmt, keep);
    if (text) g.imports.push({ decl, keep, text });
  }
}

// ---------------------------------------------------------------------------
// Cross-group imports
// ---------------------------------------------------------------------------
const kindByName = new Map();
for (const item of items) for (const [n, k] of Object.entries(item.exportedKinds)) kindByName.set(n, k);

function relImport(fromPath, toPath) {
  const fromDir = path.dirname(fromPath);
  let rel = path.relative(fromDir, toPath).replaceAll(path.sep, '/');
  if (!rel.startsWith('.')) rel = './' + rel;
  return rel.replace(/\.tsx?$/, '');
}

for (const g of groups) {
  const text = stripComments(g.stmts.map((s) => s.text).join("\n"));
  const wanted = new Map(); // name -> group path
  for (const [name, targetPath] of nameToGroup) {
    if (targetPath === g.path) continue;
    if (keepInShim.has(name)) continue;
    if (!mentions(text, name)) continue;
    // skip when locally defined/imported already
    const locallyDefined = g.stmts.some((s) => s.defined.includes(name));
    if (locallyDefined) continue;
    wanted.set(name, targetPath);
  }
  const byTarget = new Map();
  for (const [name, target] of wanted) {
    if (!byTarget.has(target)) byTarget.set(target, []);
    byTarget.get(target).push(name);
  }
  for (const [target, names] of byTarget) {
    const typeOnly = names.every((n) => kindByName.get(n) === 'type');
    const inner = names
      .sort()
      .map((n) => (kindByName.get(n) === 'unknown' ? `type ${n}` : n))
      .join(', ');
    // `unknown` kinds (variable exports of unclear type): import with inline
    // `type` only when the group never uses them as values - keep simple:
    const useType = typeOnly ? 'import type' : 'import';
    void inner;
    const list = names
      .sort()
      .map((n) => {
        const k = kindByName.get(n);
        if (k === 'type') return n; // handled by import type when all-type
        return n;
      })
      .join(', ');
    const finalInner = typeOnly ? list : list;
    g.imports.push({
      text: `${useType} { ${finalInner} } from '${relImport(g.path, target)}';`,
      synthetic: true,
    });
  }
}

// ---------------------------------------------------------------------------
// Emit files
// ---------------------------------------------------------------------------
const serverOnly = sourceText.includes("import 'server-only'");
const out = [];
for (const g of groups) {
  const abs = path.join(featureDir, g.path);
  const needsServerOnly =
    serverOnly || g.path.startsWith('application/') || g.path.startsWith('infrastructure/') || g.path.startsWith('server/');
  const seen = new Set();
  const importLines = [];
  if (needsServerOnly) {
    seen.add("import 'server-only';");
    importLines.push("import 'server-only';");
  }
  for (const imp of g.imports) {
    if (seen.has(imp.text)) continue;
    seen.add(imp.text);
    importLines.push(imp.text);
  }
  const body = g.stmts.map((s) => s.text).join('\n\n');
  const content = `${importLines.join('\n')}\n\n${body}\n`;
  out.push({ path: abs, content, group: g });
}

// shim
const shimLines = [
  `/**`,
  ` * Compatibility shim for the ${spec.feature} module split.`,
  ` *`,
  ` * All use cases moved into application/, infrastructure/ and domain/; this`,
  ` * file re-exports them so existing importers keep working until they are`,
  ` * rerouted to the feature's approved public interfaces (shared/server).`,
  ` * Remove once nothing imports this path any more.`,
  ` */`,
];
// shim re-export paths are relative to the SHIM's own directory (the source
// may live at the feature root or inside application/).
const shimDir = path.dirname(spec.source);
for (const g of groups) {
  let rel = path.relative(shimDir, g.path).replaceAll(path.sep, '/').replace(/\.tsx?$/, '');
  if (!rel.startsWith('.')) rel = './' + rel;
  shimLines.push(`export * from '${rel}';`);
}
for (const item of items) {
  if (item.kind === 'reexport') {
    const kept = item.exported.filter((n) => keepInShim.has(n));
    if (kept.length) {
      if (!item.moduleSpecifier) {
        console.error(`keepInShim: re-export of ${kept.join(',')} has no module specifier - add explicit 'keeps' instead`);
        process.exit(1);
      }
      shimLines.push(`export { ${kept.join(', ')} } from '${item.moduleSpecifier}';`);
    }
  }
}
const shimContent = `${shimLines.join('\n')}\n`;

console.log(`[split] ${spec.feature}/${spec.source}: ${groups.length} groups, ${items.length} top-level statements`);
for (const o of out) {
  console.log(`  -> ${path.relative(ROOT, o.path)} (${o.group.stmts.length} stmts, ${o.group.imports.length} imports)`);
}
console.log(`  -> shim: ${spec.source}`);

if (APPLY) {
  for (const o of out) {
    fs.mkdirSync(path.dirname(o.path), { recursive: true });
    fs.writeFileSync(o.path, o.content);
  }
  fs.writeFileSync(sourcePath, shimContent);
  // Manifest: exported name -> owning module (used by the reroute phase to
  // rewrite remaining importers of this source without going through shims).
  const manifest = {};
  for (const g of groups) for (const name of g.exports) manifest[name] = g.path;
  for (const name of keepInShim) manifest[name] = `__shim__/${spec.source}`;
  const manifestPath = path.join(ROOT, 'scripts/refactor/splits', `${spec.feature}.manifest.json`);
  const existing = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};
  fs.writeFileSync(manifestPath, JSON.stringify({ ...existing, ...manifest }, null, 2) + '\n');
  console.log(`[split] written (manifest: ${path.relative(ROOT, manifestPath)})`);
}
