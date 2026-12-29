import type { IntegrationConnection } from '@prisma/client';

import {
  canGlobal,
  requireGlobalPermission,
  requireResourceStorePermission,
} from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { getStoresWithPermission } from '@/lib/auth/authorize';
import { IntegrationScopeError } from '../domain/errors';
import { isConnectionUsableInStore } from '../domain/scope-policy';

/**
 * Scope-aware authorization for connection records. The record's own scope
 * decides which permission family applies — a BUSINESS connection is never
 * authorized through a store role, and a STORE connection never through the
 * global role (Super Administrators pass both, per the authorization engine).
 */

export function assertCanViewConnection(user: SessionUser, connection: IntegrationConnection): void {
  if (connection.scopeType === 'BUSINESS') {
    requireGlobalPermission(user, 'integrations.business.view');
  } else {
    requireResourceStorePermission(user, connection.storeId ?? '', 'integrations.store.view');
  }
}

export function assertCanManageConnection(user: SessionUser, connection: IntegrationConnection): void {
  if (connection.scopeType === 'BUSINESS') {
    requireGlobalPermission(user, 'integrations.business.manage');
  } else {
    requireResourceStorePermission(user, connection.storeId ?? '', 'integrations.store.manage');
  }
}

/**
 * Full "may this user operate through this connection from this store
 * context" check used by service resolution: scope compatibility first
 * (a STORE connection never crosses stores), then the matching `use`
 * permission in the connection's own scope.
 */
export function assertCanUseConnection(
  user: SessionUser,
  connection: IntegrationConnection,
  contextStoreId: string | null,
): void {
  const usable = isConnectionUsableInStore(
    {
      scopeType: connection.scopeType,
      storeId: connection.storeId,
      connectionStatus: connection.connectionStatus,
      disconnectedAt: connection.disconnectedAt,
    },
    contextStoreId,
  );
  if (!usable) {
    throw new IntegrationScopeError(
      connection.scopeType === 'STORE'
        ? 'This connection belongs to another store and cannot be used here.'
        : 'This connection is not active.',
    );
  }
  if (connection.scopeType === 'BUSINESS') {
    requireGlobalPermission(user, 'integrations.business.use');
  } else {
    requireResourceStorePermission(user, connection.storeId ?? '', 'integrations.store.use');
  }
}

/** Stores whose store-scoped connections the user may view (for listings). */
export function viewableStoreIds(user: SessionUser): string[] {
  return getStoresWithPermission(user, 'integrations.store.view');
}

export function canViewBusinessConnections(user: SessionUser): boolean {
  return canGlobal(user, 'integrations.business.view');
}
