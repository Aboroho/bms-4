import 'server-only';

import { cookies, headers } from 'next/headers';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import {
  GLOBAL_PERMISSION_KEYS,
  STORE_PERMISSION_KEYS,
  effectiveRolePermissions,
  isKnownPermission,
  permissionScope,
  type DependencyChoices,
  type PermissionKey,
  type RoleScope,
} from '@/lib/permissions';
import { prisma } from '@/lib/db';
import { DomainError, ForbiddenError } from '@/lib/errors';

/**
 * One Store Role assignment: the user holds `roleId` (a Store-scope role) in
 * `storeId`. The absence of a row for a store means the user has no access to
 * that store at all — there is no implicit "all stores" membership.
 */
export type StoreRoleAssignment = {
  storeId: string;
  roleId: string;
  roleName: string;
  /**
   * The **effective** permission set of this role in this store: the direct
   * administrator selections plus every prerequisite the catalogue requires
   * automatically. Session loading expands the set here so an automatically
   * included prerequisite really does work when it is checked independently at
   * runtime — the database only ever stores the direct selections.
   */
  permissions: ReadonlySet<PermissionKey>;
  /** What the administrator selected directly, for the role editor and profile. */
  directPermissions?: ReadonlySet<PermissionKey>;
};

/** Dependency choices of one role: permission key → chosen `anyOf` alternative. */
function choicesOf(rows: Array<{ permissionKey: string; chosenKey: string }>): DependencyChoices {
  const out: Record<string, PermissionKey> = {};
  for (const row of rows) {
    if (!isKnownPermission(row.permissionKey) || !isKnownPermission(row.chosenKey)) continue;
    out[row.permissionKey] = row.chosenKey;
  }
  return out;
}

/**
 * The effective permission set of one role, derived from its direct selections
 * and stored `anyOf` choices. Automatic `allOf` prerequisites are added here,
 * at load time, rather than being persisted as separate grants that could go
 * stale when the catalogue changes.
 */
export function effectivePermissionsOfRole(
  directKeys: readonly string[],
  roleScope: RoleScope,
  choices: DependencyChoices = {},
): ReadonlySet<PermissionKey> {
  return new Set(effectiveRolePermissions(directKeys, roleScope, choices));
}

/**
 * Resolved authorization state for the signed-in user.
 *
 * `globalPermissions` comes only from the optional Global Role. Store-scoped
 * permissions are never merged into it: they are read per store through
 * `storeRoles`. `activeStoreId` is the globally selected store.
 */
export type SessionUser = {
  id: string;
  name: string;
  email: string;
  username: string;
  phone: string | null;
  image: string | null;
  isSuperAdmin: boolean;
  globalRoleId: string | null;
  globalRoleName: string | null;
  /** Effective GLOBAL permissions: direct selections plus their automatic prerequisites. */
  globalPermissions: ReadonlySet<PermissionKey>;
  /** What the Global Role's administrator selected directly. */
  globalDirectPermissions?: ReadonlySet<PermissionKey>;
  storeRoles: StoreRoleAssignment[];
  activeStoreId: string | null;
  mustChangePassword: boolean;
  themePreference: string | null;
};

const ACTIVE_STORE_COOKIE = 'bms_store';

/**
 * A Super Administrator does not need a personal Store Role row per store: the
 * session synthesises one for every active store holding every STORE-scope
 * permission, so store-scoped checks stay uniform and synchronous. Regular
 * users never get this — their `storeRoles` is exactly what was assigned.
 */
function allStoreKeys(): ReadonlySet<PermissionKey> {
  return STORE_PERMISSION_KEYS;
}

/** The direct selections of a role row, filtered to known keys of that scope. */
function directKeysOf(rows: Array<{ permission: { key: string } }>, roleScope: RoleScope): PermissionKey[] {
  const out: PermissionKey[] = [];
  for (const row of rows) {
    const key = row.permission.key;
    if (!isKnownPermission(key)) continue; // a retired key can never widen a session
    if (permissionScope(key) !== roleScope) continue;
    out.push(key);
  }
  return out;
}

function permissionSetOf(rows: Array<{ permission: { key: string } }>): ReadonlySet<PermissionKey> {
  return new Set(rows.map((row) => row.permission.key as PermissionKey));
}

/**
 * Builds a SessionUser from a database row. Both role levels are loaded in one
 * query so a page render never needs a second round trip.
 */
