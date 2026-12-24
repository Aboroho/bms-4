/**
 * Dependency-aware grant model (spec 5, role editor redesign).
 *
 * A role's permissions are stored as *direct* administrator selections. What a
 * holder of that role can actually do is the *effective* set: the direct
 * selections plus every prerequisite the catalogue says they require.
 *
 * The rules encoded here are the ones the specification asks for, and they are
 * deliberately pure so the Role Editor (browser) and the server commands
 * (authoritative validation) run exactly the same arithmetic:
 *
 *   • `allOf` prerequisites are included automatically and transitively, but
 *     only when they belong to the role's own scope. A Store Role never adds a
 *     Global permission to itself.
 *   • `anyOf` prerequisites are never granted wholesale: the administrator
 *     picks one eligible alternative, and that choice is tracked against the
 *     permission that needed it.
 *   • Cross-scope prerequisites are reported as *external requirements* and
 *     validated against the user's combined Global and Store permissions when
 *     the role is assigned and when authorization is evaluated. They are never
 *     written into the role itself, and no other role is ever modified to
 *     satisfy them.
 *   • Every automatic grant records *which* permissions require it, so a
 *     dependency is released only when nothing still needs it and it was not
 *     independently selected.
 */

import {
  dependencyRequirementsFor,
  isKnownPermission,
  permissionDefinition,
  type PermissionDefinition,
  type PermissionKey,
  type PermissionRequirement,
  type PermissionScope,
} from './catalogue';

export type RoleScope = PermissionScope;

/** Administrator's picks for `anyOf` groups: permission key → chosen alternative. */
export type DependencyChoices = Readonly<Partial<Record<string, PermissionKey>>>;

export type AutomaticGrant = {
  key: PermissionKey;
  /** Direct selections whose closure requires this key. Never empty. */
  requiredBy: PermissionKey[];
};

export type ExternalRequirement = {
  /** The permission that cannot be satisfied inside this role. */
  requiredBy: PermissionKey;
  /** The prerequisite, and where it has to hold. */
  requirement: PermissionRequirement;
};

export type UnsatisfiedAnyOf = {
  /** The permission whose `anyOf` group still needs a choice. */
  key: PermissionKey;
  /** Alternatives that can be granted inside this role's own scope. */
  eligible: PermissionRequirement[];
  /** Alternatives that can only be satisfied by the user's other scope. */
  external: PermissionRequirement[];
  /** True when at least one eligible alternative exists (a choice can be made). */
  needsChoice: boolean;
};

export type GrantExpansion = {
  /** The administrator's explicit selections, normalised and de-duplicated. */
  direct: PermissionKey[];
  /** Direct selections plus every automatically included same-scope prerequisite. */
  effective: PermissionKey[];
  /** Automatically included keys with the permissions that require them. */
  automatic: AutomaticGrant[];
  /**
   * Every effective key → the direct selections whose closure requires it,
   * including keys that were *also* selected directly. `automatic` deliberately
   * excludes direct selections (they must never look merely automatic), but the
   * Role Editor still needs to know that a directly selected permission is
   * required by something else, so it can say so and so the release rules stay
   * visible to the administrator.
   */
  requiredBy: Record<string, PermissionKey[]>;
  /** Cross-scope prerequisites this role can never grant itself. */
  external: ExternalRequirement[];
  /** `anyOf` groups that are not yet satisfied by a selection or a stored choice. */
  unsatisfiedAnyOf: UnsatisfiedAnyOf[];
  /** Stored choices that are still meaningful (the permission and alternative remain). */
  usedChoices: Record<string, PermissionKey>;
  /** Stored choices that no longer apply and should be dropped. */
  staleChoices: string[];
};

function definitionOf(key: string): PermissionDefinition | undefined {
  return permissionDefinition(key);
}

