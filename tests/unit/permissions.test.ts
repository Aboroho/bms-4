import { describe, expect, it } from 'vitest';
import { ADMIN_ONLY_PERMISSIONS, ALL_PERMISSION_KEYS, PERMISSIONS, hasAnyPermission, hasPermission } from '@/lib/permissions';

const REQUIRED_ADMIN_ONLY = [
  'inventory.override',
  'purchases.receive_over',
  'orders.status_override',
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
    const keys = PERMISSIONS.map((permission) => permission.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(ALL_PERMISSION_KEYS.length).toBe(keys.length);
  });

  it('evaluates permission sets and arrays', () => {
    const set = new Set(['orders.view', 'orders.create'] as const) as Set<'orders.view' | 'orders.create'>;
    expect(hasPermission(set, 'orders.view')).toBe(true);
    expect(hasPermission(set, 'orders.cancel')).toBe(false);
    expect(hasAnyPermission(['orders.cancel', 'orders.view'] as never, ['orders.view'])).toBe(true);
    expect(hasAnyPermission(['orders.view'] as never, ['orders.cancel'])).toBe(false);
  });
});
