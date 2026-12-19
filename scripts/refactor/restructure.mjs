/**
 * Structural restructure codemod for the BMS feature modules.
 *
 * Phase A: converts relative imports inside feature files to `@/features/...`
 *          aliases (so files can move freely afterwards).
 * Phase B: rewrites every module specifier in src/, tests/, scripts/ and
 *          config files according to the mapping below (longest key first).
 * Phase C: moves the mapped files with `git mv`.
 *
 * The mapping is intentionally explicit: files not listed keep their location.
 * `service.ts`, `engine.ts` and friends stay at the feature root during this
 * pass; they are decomposed by the per-feature split scripts afterwards.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APPLY = process.argv.includes('--apply');

// ---------------------------------------------------------------------------
// Mapping: feature -> [oldSpecifierPath, newSpecifierPath] (relative to feature)
// ---------------------------------------------------------------------------
const COMMON = [
  ['components/', 'ui/components/'],
  ['actions', 'server/actions'],
  ['schemas', null], // per-feature: schemas -> schemas/<feature>.schema
];

/** @type {Record<string, Array<[string, string]>>} */
const PER_FEATURE = {
  'accounting-batches': [],
  admin: [],
  auth: [
    ['navigation', 'ui/navigation'],
    ['store-actions', 'server/store.actions'],
  ],
  catalogue: [
    ['constants', 'domain/constants'],
    ['slug', 'domain/slug'],
    ['image-inheritance', 'domain/image-inheritance'],
    ['queries', 'application/queries'],
    ['picker-actions', 'server/picker.actions'],
  ],
  courier: [],
  customers: [],
  ecommerce: [
    ['delivery-policy', 'domain/policies/delivery.policy'],
    ['store-policy', 'domain/policies/store.policy'],
    ['payment-provider', 'domain/payment-provider'],
    ['playground-catalog', 'domain/playground-catalog'],
    ['webhook-security', 'infrastructure/webhook-security'],
    ['credentials', 'infrastructure/credentials'],
    ['bkash', 'infrastructure/bkash'],
    ['tracking-client', 'ui/tracking-client'],
    ['tracking', 'infrastructure/tracking'],
    ['analytics', 'application/queries/analytics'],
    ['event-tracking', 'application/event-tracking'],
    ['payments', 'application/payments'],
    ['openapi', 'server/openapi'],
  ],
  expenses: [['types', 'domain/types']],
  financials: [['recalculation', 'application/workflows/recalculation']],
  'in-store-payments': [],
  inventory: [
    ['adjustment-actions', 'server/adjustment.actions'],
    ['rack-actions', 'server/rack.actions'],
    ['ready-parcel-actions', 'server/ready-parcel.actions'],
    ['transfer-actions', 'server/transfer.actions'],
    ['adjustment-constants', 'domain/adjustment.constants'],
    ['availability', 'domain/availability'],
    ['rack-policy', 'domain/policies/rack.policy'],
    ['ready-parcel-policy', 'domain/policies/ready-parcel.policy'],
    ['ready-parcel-schemas', 'schemas/ready-parcel.schema'],
    ['ready-parcel-types', 'domain/ready-parcel.types'],
    ['rack-schemas', 'schemas/rack.schema'],
    ['transfer-schemas', 'schemas/transfer.schema'],
    ['rack-queries', 'application/queries/rack-queries'],
    ['stock-list', 'application/queries/stock-list'],
    ['movements', 'application/queries/movements'],
    ['adjustments', 'application/adjustments'],
    ['transfers', 'application/transfers'],
    ['racks', 'application/racks'],
    ['ready-parcel', 'application/ready-parcel'],
    ['service', 'application/movement.service'],
    ['types', 'domain/types'],
  ],
  notifications: [],
  orders: [
    ['components/order-list-card-data', 'ui/view-models/order-list-card-data'],
    ['bulk', 'application/commands/order-bulk'],
    ['line-service', 'application/commands/order-lines'],
    ['hold-until', 'domain/hold-until'],
    ['order-cache-core', 'infrastructure/cache/order-cache-core'],
    ['order-cache-redis', 'infrastructure/cache/order-cache-redis'],
    ['order-cache', 'infrastructure/cache/order-cache'],
    ['order-labels', 'application/queries/order-labels'],
    ['permissions', 'domain/permissions'],
    ['picker-actions', 'server/picker.actions'],
    ['picker', 'application/queries/picker'],
    ['pricing', 'domain/pricing'],
    ['profit', 'domain/profit'],
    ['status-rules', 'domain/policies/order-status.policy'],
    ['status', 'domain/status'],
  ],
  payments: [],
  pos: [
    ['courier-invoice-selection', 'domain/courier-invoice-selection'],
    ['courier-label-layout', 'domain/courier-label-layout'],
    ['invoice-settings', 'schemas/invoice-settings.schema'],
    ['price-tag-settings', 'schemas/price-tag-settings.schema'],
    ['courier-invoice', 'application/queries/courier-invoice'],
    ['invoice', 'application/queries/invoice'],
    ['queries', 'application/queries'],
  ],
  purchases: [
    ['cost-rules', 'domain/cost-rules'],
    ['picker-actions', 'server/picker.actions'],
    ['picker', 'application/queries/picker'],
    ['status', 'domain/status'],
  ],
  reports: [
    ['catalogue', 'domain/report-catalogue'],
    ['query', 'domain/report-query'],
    ['export-jobs', 'application/export-jobs'],
    ['export', 'server/report-export'],
    ['order-profit', 'application/queries/order-profit'],
  ],
  returns: [],
  search: [['service', 'application/queries/search']],
  settings: [],
  suppliers: [],
};

