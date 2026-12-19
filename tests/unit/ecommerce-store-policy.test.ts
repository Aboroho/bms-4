import { describe, expect, it } from 'vitest';
import {
  buildAssociatedAvailabilityMap,
  findConfiguredOrderStore,
  isAggregateStockSufficient,
  storefrontOrderStatus,
  sumAssociatedAvailable,
} from '@/features/ecommerce/domain/policies/store.policy';

describe('Ecommerce store policy', () => {
  it('sums only Available quantities from active associated stores', () => {
    const balances = [
      { storeId: 'store-a', bucket: 'AVAILABLE', quantity: 3 },
      { storeId: 'store-b', bucket: 'AVAILABLE', quantity: 4 },
      { storeId: 'store-a', bucket: 'BOOKED', quantity: 8 },
      { storeId: 'store-unbound', bucket: 'AVAILABLE', quantity: 99 },
      { storeId: null, bucket: 'AVAILABLE', quantity: 20 },
    ];
    expect(sumAssociatedAvailable(['store-a', 'store-b'], balances)).toBe(7);
    expect(sumAssociatedAvailable(['store-a'], balances)).toBe(3);
  });

  it('builds zero-filled aggregate availability and checks requested quantities', () => {
    const availability = buildAssociatedAvailabilityMap(
      ['item-1', 'item-2', 'item-3'],
      ['store-a', 'store-b'],
      [
        { stockItemId: 'item-1', storeId: 'store-a', bucket: 'AVAILABLE', quantity: 2 },
        { stockItemId: 'item-1', storeId: 'store-b', bucket: 'AVAILABLE', quantity: 3 },
        { stockItemId: 'item-1', storeId: 'store-a', bucket: 'BOOKED', quantity: 40 },
        { stockItemId: 'item-2', storeId: 'store-unbound', bucket: 'AVAILABLE', quantity: 8 },
      ],
    );
    expect([...availability]).toEqual([['item-1', 5], ['item-2', 0], ['item-3', 0]]);
    expect(isAggregateStockSufficient([{ stockItemId: 'item-1', quantity: 5 }], availability)).toBe(true);
    expect(isAggregateStockSufficient([{ stockItemId: 'item-1', quantity: 6 }], availability)).toBe(false);
    expect(isAggregateStockSufficient([{ stockItemId: 'missing', quantity: 1 }], availability)).toBe(false);
  });

  it('selects only the configured active associated order store and hides Pre-order publicly', () => {
    const stores = [
      { storeId: 'inactive', store: { isActive: false } },
      { storeId: 'bound', store: { isActive: true } },
    ];
    expect(findConfiguredOrderStore('bound', stores)).toBe(stores[1]);
    expect(findConfiguredOrderStore('inactive', stores)).toBeNull();
    expect(findConfiguredOrderStore(null, stores)).toBeNull();
    expect(storefrontOrderStatus('PRE_ORDER')).toBe('PROCESSING');
    expect(storefrontOrderStatus('CONFIRMED')).toBe('CONFIRMED');
  });
});
