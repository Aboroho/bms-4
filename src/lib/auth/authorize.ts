import 'server-only';

import { ForbiddenError } from '@/lib/errors';
import { recordPermissionDenied } from '@/lib/activity';
import {
  evaluateDependencies,
  isKnownPermission,
  permissionDefinition,
  permissionLabel,
  permissionScope,
  sameScopeRequirements,
  splitAnyOfAlternatives,
  type DependencyContext,
  type PermissionKey,
} from '@/lib/permissions';
import { getActiveStoreContext, getPermittedUser, type SessionUser } from './session';

/**
 * The authorization engine (spec 9).
 *
 * Every helper validates the declared scope of the permission it is asked to
 * check: a GLOBAL permission can only be answered by `requireGlobalPermission`
 * / `canGlobal`, a STORE permission only by the store helpers. Callers that
 * pass the wrong helper get a loud failure instead of a silently wide check.
 *
 * Guards are always ordered auth -> parse -> resolve target store -> check
 * prerequisites -> command. Denials are logged before they are thrown.
 */

export type AuthorizationDetail = {
  module: string;
  action: string;
  entityType: string;
  entityId?: string;
  storeId?: string;
};

/**
 * The minimum shape a read-only permission check needs. A full `SessionUser`
 * satisfies it; domain helpers may pass a lighter subject (for example the
 * Ecommerce API actor) without dragging the session type into the domain.
 */
export type PermissionSubject = {
  id?: string;
  name?: string;
  isSuperAdmin: boolean;
  /** Effective GLOBAL permissions (direct selections + automatic prerequisites). */
  globalPermissions: ReadonlySet<PermissionKey>;
  storeRoles: ReadonlyArray<{ storeId: string; roleId?: string; roleName?: string; permissions: ReadonlySet<PermissionKey> }>;
  activeStoreId: string | null;
};

/**
 * A permission held "in scope" is either a direct selection of the role or a
 * prerequisite the catalogue automatically includes for one of them.
 *
 * Session loading already expands each role into its effective set, so in a
 * normal request `assignment.permissions.has(key)` is the whole answer. The
 * closure walk below covers subjects built elsewhere (API actors, tests, domain
 * helpers) that only carry direct selections: an automatically included
 * prerequisite still has to work when it is checked independently at runtime,
 * which is exactly what the specification requires.
 */
function holdsInSet(
  held: ReadonlySet<PermissionKey>,
  key: PermissionKey,
  roleScope: 'GLOBAL' | 'STORE',
  seen: Set<PermissionKey> = new Set(),
): boolean {
  if (held.has(key)) return true;
  if (seen.has(key)) return false;
  seen.add(key);
  // Reverse direction: does something the role already holds require this key?
  for (const candidate of held) {
    if (candidate === key) continue;
    const requires = sameScopeRequirements(candidate, roleScope);
    if (!requires.includes(key)) continue;
    if (!holdsInSet(held, candidate, roleScope, seen)) continue;
    // An `anyOf` group only counts when the chosen alternative is this key, or
    // when the role holds no other eligible alternative.
    const alternatives = splitAnyOfAlternatives(candidate, roleScope).eligible.map((entry) => entry.key);
    if (alternatives.length > 0 && alternatives.includes(key)) {
      const satisfiedElsewhere = alternatives.some((alternative) => alternative !== key && (held.has(alternative) || holdsInSet(held, alternative, roleScope, new Set(seen))));
      if (satisfiedElsewhere) continue;
    }
    seen.delete(key);
    return true;
  }
  seen.delete(key);
  return false;
}

function findStoreRole(user: PermissionSubject, storeId: string) {
  return user.storeRoles.find((role) => role.storeId === storeId) ?? null;
}

function storeContextFor(user: PermissionSubject, storeId: string | null): DependencyContext {
  return {
    activeStoreId: storeId,
    resourceStoreId: storeId,
    authorizedStoreIds: user.storeRoles.map((role) => role.storeId),
  };
}

function globalHolds(user: PermissionSubject, key: PermissionKey, seen: Set<string> = new Set()): boolean {
  if (user.isSuperAdmin) return true;
  if (seen.has(key)) return false;
  if (!holdsInSet(user.globalPermissions, key, 'GLOBAL')) return false;
  seen.add(key);
  const satisfied = evaluateDependencies(key, {
    globalHas: (candidate) => globalHolds(user, candidate, seen),
    storeHas: () => false,
    dependencyContext: { authorizedStoreIds: user.storeRoles.map((role) => role.storeId) },
  }).satisfied;
  seen.delete(key);
  return satisfied;
}

