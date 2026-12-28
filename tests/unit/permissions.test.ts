import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSION_KEYS,
  PERMISSIONS,
  evaluateDependencies,
  hasAnyPermissionIn,
  hasPermissionIn,
  isElevated,
  permissionLabel,
  permissionScope,
  type PermissionKey,
} from '@/lib/permissions';
import { canResolveDeliveryAttention } from '@/features/orders/shared';
import { visibleGroups } from '@/features/auth/ui/navigation';

const REQUIRED_ELEVATED = [
  'inventory.override',
  'orders.edit_after_dispatch',
  'orders.stock_override',
  'exchanges.goods_receipt_override',
  'refunds.override',
];

describe('permission catalogue', () => {
  it('marks the business-critical overrides as elevated risk', () => {
    for (const key of REQUIRED_ELEVATED) {
      expect(isElevated(key as never)).toBe(true);
    }
  });

  it('declares an explicit scope for every permission', () => {
    for (const permission of PERMISSIONS) {
      expect(['GLOBAL', 'STORE']).toContain(permission.scope);
      expect(permissionScope(permission.key)).toBe(permission.scope);
    }
  });

  it('declares the order-creation prerequisite chain', () => {
    const definition = PERMISSIONS.find((permission) => permission.key === 'orders.create');
    expect(definition?.dependencies?.mode).toBe('allOf');
    const requirements = definition?.dependencies?.requires ?? [];
    expect(requirements).toContainEqual(expect.objectContaining({ key: 'inventory.stock.view', scope: 'SAME_STORE' }));
    expect(requirements).toContainEqual(expect.objectContaining({ key: 'products.lookup', scope: 'GLOBAL' }));
    expect(requirements).toContainEqual(expect.objectContaining({ key: 'customers.lookup', scope: 'GLOBAL' }));
  });

  it('evaluates dependency groups with their scope semantics', () => {
    const result = evaluateDependencies('orders.create', {
      globalHas: (key) => key === 'products.lookup' || key === 'customers.lookup',
      storeHas: (storeId, key) => storeId === 'store-a' && key === 'inventory.stock.view',
      dependencyContext: { activeStoreId: 'store-a', authorizedStoreIds: ['store-a'], resourceStoreId: 'store-a' },
    });
    expect(result.satisfied).toBe(true);
    const missing = evaluateDependencies('orders.create', {
      globalHas: () => true,
      storeHas: () => false,
      dependencyContext: { activeStoreId: 'store-a', authorizedStoreIds: ['store-a'], resourceStoreId: 'store-a' },
    });
    expect(missing.satisfied).toBe(false);
  });

  it('has unique keys and every entry is declared in the union type', () => {
    const keys: string[] = PERMISSIONS.map((permission) => permission.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(ALL_PERMISSION_KEYS.length).toBe(keys.length);
    expect(keys).not.toContain('orders.dispatch');
  });

  it('defines all rack capabilities as separate non-admin permissions', () => {
    for (const key of [
      'inventory.racks.view',
      'inventory.racks.manage',
      'inventory.racks.in',
      'inventory.racks.out',
      'inventory.racks.transfer',
    ]) {
      expect(PERMISSIONS.find((permission) => permission.key === key)).toMatchObject({ group: 'Inventory', riskLevel: 'STANDARD', scope: 'STORE' });
    }
  });

  it('defines Ready Parcel capabilities separately from rack operations', () => {
    for (const key of [
      'inventory.ready_parcel.view',
      'inventory.ready_parcel.start',
      'inventory.ready_parcel.update',
      'inventory.ready_parcel.confirm',
      'inventory.ready_parcel.discard',
    ]) {
      expect(PERMISSIONS.find((permission) => permission.key === key)).toMatchObject({ group: 'Inventory', riskLevel: 'STANDARD', scope: 'STORE' });
    }
  });

  it('shows rack and Ready Parcel navigation only to their corresponding viewers', () => {
    const hasRackLink = (permissions: string[], href: string) =>
      visibleGroups(permissions, false).flatMap((group) => group.items).some((item) => item.href === href);
    expect(hasRackLink(['inventory.racks.view'], '/inventory/racks')).toBe(true);
    expect(hasRackLink(['inventory.racks.manage'], '/inventory/racks')).toBe(true);
    expect(hasRackLink(['inventory.racks.in'], '/inventory/racks/pending')).toBe(true);
    expect(hasRackLink(['inventory.racks.out'], '/inventory/racks/pending')).toBe(true);
    expect(hasRackLink(['inventory.racks.transfer'], '/inventory/racks/transfer')).toBe(true);
    expect(hasRackLink(['inventory.ready_parcel.view'], '/inventory/racks/ready-parcel')).toBe(true);
    expect(hasRackLink(['inventory.racks.view'], '/inventory/racks/ready-parcel')).toBe(false);
    expect(hasRackLink(['inventory.view'], '/inventory/racks')).toBe(false);
  });

  it('defines the Stock page as its own non-admin Inventory permission', () => {
    expect(PERMISSIONS.find((permission) => permission.key === 'inventory.stock.view')).toMatchObject({
      label: 'View Stock page',
      group: 'Inventory',
      riskLevel: 'STANDARD',
      scope: 'STORE',
    });
    expect(ALL_PERMISSION_KEYS).toContain('inventory.stock.view');
  });

  it('shows the Stock link only to holders of inventory.stock.view, independently of inventory.view', () => {
    const hasLink = (permissions: string[], href: string) =>
      visibleGroups(permissions, false).flatMap((group) => group.items).some((item) => item.href === href);
    expect(hasLink(['inventory.stock.view'], '/stock')).toBe(true);
    expect(hasLink(['inventory.view'], '/stock')).toBe(false);
    expect(hasLink(['inventory.stock.view'], '/inventory')).toBe(false);
    expect(hasLink(['inventory.view'], '/inventory')).toBe(true);
  });

  it('hides the Create Order navigation entry without an order-creation store assignment', () => {
    const hasCreateOrder = (permissions: string[], canCreateOrders: boolean) =>
      visibleGroups(permissions, false, canCreateOrders).flatMap((group) => group.items).some((item) => item.href === '/orders/new');
    expect(hasCreateOrder(['orders.create'], true)).toBe(true);
    expect(hasCreateOrder(['orders.create'], false)).toBe(false);
    // The rest of the Orders group stays put.
    expect(
      visibleGroups(['orders.view', 'orders.create'], false, false).flatMap((group) => group.items).some((item) => item.href === '/orders'),
    ).toBe(true);
    // An administrator still needs an order-creation store assignment.
    expect(visibleGroups([], true, false).flatMap((group) => group.items).some((item) => item.href === '/orders/new')).toBe(false);
  });

  it('evaluates permission sets and arrays', () => {
    const set = new Set(['orders.view', 'orders.create'] as const) as Set<'orders.view' | 'orders.create'>;
    expect(hasPermissionIn(set, 'orders.view')).toBe(true);
    expect(hasPermissionIn(set, 'orders.cancel')).toBe(false);
    expect(hasAnyPermissionIn(['orders.cancel', 'orders.view'] as never, ['orders.view'])).toBe(true);
    expect(hasAnyPermissionIn(['orders.view'] as never, ['orders.cancel'])).toBe(false);
  });
});

describe('delivery attention permissions', () => {
  it('uses current dispatch and granular line-outcome permissions consistently', () => {
    expect(canResolveDeliveryAttention((key) => new Set<PermissionKey>(['orders.mark_dispatched']).has(key))).toBe(true);
    // The granular replacement for the retired `returns.outcome`.
    expect(canResolveDeliveryAttention((key) => new Set<PermissionKey>(['returns.lines.mark_returned']).has(key))).toBe(true);
    expect(canResolveDeliveryAttention((key) => new Set<PermissionKey>(['orders.lines.mark_delivered']).has(key))).toBe(true);
    expect(canResolveDeliveryAttention((key) => new Set<PermissionKey>(['returns.lines.mark_lost']).has(key))).toBe(true);
    // Viewing orders is not a line outcome, and neither is any order-level permission.
    expect(canResolveDeliveryAttention((key) => new Set<PermissionKey>(['orders.view']).has(key))).toBe(false);
    expect(canResolveDeliveryAttention((key) => new Set<PermissionKey>(['orders.cancel']).has(key))).toBe(false);
    expect(canResolveDeliveryAttention((key) => new Set<PermissionKey>(['orders.confirm']).has(key))).toBe(false);
    expect(canResolveDeliveryAttention((key) => new Set<PermissionKey>(['orders.hold']).has(key))).toBe(false);
  });
});

describe('permission labels', () => {
  it('renders a readable sentence instead of the stored key', () => {
    // The profile and role summaries used to print `customer.create`; staff read
    // these screens, not developers.
    expect(permissionLabel('customers.create')).toBe('Create customers');
    expect(permissionLabel('orders.status.override')).toMatch(/override/i);
    expect(permissionLabel('customers.create')).not.toContain('.');
  });

  it('humanises an unknown key rather than hiding it', () => {
    expect(permissionLabel('legacy.weird_action')).toBe('Weird action');
    expect(permissionLabel('legacy.weird_action')).not.toContain('_');
  });
});

describe('media library permissions', () => {
  const MEDIA_KEYS = [
    'media.read',
    'media.write',
    'media.edit',
    'media.delete',
    'media.restore',
    'media.permanent_delete',
    'media.settings.manage',
  ] as const;

  it('registers every media capability as a GLOBAL permission', () => {
    for (const key of MEDIA_KEYS) {
      expect(ALL_PERMISSION_KEYS).toContain(key);
      expect(permissionScope(key)).toBe('GLOBAL');
    }
  });

  it('marks destructive media actions elevated and the rest standard', () => {
    expect(isElevated('media.delete')).toBe(true);
    expect(isElevated('media.permanent_delete')).toBe(true);
    expect(isElevated('media.settings.manage')).toBe(true);
    expect(isElevated('media.read')).toBe(false);
    expect(isElevated('media.write')).toBe(false);
    expect(isElevated('media.edit')).toBe(false);
    expect(isElevated('media.restore')).toBe(false);
  });

  it('requires media.read for every other media capability', () => {
    for (const key of MEDIA_KEYS) {
      if (key === 'media.read') continue;
      const definition = PERMISSIONS.find((permission) => permission.key === key);
      expect(definition?.dependencies?.mode).toBe('allOf');
      const requirements = definition?.dependencies?.requires ?? [];
      expect(requirements).toContainEqual(expect.objectContaining({ key: 'media.read', scope: 'GLOBAL' }));
    }
  });

  it('keeps product media management separate from library permissions', () => {
    // Selecting/uploading product images still needs the catalogue permission;
    // library organize/delete rights are never implied by it.
    const definition = PERMISSIONS.find((permission) => permission.key === 'products.media.manage');
    expect(definition?.scope).toBe('GLOBAL');
    expect(isElevated('products.media.manage')).toBe(false);
  });
});