export async function loadUser(userId: string): Promise<SessionUser | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      username: true,
      phone: true,
      image: true,
      isActive: true,
      isSuperAdmin: true,
      mustChangePassword: true,
      themePreference: true,
      globalRoleId: true,
      globalRole: {
        select: {
          id: true,
          name: true,
          scope: true,
          rolePermissions: { select: { permission: { select: { key: true } } } },
          dependencyChoices: { select: { permissionKey: true, chosenKey: true } },
        },
      },
      storeRoleAssignments: {
        // Inactive and soft-deleted stores are excluded from every session:
        // the assignment row itself is preserved, but it no longer grants a
        // store scope, appears in the switcher, or resolves as the active
        // store. Reactivating (or restoring) the store brings the scope back.
        // Because the exclusion happens here, a stale or forged active-store
        // cookie naming an inactive/deleted store can never resolve to it.
        where: { store: { deletedAt: null, isActive: true } },
        orderBy: { storeId: 'asc' },
        select: {
          storeId: true,
          roleId: true,
          role: {
            select: {
              name: true,
              scope: true,
              rolePermissions: { select: { permission: { select: { key: true } } } },
              dependencyChoices: { select: { permissionKey: true, chosenKey: true } },
            },
          },
        },
      },
    },
  });

  if (!user || !user.isActive) return null;

  /*
   * Each Store Role contributes its effective set: direct selections plus the
   * same-scope prerequisites the catalogue requires. Cross-scope prerequisites
   * (a Global permission a Store permission depends on) are deliberately NOT
   * added here — a Store Role never adds a Global permission to itself. They
   * are checked at authorization time against the user's Global Role instead.
   */
  const storeRoles: StoreRoleAssignment[] = user.storeRoleAssignments.map((assignment) => {
    const direct = directKeysOf(assignment.role.rolePermissions, 'STORE');
    const choices = choicesOf(assignment.role.dependencyChoices ?? []);
    return {
      storeId: assignment.storeId,
      roleId: assignment.roleId,
      roleName: assignment.role.name,
      permissions: effectivePermissionsOfRole(direct, 'STORE', choices),
      directPermissions: new Set(direct),
    };
  });

  if (user.isSuperAdmin) {
    const held = new Set(storeRoles.map((role) => role.storeId));
    const activeStores = await prisma.store.findMany({
      where: { isActive: true, deletedAt: null },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    for (const store of activeStores) {
      if (held.has(store.id)) continue;
      storeRoles.push({
        storeId: store.id,
        roleId: 'super-admin',
        roleName: 'Super Administrator',
        permissions: allStoreKeys(),
      });
    }
    storeRoles.sort((a, b) => a.storeId.localeCompare(b.storeId));
  }

  const globalDirect = directKeysOf(user.globalRole?.rolePermissions ?? [], 'GLOBAL');
  const globalChoices = choicesOf(user.globalRole?.dependencyChoices ?? []);

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    username: user.username,
    phone: user.phone,
    image: user.image,
    isSuperAdmin: user.isSuperAdmin,
    globalRoleId: user.globalRoleId,
    globalRoleName: user.globalRole?.name ?? null,
    globalPermissions: user.globalRole ? effectivePermissionsOfRole(globalDirect, 'GLOBAL', globalChoices) : new Set<PermissionKey>(),
    globalDirectPermissions: new Set(globalDirect),
    storeRoles,
    activeStoreId: null,
    mustChangePassword: user.mustChangePassword,
    themePreference: user.themePreference,
  };
}

/**
 * Resolves the globally selected store for a user.
 *
 * The value comes from the `bms_store` cookie, but it is only honoured when the
 * user actually holds a Store Role in that store. Otherwise the user's first
 * assigned store is used. Super Administrators may target any active store.
 */
export async function resolveActiveStore(user: SessionUser, storeId?: string | null): Promise<string | null> {
  const assigned = new Set(user.storeRoles.map((role) => role.storeId));
  let fromCookie: string | null = storeId ?? null;
  if (!storeId) {
    try {
      fromCookie = (await cookies()).get(ACTIVE_STORE_COOKIE)?.value ?? null;
    } catch {
      // Route handlers invoked outside a Next request scope (integration
      // tests) have no request-scoped cookie store; fall back to the
      // assigned-store default below.
      fromCookie = null;
    }
  }

  // The cookie is only honoured for a store the user actually holds a Store
  // Role in — a forged cookie can never widen access. Inactive and
  // soft-deleted stores hold no resolvable scope (their assignments are
  // filtered out when the session is built), so a stale cookie pointing at one
  // is safely ignored and the user's next permitted store resolves instead.
  if (fromCookie && assigned.has(fromCookie)) return fromCookie;
  return user.storeRoles[0]?.storeId ?? null;
}

/**
 * Session lookup with React `cache()` so one request reads the session once.
 * Cookie sessions and API bearer tokens use the same Better Auth validation and
 * application-user lookup, so neither transport gets a different access profile.
 */
async function loadSessionUserFromHeaders(requestHeaders: Headers): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session?.user) return null;

  const user = await loadUser(session.user.id);
  if (!user) return null;
  user.activeStoreId = await resolveActiveStore(user);
  return user;
}

export const getSessionUser = cache(async (): Promise<SessionUser | null> =>
  loadSessionUserFromHeaders(await headers()),
);

/** Direct request-header lookup for Route Handlers (cookies or Bearer token). */
export async function getApiSessionUser(requestHeaders: Headers): Promise<SessionUser | null> {
  return loadSessionUserFromHeaders(requestHeaders);
}