function storeHolds(user: PermissionSubject, storeId: string, key: PermissionKey, seen: Set<string> = new Set()): boolean {
  if (user.isSuperAdmin) return true;
  if (seen.has(key)) return false;
  const assignment = findStoreRole(user, storeId);
  if (!assignment) return false;
  if (!holdsInSet(assignment.permissions, key, 'STORE')) return false;
  seen.add(key);
  const satisfied = evaluateDependencies(key, {
    globalHas: (candidate) => globalHolds(user, candidate, seen),
    storeHas: (candidateStore, candidate) => {
      const other = findStoreRole(user, candidateStore);
      if (!other || !holdsInSet(other.permissions, candidate, 'STORE')) return false;
      if (seen.has(candidate)) return false;
      seen.add(candidate);
      const nested = evaluateDependencies(candidate, {
        globalHas: (inner) => globalHolds(user, inner, seen),
        storeHas: (innerStore, innerKey) => {
          const innerAssignment = findStoreRole(user, innerStore);
          return Boolean(innerAssignment && holdsInSet(innerAssignment.permissions, innerKey, 'STORE'));
        },
        dependencyContext: storeContextFor(user, candidateStore),
      }).satisfied;
      seen.delete(candidate);
      return nested;
    },
    dependencyContext: storeContextFor(user, storeId),
  }).satisfied;
  seen.delete(key);
  return satisfied;
}

function assertScope(key: PermissionKey, expected: 'GLOBAL' | 'STORE'): void {
  if (!isKnownPermission(key)) {
    throw new ForbiddenError(`Unknown permission "${String(key)}".`);
  }
  const actual = permissionScope(key);
  if (actual !== expected) {
    throw new ForbiddenError(
      `Permission "${key}" is a ${actual} permission and cannot be checked as ${expected}. This is a programming error.`,
    );
  }
}

function describe(keys: PermissionKey[]): string {
  return keys.map((key) => permissionLabel(key)).join(', ');
}

// ---------------------------------------------------------------------------
// Read-only checks (UI gating and page guards)
// ---------------------------------------------------------------------------

/** True when the user holds a GLOBAL permission in their Global Role. */
export function canGlobal(user: PermissionSubject, key: PermissionKey): boolean {
  if (!isKnownPermission(key)) return false;
  if (permissionScope(key) !== 'GLOBAL') return false;
  return globalHolds(user, key);
}

/** True when the user holds a STORE permission in that specific store. */
export function canInStore(user: PermissionSubject, storeId: string | null | undefined, key: PermissionKey): boolean {
  if (!isKnownPermission(key)) return false;
  if (permissionScope(key) !== 'STORE') return false;
  if (user.isSuperAdmin) return true;
  if (!storeId) return false;
  return storeHolds(user, storeId, key);
}

/**
 * Scope-aware check against the user's current context: GLOBAL permissions are
 * read from the Global Role, STORE permissions from the active Store Role.
 * This is the only "do they have it" helper that does not take a store.
 */
export function can(user: PermissionSubject, key: PermissionKey): boolean {
  if (!isKnownPermission(key)) return false;
  return permissionScope(key) === 'GLOBAL' ? globalHolds(user, key) : canInStore(user, user.activeStoreId, key);
}

/** True when the user may open a store at all (any Store Role, or Super Admin). */
export function hasStoreAccess(user: PermissionSubject, storeId: string): boolean {
  if (user.isSuperAdmin) return true;
  return findStoreRole(user, storeId) !== null;
}

/** True when the user holds every listed permission in their current context. */
export function canAll(user: PermissionSubject, ...keys: PermissionKey[]): boolean {
  return keys.every((key) => can(user, key));
}

/** True when the user holds at least one of the listed permissions. */
export function canAny(user: PermissionSubject, ...keys: PermissionKey[]): boolean {
  return keys.some((key) => can(user, key));
}

// ---------------------------------------------------------------------------
// Guards (throw on denial, after writing the denial audit entry)
// ---------------------------------------------------------------------------

export function requireGlobalPermission(
  user: SessionUser,
  ...keys: PermissionKey[]
): SessionUser {
  for (const key of keys) assertScope(key, 'GLOBAL');
  const missing = keys.filter((key) => !globalHolds(user, key));
  if (missing.length > 0) {
    void recordPermissionDenied(user, {
      module: 'authorization',
      action: 'REQUIRE_GLOBAL_PERMISSION',
      entityType: 'Session',
      entityId: user.id,
      required: missing,
    }).catch(() => undefined);
    throw new ForbiddenError(`You do not have permission to ${describe(missing)}.`);
  }
  return user;
}

