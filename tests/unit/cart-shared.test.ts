import { describe, expect, it } from 'vitest';
import {
  CART_STORAGE_VERSION,
  addCartItem,
  cartItemCount,
  cartStorageKey,
  consumeCartQuantities,
  isValidCartItem,
  parseStoredCart,
  removeCartItem,
  serializeCart,
  setCartItemQuantity,
  type CartItem,
} from '@/features/cart/shared';

/*
 * Pure staff-cart logic: versioned user-scoped storage, merge-by-stock-item
 * identity, and the consumption rule that only subtracts what an order
 * actually contained. The cart is a display scratchpad — snapshots are shown,
 * never trusted for money or stock (that is re-hydrated server-side in the
 * order form).
 */

const snapshot = (sku: string): CartItem['snapshot'] => ({
  sku,
  productTitle: `${sku} product`,
  variantLabel: 'Black / 40',
  imageUrl: null,
  unitPrice: '1000.00',
});

const item = (stockItemId: string, quantity = 1): CartItem => ({
  stockItemId,
  quantity,
  addedAt: '2026-01-01T00:00:00.000Z',
  snapshot: snapshot(stockItemId.toUpperCase()),
});

describe('cart storage', () => {
  it('is versioned and scoped per user', () => {
    expect(CART_STORAGE_VERSION).toBe(1);
    expect(cartStorageKey('user-a')).not.toBe(cartStorageKey('user-b'));
    expect(cartStorageKey('user-a')).toContain('user-a');
  });

  it('round-trips items through serialization', () => {
    const items = [item('a', 2), item('b')];
    expect(parseStoredCart(serializeCart(items))).toEqual(items);
  });

  it('rejects wrong versions, corrupt JSON and wrong shapes instead of crashing', () => {
    expect(parseStoredCart(null)).toEqual([]);
    expect(parseStoredCart('not json')).toEqual([]);
    expect(parseStoredCart('42')).toEqual([]);
    expect(parseStoredCart(JSON.stringify({ version: 999, items: [item('a')] }))).toEqual([]);
    expect(parseStoredCart(JSON.stringify({ items: [item('a')] }))).toEqual([]);
    expect(parseStoredCart(JSON.stringify({ version: CART_STORAGE_VERSION, items: 'nope' }))).toEqual([]);
  });

  it('drops invalid items but keeps valid ones from the same stored cart', () => {
    const stored = JSON.stringify({ version: CART_STORAGE_VERSION, items: [item('a'), { stockItemId: '' }, null, { quantity: -1 }] });
    const parsed = parseStoredCart(stored);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.stockItemId).toBe('a');
    expect(isValidCartItem(item('a'))).toBe(true);
    expect(isValidCartItem({ stockItemId: 'x', quantity: 0 })).toBe(false);
  });
});

describe('cart mutations', () => {
  it('identifies items by stockItemId: adding an existing one increases quantity', () => {
    let items = addCartItem([], { stockItemId: 'a', quantity: 2, addedAt: '2026-01-01T00:00:00.000Z', snapshot: snapshot('A') });
    expect(items).toHaveLength(1);
    items = addCartItem(items, { stockItemId: 'a', quantity: 3, addedAt: '2026-01-02T00:00:00.000Z', snapshot: { ...snapshot('A'), unitPrice: '1200.00' } });
    expect(items).toHaveLength(1);
    expect(items[0]!.quantity).toBe(5);
    // The display snapshot is refreshed; it is never trusted for money anyway.
    expect(items[0]!.snapshot.unitPrice).toBe('1200.00');
    // A different stock item is a different line.
    items = addCartItem(items, { stockItemId: 'b', quantity: 1, addedAt: '2026-01-02T00:00:00.000Z', snapshot: snapshot('B') });
    expect(items).toHaveLength(2);
    expect(cartItemCount(items)).toBe(6);
  });

  it('supports quantity changes, removal (quantity ≤ 0) and clearing', () => {
    let items = [item('a', 2), item('b', 3)];
    items = setCartItemQuantity(items, 'a', 5);
    expect(items.find((entry) => entry.stockItemId === 'a')!.quantity).toBe(5);
    // Zero or negative removes the line.
    items = setCartItemQuantity(items, 'b', 0);
    expect(items.map((entry) => entry.stockItemId)).toEqual(['a']);
    items = removeCartItem(items, 'a');
    expect(items).toEqual([]);
    expect(cartItemCount([])).toBe(0);
  });
});

describe('cart consumption', () => {
  it('subtracts only the ordered quantities, preserving remainders and later items', () => {
    const items = [item('a', 5), item('b', 2), item('c', 1)];
    const next = consumeCartQuantities(items, [
      { stockItemId: 'a', quantity: 3 }, // partially sold → remainder kept
      { stockItemId: 'b', quantity: 2 }, // fully sold → removed
      { stockItemId: 'zzz', quantity: 4 }, // never in the cart → ignored
    ]);
    expect(next.map((entry) => [entry.stockItemId, entry.quantity])).toEqual([
      ['a', 2],
      ['c', 1],
    ]);
  });

  it('never makes a quantity negative and leaves the cart untouched when nothing was ordered', () => {
    expect(consumeCartQuantities([item('a', 1)], [{ stockItemId: 'a', quantity: 9 }])).toEqual([]);
    const items = [item('a', 2)];
    expect(consumeCartQuantities(items, [])).toEqual(items);
    // Mutating helpers return new arrays — the input cart is never modified in place.
    consumeCartQuantities(items, [{ stockItemId: 'a', quantity: 1 }]);
    expect(items[0]!.quantity).toBe(2);
  });
});
