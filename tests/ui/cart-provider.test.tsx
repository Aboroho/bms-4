import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CartProvider, useCart } from '@/features/cart/ui/cart-provider';
import { CART_STORAGE_VERSION, cartStorageKey } from '@/features/cart/shared';

/*
 * The staff cart provider: frontend-only persistence in versioned, user-scoped
 * localStorage, hydration after mount, cross-tab synchronisation through the
 * storage event, and the eligible-stores gate (a user with no order store gets
 * a disabled cart that stores nothing).
 */

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

beforeEach(() => {
  window.localStorage.clear();
});

/** Exposes the cart through buttons and test-id text, like a tiny product surface. */
function Probe() {
  const cart = useCart();
  return (
    <div>
      <p data-testid="count">{cart.count}</p>
      <p data-testid="skus">{cart.items.map((item) => `${item.stockItemId}x${item.quantity}`).join(',')}</p>
      <p data-testid="enabled">{String(cart.enabled)}</p>
      <p data-testid="hydrated">{String(cart.hydrated)}</p>
      <button
        type="button"
        onClick={() =>
          cart.addItem({
            stockItemId: 'item-1',
            quantity: 2,
            snapshot: { sku: 'SKU-1', productTitle: 'Canvas Shoe', variantLabel: null, imageUrl: null, unitPrice: '1000.00' },
          })
        }
      >
        add
      </button>
      <button type="button" onClick={() => cart.consume([{ stockItemId: 'item-1', quantity: 1 }])}>
        consume one
      </button>
      <button type="button" onClick={() => cart.clear()}>
        clear
      </button>
    </div>
  );
}

const renderCart = (userId = 'user-1', enabled = true) =>
  render(
    <CartProvider userId={userId} enabled={enabled}>
      <Probe />
    </CartProvider>,
  );

describe('cart provider', () => {
  it('persists to versioned, user-scoped localStorage and survives a remount', async () => {
    const user = userEvent.setup();
    renderCart('user-1');
    await waitFor(() => expect(screen.getByTestId('hydrated')).toHaveTextContent('true'));
    expect(screen.getByTestId('count')).toHaveTextContent('0');

    await user.click(screen.getByRole('button', { name: 'add' }));
    expect(screen.getByTestId('count')).toHaveTextContent('2');
    expect(screen.getByTestId('skus')).toHaveTextContent('item-1x2');

    // Stored under the user's own key, versioned.
    const key = cartStorageKey('user-1');
    const raw = window.localStorage.getItem(key);
    expect(raw).toBeTruthy();
    expect(key).toContain('user-1');
    expect(JSON.parse(raw!)).toMatchObject({ version: CART_STORAGE_VERSION });

    // A remount reads the stored cart back — persistence, not component state.
    cleanup();
    renderCart('user-1');
    await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('2'));
    expect(screen.getByTestId('skus')).toHaveTextContent('item-1x2');
  });

  it('isolates carts per user on the same browser', async () => {
    const user = userEvent.setup();
    renderCart('user-1');
    await waitFor(() => expect(screen.getByTestId('hydrated')).toHaveTextContent('true'));
    await user.click(screen.getByRole('button', { name: 'add' }));
    expect(screen.getByTestId('count')).toHaveTextContent('2');
    cleanup();

    // Another account on the same browser sees its OWN (empty) cart, and its
    // writes never touch the first user's key.
    renderCart('user-2');
    await waitFor(() => expect(screen.getByTestId('hydrated')).toHaveTextContent('true'));
    expect(screen.getByTestId('count')).toHaveTextContent('0');
    expect(window.localStorage.getItem(cartStorageKey('user-1'))).toBeTruthy();
    expect(window.localStorage.getItem(cartStorageKey('user-2'))).toBeNull();
  });

  it('synchronises across tabs through the storage event', async () => {
    renderCart('user-1');
    await waitFor(() => expect(screen.getByTestId('hydrated')).toHaveTextContent('true'));

    // Another tab writes the same user's cart: this tab adopts it.
    const external = JSON.stringify({
      version: CART_STORAGE_VERSION,
      items: [
        {
          stockItemId: 'item-9',
          quantity: 4,
          addedAt: '2026-01-01T00:00:00.000Z',
          snapshot: { sku: 'SKU-9', productTitle: 'Other tab item', variantLabel: null, imageUrl: null, unitPrice: '500.00' },
        },
      ],
    });
    window.dispatchEvent(new StorageEvent('storage', { key: cartStorageKey('user-1'), newValue: external }));
    await waitFor(() => expect(screen.getByTestId('count')).toHaveTextContent('4'));
    expect(screen.getByTestId('skus')).toHaveTextContent('item-9x4');

    // A storage event for a DIFFERENT key (another user, unrelated data) is ignored.
    window.dispatchEvent(new StorageEvent('storage', { key: cartStorageKey('user-2'), newValue: external.replaceAll('item-9', 'item-x') }));
    expect(screen.getByTestId('skus')).toHaveTextContent('item-9x4');
  });

  it('consumes ordered quantities and clears on request', async () => {
    const user = userEvent.setup();
    renderCart('user-1');
    await waitFor(() => expect(screen.getByTestId('hydrated')).toHaveTextContent('true'));
    await user.click(screen.getByRole('button', { name: 'add' }));
    await user.click(screen.getByRole('button', { name: 'add' }));
    expect(screen.getByTestId('count')).toHaveTextContent('4');

    await user.click(screen.getByRole('button', { name: 'consume one' }));
    expect(screen.getByTestId('count')).toHaveTextContent('3');
    expect(JSON.parse(window.localStorage.getItem(cartStorageKey('user-1'))!).items[0].quantity).toBe(3);

    await user.click(screen.getByRole('button', { name: 'clear' }));
    expect(screen.getByTestId('count')).toHaveTextContent('0');
    expect(JSON.parse(window.localStorage.getItem(cartStorageKey('user-1'))!).items).toEqual([]);
  });

  it('stays fully disabled — and stores nothing — for a user without an eligible order store', async () => {
    const user = userEvent.setup();
    renderCart('user-3', false);
    await waitFor(() => expect(screen.getByTestId('hydrated')).toHaveTextContent('true'));
    expect(screen.getByTestId('enabled')).toHaveTextContent('false');
    await user.click(screen.getByRole('button', { name: 'add' }));
    expect(screen.getByTestId('count')).toHaveTextContent('0');
    expect(window.localStorage.getItem(cartStorageKey('user-3'))).toBeNull();
  });

  it('ignores corrupt stored data instead of crashing', async () => {
    window.localStorage.setItem(cartStorageKey('user-1'), '{corrupt');
    renderCart('user-1');
    await waitFor(() => expect(screen.getByTestId('hydrated')).toHaveTextContent('true'));
    expect(screen.getByTestId('count')).toHaveTextContent('0');
  });
});
