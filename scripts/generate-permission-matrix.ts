/**
 * Regenerates the permission tables in `docs/permission-matrix.md` from the
 * catalogue, so the document can never drift from the code.
 *
 *   node --import tsx scripts/generate-permission-matrix.ts
 *
 * The prose sections are kept in the markdown file; this replaces everything
 * between the generated markers.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { PERMISSIONS, type PermissionDefinition } from '../src/lib/permissions/catalogue';

const here = dirname(fileURLToPath(import.meta.url));
const docPath = join(here, '..', 'docs', 'permission-matrix.md');

const SCOPE_LABEL: Record<string, string> = {
  GLOBAL: 'global role',
  SAME_STORE: 'same store',
  ACTIVE_STORE: 'active store',
  RESOURCE_STORE: "record's store",
  ANY_AUTHORIZED_STORE: 'any assigned store',
};

function describeDependencies(permission: PermissionDefinition): string {
  const group = permission.dependencies;
  if (!group) return '—';
  const parts = group.requires.map((requirement) => `\`${requirement.key}\` (${SCOPE_LABEL[requirement.scope] ?? requirement.scope})`);
  return `${group.mode === 'allOf' ? 'all of' : 'any of'}: ${parts.join(', ')}`;
}

function tableFor(scope: 'GLOBAL' | 'STORE'): string {
  const groups = new Map<string, PermissionDefinition[]>();
  for (const permission of PERMISSIONS.filter((entry) => entry.scope === scope)) {
    groups.set(permission.group, [...(groups.get(permission.group) ?? []), permission]);
  }
  const blocks: string[] = [];
  for (const [group, permissions] of groups) {
    blocks.push(`### ${group} (${scope})\n`);
    blocks.push('| Key | Label | Risk | Access mode | Dependencies |');
    blocks.push('| --- | --- | --- | --- | --- |');
    for (const permission of permissions) {
      blocks.push(
        `| \`${permission.key}\` | ${permission.label} | ${permission.riskLevel} | ${permission.accessMode ?? '—'} | ${describeDependencies(permission)} |`,
      );
    }
    blocks.push('');
  }
  return blocks.join('\n');
}

const globalCount = PERMISSIONS.filter((permission) => permission.scope === 'GLOBAL').length;
const storeCount = PERMISSIONS.filter((permission) => permission.scope === 'STORE').length;
const elevated = PERMISSIONS.filter((permission) => permission.riskLevel === 'ELEVATED').map((permission) => `\`${permission.key}\``);
const system = PERMISSIONS.filter((permission) => permission.riskLevel === 'SYSTEM').map((permission) => `\`${permission.key}\``);

const generated = `<!-- BEGIN GENERATED: catalogue tables -->

**${PERMISSIONS.length} keys** (${globalCount} GLOBAL / ${storeCount} STORE).

ELEVATED: ${elevated.join(', ')}.

SYSTEM: ${system.join(', ') || '—'}.

${tableFor('GLOBAL')}
${tableFor('STORE')}
<!-- END GENERATED: catalogue tables -->`;

const doc = readFileSync(docPath, 'utf8');
const beginMarker = '<!-- BEGIN GENERATED: catalogue tables -->';
const endMarker = '<!-- END GENERATED: catalogue tables -->';
let next: string;
if (doc.includes(beginMarker) && doc.includes(endMarker)) {
  next = doc.slice(0, doc.indexOf(beginMarker)) + generated + doc.slice(doc.indexOf(endMarker) + endMarker.length);
} else {
  next = `${doc.trimEnd()}\n\n${generated}\n`;
}
writeFileSync(docPath, next);
console.log(`permission-matrix.md regenerated: ${PERMISSIONS.length} keys (${globalCount} GLOBAL / ${storeCount} STORE)`);
