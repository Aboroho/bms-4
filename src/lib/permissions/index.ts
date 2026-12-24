/**
 * Permission catalogue entry points.
 *
 * The catalogue itself lives in `catalogue.ts` so the dependency graph, scope
 * declarations and risk levels sit in one reviewable file. This module keeps
 * the small read helpers that UI code uses.
 */

export * from './catalogue';
export * from './dependencies';

import { ALL_PERMISSION_KEYS, PERMISSIONS, permissionDefinition, type PermissionKey } from './catalogue';

/** A plain collection of permission keys, used for role rows and session data. */
export type PermissionSet = ReadonlySet<PermissionKey>;

export function permissionLabel(key: string): string {
  const definition = permissionDefinition(key);
  if (definition) return definition.label;
  // Unknown keys still render as readable words: staff read these screens.
  const words = (key.split('.').pop() ?? key).replace(/[_-]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

export function permissionGroup(key: string): string {
  return permissionDefinition(key)?.group ?? 'Other';
}

export function permissionDescription(key: string): string {
  return permissionDefinition(key)?.description ?? '';
}

export function hasPermissionIn(permissions: PermissionSet | readonly string[], key: PermissionKey): boolean {
  return 'has' in permissions ? permissions.has(key) : permissions.includes(key);
}

export function hasAnyPermissionIn(permissions: PermissionSet | readonly string[], keys: PermissionKey[]): boolean {
  return keys.some((key) => hasPermissionIn(permissions, key));
}

/**
 * Report families a user can open. Every family is a separate permission, so
 * "can view reports" is never a single boolean.
 */
export function permittedReportFamilies(permissions: PermissionSet | readonly string[]): string[] {
  return PERMISSIONS.filter((permission) => permission.group === 'Insight' && permission.key.endsWith('.view') && permission.key.startsWith('reports.') && hasPermissionIn(permissions, permission.key)).map(
    (permission) => permission.key,
  );
}

export function isReportFamilyKey(key: string): boolean {
  return key.startsWith('reports.') && key.endsWith('.view') && key !== 'reports.export';
}

export { ALL_PERMISSION_KEYS };
