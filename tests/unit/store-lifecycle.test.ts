import { describe, expect, it } from 'vitest';
import {
  allowedStoreActions,
  matchesPermanentDeleteConfirmation,
  storeLifecycleState,
} from '@/features/admin/domain/store-lifecycle';
import { permanentDeleteStoreSchema, storeSchema } from '@/features/admin/schemas/admin.schema';

/*
 * Pure store-lifecycle rules: state derivation, the actions each state allows
 * and the typed confirmation for permanent deletion. The server commands and
 * the UI both consume exactly these helpers, so this is the one place the
 * lifecycle contract is asserted without a database.
 */

describe('storeLifecycleState', () => {
  it('derives Active, Inactive and Deleted from the Store flags', () => {
    expect(storeLifecycleState({ isActive: true, deletedAt: null })).toBe('ACTIVE');
    expect(storeLifecycleState({ isActive: false, deletedAt: null })).toBe('INACTIVE');
    expect(storeLifecycleState({ isActive: false, deletedAt: new Date() })).toBe('DELETED');
  });

  it('treats the deletion marker as dominant even if isActive were stale', () => {
    expect(storeLifecycleState({ isActive: true, deletedAt: new Date() })).toBe('DELETED');
  });
});

describe('allowedStoreActions', () => {
  it('active stores can be edited and deactivated — never deleted directly', () => {
    expect(allowedStoreActions('ACTIVE')).toEqual(['edit', 'deactivate']);
    expect(allowedStoreActions('ACTIVE')).not.toContain('soft-delete');
  });

  it('inactive stores can be edited, activated or moved to Deleted', () => {
    expect(allowedStoreActions('INACTIVE')).toEqual(['edit', 'activate', 'soft-delete']);
  });

  it('deleted stores can only be restored or permanently deleted — never activated', () => {
    expect(allowedStoreActions('DELETED')).toEqual(['restore', 'permanent-delete']);
    expect(allowedStoreActions('DELETED')).not.toContain('activate');
    expect(allowedStoreActions('DELETED')).not.toContain('edit');
  });
});

describe('matchesPermanentDeleteConfirmation', () => {
  const store = { name: 'Main Showroom', code: 'MAIN-01' };

  it('accepts the exact name or code, trimmed and case-insensitive', () => {
    expect(matchesPermanentDeleteConfirmation('Main Showroom', store)).toBe(true);
    expect(matchesPermanentDeleteConfirmation('  main showroom ', store)).toBe(true);
    expect(matchesPermanentDeleteConfirmation('MAIN-01', store)).toBe(true);
    expect(matchesPermanentDeleteConfirmation('main-01', store)).toBe(true);
  });

  it('rejects anything else, including empty input and partial matches', () => {
    expect(matchesPermanentDeleteConfirmation('', store)).toBe(false);
    expect(matchesPermanentDeleteConfirmation('Main', store)).toBe(false);
    expect(matchesPermanentDeleteConfirmation('MAIN', store)).toBe(false);
    expect(matchesPermanentDeleteConfirmation('Delete', store)).toBe(false);
  });
});

describe('store management schemas', () => {
  it('accepts a full store payload and normalizes empty optionals', () => {
    const parsed = storeSchema.parse({
      name: '  Branch 2 ',
      code: 'br-02',
      type: 'STORE',
      address: '',
      phone: '',
      defaultDeliveryCharge: '',
    });
    expect(parsed.name).toBe('Branch 2');
    expect(parsed.code).toBe('br-02');
    expect(parsed.address).toBeNull();
    expect(parsed.phone).toBeNull();
    expect(parsed.defaultDeliveryCharge).toBe('0');
  });

  it('rejects invalid codes, names and delivery charges', () => {
    const base = { name: 'Branch', code: 'BR-1', type: 'STORE' as const, defaultDeliveryCharge: '60.00' };
    expect(storeSchema.safeParse({ ...base, code: 'a b' }).success).toBe(false);
    expect(storeSchema.safeParse({ ...base, code: 'x' }).success).toBe(false);
    expect(storeSchema.safeParse({ ...base, name: 'x' }).success).toBe(false);
    expect(storeSchema.safeParse({ ...base, defaultDeliveryCharge: 'abc' }).success).toBe(false);
    expect(storeSchema.safeParse({ ...base, type: 'DEPOT' }).success).toBe(false);
  });

  it('requires non-empty typed confirmation for permanent deletion', () => {
    expect(permanentDeleteStoreSchema.safeParse({ storeId: 's1', confirmText: '  ' }).success).toBe(false);
    expect(permanentDeleteStoreSchema.parse({ storeId: 's1', confirmText: ' MAIN-01 ' }).confirmText).toBe('MAIN-01');
  });
});