/**
 * The signed-in user, or a redirect to the sign-in page.
 *
 * A user without any Store Role is still a valid session — Global-only users
 * exist (for example a report analyst with no store) — so this never rejects
 * them; store-scoped guards do that with a specific message.
 */
export async function getPermittedUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect('/login');
  return user;
}

/** Same as `getPermittedUser` but for components that render both states. */
export const getActiveStoreUser = getPermittedUser;

/**
 * The store context a page should render against: the globally selected store
 * plus the Store Role held there. `null` means the user has no store access,
 * which pages translate into a "no store assigned" screen.
 */
export type ActiveStoreContext = {
  activeStoreId: string;
  roleId: string;
  roleName: string;
  permissions: ReadonlySet<PermissionKey>;
};

export function getActiveStoreContext(user: SessionUser): ActiveStoreContext | null {
  if (!user.activeStoreId) return null;
  const assignment = user.storeRoles.find((role) => role.storeId === user.activeStoreId);
  if (!assignment) return null;
  return {
    activeStoreId: assignment.storeId,
    roleId: assignment.roleId,
    roleName: assignment.roleName,
    permissions: assignment.permissions,
  };
}

/** Store IDs the user holds at least one Store Role in. */
export function assignedStoreIds(user: SessionUser): string[] {
  return user.storeRoles.map((role) => role.storeId);
}

/** The Store Role held in `storeId`, if any. */
export function storeRoleFor(user: SessionUser, storeId: string): StoreRoleAssignment | null {
  return user.storeRoles.find((role) => role.storeId === storeId) ?? null;
}

export const ACTIVE_STORE_COOKIE_NAME = ACTIVE_STORE_COOKIE;

/** Alias kept for pages that just need "the signed-in user or redirect". */
export const requireUser = getPermittedUser;

/** Store IDs the user holds at least one Store Role in. */
export function hasStoreAccess(user: SessionUser, storeId: string): boolean {
  if (user.isSuperAdmin) return true;
  return storeRoleFor(user, storeId) !== null;
}

/** Store access guard for record pages: throws when the store is not reachable. */
export async function requireStoreAccess(storeId: string, user?: SessionUser): Promise<SessionUser> {
  const current = user ?? (await requireUser());
  if (!hasStoreAccess(current, storeId)) {
    throw new ForbiddenError('You do not have access to that store.');
  }
  return current;
}

/**
 * Store access guard that also refuses inactive and soft-deleted stores.
 * A deleted store is always inactive as well, so operational workflows can
 * never open against one — the explicit `deletedAt` check keeps the error
 * precise and the guard correct even if data is edited by hand.
 */
export async function requireActiveStore(storeId: string, user?: SessionUser): Promise<SessionUser> {
  const current = await requireStoreAccess(storeId, user);
  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { id: true, isActive: true, deletedAt: true } });
  if (!store) throw new DomainError('The selected store no longer exists.', 'STORE_NOT_FOUND');
  if (store.deletedAt) throw new DomainError('The selected store has been deleted.', 'STORE_DELETED');
  if (!store.isActive) throw new DomainError('The selected store is inactive.', 'INACTIVE_STORE');
  return current;
}

export type StoreOption = { id: string; name: string; code: string; isActive: boolean };

/**
 * The store selector context: which stores the user may switch to and which one
 * is selected. The selectable set is exactly the stores the user holds a Store
 * Role in (every active store for a Super Administrator) — a regular user never
 * receives an implicit all-stores scope.
 */
export type StoreContext = {
  stores: StoreOption[];
  /** Concrete store id, or `'all'` when the aggregated view is selected. */
  activeStoreId: string;
  isAllStores: boolean;
};

export async function getStoreContext(): Promise<StoreContext> {
  const user = await getPermittedUser();
  const stores = await prisma.store.findMany({
    where: { isActive: true, deletedAt: null, ...(user.isSuperAdmin ? {} : { id: { in: assignedStoreIds(user) } }) },
    select: { id: true, name: true, code: true, isActive: true },
    orderBy: { name: 'asc' },
  });
  const allowed = new Set(stores.map((store) => store.id));
  const requested = (await cookies()).get(ACTIVE_STORE_COOKIE)?.value ?? null;
  // The aggregated cross-store view is a Super Administrator affordance;
  // regular users always work against one active store. Pages that aggregate
  // their permitted stores (Stock, Inventory) do so explicitly per permission.
  const mayAggregate = user.isSuperAdmin;
  if (requested === 'all' && mayAggregate) {
    return { stores, activeStoreId: 'all', isAllStores: true };
  }
  const resolved = await resolveActiveStore(user, requested && requested !== 'all' ? requested : null);
  // Final validation against the selectable set: a stale cookie (or a session
  // built before a store was deactivated) must never leave an inactive,
  // deleted, or unassigned store selected.
  const activeStoreId = resolved && allowed.has(resolved) ? resolved : (stores[0]?.id ?? resolved ?? '');
  return { stores, activeStoreId, isAllStores: false };
}