/** Build the final key list for a feature: [specifierKey, replacement]. */
function rulesFor(feature) {
  const out = [];
  for (const [k, v] of COMMON) {
    if (k === 'schemas') out.push(['schemas', `schemas/${feature}.schema`]);
    else if (v !== null) out.push([k, v]);
  }
  out.push(...(PER_FEATURE[feature] ?? []));
  // longest key first so `status-rules` wins over `status`
  return out.sort((a, b) => b[0].length - a[0].length);
}

const ALL_RULES = new Map();
for (const feature of Object.keys(PER_FEATURE)) {
  ALL_RULES.set(feature, rulesFor(feature));
}

function rewriteSpec(spec) {
  const m = /^@\/features\/([^/]+)(?:\/(.*))?$/.exec(spec);
  if (!m) return spec;
  const feature = m[1];
  const rest = m[2] ?? '';
  const rules = ALL_RULES.get(feature);
  if (!rules) return spec;
  // Idempotency: a path already located under ANY rule target for this
  // feature has been mapped before - never map it again. (Without this,
  // `schemas -> schemas/<f>.schema` would re-fire on outputs of sibling
  // rules like `invoice-settings -> schemas/invoice-settings.schema`.)
  for (const [, target] of rules) {
    if (rest === target || rest.startsWith(target + '/')) return spec;
  }
  for (const [rawKey, target] of rules) {
    const key = rawKey.replace(/\/+$/, '');
    if (rest === key) return `@/features/${feature}/${target}`;
    if (rest.startsWith(key + '/')) {
      return `@/features/${feature}/${target}${rest.slice(key.length)}`;
    }
  }
  return spec;
}

// ---------------------------------------------------------------------------
// Phase A: relative -> alias inside features
// ---------------------------------------------------------------------------
function toAlias(fromFile, spec) {
  if (!spec.startsWith('.')) return spec;
  const abs = path.resolve(path.dirname(fromFile), spec);
  const rel = path.relative(path.join(ROOT, 'src'), abs).replaceAll(path.sep, '/');
  if (rel.startsWith('..')) return spec; // outside src: leave alone
  return '@/' + rel;
}

// ---------------------------------------------------------------------------
// File collection
// ---------------------------------------------------------------------------
function walk(dir, exts = /\.(ts|tsx|mts|mjs)$/) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.next' || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, exts));
    else if (exts.test(e.name)) out.push(p);
  }
  return out;
}

const codeFiles = [
  ...walk(path.join(ROOT, 'src')),
  ...walk(path.join(ROOT, 'tests')),
  ...walk(path.join(ROOT, 'scripts'), /\.(ts|mjs)$/),
  path.join(ROOT, 'vitest.config.ts'),
  path.join(ROOT, 'vitest.integration.config.ts'),
  path.join(ROOT, 'vitest.ui.config.mts'),
  path.join(ROOT, 'next.config.ts'),
  path.join(ROOT, 'tsconfig.json'),
].filter((f) => fs.existsSync(f));

