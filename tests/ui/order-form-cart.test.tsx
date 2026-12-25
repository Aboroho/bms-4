import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/*
 * The staff cart meets the real order form here.
 *
 * Covered against the shipped components: importing cart items through the
 * existing line state (checkout auto-import and the manual "Add cart items"
 * action), merging with existing lines without clobbering edits, surfacing
 * unavailable items, and the consumption rule — only a SUCCESSFULLY created
 * order consumes cart quantities; importing, opening checkout, or a failed
 * submission never do. The form is rendered inside the real CartProvider with
 * a seeded localStorage cart, so persistence is exercised end to end.
 */

const { push, refresh, toastSuccess, toastError, toastWarning, createOrderAction, updateOrderAction, createExchangeOrderAction, hydrateOrderCartItemsAction } = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  createOrderAction: vi.fn(),
  updateOrderAction: vi.fn(),
  createExchangeOrderAction: vi.fn(),
  hydrateOrderCartItemsAction: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh, back: vi.fn() }),
  usePathname: () => '/orders/new',
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: toastSuccess, error: toastError, warning: toastWarning, message: vi.fn() }),
}));

vi.mock('@/features/orders/server/actions', () => ({
  createOrderAction: (...args: unknown[]) => createOrderAction(...args),
  updateOrderAction: (...args: unknown[]) => updateOrderAction(...args),
}));

vi.mock('@/features/orders/server/picker.actions', () => ({
  orderPickerStockScopesAction: vi.fn(async () => ({ ok: true, data: {} })),
  orderCatalogueFilterOptionsAction: vi.fn(async () => ({ ok: true, data: { categories: [], brands: [] } })),
  hydrateOrderCartItemsAction: (...args: unknown[]) => hydrateOrderCartItemsAction(...args),
}));

vi.mock('@/features/customers/server/actions', () => ({
  pendingOrdersAction: async () => ({ ok: true, data: [] }),
  lookupCustomersAction: async () => ({ ok: true, data: [] }),
  searchCustomersAction: async () => ({ ok: true, data: [] }),
}));

vi.mock('@/features/returns/server/actions', () => ({
  createExchangeOrderAction: (...args: unknown[]) => createExchangeOrderAction(...args),
}));

vi.mock('@/features/orders/ui/components//order-product-picker', () => ({
  OrderProductPicker: ({ onLinesChange, lines }: { onLinesChange: (lines: unknown[]) => void; lines: unknown[] }) => (
    <button
      type="button"
      onClick={() =>
        onLinesChange([
          ...lines,
          {
            variantId: 'v1',
            stockItemId: 'item-1',
            sku: 'SKU-1',
            productTitle: 'Test Shoe',
            variantLabel: null,
            imageUrl: null,
            chips: [],
            unitPrice: '850.00',
            listPrice: '1000.00',
            quantity: 2,
          },
        ])
      }
    >
      stub-add-item
    </button>
  ),
}));

import { OrderForm } from '@/features/orders/ui/components//order-form';
import { CartProvider } from '@/features/cart/ui/cart-provider';
import { CART_STORAGE_VERSION, cartStorageKey } from '@/features/cart/shared';
import type { CustomerPrefill } from '@/features/orders/ui/forms/order-form-schema';

const USER_ID = 'user-cart';
const STORAGE_KEY = cartStorageKey(USER_ID);
const stores = [{ id: 'store-1', name: 'Main Store' }];

const prefill: CustomerPrefill = {
  id: 'customer-1',
  code: 'CUS-000001',
  name: 'Rahim Uddin',
  primaryPhone: '01712345678',
  altPhone: null,
  status: 'ACTIVE',
  orderCount: 2,
  lastOrderAt: null,
  defaultAddress: { addressLine: '9 Station Road', district: 'Bogura', upazila: 'Shibganj' },
  addresses: [
    { id: 'addr-1', label: null, addressLine: '9 Station Road', district: 'Bogura', upazila: 'Shibganj', isDefault: true },
  ],
};

function seedCart(items: Array<{ stockItemId: string; quantity: number; sku: string }>) {
  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: CART_STORAGE_VERSION,
      items: items.map((item) => ({
        stockItemId: item.stockItemId,
        quantity: item.quantity,
        addedAt: '2026-01-01T00:00:00.000Z',
        snapshot: { sku: item.sku, productTitle: `${item.sku} product`, variantLabel: null, imageUrl: null, unitPrice: '999.00' },
      })),
    }),
  );
}

