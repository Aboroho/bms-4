import { IntegrationScopeError } from './errors';
import type { IntegrationConnectionStatus, IntegrationScope } from './types';

/**
 * Pure BUSINESS/STORE scope rules. Permission evaluation itself lives in the
 * application layer (it needs the authorization engine); these helpers are
 * the scope-shape invariants that must hold regardless of who asks.
 */

/** Enforces the scope/storeId invariant both in the DB (CHECK) and in code. */
export function assertScopeStoreInvariant(scopeType: IntegrationScope, storeId: string | null): void {
  if (scopeType === 'BUSINESS' && storeId) {
    throw new IntegrationScopeError('A business-scoped connection cannot be tied to a store.');
  }
  if (scopeType === 'STORE' && !storeId) {
    throw new IntegrationScopeError('A store-scoped connection requires a store.');
  }
}

export type ConnectionScopeShape = {
  scopeType: IntegrationScope;
  storeId: string | null;
  connectionStatus: IntegrationConnectionStatus;
  disconnectedAt: Date | null;
};

/**
 * Whether a connection may be used while operating in `contextStoreId`
 * (null = no store context, e.g. business-level tooling). BUSINESS
 * connections serve any context; STORE connections only their own store.
 * Permission checks (`*.business.use` / `*.store.use`) are layered on top
 * by the application service — this decides scope compatibility only.
 */
export function isConnectionUsableInStore(
  connection: ConnectionScopeShape,
  contextStoreId: string | null,
): boolean {
  if (connection.connectionStatus !== 'ACTIVE' || connection.disconnectedAt) return false;
  if (connection.scopeType === 'BUSINESS') return true;
  return contextStoreId !== null && connection.storeId === contextStoreId;
}

/** The permission family a connection's scope is managed/used under. */
export function scopePermissionFamily(scopeType: IntegrationScope): 'business' | 'store' {
  return scopeType === 'BUSINESS' ? 'business' : 'store';
}
