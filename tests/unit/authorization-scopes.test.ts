import { describe, expect, it } from 'vitest';

import {
  can,
  canGlobal,
  canInStore,
  getStoresWithPermission,
  type PermissionSubject,
} from '@/lib/auth/authorize';
import type { PermissionKey } from '@/lib/permissions';

/**
 * Scope-confusion invariants (pure, no DB):
 *  - a GLOBAL permission never satisfies a store-scoped check, and a STORE
 *    permission never satisfies a global check;
 *  - a STORE permission held in one store never satisfies a check against a
 *    different store the user is merely assigned to;
 *  - `can()` (active-store semantics) must not leak another store's grant.
 */

function subject(overrides: Partial<PermissionSubject> = {}): PermissionSubject {
  return {
    id: 'user-1',
    name: 'Scope Test',
    isSuperAdmin: false,
    globalPermissions: new Set<PermissionKey>(),
    storeRoles: [],
    activeStoreId: null,
    ...overrides,
  };
}

describe('permission scope separation', () => {
  it('does not let a GLOBAL grant satisfy a store-scoped check', () => {
    const user = subject({
      globalPermissions: new Set<PermissionKey>(['products.create']),
      storeRoles: [{ storeId: 'store-a', permissions: new Set() }],
      activeStoreId: 'store-a',
    });
    expect(canGlobal(user, 'products.create')).toBe(true);
    expect(canInStore(user, 'store-a', 'products.create')).toBe(false);
    expect(getStoresWithPermission(user, 'products.create')).toEqual([]);
  });

  it('does not let a STORE grant satisfy a global check', () => {
    const user = subject({
      storeRoles: [
        { storeId: 'store-a', permissions: new Set<PermissionKey>(['products.create', 'inventory.adjust', 'inventory.view']) },
      ],
      activeStoreId: 'store-a',
    });
    // Even a role row that (wrongly) carries a GLOBAL key cannot grant globally.
    expect(canGlobal(user, 'products.create')).toBe(false);
    expect(canInStore(user, 'store-a', 'inventory.adjust')).toBe(true);
    expect(canGlobal(user, 'inventory.adjust')).toBe(false);
  });

  it('authorises a store permission only in the store that grants it', () => {
    const user = subject({
      storeRoles: [
        { storeId: 'store-a', permissions: new Set<PermissionKey>(['inventory.adjust', 'inventory.view']) },
        { storeId: 'store-b', permissions: new Set() },
      ],
      activeStoreId: 'store-a',
    });
    expect(canInStore(user, 'store-a', 'inventory.adjust')).toBe(true);
    expect(canInStore(user, 'store-b', 'inventory.adjust')).toBe(false);
    expect(canInStore(user, 'store-b', 'inventory.view')).toBe(false);
    expect(getStoresWithPermission(user, 'inventory.adjust')).toEqual(['store-a']);
  });

  it('active-store checks do not leak another store’s grant when the selection changes', () => {
    const base = subject({
      storeRoles: [
        { storeId: 'store-a', permissions: new Set<PermissionKey>(['inventory.adjust', 'inventory.view']) },
        { storeId: 'store-b', permissions: new Set() },
      ],
    });
    expect(can({ ...base, activeStoreId: 'store-a' }, 'inventory.adjust')).toBe(true);
    expect(can({ ...base, activeStoreId: 'store-b' }, 'inventory.adjust')).toBe(false);
    expect(can({ ...base, activeStoreId: null }, 'inventory.adjust')).toBe(false);
  });

  it('super administrators hold both scopes everywhere (the only exception)', () => {
    const user = subject({ isSuperAdmin: true });
    expect(canGlobal(user, 'products.create')).toBe(true);
    expect(canInStore(user, 'any-store', 'inventory.adjust')).toBe(true);
  });

  it('unknown or wrong-scope keys never pass', () => {
    const user = subject({
      globalPermissions: new Set<PermissionKey>(['products.create']),
      storeRoles: [{ storeId: 'store-a', permissions: new Set<PermissionKey>(['inventory.adjust', 'inventory.view']) }],
      activeStoreId: 'store-a',
    });
    expect(canGlobal(user, 'inventory.adjust')).toBe(false);
    expect(canInStore(user, 'store-a', 'products.create')).toBe(false);
    expect(canInStore(user, null, 'inventory.adjust')).toBe(false);
    expect(canInStore(user, undefined, 'inventory.adjust')).toBe(false);
  });
});
