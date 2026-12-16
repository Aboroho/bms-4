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
import { canResolveDeliveryAttention } from '@/features/orders/permissions';
import { visibleGroups } from '@/features/auth/navigation';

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

  it('defines rack viewing and management as separate non-admin permissions', () => {
    expect(PERMISSIONS.find((permission) => permission.key === 'inventory.racks.view')).toMatchObject({ group: 'Inventory', adminOnly: false });
    expect(PERMISSIONS.find((permission) => permission.key === 'inventory.racks.manage')).toMatchObject({ group: 'Inventory', adminOnly: false });
  });

  it('shows the rack navigation entry for either rack permission', () => {
    const hasRackLink = (permissions: string[]) =>
      visibleGroups(permissions, false).flatMap((group) => group.items).some((item) => item.href === '/inventory/racks');
    expect(hasRackLink(['inventory.racks.view'])).toBe(true);
    expect(hasRackLink(['inventory.racks.manage'])).toBe(true);
    expect(hasRackLink(['inventory.view'])).toBe(false);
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