function storedCart(): Array<{ stockItemId: string; quantity: number }> {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (!raw) return [];
  return (JSON.parse(raw).items as Array<{ stockItemId: string; quantity: number }>).map((item) => ({
    stockItemId: item.stockItemId,
    quantity: item.quantity,
  }));
}

const hydratedItem = (overrides: Record<string, unknown> = {}) => ({
  stockItemId: 'item-cart',
  status: 'OK',
  variantId: 'variant-cart',
  sku: 'SKU-CART-1',
  productTitle: 'Canvas Shoe',
  variantLabel: 'Black / 40',
  imageUrl: null,
  unitPrice: '900.00',
  listPrice: '1000.00',
  chips: ['Black', '40'],
  ...overrides,
});

const renderForm = (props: Partial<React.ComponentProps<typeof OrderForm>> = {}) =>
  render(
    <CartProvider userId={USER_ID} enabled>
      <OrderForm stores={stores} activeStoreId="store-1" customerPrefill={prefill} {...props} />
    </CartProvider>,
  );

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

beforeEach(() => {
  window.localStorage.clear();
  push.mockClear();
  refresh.mockClear();
  toastSuccess.mockClear();
  toastError.mockClear();
  toastWarning.mockClear();
  createOrderAction.mockReset();
  createExchangeOrderAction.mockReset();
  updateOrderAction.mockReset();
  hydrateOrderCartItemsAction.mockReset();
});