// Only rewrite specifiers in real import/export positions: `from 'x'`,
// `import('x')`, side-effect `import 'x'`. Plain string literals (e.g.
// `'.length'` or route strings) must never be touched.
const SPEC_RE = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bexport\s+)(['"])([^'"]+)\2/g;

let changedFiles = 0;
let changedSpecs = 0;

for (const file of codeFiles) {
  const isFeatureFile = file.includes(`${path.sep}src${path.sep}features${path.sep}`);
  let code = fs.readFileSync(file, 'utf8');
  const orig = code;

  code = code.replace(SPEC_RE, (whole, pre, quote, spec) => {
    let next = spec;
    if (isFeatureFile && spec.startsWith('.')) next = toAlias(file, spec);
    const mapped = rewriteSpec(next);
    if (mapped !== spec) {
      changedSpecs++;
      return pre + quote + mapped + quote;
    }
    return whole;
  });

  if (code !== orig) {
    changedFiles++;
    if (APPLY) fs.writeFileSync(file, code);
  }
}

console.log(`[restructure] ${changedSpecs} specifiers in ${changedFiles} files${APPLY ? '' : ' (dry run)'}`);

// ---------------------------------------------------------------------------
// Phase D: non-import string references
//   - vi.mock('...') / vi.doMock / vi.unmock and friends take alias strings
//     in call arguments, not in import position.
//   - tests and tooling read sources by literal filesystem path.
// Both styles are rewritten with the same mapping (idempotent).
// ---------------------------------------------------------------------------
let dChanged = 0;
for (const file of codeFiles) {
  let code = fs.readFileSync(file, 'utf8');
  const orig = code;

  // alias strings anywhere: '@/features/...'
  code = code.replace(/(['"])(@\/features\/[^'"]+)\1/g, (whole, quote, spec) => {
    const mapped = rewriteSpec(spec);
    if (mapped !== spec) {
      dChanged++;
      return quote + mapped + quote;
    }
    return whole;
  });

  // filesystem paths: 'src/features/<feature>/<path>.ts(x)?'
  code = code.replace(/(['"])src\/features\/([^'"]+)\1/g, (whole, quote, p) => {
    const m = /^(.*)(\.tsx?)$/.exec(p);
    if (!m) return whole;
    const mapped = rewriteSpec(`@/features/${m[1]}`);
    if (mapped === `@/features/${m[1]}`) return whole;
    dChanged++;
    return `${quote}src/features/${mapped.replace('@/features/', '')}${m[2]}${quote}`;
  });

  if (code !== orig && APPLY) fs.writeFileSync(file, code);
}
console.log(`[restructure] ${dChanged} string references${APPLY ? '' : ' (dry run)'}`);

// ---------------------------------------------------------------------------
// Phase C: git mv
// ---------------------------------------------------------------------------
if (APPLY) {
  const moves = [];
  for (const feature of Object.keys(PER_FEATURE)) {
    const dir = path.join(ROOT, 'src/features', feature);
    if (!fs.existsSync(dir)) continue;
    const files = walk(dir, /\.(ts|tsx)$/);
    for (const file of files) {
      const rel = path.relative(dir, file).replaceAll(path.sep, '/');
      const specPath = rel.replace(/\.(ts|tsx)$/, '');
      const newSpec = rewriteSpec(`@/features/${feature}/${specPath}`);
      const oldSpec = `@/features/${feature}/${specPath}`;
      if (newSpec === oldSpec) continue;
      const newRel = newSpec.replace(`@/features/${feature}/`, '');
      const ext = path.extname(file);
      const newFile = path.join(dir, newRel + ext);
      moves.push([file, newFile]);
    }
  }
  // move deepest first so parent dirs exist
  moves.sort((a, b) => b[0].length - a[0].length);
  for (const [from, to] of moves) {
    if (from === to) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    execFileSync('git', ['mv', path.relative(ROOT, from), path.relative(ROOT, to)], { cwd: ROOT });
  }
  console.log(`[restructure] moved ${moves.length} files`);
}