/** The alternatives of an `anyOf` group, split by whether this role can grant them. */
export function splitAnyOfAlternatives(
  key: PermissionKey,
  roleScope: RoleScope,
): { eligible: PermissionRequirement[]; external: PermissionRequirement[] } {
  const group = definitionOf(key)?.dependencies;
  if (!group || group.mode !== 'anyOf') return { eligible: [], external: [] };
  const eligible: PermissionRequirement[] = [];
  const external: PermissionRequirement[] = [];
  for (const requirement of group.requires) {
    const target = definitionOf(requirement.key);
    if (target && target.scope === roleScope) eligible.push(requirement);
    else external.push(requirement);
  }
  return { eligible, external };
}

/**
 * The prerequisites of `key` that live in `roleScope` — the ones a role of that
 * scope is allowed to grant itself. Cross-scope prerequisites are returned
 * separately so callers can validate them against the user's other scope instead
 * of writing them into the role.
 */
export function sameScopeRequirements(key: PermissionKey, roleScope: RoleScope): PermissionKey[] {
  return dependencyRequirementsFor(key)
    .filter((requirement) => definitionOf(requirement.key)?.scope === roleScope)
    .map((requirement) => requirement.key);
}

/** The prerequisites of `key` that live outside `roleScope`. Never auto-granted. */
export function crossScopeRequirements(key: PermissionKey, roleScope: RoleScope): PermissionKey[] {
  return dependencyRequirementsFor(key)
    .filter((requirement) => {
      const target = definitionOf(requirement.key);
      return Boolean(target) && target!.scope !== roleScope;
    })
    .map((requirement) => requirement.key);
}

/** True when `key` declares an `anyOf` dependency group. */
export function hasAnyOfDependency(key: PermissionKey): boolean {
  return definitionOf(key)?.dependencies?.mode === 'anyOf';
}

/** True when `key` declares an `allOf` dependency group. */
export function hasAllOfDependency(key: PermissionKey): boolean {
  return definitionOf(key)?.dependencies?.mode === 'allOf';
}

/**
 * Expands a set of direct selections into the effective set for one role.
 *
 * `choices` holds the administrator's `anyOf` picks. A pick is only honoured
 * when it is still one of that group's eligible alternatives; anything else is
 * reported in `staleChoices` instead of silently granting a permission.
 */