describe('cart integration with order creation', () => {
  it('imports cart items automatically when entering through the checkout, without consuming the cart', async () => {
    seedCart([{ stockItemId: 'item-cart', quantity: 3, sku: 'SKU-CART-1' }]);
    hydrateOrderCartItemsAction.mockResolvedValue({
      ok: true,
      data: { items: [hydratedItem()], availability: { 'item-cart': { store: 8, visible: 8 } } },
    });
    renderForm({ importCartOnMount: true });

    // ONE batched call for the whole cart, with the selected store for availability.
    await waitFor(() => expect(hydrateOrderCartItemsAction).toHaveBeenCalledTimes(1));
    expect(hydrateOrderCartItemsAction).toHaveBeenCalledWith({ stockItemIds: ['item-cart'], storeId: 'store-1' });

    // The line is on the form with the SERVER's current price, not the snapshot's 999.00.
    await waitFor(() => expect(screen.getAllByText('SKU-CART-1').length).toBeGreaterThan(0));
    expect(document.body.textContent).toContain('900.00');
    expect(document.body.textContent).not.toContain('999.00');

    // Importing (and merely opening checkout) must never consume the cart.
    expect(storedCart()).toEqual([{ stockItemId: 'item-cart', quantity: 3 }]);
  });

  it('imports again when a fresh checkout nonce arrives on the already-mounted form', async () => {
    seedCart([{ stockItemId: 'item-cart', quantity: 1, sku: 'SKU-CART-1' }]);
    hydrateOrderCartItemsAction.mockResolvedValue({
      ok: true,
      data: { items: [hydratedItem()], availability: { 'item-cart': { store: 8, visible: 8 } } },
    });
    // Standing on the plain create page first: nothing imports.
    const view = renderForm();
    expect(hydrateOrderCartItemsAction).not.toHaveBeenCalled();

    // Checking out from the drawer on this very page: same-path navigation
    // delivers a new nonce; the mounted form must import now.
    view.rerender(
      <CartProvider userId={USER_ID} enabled>
        <OrderForm stores={stores} activeStoreId="store-1" customerPrefill={prefill} importCartOnMount cartImportNonce="checkout-1" />
      </CartProvider>,
    );
    await waitFor(() => expect(hydrateOrderCartItemsAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getAllByText('SKU-CART-1').length).toBeGreaterThan(0));

    // The same nonce again (re-render / StrictMode) must not re-import…
    view.rerender(
      <CartProvider userId={USER_ID} enabled>
        <OrderForm stores={stores} activeStoreId="store-1" customerPrefill={prefill} importCartOnMount cartImportNonce="checkout-1" />
      </CartProvider>,
    );
    expect(hydrateOrderCartItemsAction).toHaveBeenCalledTimes(1);

    // …but a second checkout (new nonce) imports the cart's current contents.
    view.rerender(
      <CartProvider userId={USER_ID} enabled>
        <OrderForm stores={stores} activeStoreId="store-1" customerPrefill={prefill} importCartOnMount cartImportNonce="checkout-2" />
      </CartProvider>,
    );
    await waitFor(() => expect(hydrateOrderCartItemsAction).toHaveBeenCalledTimes(2));
  });

  it('offers "Add cart items" on a normal new order whenever the cart has items, and merges without clobbering edits', async () => {
    seedCart([{ stockItemId: 'item-1', quantity: 3, sku: 'SKU-1' }]);
    hydrateOrderCartItemsAction.mockResolvedValue({
      ok: true,
      data: {
        items: [hydratedItem({ stockItemId: 'item-1', variantId: 'v1', sku: 'SKU-1', productTitle: 'Test Shoe', unitPrice: '1000.00', listPrice: '1000.00', chips: [] })],
        availability: { 'item-1': { store: 9, visible: 9 } },
      },
    });
    const user = userEvent.setup();
    renderForm();

    // No auto-import on a plain /orders/new — the action is offered instead.
    expect(hydrateOrderCartItemsAction).not.toHaveBeenCalled();
    const addButton = await screen.findByTestId('add-cart-items');
    expect(addButton).toHaveTextContent('Add cart items (3)');

    // An existing line with an EDITED price: import must add quantity, not re-price.
    await user.click(screen.getAllByText('stub-add-item')[0]!);
    expect(screen.getAllByLabelText('Unit price for SKU-1')[0]).toHaveTextContent('850');

    await user.click(addButton);
    await waitFor(() => expect(hydrateOrderCartItemsAction).toHaveBeenCalledTimes(1));

    // Merged into ONE line: 2 existing + 3 from the cart = 5, edited price kept.
    await waitFor(() => expect((screen.getAllByLabelText('Quantity for SKU-1')[0] as HTMLInputElement).value).toBe('5'));
    expect(screen.getAllByLabelText('Unit price for SKU-1')[0]).toHaveTextContent('850');
    expect(screen.queryAllByLabelText('Unit price for SKU-1').length).toBeGreaterThan(0);
    expect(storedCart()).toEqual([{ stockItemId: 'item-1', quantity: 3 }]);
  });

  it('consumes exactly the ordered quantities after a successful create', async () => {
    seedCart([
      { stockItemId: 'item-cart', quantity: 3, sku: 'SKU-CART-1' },
      { stockItemId: 'item-other', quantity: 2, sku: 'SKU-OTHER' },
    ]);
    hydrateOrderCartItemsAction.mockResolvedValue({
      ok: true,
      data: { items: [hydratedItem()], availability: { 'item-cart': { store: 8, visible: 8 } } },
    });
    createOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-9', code: 'ORD-000009' } });
    const user = userEvent.setup();
    renderForm({ importCartOnMount: true });

    await waitFor(() => expect(screen.getAllByText('SKU-CART-1').length).toBeGreaterThan(0));
    // Reduce the ordered quantity to 1 of the 3 in the cart.
    const quantityInput = screen.getAllByLabelText('Quantity for SKU-CART-1')[0] as HTMLInputElement;
    expect(quantityInput.value).toBe('3');
    fireEvent.change(quantityInput, { target: { value: '1' } });
    await user.click(screen.getAllByRole('button', { name: /^create order$/i })[0]!);

    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(1));
    const payload = createOrderAction.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload.lines).toEqual([expect.objectContaining({ stockItemId: 'item-cart', quantity: 1, unitPrice: '900.00' })]);

    // Only the ordered quantity is consumed: 3 − 1 = 2 remain, and the item
    // that was never part of this order is untouched.
    await waitFor(() =>
      expect(storedCart()).toEqual([
        { stockItemId: 'item-cart', quantity: 2 },
        { stockItemId: 'item-other', quantity: 2 },
      ]),
    );
  });

  it('never clears the cart when the order submission fails', async () => {
    seedCart([{ stockItemId: 'item-cart', quantity: 3, sku: 'SKU-CART-1' }]);
    hydrateOrderCartItemsAction.mockResolvedValue({
      ok: true,
      data: { items: [hydratedItem()], availability: { 'item-cart': { store: 8, visible: 8 } } },
    });
    createOrderAction.mockResolvedValue({ ok: false, error: 'Not enough available stock.', code: 'DOMAIN' });
    const user = userEvent.setup();
    renderForm({ importCartOnMount: true });

    await waitFor(() => expect(screen.getAllByText('SKU-CART-1').length).toBeGreaterThan(0));
    await user.click(screen.getAllByRole('button', { name: /^create order$/i })[0]!);

    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    // The failed save changed nothing in the cart.
    expect(storedCart()).toEqual([{ stockItemId: 'item-cart', quantity: 3 }]);
    expect(push).not.toHaveBeenCalled();
  });

  it('surfaces unavailable cart items and lets staff remove them from the cart', async () => {
    seedCart([{ stockItemId: 'item-gone', quantity: 2, sku: 'SKU-GONE' }]);
    hydrateOrderCartItemsAction.mockResolvedValue({
      ok: true,
      data: { items: [hydratedItem({ stockItemId: 'item-gone', status: 'INVALID', variantId: null, sku: null, productTitle: null, unitPrice: null, listPrice: null, chips: [] })], availability: {} },
    });
    const user = userEvent.setup();
    renderForm({ importCartOnMount: true });

    const issues = await screen.findByTestId('cart-import-issues');
    expect(issues.textContent).toMatch(/not added/i);
    expect(issues.textContent).toContain('SKU-GONE');

    await user.click(screen.getByRole('button', { name: /remove SKU-GONE from the cart/i }));
    expect(storedCart()).toEqual([]);
    await waitFor(() => expect(screen.queryByTestId('cart-import-issues')).not.toBeInTheDocument());
  });

  it('hides every cart affordance for a user without an eligible order store', async () => {
    seedCart([{ stockItemId: 'item-cart', quantity: 1, sku: 'SKU-CART-1' }]);
    hydrateOrderCartItemsAction.mockResolvedValue({ ok: true, data: { items: [hydratedItem()], availability: {} } });
    render(
      <CartProvider userId={USER_ID} enabled={false}>
        <OrderForm stores={stores} activeStoreId="store-1" customerPrefill={prefill} importCartOnMount />
      </CartProvider>,
    );
    // No import, no "Add cart items" button, cart storage untouched.
    expect(screen.queryByTestId('add-cart-items')).not.toBeInTheDocument();
    await waitFor(() => expect(hydrateOrderCartItemsAction).not.toHaveBeenCalled());
    expect(storedCart()).toEqual([{ stockItemId: 'item-cart', quantity: 1 }]);
  });
});

