import 'server-only';

import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/db';
import { ForbiddenError, DomainError } from '@/lib/errors';
import type { PermissionKey, PermissionSet } from '@/lib/permissions';

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  username: string;
  phone: string | null;
  image: string | null;
  roleId: string;
  roleName: string;
  isAdministrator: boolean;
  permissions: PermissionSet;
  storeIds: string[]; // empty means "all stores" for administrators
  /** Stores this user may create customer orders from (empty = all, for administrators). */
  orderStoreIds?: string[];
  /** Stores whose stock this user may read (empty = all, for administrators). */
  stockViewStoreIds?: string[];
  primaryStoreId: string | null;
  mustChangePassword: boolean;
  themePreference: string | null;
};

export type StoreContext = {
  /** Stores the user may select; administrators see every active store. */
  stores: Array<{ id: string; name: string; code: string; isActive: boolean }>;
  activeStoreId: string;
  isAllStores: boolean;
};

/**
 * Loads the current user together with role permissions and store access.
 * Cookie sessions and API bearer tokens use the same Better Auth validation and
 * application-user lookup, so neither transport gets a different access profile.
 */
async function loadSessionUserFromHeaders(requestHeaders: Headers): Promise<SessionUser | null> {
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session?.user) return null;

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: {
      id: true,
      name: true,
      email: true,
      username: true,
      phone: true,
      image: true,
      isActive: true,
      mustChangePassword: true,
      themePreference: true,
      roleId: true,
      primaryStoreId: true,
      role: {
        select: {
          name: true,
          isAdministrator: true,
          rolePermissions: { select: { permission: { select: { key: true } } } },
        },
      },
      stores: { select: { storeId: true } },
      orderStores: { select: { storeId: true } },
      stockViewStores: { select: { storeId: true } },
    },
  });
  if (!user || !user.isActive) return null;

  const permissions = new Set(
    user.role.rolePermissions.map((rp) => rp.permission.key as PermissionKey),
  );

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    username: user.username ?? user.email,
    phone: user.phone,
    image: user.image,
    roleId: user.roleId,
    roleName: user.role.name,
    isAdministrator: user.role.isAdministrator,
    permissions,
    storeIds: user.role.isAdministrator ? [] : user.stores.map((s) => s.storeId),
    orderStoreIds: user.role.isAdministrator ? [] : user.orderStores.map((s) => s.storeId),
    stockViewStoreIds: user.role.isAdministrator ? [] : user.stockViewStores.map((s) => s.storeId),
    primaryStoreId: user.primaryStoreId,
    mustChangePassword: user.mustChangePassword,
    themePreference: user.themePreference,
  };
}

/** Direct request-header lookup for Route Handlers (cookies or Bearer token). */
export async function getApiSessionUser(requestHeaders: Headers): Promise<SessionUser | null> {
  return loadSessionUserFromHeaders(requestHeaders);
}

/** Cached per-request lookup for layouts, pages and server actions. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> =>
  loadSessionUserFromHeaders(await headers()),
);

export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect('/login');
  return user;
}

/** The app-level authorization guard used by pages, actions and route handlers. */
export async function requirePermission(...keys: PermissionKey[]): Promise<SessionUser> {
  const user = await requireUser();
  if (user.isAdministrator) return user;
  for (const key of keys) {
    if (!user.permissions.has(key)) {
      throw new ForbiddenError(`You need the "${key}" permission to perform this action.`);
    }
  }
  return user;
}

/**
 * A page-level check that returns the user instead of throwing when the role
 * lacks the permission. Use it where a readable "you do not have access" screen
 * is better than an error: a thrown ForbiddenError from a server component
 * reaches the user as a 500, which reads like the app is broken.
 */
export async function getPermittedUser(...keys: PermissionKey[]): Promise<{ user: SessionUser; allowed: boolean }> {
  const user = await requireUser();
  if (user.isAdministrator) return { user, allowed: true };
  return { user, allowed: keys.every((key) => user.permissions.has(key)) };
}

export function canAccessStore(user: SessionUser, storeId: string): boolean {
  if (user.isAdministrator) return true;
  return user.storeIds.includes(storeId);
}

export async function requireStoreAccess(storeId: string, user?: SessionUser): Promise<SessionUser> {
  const current = user ?? (await requireUser());
  if (!canAccessStore(current, storeId)) {
    throw new ForbiddenError('You do not have access to that store.');
  }
  return current;
}

export async function requireActiveStore(storeId: string, user?: SessionUser): Promise<SessionUser> {
  const current = await requireStoreAccess(storeId, user);
  const store = await prisma.store.findUnique({ where: { id: storeId }, select: { id: true, isActive: true } });
  if (!store || !store.isActive) throw new DomainError('The selected store is inactive.', 'INACTIVE_STORE');
  return current;
}

/**
 * Resolves which stores the user can see and picks the active store from the
 * `bms_store` cookie, falling back to their primary store. Administrators may
 * select "all stores"; non-administrators are always scoped to one store.
 */
export async function getStoreContext(): Promise<StoreContext> {
  const user = await requireUser();
  const requestedStoreId = (await cookies()).get('bms_store')?.value ?? null;
  const stores = await prisma.store.findMany({
    where: user.isAdministrator ? { isActive: true } : { isActive: true, id: { in: user.storeIds.length ? user.storeIds : ['__none__'] } },
    select: { id: true, name: true, code: true, isActive: true },
    orderBy: { name: 'asc' },
  });
  const allowed = new Set(stores.map((s) => s.id));
  const requested = requestedStoreId && requestedStoreId !== 'all' ? requestedStoreId : null;
  if (requested && allowed.has(requested)) {
    return { stores, activeStoreId: requested, isAllStores: false };
  }
  if (user.isAdministrator) {
    return { stores, activeStoreId: 'all', isAllStores: true };
  }
  const fallback = (user.primaryStoreId && allowed.has(user.primaryStoreId) ? user.primaryStoreId : stores[0]?.id) ?? '';
  return { stores, activeStoreId: fallback, isAllStores: false };
}
