/**
 * Dependency-aware permission selection model for the Role Editor (spec 5).
 *
 * The editor keeps two distinct things apart at all times:
 *
 *   • **Direct permissions** — what the administrator explicitly ticked. Only
 *     these are persisted to `RolePermission`.
 *   • **Effective permissions** — the direct selections plus every prerequisite
 *     the catalogue says they require automatically, transitively.
 *
 * The model is pure and client-safe so the browser and the server run the same
 * arithmetic; the server still re-derives everything authoritatively and never
 * trusts what this file computed.
 *
 * Rules encoded here:
 *   1. Selecting A includes the prerequisites A declares (`allOf`).
 *   2. An automatically included permission is checked and locked, and it names
 *      the permissions that required it.
 *   3. Deselecting A recalculates the whole closure.
 *   4. A dependency is released only when no remaining direct permission needs
 *      it **and** it was not independently selected.
 *   5. When several permissions need B, B stays until every one of them is gone.
 *   6. If B was directly selected before anything required it, it keeps its
 *      direct status and survives the removal of its dependants.
 *   7. `anyOf` groups are never granted wholesale: the administrator picks one
 *      alternative, and that pick is tracked against the permission that needed
 *      it, separately from the direct grants.
 *   8. A role never gains a permission from the other scope. Cross-scope
 *      prerequisites are surfaced as external requirements instead.
 */

import {
  expandGrants,
  isKnownPermission,
  permissionLabel,
  permissionScope,
  splitAnyOfAlternatives,
  type DependencyChoices,
  type PermissionKey,
  type RoleScope,
} from '@/lib/permissions';

export type SelectionState = {
  /** Explicit administrator selections. The only thing that is persisted. */
  direct: PermissionKey[];
  /** Administrator's single pick per `anyOf` group: permission key → chosen alternative. */
  choices: Record<string, PermissionKey>;
};

export type SelectionModel = SelectionState & {
  roleScope: RoleScope;
  /** Direct selections plus every automatically included same-scope prerequisite. */
  effective: PermissionKey[];
  /** Automatically included keys, each with the permissions that require it. */
  automatic: Array<{ key: PermissionKey; requiredBy: PermissionKey[] }>;
  /** Same key → the labels of its dependants, ready for the UI. */
  requiredByLabel: Record<string, string>;
  /** Cross-scope prerequisites this role cannot grant itself. */
  external: Array<{ requiredBy: PermissionKey; key: PermissionKey; scope: RoleScope; label: string; requiredByLabel: string }>;
  /** `anyOf` groups that still need the administrator to choose one prerequisite. */
  pendingChoices: Array<{ key: PermissionKey; label: string; alternatives: Array<{ key: PermissionKey; label: string; description: string }> }>;
  /** Choices still in use, i.e. the ones that will be persisted. */
  usedChoices: Record<string, PermissionKey>;
  isDirect: (key: PermissionKey) => boolean;
  isAutomatic: (key: PermissionKey) => boolean;
  isEffective: (key: PermissionKey) => boolean;
  requiredByOf: (key: PermissionKey) => PermissionKey[];
};