export function expandGrants(
  directKeys: readonly string[],
  roleScope: RoleScope,
  choices: DependencyChoices = {},
): GrantExpansion {
  const direct: PermissionKey[] = [];
  const directSet = new Set<PermissionKey>();
  for (const raw of directKeys) {
    if (!isKnownPermission(raw)) continue;
    if (definitionOf(raw)?.scope !== roleScope) continue;
    if (directSet.has(raw)) continue;
    directSet.add(raw);
    direct.push(raw);
  }

  const effective = new Set<PermissionKey>(directSet);
  /** key → the effective permissions that require it (direct roots). */
  const requiredBy = new Map<PermissionKey, Set<PermissionKey>>();
  const external: ExternalRequirement[] = [];
  const unsatisfiedAnyOf: UnsatisfiedAnyOf[] = [];
  const usedChoices: Record<string, PermissionKey> = {};
  const choiceKeys = Object.keys(choices).filter((key) => choices[key as keyof DependencyChoices]);

  const addAutomatic = (key: PermissionKey, source: PermissionKey): boolean => {
    const sources = requiredBy.get(key) ?? new Set<PermissionKey>();
    sources.add(source);
    requiredBy.set(key, sources);
    if (effective.has(key)) return false;
    effective.add(key);
    return true;
  };

  // Breadth-first closure over the dependency graph. `pending` holds keys whose
  // own prerequisites still have to be walked; `rootOf` remembers which direct
  // selection pulled a key in, so automatic grants can name their dependants.
  const pending: Array<{ key: PermissionKey; root: PermissionKey }> = direct.map((key) => ({ key, root: key }));
  const visited = new Set<string>();

  while (pending.length > 0) {
    const { key, root } = pending.shift()!;
    const definition = definitionOf(key);
    const group = definition?.dependencies;
    if (!group) continue;
    const visitKey = `${key}|${group.mode}`;
    if (visited.has(visitKey)) continue;
    visited.add(visitKey);

    if (group.mode === 'allOf') {
      for (const requirement of group.requires) {
        const target = definitionOf(requirement.key);
        // Unknown prerequisites are reported by `validateCatalogue()`; they
        // never widen a grant.
        if (!target) continue;
        if (target.scope !== roleScope) {
          if (!external.some((entry) => entry.requiredBy === key && entry.requirement.key === requirement.key)) {
            external.push({ requiredBy: key, requirement });
          }
          continue;
        }
        const added = addAutomatic(requirement.key, root);
        if (added) pending.push({ key: requirement.key, root });
      }
      continue;
    }

    // anyOf: satisfied when any alternative is already effective in this role.
    const { eligible, external: externalAlternatives } = splitAnyOfAlternatives(key, roleScope);
    const satisfiedInternally = eligible.some((requirement) => effective.has(requirement.key));
    if (satisfiedInternally) {
      // An alternative the administrator already selected is used as-is; a
      // stored choice for the same group is redundant but harmless.
      const chosen = choices[key];
      if (chosen && eligible.some((requirement) => requirement.key === chosen) && effective.has(chosen)) {
        usedChoices[key] = chosen;
      }
      continue;
    }
    const chosen = choices[key];
    const chosenRequirement = chosen ? eligible.find((requirement) => requirement.key === chosen) : undefined;
    if (chosenRequirement && chosen) {
      usedChoices[key] = chosen;
      const added = addAutomatic(chosen, root);
      if (added) pending.push({ key: chosen, root });
      continue;
    }
    unsatisfiedAnyOf.push({
      key,
      eligible,
      external: externalAlternatives,
      needsChoice: eligible.length > 0,
    });
    // An `anyOf` group whose every alternative lives in another scope can only
    // be satisfied there; report each alternative as an external requirement.
    if (eligible.length === 0) {
      for (const requirement of externalAlternatives) {
        if (!external.some((entry) => entry.requiredBy === key && entry.requirement.key === requirement.key)) {
          external.push({ requiredBy: key, requirement });
        }
      }
    }
  }

  const automatic: AutomaticGrant[] = [];
  for (const [key, sources] of requiredBy) {
    // A directly selected permission keeps its direct status even when another
    // permission also requires it: it must never be shown as merely automatic.
    if (directSet.has(key)) continue;
    automatic.push({ key, requiredBy: [...sources].sort() });
  }
  automatic.sort((a, b) => a.key.localeCompare(b.key));

  // The full source map, direct selections included: this is what the Role
  // Editor reads to explain "you selected this, and X requires it too".
  const requiredByMap: Record<string, PermissionKey[]> = {};
  for (const [key, sources] of requiredBy) requiredByMap[key] = [...sources].sort();

  const staleChoices = choiceKeys.filter((key) => {
    const chosen = choices[key as keyof DependencyChoices];
    if (!chosen) return false;
    if (!isKnownPermission(key) || !isKnownPermission(chosen)) return true;
    const definition = definitionOf(key);
    if (definition?.scope !== roleScope) return true;
    // The choice is stale when the permission that needed it is no longer in
    // the effective set, or when the chosen alternative is not one of its
    // eligible alternatives any more.
    if (!effective.has(key)) return true;
    const { eligible } = splitAnyOfAlternatives(key, roleScope);
    if (!eligible.some((requirement) => requirement.key === chosen)) return true;
    return !usedChoices[key];
  });

  return {
    direct,
    effective: [...effective],
    automatic,
    requiredBy: requiredByMap,
    external,
    unsatisfiedAnyOf,
    usedChoices,
    staleChoices,
  };
}

/**
 * Everything the server must refuse before a role can be saved: `anyOf` groups
 * with no chosen alternative inside the role's own scope. Cross-scope
 * prerequisites are deliberately *not* errors here — they are validated against
 * the user's combined permissions at assignment time.
 */
export function unsatisfiedRequirements(
  expansion: GrantExpansion,
): Array<{ key: PermissionKey; alternatives: PermissionKey[] }> {
  return expansion.unsatisfiedAnyOf
    .filter((entry) => entry.needsChoice)
    .map((entry) => ({ key: entry.key, alternatives: entry.eligible.map((requirement) => requirement.key) }));
}

