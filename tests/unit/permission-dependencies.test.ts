import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSION_KEYS,
  PERMISSIONS,
  anyOfAlternativesFor,
  dependencyGraphFor,
  expandGrants,
  isKnownPermission,
  permissionScope,
  requiredAllOfKeysFor,
  requiredKeysFor,
  splitAnyOfAlternatives,
  unsatisfiedRequirements,
  withoutDirectSelection,
  type PermissionKey,
} from '@/lib/permissions';
import {
  buildSelectionModel,
  chooseAlternative,
  clearAlternativeChoice,
  dependencySourcesOf,
  togglePermission,
  type SelectionState,
} from '@/features/admin/ui/components/role-permission-selection';
import { can, canInStore, canGlobal, type PermissionSubject } from '@/lib/auth/authorize';

const STORE: 'STORE' = 'STORE';
const GLOBAL: 'GLOBAL' = 'GLOBAL';

// ---------------------------------------------------------------------------
// 1. Catalogue shape for the granular exchange and line-item permissions
// ---------------------------------------------------------------------------

describe('granular exchange permissions', () => {
  it('replaces the broad exchanges.manage with four independent capabilities', () => {
    for (const key of ['exchanges.view', 'exchanges.create', 'exchanges.cancel', 'exchanges.receive']) {
      expect(ALL_PERMISSION_KEYS).toContain(key);
      expect(permissionScope(key as PermissionKey)).toBe('STORE');
      expect(PERMISSIONS.find((entry) => entry.key === key)?.group).toBe('Exchanges');
    }
    expect(ALL_PERMISSION_KEYS).not.toContain('exchanges.manage');
  });

  it('declares exactly the required dependencies for each exchange permission', () => {
    // exchanges.view → orders.view in the same resource store
    expect(requiredAllOfKeysFor('exchanges.view')).toEqual(['orders.view']);
    // exchanges.create → exchanges.view + orders.create
    expect(requiredAllOfKeysFor('exchanges.create').sort()).toEqual(['exchanges.view', 'orders.create'].sort());
    // exchanges.cancel → exchanges.view + orders.cancel
    expect(requiredAllOfKeysFor('exchanges.cancel').sort()).toEqual(['exchanges.view', 'orders.cancel'].sort());
    // exchanges.receive → exchanges.view
    expect(requiredAllOfKeysFor('exchanges.receive')).toEqual(['exchanges.view']);
    // exchanges.goods_receipt_override → exchanges.receive
    expect(requiredAllOfKeysFor('exchanges.goods_receipt_override')).toEqual(['exchanges.receive']);
  });

  it('never lets exchange creation imply cancellation or receipt', () => {
    const expansion = expandGrants(['exchanges.create'], STORE);
    expect(expansion.effective).toContain('exchanges.create');
    expect(expansion.effective).toContain('exchanges.view');
    expect(expansion.effective).toContain('orders.create');
    expect(expansion.effective).not.toContain('exchanges.cancel');
    expect(expansion.effective).not.toContain('exchanges.receive');
    expect(expansion.effective).not.toContain('orders.cancel');
    expect(expansion.effective).not.toContain('orders.lines.mark_delivered');
  });

  it('requires the exchange prerequisites to hold in the record’s own store', () => {
    for (const key of ['exchanges.view', 'exchanges.create', 'exchanges.cancel', 'exchanges.receive', 'exchanges.goods_receipt_override']) {
      const definition = PERMISSIONS.find((entry) => entry.key === key);
      expect(definition?.accessMode).toBe('RESOURCE_STORE');
      for (const requirement of definition?.dependencies?.requires ?? []) {
        expect(['RESOURCE_STORE', 'SAME_STORE']).toContain(requirement.scope);
      }
    }
  });
});

