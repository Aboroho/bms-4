import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(new URL('.', import.meta.url).pathname, '../..');
const feats = fs.readdirSync(path.join(root, 'src/features'));
const classify = (imports) => {
  const has = (re) => imports.some((i) => re.test(i));
  const tags = [];
  if (has(/^(react($|\/)|next($|\/)|@radix|lucide|sonner|@tanstack|recharts|react-hook-form|@hookform|cmdk|vaul|next-themes|class-variance|clsx|tailwind|jsbarcode|fflate)/)) tags.push('UI');
  if (has(/^@prisma\/client$|^@\/lib\/db/)) tags.push('DB');
  if (has(/^next\//)) tags.push('NEXT');
  if (has(/^better-auth|@\/lib\/auth/)) tags.push('AUTH');
  if (has(/^zod$/)) tags.push('ZOD');
  if (tags.length === 0) tags.push('PURE');
  return tags.join('+');
};
for (const f of feats) {
  console.log(`\n### ${f}`);
  const dir = path.join(root, 'src/features', f);
  const files = [];
  (function walk(d, rel) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (/\.(ts|tsx)$/.test(e.name)) files.push([p, r]);
    }
  })(dir, '');
  for (const [p, r] of files.sort()) {
    const txt = fs.readFileSync(p, 'utf8');
    const imports = [...txt.matchAll(/(?:from|import)\s*\(?['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const lines = txt.split('\n').length;
    console.log(`${String(lines).padStart(5)} ${classify(imports).padEnd(20)} ${r}`);
  }
}
