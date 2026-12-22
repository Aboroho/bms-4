import { describe, expect, it } from 'vitest';
import {
  ADMIN_ONLY_PERMISSIONS,
  ALL_PERMISSION_KEYS,
  PERMISSIONS,
  hasAnyPermission,
  hasPermission,
  permissionLabel,
  type PermissionKey,
} from '@/lib/permissions';
import { canResolveDeliveryAttention } from '@/features/orders/shared';
import { visibleGroups } from '@/features/auth/ui/navigation';

const REQUIRED_ADMIN_ONLY = [
  'inventory.override',
  'orders.edit_after_dispatch',
  'orders.stock_override',
  'exchanges.goods_receipt_override',
  'refunds.override',
];

describe('permission catalogue', () => {
  it('marks exactly the business-critical overrides as administrator-only', () => {
    for (const key of REQUIRED_ADMIN_ONLY) {
      expect(ADMIN_ONLY_PERMISSIONS.has(key as never)).toBe(true);
    }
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
      expect(PERMISSIONS.find((permission) => permission.key === key)).toMatchObject({ group: 'Inventory', adminOnly: false });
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
      expect(PERMISSIONS.find((permission) => permission.key === key)).toMatchObject({ group: 'Inventory', adminOnly: false });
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
      label: 'View Stock',
      group: 'Inventory',
      adminOnly: false,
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
    expect(hasPermission(set, 'orders.view')).toBe(true);
    expect(hasPermission(set, 'orders.cancel')).toBe(false);
    expect(hasAnyPermission(['orders.cancel', 'orders.view'] as never, ['orders.view'])).toBe(true);
    expect(hasAnyPermission(['orders.view'] as never, ['orders.cancel'])).toBe(false);
  });
});

describe('delivery attention permissions', () => {
  it('uses current dispatch and delivery/return permissions consistently', () => {
    expect(canResolveDeliveryAttention(new Set<PermissionKey>(['orders.mark_dispatched']))).toBe(true);
    expect(canResolveDeliveryAttention(new Set<PermissionKey>(['returns.outcome']))).toBe(true);
    expect(canResolveDeliveryAttention(new Set<PermissionKey>(['orders.view']))).toBe(false);
  });
});

describe('permission labels', () => {
  it('renders a readable sentence instead of the stored key', () => {
    // The profile and role summaries used to print `customer.create`; staff read
    // these screens, not developers.
    expect(permissionLabel('customers.create')).toBe('Create customers');
    expect(permissionLabel('orders.status_override')).toMatch(/override/i);
    expect(permissionLabel('customers.create')).not.toContain('.');
  });

  it('humanises an unknown key rather than hiding it', () => {
    expect(permissionLabel('legacy.weird_action')).toBe('Weird action');
    expect(permissionLabel('legacy.weird_action')).not.toContain('_');
  });
});
