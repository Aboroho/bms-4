import 'server-only';

import { DomainError, ForbiddenError } from '@/lib/errors';
import type { PermissionKey } from '@/lib/permissions';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Service-layer authorization.
 *
 * Session loading lives in `@/lib/auth/session` (it needs `next/headers`), which
 * makes it unsuitable for the feature services that tests and background jobs
 * also call. These helpers take an already-loaded `SessionUser` and are the
 * single enforcement point every service uses: the UI may hide an action, but a
 * service call — from a Server Action, a route handler, a test or a script — is
 * authorised here.
 */

function permissionSet(user: SessionUser): ReadonlySet<string> {
  return user.permissions instanceof Set ? (user.permissions as ReadonlySet<string>) : new Set(user.permissions as never);
}

export function hasPermission(user: SessionUser, key: PermissionKey): boolean {
  if (user.isAdministrator) return true;
  return permissionSet(user).has(key);
}

/** Throws unless the user holds every listed permission (administrators bypass). */
export function assertPermission(user: SessionUser, ...keys: PermissionKey[]): void {
  if (user.isAdministrator) return;
  const granted = permissionSet(user);
  for (const key of keys) {
    if (!granted.has(key)) {
      throw new ForbiddenError(`You need the "${key}" permission to perform this action.`);
    }
  }
}

/** Throws unless the user holds at least one of the listed permissions. */
export function assertAnyPermission(user: SessionUser, ...keys: PermissionKey[]): void {
  if (user.isAdministrator) return;
  const granted = permissionSet(user);
  if (!keys.some((key) => granted.has(key))) {
    throw new ForbiddenError(`You need one of these permissions: ${keys.join(', ')}.`);
  }
}

/** Administrators reach every store; everyone else only their assigned stores. */
export function assertStoreAccess(user: SessionUser, storeId: string | null | undefined): void {
  if (user.isAdministrator) return;
  if (!storeId || !user.storeIds.includes(storeId)) {
    throw new ForbiddenError('You do not have access to that store.');
  }
}

/** Store access for operations that span stores (transfers, purchases). */
export function assertStoresAccess(user: SessionUser, storeIds: Array<string | null | undefined>): void {
  if (user.isAdministrator) return;
  for (const storeId of storeIds) assertStoreAccess(user, storeId);
}

/**
 * Store scope for list/read services: returns the store filter a query must
 * apply, or `null` when the user may see every store.
 */
export function storeScope(user: SessionUser, requestedStoreId?: string | null): string[] | null {
  if (requestedStoreId) {
    assertStoreAccess(user, requestedStoreId);
    return [requestedStoreId];
  }
  if (user.isAdministrator) return null;
  if (user.storeIds.length === 0) {
    throw new DomainError('Your account is not assigned to any store.', 'NO_STORE');
  }
  return user.storeIds;
}