export function requireActiveStorePermission(
  user: SessionUser,
  ...keys: PermissionKey[]
): { user: SessionUser; storeId: string } {
  const context = getActiveStoreContext(user);
  if (!context) {
    throw new ForbiddenError(
      'No store is selected. Choose a store before continuing, or ask an administrator to assign you one under People → Users.',
    );
  }
  for (const key of keys) assertScope(key, 'STORE');
  const missing = keys.filter((key) => !storeHolds(user, context.activeStoreId, key));
  if (missing.length > 0) {
    void recordPermissionDenied(user, {
      module: 'authorization',
      action: 'REQUIRE_ACTIVE_STORE_PERMISSION',
      entityType: 'Store',
      entityId: context.activeStoreId,
      required: missing,
    }).catch(() => undefined);
    throw new ForbiddenError(`You do not have permission to ${describe(missing)} in this store.`);
  }
  return { user, storeId: context.activeStoreId };
}

export function requireStorePermission(
  user: SessionUser,
  storeId: string,
  ...keys: PermissionKey[]
): SessionUser {
  if (!storeId) throw new ForbiddenError('A store is required for this operation.');
  for (const key of keys) assertScope(key, 'STORE');
  const missing = keys.filter((key) => !storeHolds(user, storeId, key));
  if (missing.length > 0) {
    void recordPermissionDenied(user, {
      module: 'authorization',
      action: 'REQUIRE_STORE_PERMISSION',
      entityType: 'Store',
      entityId: storeId,
      required: missing,
    }).catch(() => undefined);
    throw new ForbiddenError(`You do not have permission to ${describe(missing)} in that store.`);
  }
  return user;
}

/**
 * The record's owning store decides the scope. Use this after the record has
 * been loaded, for every operation that touches store-owned data.
 */
export function requireResourceStorePermission(
  user: SessionUser,
  resourceStoreId: string,
  ...keys: PermissionKey[]
): SessionUser {
  if (!resourceStoreId) throw new ForbiddenError('A store is required for this operation.');
  for (const key of keys) assertScope(key, 'STORE');
  const missing = keys.filter((key) => !storeHolds(user, resourceStoreId, key));
  if (missing.length > 0) {
    void recordPermissionDenied(user, {
      module: 'authorization',
      action: 'REQUIRE_RESOURCE_STORE_PERMISSION',
      entityType: 'Store',
      entityId: resourceStoreId,
      required: missing,
    }).catch(() => undefined);
    throw new ForbiddenError(`You do not have permission to ${describe(missing)} in that store.`);
  }
  return user;
}

/**
 * Every store in the set must grant every key. Transfers use this for both
 * endpoints; reversal uses it for both original stores.
 */
export function requireStoresPermission(
  user: SessionUser,
  storeIds: readonly string[],
  ...keys: PermissionKey[]
): SessionUser {
  for (const key of keys) assertScope(key, 'STORE');
  const unique = Array.from(new Set(storeIds.filter(Boolean)));
  if (unique.length === 0) throw new ForbiddenError('At least one store is required for this operation.');
  const missingAt: Array<{ storeId: string; key: PermissionKey }> = [];
  for (const storeId of unique) {
    for (const key of keys) if (!storeHolds(user, storeId, key)) missingAt.push({ storeId, key });
  }
  if (missingAt.length > 0) {
    void recordPermissionDenied(user, {
      module: 'authorization',
      action: 'REQUIRE_STORES_PERMISSION',
      entityType: 'Store',
      entityId: unique.join(','),
      required: Array.from(new Set(missingAt.map((entry) => entry.key))),
    }).catch(() => undefined);
    const where = Array.from(new Set(missingAt.map((entry) => permissionLabel(entry.key)))).join(', ');
    throw new ForbiddenError(`You do not have permission to ${where} in every store involved in this operation.`);
  }
  return user;
}

// ---------------------------------------------------------------------------
// Store sets (data isolation)
// ---------------------------------------------------------------------------

/**
 * Store IDs in which the user holds `key`. Pages must aggregate exactly these
 * stores: an empty array means the module is not reachable for this user.
 * Super Administrators hold every STORE permission in every active store.
 */
export function getStoresWithPermission(user: PermissionSubject, key: PermissionKey): string[] {
  if (!isKnownPermission(key) || permissionScope(key) !== 'STORE') return [];
  return user.storeRoles.filter((role) => storeHolds(user, role.storeId, key)).map((role) => role.storeId);
}

/** Stores where the user holds `inventory.stock.view` (Stock page + picker). */
export function stockViewStoreIds(user: PermissionSubject): string[] {
  return getStoresWithPermission(user, 'inventory.stock.view');
}