function normaliseDirect(keys: readonly string[], roleScope: RoleScope): PermissionKey[] {
  const out: PermissionKey[] = [];
  const seen = new Set<PermissionKey>();
  for (const key of keys) {
    if (!isKnownPermission(key)) continue;
    if (permissionScope(key) !== roleScope) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function normaliseChoices(choices: Record<string, string> | undefined, roleScope: RoleScope): Record<string, PermissionKey> {
  const out: Record<string, PermissionKey> = {};
  for (const [permissionKey, chosenKey] of Object.entries(choices ?? {})) {
    if (!isKnownPermission(permissionKey) || !isKnownPermission(chosenKey)) continue;
    if (permissionScope(permissionKey) !== roleScope) continue;
    out[permissionKey] = chosenKey;
  }
  return out;
}

/** Builds the full dependency model for the current selection. */
export function buildSelectionModel(
  state: { direct: readonly string[]; choices?: Record<string, string> },
  roleScope: RoleScope,
): SelectionModel {
  const direct = normaliseDirect(state.direct, roleScope);
  const choices = normaliseChoices(state.choices, roleScope);
  const expansion = expandGrants(direct, roleScope, choices as DependencyChoices);
  const directSet = new Set(expansion.direct);
  const effectiveSet = new Set(expansion.effective);
  const automaticByKey = new Map(expansion.automatic.map((entry) => [entry.key, entry.requiredBy]));

  const requiredByLabel: Record<string, string> = {};
  for (const [key, sources] of Object.entries(expansion.requiredBy)) {
    requiredByLabel[key] = sources.map((source) => permissionLabel(source)).join(', ');
  }

  const external = expansion.external.map((entry) => {
    const key = entry.requirement.key;
    const scope = permissionScope(key);
    return {
      requiredBy: entry.requiredBy,
      key,
      scope,
      label: permissionLabel(key),
      requiredByLabel: permissionLabel(entry.requiredBy),
    };
  });

  const pendingChoices = expansion.unsatisfiedAnyOf
    .filter((entry) => entry.needsChoice)
    .map((entry) => ({
      key: entry.key,
      label: permissionLabel(entry.key),
      alternatives: entry.eligible.map((requirement) => ({
        key: requirement.key,
        label: permissionLabel(requirement.key),
        description: '',
      })),
    }));

  return {
    direct: expansion.direct,
    choices,
    roleScope,
    effective: expansion.effective,
    automatic: expansion.automatic,
    requiredByLabel,
    external,
    pendingChoices,
    usedChoices: expansion.usedChoices,
    isDirect: (key) => directSet.has(key),
    isAutomatic: (key) => automaticByKey.has(key) && !directSet.has(key),
    isEffective: (key) => effectiveSet.has(key),
    // Full source map: a directly selected permission still reports what else
    // requires it, which is exactly what the "selected + required" label shows.
    requiredByOf: (key) => (expansion.requiredBy[key] ?? []) as PermissionKey[],
  };
}

/**
 * Toggles one permission.
 *
 * Ticking records a **direct** selection — even when the permission is already
 * present automatically, because rule 6 says a permission the administrator
 * chose himself must never disappear with its dependant. Unticking removes the
 * direct selection; whether the permission leaves the effective set is then
 * decided by the catalogue, not by this function.
 */
export function togglePermission(state: SelectionState, key: PermissionKey, roleScope: RoleScope): SelectionState {
  const direct = new Set(state.direct);
  if (direct.has(key)) direct.delete(key);
  else direct.add(key);
  return pruneChoices({ direct: [...direct], choices: state.choices }, roleScope);
}

/**
 * Records the administrator's pick for one `anyOf` group. The chosen key is
 * stored as a *choice*, not as a direct grant, so removing the permission that
 * needed it releases the choice as well (unless something else still needs it).
 */
export function chooseAlternative(
  state: SelectionState,
  permissionKey: PermissionKey,
  chosenKey: PermissionKey,
  roleScope: RoleScope,
): SelectionState {
  const { eligible } = splitAnyOfAlternatives(permissionKey, roleScope);
  if (!eligible.some((requirement) => requirement.key === chosenKey)) return state;
  return pruneChoices({ direct: state.direct, choices: { ...state.choices, [permissionKey]: chosenKey } }, roleScope);
}

/** Clears an administrator's pick for one `anyOf` group. */
export function clearAlternativeChoice(state: SelectionState, permissionKey: PermissionKey, roleScope: RoleScope): SelectionState {
  const choices = { ...state.choices };
  delete choices[permissionKey];
  return pruneChoices({ direct: state.direct, choices }, roleScope);
}

/**
 * Drops choices that no longer apply: the permission that needed the choice is
 * gone, or the chosen alternative is no longer one of its eligible options.
 * The direct selections are left completely untouched.
 */
export function pruneChoices(state: SelectionState, roleScope: RoleScope): SelectionState {
  const expansion = expandGrants(state.direct, roleScope, state.choices as DependencyChoices);
  const choices: Record<string, PermissionKey> = {};
  for (const [permissionKey, chosen] of Object.entries(state.choices)) {
    if (!isKnownPermission(permissionKey) || !isKnownPermission(chosen)) continue;
    if (expansion.staleChoices.includes(permissionKey)) continue;
    choices[permissionKey] = chosen;
  }
  return { direct: expansion.direct, choices };
}

/**
 * The dependency sources of one key: every direct selection whose closure needs
 * it. This is what lets the UI show "Required by: Create exchanges, Cancel
 * exchanges" instead of a bare is-automatic flag.
 */
export function dependencySourcesOf(state: SelectionState, key: PermissionKey, roleScope: RoleScope): PermissionKey[] {
  const expansion = expandGrants(state.direct, roleScope, state.choices as DependencyChoices);
  return (expansion.requiredBy[key] ?? []) as PermissionKey[];
}