/** The external prerequisites of a role, de-duplicated by required key. */
export function externalRequirementKeys(expansion: GrantExpansion): PermissionKey[] {
  return [...new Set(expansion.external.map((entry) => entry.requirement.key))];
}

/**
 * Cross-scope validation at assignment time: the external prerequisites of a
 * Store Role must be held by the user's Global Role (and vice versa). Nothing
 * is ever added to either role by this check — it only reports what is missing.
 */
export function missingExternalRequirements(
  expansion: GrantExpansion,
  otherScopeKeys: ReadonlySet<PermissionKey>,
): Array<{ key: PermissionKey; requiredBy: PermissionKey; missing: PermissionKey[] }> {
  const problems: Array<{ key: PermissionKey; requiredBy: PermissionKey; missing: PermissionKey[] }> = [];
  for (const entry of expansion.external) {
    if (otherScopeKeys.has(entry.requirement.key)) continue;
    const existing = problems.find((problem) => problem.key === entry.requiredBy);
    if (existing) {
      if (!existing.missing.includes(entry.requirement.key)) existing.missing.push(entry.requirement.key);
      continue;
    }
    problems.push({ key: entry.requiredBy, requiredBy: entry.requiredBy, missing: [entry.requirement.key] });
  }
  return problems;
}

/**
 * The effective permission set of one role, as loaded into a session. This is
 * the single calculation used by session loading, assignment validation and the
 * server-side authorization engine, so an automatically included prerequisite
 * really does work when it is checked independently at runtime.
 */
export function effectiveRolePermissions(
  directKeys: readonly string[],
  roleScope: RoleScope,
  choices: DependencyChoices = {},
): PermissionKey[] {
  return expandGrants(directKeys, roleScope, choices).effective;
}

/**
 * The prerequisites of `key` that a role of `roleScope` must hold for `key` to
 * be usable, given the direct grants and stored choices of that role. Unlike
 * {@link requiredKeysFor} this never follows an `anyOf` group wholesale: the
 * stored choice (or an alternative already held in the role) decides.
 */
export function effectivePrerequisitesFor(
  key: PermissionKey,
  roleScope: RoleScope,
  held: ReadonlySet<PermissionKey>,
  choices: DependencyChoices = {},
): PermissionKey[] {
  const out = new Set<PermissionKey>();
  const walk = (current: PermissionKey, seen: Set<PermissionKey>) => {
    if (seen.has(current)) return;
    seen.add(current);
    const group = definitionOf(current)?.dependencies;
    if (!group) return;
    if (group.mode === 'allOf') {
      for (const requirement of group.requires) {
        if (!isKnownPermission(requirement.key)) continue;
        if (definitionOf(requirement.key)?.scope !== roleScope) continue;
        out.add(requirement.key);
        walk(requirement.key, seen);
      }
      return;
    }
    const { eligible } = splitAnyOfAlternatives(current, roleScope);
    const heldAlternative = eligible.find((requirement) => held.has(requirement.key));
    if (heldAlternative) {
      out.add(heldAlternative.key);
      walk(heldAlternative.key, seen);
      return;
    }
    const chosen = choices[current];
    if (chosen && eligible.some((requirement) => requirement.key === chosen)) {
      out.add(chosen);
      walk(chosen, seen);
    }
  };
  walk(key, new Set());
  out.delete(key);
  return [...out];
}

/**
 * Removes a direct selection and returns the selections and choices that
 * remain. A dependency is released only when no remaining direct permission
 * requires it and it was not independently selected.
 */
export function withoutDirectSelection(
  directKeys: readonly string[],
  key: PermissionKey,
  roleScope: RoleScope,
  choices: DependencyChoices = {},
): { direct: PermissionKey[]; choices: Record<string, PermissionKey> } {
  const direct = directKeys.filter((candidate) => candidate !== key);
  const expansion = expandGrants(direct, roleScope, choices);
  const nextChoices: Record<string, PermissionKey> = {};
  for (const [permissionKey, chosen] of Object.entries(choices)) {
    if (!chosen) continue;
    if (expansion.staleChoices.includes(permissionKey)) continue;
    nextChoices[permissionKey] = chosen;
  }
  return { direct: expansion.direct, choices: nextChoices };
}