/**
 * Guard for an operation whose scope is "any store I hold this permission in",
 * rather than "the store I happen to have selected in the header".
 *
 * `requirePermission` deliberately checks a STORE permission against the ACTIVE
 * store, which is right for work being done *in* a store — taking an order,
 * posting an adjustment. It is the wrong shape for a read model that reports
 * across every store the user is assigned to: someone holding `inventory.view`
 * in Store B but currently viewing Store A must still see Store B's figures, and
 * refusing them because their header selector points elsewhere is exactly the
 * defect this exists to prevent.
 *
 * The caller must still narrow what it returns to those stores — this guard only
 * decides whether the request may proceed at all.
 */
export async function requireStorePermissionAnywhere(key: PermissionKey): Promise<SessionUser> {
  const user = await getPermittedUser();
  if (!isKnownPermission(key)) throw new ForbiddenError(`Unknown permission "${String(key)}".`);
  if (permissionScope(key) !== 'STORE') {
    throw new ForbiddenError(`Permission "${key}" is not a store permission and cannot be checked per store. This is a programming error.`);
  }
  if (user.isSuperAdmin) return user;
  if (getStoresWithPermission(user, key).length === 0) {
    throw new ForbiddenError(`You need the "${permissionLabel(key)}" permission in at least one store.`);
  }
  return user;
}

/** Stores where the user holds `inventory.view` (Inventory page). */
export function inventoryViewStoreIds(user: PermissionSubject): string[] {
  return getStoresWithPermission(user, 'inventory.view');
}

/**
 * Aggregate-read page guard (spec 11): every listed STORE key must be held in
 * at least one authorized store. Use it for pages that aggregate exactly the
 * stores permitted for that key (Stock, Inventory) — their reachability must
 * not depend on which store happens to be the active one. The data itself is
 * still scoped per store through `getStoresWithPermission` and friends; this
 * guard only decides whether the page opens at all.
 */
export function assertAggregatePermission(user: SessionUser, ...keys: PermissionKey[]): SessionUser {
  for (const key of keys) assertScope(key, 'STORE');
  const missing = keys.filter((key) => getStoresWithPermission(user, key).length === 0);
  if (missing.length > 0) {
    void recordPermissionDenied(user, {
      module: 'authorization',
      action: 'REQUIRE_AGGREGATE_PERMISSION',
      entityType: 'Session',
      entityId: user.id,
      required: missing,
    }).catch(() => undefined);
    throw new ForbiddenError(`You do not have permission to ${describe(missing)} in any store.`);
  }
  return user;
}

/** Page guard counterpart of {@link assertAggregatePermission}: loads the session first. */
export async function requireAggregatePermission(...keys: PermissionKey[]): Promise<SessionUser> {
  const user = await getPermittedUser();
  return assertAggregatePermission(user, ...keys);
}

/**
 * Guards ordered exactly as spec 13 requires: the callback receives the user
 * after authentication and (when given) after the target store was resolved.
 */
export async function guard<T>(
  user: SessionUser | null,
  detail: AuthorizationDetail,
  check: (user: SessionUser) => void | Promise<void>,
  run: (user: SessionUser) => Promise<T>,
): Promise<T> {
  if (!user) throw new ForbiddenError('Your session has expired. Sign in again.');
  await check(user);
  return run(user);
}

// ---------------------------------------------------------------------------
// Page-level dispatcher
// ---------------------------------------------------------------------------

/**
 * Page guard: every key is checked in the place its catalogue scope declares —
 * GLOBAL keys against the Global Role, STORE keys against the active Store
 * Role. Unknown keys fail loudly; the scope of a permission is never inferred.
 */
export async function requirePermission(...keys: PermissionKey[]): Promise<SessionUser> {
  const user = await getPermittedUser();
  const globalKeys: PermissionKey[] = [];
  const storeKeys: PermissionKey[] = [];
  for (const key of keys) {
    if (!isKnownPermission(key)) throw new ForbiddenError(`Unknown permission "${String(key)}".`);
    if (permissionScope(key) === 'GLOBAL') globalKeys.push(key);
    else storeKeys.push(key);
  }
  if (globalKeys.length > 0) requireGlobalPermission(user, ...globalKeys);
  if (storeKeys.length > 0) requireActiveStorePermission(user, ...storeKeys);
  return user;
}

/** Page guard with `anyOf` semantics: at least one key must hold. */
export async function requireAnyPermission(...keys: PermissionKey[]): Promise<SessionUser> {
  const user = await getPermittedUser();
  if (!keys.some((key) => isKnownPermission(key) && can(user, key))) {
    void recordPermissionDenied(user, {
      module: 'authorization',
      action: 'REQUIRE_ANY_PERMISSION',
      entityType: 'Session',
      entityId: user.id,
      required: keys,
    }).catch(() => undefined);
    throw new ForbiddenError(`You do not have permission to ${describe(keys)}.`);
  }
  return user;
}

export type { DependencyContext, PermissionKey };
export { permissionDefinition };