describe('customer-prefilled order creation', () => {
  it('prefills customer details and links the customer — as a NEW order, never edit mode', async () => {
    createOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-11', code: 'ORD-000011' } });
    const user = userEvent.setup();
    renderForm();

    // Details prefilled from the server-resolved customer …
    expect(screen.getAllByLabelText(/customer name/i)[0]).toHaveValue('Rahim Uddin');
    expect(screen.getAllByLabelText(/customer phone/i)[0]).toHaveValue('01712345678');
    expect(screen.getAllByLabelText(/delivery address/i)[0]).toHaveValue('9 Station Road');
    // … and the selected-customer card identifies WHO is attached.
    expect(document.body.textContent).toContain('CUS-000001');
    // It is the CREATE form: no edit banner, no update action.
    expect(document.body.textContent).not.toMatch(/update order/i);

    await user.click(screen.getAllByText('stub-add-item')[0]!);
    await user.click(screen.getAllByRole('button', { name: /^create order$/i })[0]!);
    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(1));
    const payload = createOrderAction.mock.calls[0]![0] as Record<string, unknown>;
    // The order is created AGAINST the existing customer, not as a new one.
    expect(payload).toMatchObject({
      customerId: 'customer-1',
      saveCustomer: false,
      customerName: 'Rahim Uddin',
      customerPhone: '01712345678',
      deliveryDistrict: 'Bogura',
    });
    expect(updateOrderAction).not.toHaveBeenCalled();
  });

  it('lets the prefilled customer be unlinked without losing the typed details', async () => {
    const user = userEvent.setup();
    renderForm();
    expect(document.body.textContent).toContain('CUS-000001');
    // The selected-customer card offers the same "Start fresh" unlink the
    // customer search uses …
    await user.click(screen.getAllByRole('button', { name: /start fresh/i })[0]!);
    // … and the typed details survive; only the link is dropped.
    expect(screen.getAllByLabelText(/customer name/i)[0]).toHaveValue('Rahim Uddin');
  });
});