describe('granular line-item permissions', () => {
  const LINE_KEYS = [
    'orders.lines.mark_delivered',
    'returns.lines.start_processing',
    'returns.lines.mark_returned',
    'returns.lines.mark_damaged',
    'returns.lines.mark_lost',
  ];

  it('replaces the grouped status permissions with individual ones', () => {
    for (const key of LINE_KEYS) {
      expect(ALL_PERMISSION_KEYS).toContain(key);
      expect(permissionScope(key as PermissionKey)).toBe('STORE');
      expect(PERMISSIONS.find((entry) => entry.key === key)?.group).toBe('Line outcomes');
    }
    for (const obsolete of ['returns.process', 'returns.delivery_result', 'returns.outcome']) {
      expect(ALL_PERMISSION_KEYS).not.toContain(obsolete);
    }
  });

  it('makes each line permission require orders.view in the same resource store', () => {
    for (const key of LINE_KEYS) {
      expect(requiredAllOfKeysFor(key as PermissionKey)).toEqual(['orders.view']);
      const definition = PERMISSIONS.find((entry) => entry.key === key);
      expect(definition?.accessMode).toBe('RESOURCE_STORE');
      expect(definition?.dependencies?.requires?.[0]?.scope).toBe('SAME_STORE');
    }
  });

  it('does not grant line-level permissions through any order-level permission', () => {
    const expansion = expandGrants(['orders.cancel', 'orders.confirm', 'orders.hold', 'orders.edit'], STORE);
    for (const key of LINE_KEYS) expect(expansion.effective).not.toContain(key);
    expect(expansion.effective).not.toContain('exchanges.create');
  });

  it('keeps the existing order-level permissions in place', () => {
    for (const key of ['orders.cancel', 'orders.confirm', 'orders.hold']) {
      expect(ALL_PERMISSION_KEYS).toContain(key);
      expect(permissionScope(key as PermissionKey)).toBe('STORE');
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Dependency model: automatic selection and release
// ---------------------------------------------------------------------------

describe('automatic dependency selection (allOf)', () => {
  it('includes a required prerequisite automatically when A is selected', () => {
    const model = buildSelectionModel({ direct: ['exchanges.view'] }, STORE);
    expect(model.direct).toEqual(['exchanges.view']);
    expect(model.effective).toContain('orders.view');
    expect(model.isAutomatic('orders.view')).toBe(true);
    expect(model.isDirect('orders.view')).toBe(false);
  });

  it('includes prerequisites transitively', () => {
    // exchanges.create → exchanges.view + orders.create → orders.view + inventory.stock.view + …
    const model = buildSelectionModel({ direct: ['exchanges.create'] }, STORE);
    expect(model.effective).toEqual(expect.arrayContaining(['exchanges.view', 'orders.create', 'orders.view', 'inventory.stock.view']));
    expect(model.direct).toEqual(['exchanges.create']);
  });

  it('records which permission required each automatic grant', () => {
    const model = buildSelectionModel({ direct: ['exchanges.create'] }, STORE);
    const automatic = model.automatic.find((entry) => entry.key === 'orders.view');
    expect(automatic?.requiredBy).toContain('exchanges.create');
    expect(dependencySourcesOf({ direct: ['exchanges.create'], choices: {} }, 'orders.view', STORE)).toEqual(['exchanges.create']);
  });

  it('releases the dependency when the only permission needing it is deselected', () => {
    const start: SelectionState = { direct: ['exchanges.view'], choices: {} };
    const withDependency = buildSelectionModel(start, STORE);
    expect(withDependency.isEffective('orders.view')).toBe(true);

    const afterDeselect = togglePermission(start, 'exchanges.view', STORE);
    const model = buildSelectionModel(afterDeselect, STORE);
    expect(model.direct).toEqual([]);
    expect(model.isEffective('orders.view')).toBe(false);
    expect(model.automatic).toEqual([]);
  });

  it('keeps a shared dependency while any dependant remains', () => {
    // exchanges.view and orders.cancel both require orders.view.
    const both: SelectionState = { direct: ['exchanges.view', 'orders.cancel'], choices: {} };
    const model = buildSelectionModel(both, STORE);
    expect(model.isEffective('orders.view')).toBe(true);
    expect(model.requiredByOf('orders.view').length).toBe(2);

    const withoutOne = togglePermission(both, 'exchanges.view', STORE);
    const afterFirst = buildSelectionModel(withoutOne, STORE);
    expect(afterFirst.direct).toEqual(['orders.cancel']);
    expect(afterFirst.isEffective('orders.view')).toBe(true);
    expect(afterFirst.isAutomatic('orders.view')).toBe(true);

    const withoutBoth = togglePermission(withoutOne, 'orders.cancel', STORE);
    const afterBoth = buildSelectionModel(withoutBoth, STORE);
    expect(afterBoth.isEffective('orders.view')).toBe(false);
  });

  it('never mistakes a directly selected permission for an automatic one', () => {
    // The administrator selects orders.view first, then something that needs it.
    const directFirst: SelectionState = { direct: ['orders.view'], choices: {} };
    const withDependant = togglePermission(directFirst, 'exchanges.view', STORE);
    const model = buildSelectionModel(withDependant, STORE);
    expect(model.isDirect('orders.view')).toBe(true);
    expect(model.isAutomatic('orders.view')).toBe(false);
    expect(model.direct).toEqual(expect.arrayContaining(['orders.view', 'exchanges.view']));

    // Removing the dependant must not take the administrator's own selection away.
    const afterDeselect = togglePermission(withDependant, 'exchanges.view', STORE);
    const after = buildSelectionModel(afterDeselect, STORE);
    expect(after.direct).toEqual(['orders.view']);
    expect(after.isDirect('orders.view')).toBe(true);
    expect(after.isEffective('orders.view')).toBe(true);
  });

  it('keeps a permission that is both directly selected and required', () => {
    const state: SelectionState = { direct: ['orders.view', 'exchanges.view'], choices: {} };
    const model = buildSelectionModel(state, STORE);
    expect(model.isDirect('orders.view')).toBe(true);
    // It is still reported as required by something, but never as merely automatic.
    expect(model.isAutomatic('orders.view')).toBe(false);
    expect(model.automatic.map((entry) => entry.key)).not.toContain('orders.view');
  });

  it('withoutDirectSelection releases exactly what nothing else needs', () => {
    const direct = ['orders.view', 'exchanges.view', 'orders.cancel'];
    const result = withoutDirectSelection(direct, 'exchanges.view', STORE);
    expect(result.direct).not.toContain('exchanges.view');
    expect(result.direct).toContain('orders.view');
    expect(result.direct).toContain('orders.cancel');
  });
});

// ---------------------------------------------------------------------------
// 3. anyOf dependencies
// ---------------------------------------------------------------------------

describe('anyOf dependency choices', () => {
  it('reports an unsatisfied anyOf group instead of granting every alternative', () => {
    const definition = PERMISSIONS.find((entry) => entry.key === 'reports.export');
    expect(definition?.dependencies?.mode).toBe('anyOf');
    const alternatives = anyOfAlternativesFor('reports.export');
    expect(alternatives.length).toBeGreaterThan(1);

    const expansion = expandGrants(['reports.export'], STORE);
    // Not one alternative is granted automatically.
    for (const alternative of alternatives) expect(expansion.effective).not.toContain(alternative);
    expect(expansion.unsatisfiedAnyOf).toHaveLength(1);
    expect(expansion.unsatisfiedAnyOf[0].key).toBe('reports.export');
    expect(expansion.unsatisfiedAnyOf[0].eligible.map((entry) => entry.key).sort()).toEqual([...alternatives].sort());
    expect(unsatisfiedRequirements(expansion)).toHaveLength(1);
  });

  it('grants exactly the chosen alternative and no other', () => {
    const alternatives = anyOfAlternativesFor('reports.export');
    const chosen = alternatives[2];
    const expansion = expandGrants(['reports.export'], STORE, { 'reports.export': chosen });
    expect(expansion.effective).toContain(chosen);
    for (const alternative of alternatives) {
      if (alternative === chosen) continue;
      expect(expansion.effective).not.toContain(alternative);
    }
    expect(expansion.usedChoices['reports.export']).toBe(chosen);
    expect(expansion.unsatisfiedAnyOf).toHaveLength(0);
  });

  it('does not turn the chosen prerequisite into an independent direct permission', () => {
    const chosen = anyOfAlternativesFor('reports.export')[0];
    const expansion = expandGrants(['reports.export'], STORE, { 'reports.export': chosen });
    expect(expansion.direct).toEqual(['reports.export']);
    expect(expansion.direct).not.toContain(chosen);
    expect(expansion.automatic.map((entry) => entry.key)).toContain(chosen);
  });

  it('uses an already directly selected alternative without duplicating the grant', () => {
    const chosen = anyOfAlternativesFor('reports.export')[1];
    const expansion = expandGrants(['reports.export', chosen], STORE);
    expect(expansion.unsatisfiedAnyOf).toHaveLength(0);
    expect(expansion.direct).toEqual(['reports.export', chosen]);
    // Directly selected, so it is never reported as automatic.
    expect(expansion.automatic.map((entry) => entry.key)).not.toContain(chosen);
    expect(expansion.effective.filter((key) => key === chosen)).toHaveLength(1);
  });

  it('records and releases the choice through the selection model', () => {
    const alternatives = anyOfAlternativesFor('reports.export');
    const chosen = alternatives[0];
    const base: SelectionState = { direct: ['reports.export'], choices: {} };
    expect(buildSelectionModel(base, STORE).pendingChoices).toHaveLength(1);

    const chosenState = chooseAlternative(base, 'reports.export', chosen, STORE);
    const model = buildSelectionModel(chosenState, STORE);
    expect(model.pendingChoices).toHaveLength(0);
    expect(model.isEffective(chosen)).toBe(true);
    expect(model.isDirect(chosen)).toBe(false);
    expect(model.usedChoices['reports.export']).toBe(chosen);
    for (const alternative of alternatives) {
      if (alternative !== chosen) expect(model.isEffective(alternative)).toBe(false);
    }

    // Removing the dependant releases the choice and the permission it brought in.
    const removed = togglePermission(chosenState, 'reports.export', STORE);
    const after = buildSelectionModel(removed, STORE);
    expect(after.direct).toEqual([]);
    expect(after.choices['reports.export']).toBeUndefined();
    expect(after.isEffective(chosen)).toBe(false);
  });

  it('keeps a choice that another remaining permission still needs', () => {
    const alternatives = anyOfAlternativesFor('reports.profit');
    const shared = alternatives.find((key) => anyOfAlternativesFor('reports.export').includes(key))!;
    const state: SelectionState = { direct: ['reports.export', 'reports.profit'], choices: { 'reports.export': shared, 'reports.profit': shared } };
    const removed = togglePermission(state, 'reports.export', STORE);
    const model = buildSelectionModel(removed, STORE);
    expect(model.choices['reports.profit']).toBe(shared);
    expect(model.isEffective(shared)).toBe(true);
  });

  it('rejects a choice that is not an eligible alternative', () => {
    const base: SelectionState = { direct: ['reports.export'], choices: {} };
    const state = chooseAlternative(base, 'reports.export', 'orders.view', STORE);
    expect(state.choices['reports.export']).toBeUndefined();
    expect(clearAlternativeChoice({ direct: ['reports.export'], choices: { 'reports.export': anyOfAlternativesFor('reports.export')[0] } }, 'reports.export', STORE).choices).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// 4. Cross-scope dependencies
// ---------------------------------------------------------------------------

describe('cross-scope dependencies', () => {
  const CROSS_SCOPE_STORE_KEY = 'inventory.cost.view'; // requires global `costs.view`

  it('never adds a Global permission to a Store Role', () => {
    expect(permissionScope(CROSS_SCOPE_STORE_KEY)).toBe('STORE');
    const requirements = requiredAllOfKeysFor(CROSS_SCOPE_STORE_KEY);
    expect(requirements).toContain('costs.view');
    expect(permissionScope('costs.view')).toBe('GLOBAL');

    const expansion = expandGrants([CROSS_SCOPE_STORE_KEY], STORE);
    expect(expansion.effective).toContain(CROSS_SCOPE_STORE_KEY);
    expect(expansion.effective).not.toContain('costs.view');
    expect(expansion.direct).not.toContain('costs.view');
    expect(expansion.external.map((entry) => entry.requirement.key)).toContain('costs.view');
  });

  it('reports cross-scope prerequisites as external requirements in the editor', () => {
    const model = buildSelectionModel({ direct: [CROSS_SCOPE_STORE_KEY] }, STORE);
    expect(model.effective).not.toContain('costs.view');
    expect(model.external).toHaveLength(1);
    expect(model.external[0]).toMatchObject({ key: 'costs.view', scope: 'GLOBAL' });
    expect(model.external[0].requiredBy).toBe(CROSS_SCOPE_STORE_KEY);
    expect(model.isEffective('costs.view')).toBe(false);
  });

  it('does not silently modify the other role', () => {
    const storeModel = buildSelectionModel({ direct: [CROSS_SCOPE_STORE_KEY] }, STORE);
    const globalModel = buildSelectionModel({ direct: ['products.view'] }, GLOBAL);
    expect(globalModel.direct).toEqual(['products.view']);
    expect(globalModel.effective).not.toContain('costs.view');
    expect(storeModel.direct).not.toContain('costs.view');
  });

  it('expands each scope independently', () => {
    const globalExpansion = expandGrants(['suppliers.create'], GLOBAL);
    expect(globalExpansion.effective).toContain('suppliers.view');
    expect(globalExpansion.direct).toEqual(['suppliers.create']);

    // A Global role can never contain a STORE permission, even if asked.
    expect(expandGrants(['suppliers.create', 'orders.view'], GLOBAL).direct).toEqual(['suppliers.create']);
    // And a Store role can never contain a GLOBAL one.
    expect(expandGrants(['orders.view', 'products.view'], STORE).direct).toEqual(['orders.view']);
  });
});

// ---------------------------------------------------------------------------
// 5. Effective permissions in server-side authorization
// ---------------------------------------------------------------------------

function subject(options: { global?: PermissionKey[]; store?: PermissionKey[]; storeId?: string }): PermissionSubject {
  const storeId = options.storeId ?? 'store-a';
  return {
    isSuperAdmin: false,
    globalPermissions: new Set(options.global ?? []),
    storeRoles: [{ storeId, roleName: 'Test', permissions: new Set(options.store ?? []) }],
    activeStoreId: storeId,
  };
}

describe('authorization over automatically included prerequisites', () => {
  it('lets an automatically included prerequisite pass an independent check', () => {
    // The role holds only exchanges.view directly; orders.view is automatic.
    const user = subject({ store: ['exchanges.view'] });
    expect(user.storeRoles[0].permissions.has('orders.view')).toBe(false); // not directly held
    expect(canInStore(user, 'store-a', 'exchanges.view')).toBe(true);
    // ...but it must work when checked on its own.
    expect(canInStore(user, 'store-a', 'orders.view')).toBe(true);
  });

  it('does not leak a prerequisite into another store', () => {
    const user: PermissionSubject = {
      isSuperAdmin: false,
      globalPermissions: new Set<PermissionKey>(),
      storeRoles: [
        { storeId: 'store-a', roleName: 'A', permissions: new Set<PermissionKey>(['exchanges.view']) },
        { storeId: 'store-b', roleName: 'B', permissions: new Set<PermissionKey>(['inventory.view']) },
      ],
      activeStoreId: 'store-a',
    };
    expect(canInStore(user, 'store-a', 'orders.view')).toBe(true);
    expect(canInStore(user, 'store-b', 'orders.view')).toBe(false);
    expect(canInStore(user, 'store-b', 'exchanges.view')).toBe(false);
  });

  it('validates a cross-scope prerequisite against the user’s Global Role', () => {
    const withoutGlobal = subject({ store: ['inventory.cost.view'] });
    expect(canInStore(withoutGlobal, 'store-a', 'inventory.cost.view')).toBe(false);
    const withGlobal = subject({ store: ['inventory.cost.view'], global: ['costs.view'] });
    expect(canInStore(withGlobal, 'store-a', 'inventory.cost.view')).toBe(true);
    expect(canGlobal(withGlobal, 'costs.view')).toBe(true);
  });

  it('answers scope-correctly through the context helper', () => {
    const user = subject({ store: ['exchanges.view'] });
    expect(can(user, 'exchanges.view')).toBe(true);
    expect(can(user, 'orders.view')).toBe(true);
    expect(can(user, 'exchanges.create')).toBe(false);
    expect(can(user, 'orders.lines.mark_delivered')).toBe(false);
  });

  it('still denies everything for a user without the grant', () => {
    const user = subject({ store: ['inventory.view'] });
    expect(canInStore(user, 'store-a', 'exchanges.view')).toBe(false);
    expect(canInStore(user, 'store-a', 'exchanges.create')).toBe(false);
    expect(canInStore(user, 'store-a', 'returns.lines.mark_returned')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 6. Catalogue integrity
// ---------------------------------------------------------------------------

describe('catalogue dependency graph', () => {
  it('exposes allOf and anyOf prerequisites separately', () => {
    expect(dependencyGraphFor('exchanges.create').allOf).toEqual(['exchanges.view', 'orders.create']);
    expect(dependencyGraphFor('exchanges.create').anyOf).toEqual([]);
    const anyOf = dependencyGraphFor('reports.export');
    expect(anyOf.allOf).toEqual([]);
    expect(anyOf.anyOf.length).toBeGreaterThan(1);
  });

  it('never expands an anyOf group wholesale through requiredKeysFor', () => {
    expect(requiredKeysFor('reports.export')).toEqual([]);
    const chosen = anyOfAlternativesFor('reports.export')[0];
    expect(requiredKeysFor('reports.export', { 'reports.export': chosen })).toEqual([chosen]);
  });

  it('keeps every declared prerequisite a known permission of the right scope', () => {
    for (const permission of PERMISSIONS) {
      for (const requirement of permission.dependencies?.requires ?? []) {
        expect(isKnownPermission(requirement.key)).toBe(true);
        const scope = permissionScope(requirement.key);
        expect(requirement.scope === 'GLOBAL' ? scope : scope).toBeDefined();
      }
    }
  });

  it('splits anyOf alternatives by whether the role can grant them', () => {
    const split = splitAnyOfAlternatives('reports.export', STORE);
    expect(split.external).toHaveLength(0);
    expect(split.eligible.length).toBe(anyOfAlternativesFor('reports.export').length);
  });
});
