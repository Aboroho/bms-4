import * as React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { businessDateKey } from '@/lib/dates';
import type { CustomerMatch } from '@/features/customers/application/queries';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/*
 * The create path is where "it doesn't work" keeps landing, and every server-side
 * test passes — so this drives the actual form the way a person does: fill the
 * customer, add a line, press the button, and assert on what the component sends
 * and what it does next.
 */

const { push, refresh, toastSuccess, toastError, createOrderAction, createExchangeOrderAction, updateOrderAction } = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  createOrderAction: vi.fn(),
  createExchangeOrderAction: vi.fn(),
  updateOrderAction: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, refresh, back: vi.fn() }),
  usePathname: () => '/orders/new',
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: toastSuccess, error: toastError, warning: vi.fn(), message: vi.fn() }),
}));

vi.mock('@/features/orders/server/actions', () => ({
  createOrderAction: (...args: unknown[]) => createOrderAction(...args),
  updateOrderAction: (...args: unknown[]) => updateOrderAction(...args),
}));

vi.mock('@/features/orders/server/picker.actions', () => ({
  orderPickerStockScopesAction: vi.fn(async () => ({ ok: true, data: {} })),
  orderCatalogueFilterOptionsAction: vi.fn(async () => ({ ok: true, data: { categories: [], brands: [] } })),
}));

const customerMocks = vi.hoisted(() => ({
  lookupCustomers: vi.fn(async (): Promise<{ ok: boolean; data: CustomerMatch[] }> => ({ ok: true, data: [] })),
}));

vi.mock('@/features/customers/server/actions', () => ({
  pendingOrdersAction: async () => ({ ok: true, data: [] }),
  lookupCustomersAction: (...args: Parameters<typeof customerMocks.lookupCustomers>) => customerMocks.lookupCustomers(...args),
  searchCustomersAction: async () => ({ ok: true, data: [] }),
}));

vi.mock('@/features/returns/server/actions', () => ({
  createExchangeOrderAction: (...args: unknown[]) => createExchangeOrderAction(...args),
}));

/*
 * The picker is a whole screen of its own, with its own search and pagination.
 * Replacing it with a single button keeps this test about the submit path —
 * everything from the customer fields to the server call is the real component.
 */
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
            unitPrice: '1000.00',
            listPrice: '1000.00',
            quantity: 1,
          },
        ])
      }
    >
      stub-add-item
    </button>
  ),
}));

import { OrderForm } from '@/features/orders/ui/components//order-form';

const stores = [{ id: 'store-1', name: 'Main Store' }];

// Each test drives the same form component; leaving one mounted lets its state
// and timers bleed into the next.
afterEach(() => {
  cleanup();
});

beforeEach(() => {
  // The creation draft persists to localStorage: never let one test's typing
  // become the next test's restored draft.
  localStorage.clear();
  push.mockClear();
  refresh.mockClear();
  toastSuccess.mockClear();
  toastError.mockClear();
  createOrderAction.mockReset();
  createExchangeOrderAction.mockReset();
  updateOrderAction.mockReset();
  customerMocks.lookupCustomers.mockClear();
  customerMocks.lookupCustomers.mockImplementation(async () => ({ ok: true, data: [] }));
});

/**
 * Fill the minimum a Facebook order genuinely needs.
 *
 * The form renders a desktop and a mobile presentation of the same fields, so
 * every query is scoped to the first match rather than asserting on a singleton.
 */

/**
 * The control inside one field, found through the `data-field` hook `FormField`
 * puts on every field wrapper.
 *
 * Static field help moved into a small information button beside the label, and
 * that button's accessible name is "About <label>" — which a loose
 * `getByLabelText(/label/i)` regex now matches as well. Scoping the query to the
 * field container finds the control itself and cannot be confused with its help
 * button.
 */
function fieldControl(field: string) {
  const wrapper = document.querySelector(`[data-field="${field}"]`);
  if (!wrapper) throw new Error(`No field rendered for ${field}`);
  return wrapper.querySelector('input, textarea, [role="combobox"]') as HTMLElement;
}

async function fillCustomer(user: ReturnType<typeof userEvent.setup>) {
  const [phone] = screen.getAllByLabelText(/customer phone/i);
  await user.type(phone, '01712345678');
  const [name] = screen.getAllByLabelText(/customer name/i);
  await user.type(name, 'Test Buyer');
  const [address] = screen.getAllByLabelText(/delivery address/i);
  await user.type(address, '12 Test Road');
  // District is a searchable combobox, not a text input: open it and pick.
  const [district] = screen.getAllByRole('combobox', { name: /district/i });
  await user.click(district);
  const option = await screen.findByRole('option', { name: /bogura/i });
  await user.click(option);
}

/** The buttons exist once per layout; press the first one. */
const press = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
  const [button] = screen.getAllByRole('button', { name });
  await user.click(button);
  return button;
};

describe('create order', () => {
  it('creates the order and goes to its detail page', async () => {
    createOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-42', code: 'ORD-000042' } });
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    expect(screen.getByText(/Billed to the customer\. Courier charges are tracked separately/)).toBeInTheDocument();
    fireEvent.change(fieldControl('orderDate'), { target: { value: '2026-02-03' } });

    await fillCustomer(user);
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /^create order$/i);

    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(1));
    const payload = createOrderAction.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      storeId: 'store-1',
      channel: 'FACEBOOK',
      orderDate: '2026-02-03',
      customerName: 'Test Buyer',
      customerPhone: '01712345678',
      deliveryAddress: '12 Test Road',
      holdUntil: null,
    });
    expect(payload.lines).toHaveLength(1);

    await waitFor(() => expect(push).toHaveBeenCalledWith('/orders/order-42'));
  });

  it('defaults Hold until to empty and starts a future-dated order On hold', async () => {
    createOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-hold', code: 'ORD-HOLD' } });
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const holdUntil = fieldControl('holdUntil') as HTMLInputElement;
    expect(holdUntil).toHaveValue('');
    fireEvent.change(holdUntil, { target: { value: '2099-06-20' } });
    expect(screen.getAllByRole('combobox', { name: /start as/i })[0]).toHaveTextContent(/on hold/i);

    await fillCustomer(user);
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /^create order$/i);

    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(1));
    expect(createOrderAction.mock.calls[0]?.[0]).toMatchObject({ holdUntil: '2099-06-20', initialStatus: 'ON_HOLD' });
  });

  it('allows an explicit Pre-order with a Hold until date', async () => {
    createOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-pre', code: 'ORD-PRE' } });
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const holdUntil = fieldControl('holdUntil') as HTMLInputElement;
    fireEvent.change(holdUntil, { target: { value: '2099-06-21' } });
    await user.click(screen.getAllByRole('combobox', { name: /start as/i })[0]!);
    await user.click(await screen.findByRole('option', { name: 'Pre-order' }));

    await fillCustomer(user);
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /^create order$/i);

    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(1));
    expect(createOrderAction.mock.calls[0]?.[0]).toMatchObject({ holdUntil: '2099-06-21', initialStatus: 'PRE_ORDER' });
  });

  it('rejects today as a Hold until date before calling the server action', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const holdUntil = fieldControl('holdUntil') as HTMLInputElement;
    fireEvent.change(holdUntil, { target: { value: businessDateKey(new Date()) } });
    await fillCustomer(user);
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /^create order$/i);

    expect(createOrderAction).not.toHaveBeenCalled();
    expect(screen.getAllByText(/strictly after today/i).length).toBeGreaterThan(0);
  });

  it('prefills and keeps the normal replacement-order form editable for an exchange', async () => {
    createExchangeOrderAction.mockResolvedValue({ ok: true, data: { orderId: 'replacement-7', code: 'ORD-000007' } });
    const user = userEvent.setup();
    const exchange = {
      originalOrderId: 'original-3',
      originalOrderCode: 'ORD-000003',
      selections: [{ orderLineId: 'source-line-1', quantity: 1 }],
      items: [{ productTitle: 'Original Shoe', variantLabel: null, sku: 'SRC-1', quantity: 1 }],
      customer: {
        id: 'customer-1',
        name: 'Prefilled Buyer',
        phone: '01712345678',
        altPhone: '01812345678',
        address: '22 Exchange Road',
        district: 'Bogura',
        upazila: 'Sadar',
        note: 'Call on arrival',
      },
      channel: 'OTHER' as const,
      storeId: 'store-2',
    };
    render(<OrderForm stores={[...stores, { id: 'store-2', name: 'Exchange Store' }]} activeStoreId="" exchange={exchange} />);

    expect(screen.getAllByLabelText(/customer name/i)[0]).toHaveValue('Prefilled Buyer');
    expect(screen.getAllByLabelText(/customer phone/i)[0]).toHaveValue('01712345678');
    expect(screen.getAllByLabelText(/delivery address/i)[0]).toHaveValue('22 Exchange Road');
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /^create order$/i);

    await waitFor(() => expect(createExchangeOrderAction).toHaveBeenCalledTimes(1));
    const payload = createExchangeOrderAction.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      originalOrderId: 'original-3',
      selections: [{ orderLineId: 'source-line-1', quantity: 1 }],
      storeId: 'store-2',
      channel: 'OTHER',
      customerId: 'customer-1',
      customerName: 'Prefilled Buyer',
      customerPhone: '01712345678',
      deliveryAddress: '22 Exchange Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: 'Call on arrival',
    });
    expect(payload.lines).toHaveLength(1);
    await waitFor(() => expect(push).toHaveBeenCalledWith('/orders/replacement-7'));
  });

  it('Save & Create New clears the form and stays on the page', async () => {
    createOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-43', code: 'ORD-000043' } });
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);

    await fillCustomer(user);
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /save & create new/i);

    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(expect.stringContaining('ORD-000043')));
    expect(push).not.toHaveBeenCalled();
    // The basket is cleared, so the next sale starts empty.
    await waitFor(() => expect(screen.queryByText('Test Shoe')).not.toBeInTheDocument());

    // And the next sale can actually be saved: the idempotency key rotates
    // after a successful create, otherwise the server rejects the second
    // order as a duplicate submission and Save & New breaks on order two.
    await fillCustomer(user);
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /^create order$/i);
    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(2));
    const firstKey = (createOrderAction.mock.calls[0]?.[0] as Record<string, unknown>).idempotencyKey;
    const secondKey = (createOrderAction.mock.calls[1]?.[0] as Record<string, unknown>).idempotencyKey;
    expect(firstKey).toBeTruthy();
    expect(secondKey).toBeTruthy();
    expect(secondKey).not.toBe(firstKey);
  });

  it('reports a rejected save instead of appearing to do nothing', async () => {
    createOrderAction.mockResolvedValue({ ok: false, error: 'Not enough available stock.', code: 'DOMAIN' });
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);

    await fillCustomer(user);
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /^create order$/i);

    await waitFor(() => expect(screen.getAllByText(/not enough available stock/i).length).toBeGreaterThan(0));
    expect(toastError).toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('reports a thrown action instead of a dead button', async () => {
    createOrderAction.mockRejectedValue(new Error('Failed to fetch'));
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);

    await fillCustomer(user);
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /^create order$/i);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    await waitFor(() => expect(screen.getAllByText(/connection dropped|failed to fetch/i).length).toBeGreaterThan(0));
  });

  /*
   * The bug the reviewer reported: pressing Create Order did nothing at all.
   * The cause was a validation failure on a field OTHER than the basket — an
   * empty district — which set an inline message and scrolled, but never
   * surfaced a toast. On a form this tall the user simply never saw it. Every
   * failing field must now be named in one visible message.
   */
  it('says which field is missing instead of failing silently', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);

    // Fill everything except the district — the exact state that used to look
    // like a dead button.
    const [phone] = screen.getAllByLabelText(/customer phone/i);
    await user.type(phone, '01712345678');
    const [name] = screen.getAllByLabelText(/customer name/i);
    await user.type(name, 'Test Buyer');
    const [address] = screen.getAllByLabelText(/delivery address/i);
    await user.type(address, '12 Test Road');
    await user.click(screen.getAllByText('stub-add-item')[0]);
    // Leaving the address field opens the address-analysis dialogue (product
    // rule: every blur after a change is analyzed); this test is about the
    // missing-field message, so dismiss it the way a user would.
    await user.click(await screen.findByTestId('analysis-keep'));
    await press(user, /^create order$/i);

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    const message = String(toastError.mock.calls[0][0]);
    expect(message).toMatch(/district/i);
    // Nothing was sent to the server: the form stopped itself, visibly.
    expect(createOrderAction).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('blocks submission locally when the basket is empty', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);

    await fillCustomer(user);
    await press(user, /^create order$/i);

    // Nothing is sent, and the reason is stated rather than silently refusing.
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringContaining('item')));
    expect(createOrderAction).not.toHaveBeenCalled();
  });

  /*
   * The regression that made the real browser "clear the field and do nothing".
   *
   * The submit handler never cancelled the native form submission, so the browser
   * ALSO did its own submit of the same form — a GET back to /orders/new, because
   * the form has no action. That reload threw the form away and aborted the
   * in-flight server action, so nothing was ever saved. jsdom does not navigate,
   * which is exactly why every click-based test above still passed while the real
   * app reloaded; it does model event cancellation, so that is what is asserted.
   *
   * `dispatchEvent` returns false when a handler called preventDefault, which
   * makes this both decisive and synchronous — no global listener to leak into
   * the other tests.
   */
  it('cancels the native form submission so the browser cannot reload', async () => {
    createOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-44', code: 'ORD-000044' } });
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);

    await fillCustomer(user);
    await user.click(screen.getAllByText('stub-add-item')[0]);

    const form = document.querySelector('form') as HTMLFormElement;
    const notCancelled = form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    // false means preventDefault() ran: the browser will not navigate.
    expect(notCancelled).toBe(false);
  });
});

describe('restricted order edit', () => {
  it('requires and submits an audit reason for cancelled regular orders', async () => {
    updateOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-45' } });
    const user = userEvent.setup();
    const initial = {
      orderId: 'order-45',
      code: 'ORD-000045',
      expectedVersion: 4,
      orderDate: '2026-12-13',
      holdUntil: '',
      channel: 'FACEBOOK' as const,
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: '',
      internalNote: '',
      courierNote: '',
      customer: {
        id: null,
        name: 'Test Buyer',
        phone: '01712345678',
        altPhone: '',
        address: '12 Test Road',
        district: 'Bogura',
        upazila: 'Sadar',
        note: '',
      },
      lines: [{
        key: 'line-45',
        stockItemId: 'item-1',
        sku: 'SKU-1',
        title: 'Test Shoe',
        variantLabel: null,
        imageUrl: null,
        chips: [],
        available: 10,
        listPrice: '1000.00',
        quantity: '2',
        unitPrice: '1000.00',
        discountType: null,
        discountValue: '',
      }],
    };
    render(<OrderForm stores={stores} activeStoreId="store-1" initial={initial} requiresEditReason />);

    expect(screen.getAllByRole('button', { name: /save changes/i })[0]).toBeDisabled();
    await user.type(fieldControl('editReason'), 'Correcting a cancelled order');
    await press(user, /^save changes$/i);

    await waitFor(() => expect(updateOrderAction).toHaveBeenCalledTimes(1));
    expect(updateOrderAction.mock.calls[0]?.[0]).toMatchObject({
      orderId: 'order-45',
      expectedVersion: 4,
      reason: 'Correcting a cancelled order',
      // The line had no discount and none was touched: the save must carry
      // the valid no-discount pair, not an invented FIXED type.
      lines: [expect.objectContaining({ stockItemId: 'item-1', discountType: null, discountValue: null })],
    });
  });
});

describe('delivery charge calculation', () => {
  const rateCards = [{
    storeId: 'store-1',
    storeName: 'Main Store',
    isActive: true,
    defaultDeliveryCharge: '60.00',
    groups: [{ id: 'g-bogura', name: 'Bogura local', priority: 100, deliveryCharge: '40.00', districts: ['Bogura'] }],
  }];

  it('fills the field from the store and district and keeps it read-only', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" deliveryRateCards={rateCards} canOverrideDeliveryCharge />);

    const field = () => screen.getAllByLabelText(/delivery charge/i)[0] as HTMLInputElement;
    expect(field().value).toBe('60.00');
    expect(field()).toHaveAttribute('readonly');

    await fillCustomer(user);
    await waitFor(() => expect(field().value).toBe('40.00'));
    expect(screen.getAllByText(/Calculated from Main Store for Bogura/).length).toBeGreaterThan(0);
  });

  it('recalculates and clears an override when the district changes', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" deliveryRateCards={rateCards} canOverrideDeliveryCharge />);

    await press(user, /override delivery charge/i);
    const field = screen.getAllByLabelText(/delivery charge/i)[0] as HTMLInputElement;
    expect(field).not.toHaveAttribute('readonly');
    fireEvent.change(field, { target: { value: '5.00' } });
    expect(screen.getAllByText(/Manual override/).length).toBeGreaterThan(0);

    await fillCustomer(user);
    await waitFor(() => expect((screen.getAllByLabelText(/delivery charge/i)[0] as HTMLInputElement).value).toBe('40.00'));
    expect(screen.queryAllByText(/Manual override/)).toHaveLength(0);
  });

  it('submits an override flag only when the operator overrode the amount', async () => {
    createOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-99', code: 'ORD-000099' } });
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" deliveryRateCards={rateCards} canOverrideDeliveryCharge />);

    await fillCustomer(user);
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /override delivery charge/i);
    const field = screen.getAllByLabelText(/delivery charge/i)[0] as HTMLInputElement;
    fireEvent.change(field, { target: { value: '15.00' } });
    await press(user, /^create order$/i);

    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(1));
    expect(createOrderAction.mock.calls[0]?.[0]).toMatchObject({ deliveryCharge: '15.00', deliveryChargeOverride: true });
  });

  it('hides the override control from users without the price-override permission', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" deliveryRateCards={rateCards} canOverrideDeliveryCharge={false} />);

    expect(screen.queryByRole('button', { name: /override delivery charge/i })).not.toBeInTheDocument();
    await fillCustomer(user);
    expect((screen.getAllByLabelText(/delivery charge/i)[0] as HTMLInputElement)).toHaveAttribute('readonly');
  });

  it('restores the calculated amount after an override', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" deliveryRateCards={rateCards} canOverrideDeliveryCharge />);

    await fillCustomer(user);
    await press(user, /override delivery charge/i);
    const field = screen.getAllByLabelText(/delivery charge/i)[0] as HTMLInputElement;
    fireEvent.change(field, { target: { value: '5.00' } });
    await press(user, /restore calculated delivery charge/i);
    expect((screen.getAllByLabelText(/delivery charge/i)[0] as HTMLInputElement).value).toBe('40.00');
  });
});

/*
 * Order setup, customer & delivery and the compact line-editor controls. These
 * are layout and data-preservation requirements rather than order policy: the
 * same fields, the same validation and the same payload, arranged as two
 * explicit rows and without the Delivery note input.
 */
describe('order setup layout', () => {
  it('groups Store with Channel and Order date with Hold until in the shared container-width FieldRow', () => {
    render(<OrderForm stores={stores} activeStoreId="store-1" />);

    const store = document.querySelector('[data-field="storeId"]')!;
    const channel = document.querySelector('[data-field="channel"]')!;
    const orderDate = document.querySelector('[data-field="orderDate"]')!;
    const holdUntil = document.querySelector('[data-field="holdUntil"]')!;

    // One shared FieldRow holds all four: single column until the container
    // fits a comfortable pair, two columns from there — on a phone each
    // field is full-width on its own row instead of squeezed into halves.
    const grid = store.parentElement!;
    expect(grid.hasAttribute('data-field-row')).toBe(true);
    expect(grid.className).toContain('grid-cols-1');
    expect(grid.className).toContain('@[24rem]:grid-cols-2');
    for (const field of [store, channel, orderDate, holdUntil]) {
      expect(field.parentElement).toBe(grid);
    }
    // The DOM order is the two explicit rows: Store, Channel, then Order date,
    // then Hold until.
    const order = Array.from(grid.children).map((child) => child.getAttribute('data-field'));
    expect(order.slice(0, 4)).toEqual(['storeId', 'channel', 'orderDate', 'holdUntil']);
    // Neither row-1 field spans, so they pair up whenever the container fits them.
    expect(store.className).not.toContain('col-span');
    expect(channel.className).not.toContain('col-span');
    expect(orderDate.className).not.toContain('col-span');
    // Start as sits below both rows and always uses the full width.
    const initialStatus = document.querySelector('[data-field="initialStatus"]')!;
    expect(initialStatus.className).toContain('col-span-full');
    expect(order[4]).toBe('initialStatus');
  });

  it('lets Order date take the whole row when Hold until is hidden for an in-store order', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);

    expect(document.querySelector('[data-field="holdUntil"]')).not.toBeNull();
    expect(document.querySelector('[data-field="orderDate"]')!.className).not.toContain('col-span-full');

    // Switch the channel to In store: Hold until disappears and Order date
    // spreads across the row instead of leaving an empty column beside it.
    const channel = screen.getByRole('combobox', { name: /channel/i });
    await user.click(channel);
    await user.click(await screen.findByRole('option', { name: /in store/i }));

    await waitFor(() => expect(document.querySelector('[data-field="holdUntil"]')).toBeNull());
    expect(document.querySelector('[data-field="orderDate"]')!.className).toContain('col-span-full');
    // The rest of the setup row is unchanged.
    expect(document.querySelector('[data-field="storeId"]')).not.toBeNull();
    expect(document.querySelector('[data-field="initialStatus"]')).toBeNull();
  });
});

describe('customer and delivery fields', () => {
  it('renders Delivery address as a two-row textarea', () => {
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const address = screen.getByLabelText(/delivery address/i);
    expect(address.tagName).toBe('TEXTAREA');
    expect(address).toHaveAttribute('rows', '2');
  });

  it('hides the Delivery note field but keeps Courier note available and editable', () => {
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    // The Delivery note input is gone from the frontend…
    expect(document.querySelector('#deliveryNote')).toBeNull();
    expect(document.querySelector('[data-field="deliveryNote"]')).toBeNull();
    expect(screen.queryByPlaceholderText(/call before delivery/i)).not.toBeInTheDocument();

    // …while Courier note and Internal note remain, and Courier note is editable.
    const courier = fieldControl('courierNote');
    expect(courier).toBeInTheDocument();
    expect(courier.tagName).toBe('TEXTAREA');
    expect(courier).not.toHaveAttribute('readonly');
    expect(fieldControl('internalNote')).toBeInTheDocument();
  });

  it('keeps the internal note unchanged', () => {
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const internal = fieldControl('internalNote');
    expect(internal.tagName).toBe('TEXTAREA');
    expect(internal).toHaveAttribute('rows', '2');
  });
});

describe('delivery note preservation on edit', () => {
  const initial = {
    orderId: 'order-9',
    code: 'ORD-000009',
    expectedVersion: 3,
    orderDate: '2026-12-19',
    holdUntil: '',
    channel: 'OTHER' as const,
    deliveryCharge: '',
    orderDiscountType: null,
    orderDiscountValue: '',
    internalNote: '',
    courierNote: '',
    customer: {
      id: 'customer-1',
      name: 'Existing Buyer',
      phone: '01712345678',
      altPhone: '',
      address: '9 Existing Road',
      district: 'Bogura',
      upazila: '',
      // The order already carries a delivery note saved before the field was hidden.
      note: 'Call before delivery, blue gate',
    },
    lines: [
      {
        key: 'line-1',
        stockItemId: 'item-1',
        sku: 'SKU-1',
        title: 'Test Shoe',
        variantLabel: null,
        imageUrl: null,
        chips: [],
        unitPrice: '1000.00',
        listPrice: '1000.00',
        quantity: '1',
        discountType: null,
        discountValue: '',
        available: 5,
      },
    ],
  };

  it('sends an existing delivery note back unchanged instead of blanking it', async () => {
    updateOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-9', code: 'ORD-000009' } });
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" initial={initial} />);

    // The field is hidden, so there is nothing to type into.
    expect(document.querySelector('#deliveryNote')).toBeNull();
    // The prefilled customer details are all there.
    expect(screen.getByLabelText(/customer name/i)).toHaveValue('Existing Buyer');

    // Change something unrelated and save.
    fireEvent.change(fieldControl('courierNote'), { target: { value: 'Handle with care' } });
    await press(user, /save changes|update order|^save$/i);

    await waitFor(() => expect(updateOrderAction).toHaveBeenCalled());
    const payload = updateOrderAction.mock.calls[0][0] as Record<string, unknown>;
    // Hiding the field must never overwrite existing data with an empty value.
    expect(payload.deliveryNote).toBe('Call before delivery, blue gate');
    expect(payload.courierNote).toBe('Handle with care');
  });
});

describe('customer panel looks up by phone only (name search removed)', () => {
  const savedCustomer = {
    id: 'cust-1',
    code: 'CUS-0001',
    name: 'Phone Buyer',
    primaryPhone: '01712345678',
    altPhone: null,
    status: 'ACTIVE' as const,
    orderCount: 3,
    lastOrderAt: null,
    defaultAddress: null,
    addresses: [{ id: 'addr-1', label: 'Home', addressLine: '12 Test Road', district: 'Bogura', upazila: null, isDefault: true }],
  };

  it('has no name-search control left in the rendered panel', () => {
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    expect(screen.queryByPlaceholderText(/search by name/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /search by name/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /find by name/i })).toBeNull();
    expect(screen.queryByText(/search customers by name/i)).toBeNull();
    // The phone field and its automatic matching description remain.
    expect(screen.getAllByLabelText(/customer phone/i).length).toBeGreaterThan(0);
  });

  it('keeps no trace of name search in the customer panel source', () => {
    const source = readFileSync(path.resolve(__dirname, '../../src/features/orders/ui/components/customer-panel.tsx'), 'utf8');
    expect(source).not.toContain('searchCustomersAction');
    expect(source).not.toContain('nameSearch');
    expect(source).not.toContain('Search by name');
    // The phone lookup it replaced must still be wired.
    expect(source).toContain('lookupCustomersAction');
  });

  it('still matches a saved customer automatically when a phone number is entered', async () => {
    const user = userEvent.setup();
    customerMocks.lookupCustomers.mockResolvedValue({ ok: true, data: [savedCustomer] });
    render(<OrderForm stores={stores} activeStoreId="store-1" />);

    const [phone] = screen.getAllByLabelText(/customer phone/i);
    await user.type(phone, '01712345678');

    // The matched-profile card appears (debounced lookup), with its saved address.
    const card = await screen.findByText('Phone Buyer');
    expect(card).toBeInTheDocument();
    expect(await screen.findByText(/12 Test Road/)).toBeInTheDocument();
    expect(customerMocks.lookupCustomers).toHaveBeenCalledWith({ phone: '01712345678' });
  });
});

describe('compact quantity controls in the order line editor', () => {
  it('uses ~32px steppers and a 32px × 48px quantity input, without touching the global control defaults', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);

    await user.click(screen.getAllByText('stub-add-item')[0]);

    // The line editor renders a mobile card list and a desktop table; both must
    // carry the same compact sizing.
    const inputs = screen.getAllByLabelText(/quantity for SKU-1/i);
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) {
      expect(input.className).toContain('h-8');
      expect(input.className).toContain('min-h-8');
      expect(input.className).toContain('w-12');
    }

    const steppers = [
      ...screen.getAllByRole('button', { name: 'Decrease SKU-1' }),
      ...screen.getAllByRole('button', { name: 'Increase SKU-1' }),
    ];
    expect(steppers.length).toBeGreaterThan(0);
    for (const button of steppers) {
      expect(button.className).toContain('size-8');
      expect(button.className).toContain('min-h-8');
      expect(button.className).toContain('min-w-8');
    }

    // The shared Input and Button are compact at every width (no blanket
    // 44px mobile minimum) — these call sites stay a step smaller still.
    const inputSource = readFileSync(path.resolve(__dirname, '../../src/components/ui/input.tsx'), 'utf8');
    expect(inputSource).not.toContain('min-h-11');
    expect(inputSource).toContain('h-10 w-full');
    const buttonSource = readFileSync(path.resolve(__dirname, '../../src/components/ui/button.tsx'), 'utf8');
    expect(buttonSource).not.toContain('min-h-11');
    expect(buttonSource).toContain('min-h-9');
  });
});

describe('Bengali phone-number input in the customer section', () => {
  /**
   * Staff type or paste numbers exactly as they received them — often in
   * Bengali numerals. The input converts them to English digits immediately
   * (keeping the caret in place), the form state and every lookup/payload
   * stay in canonical English digits, and a small UI-only reference above the
   * input shows the current number in Bengali digits while it is on screen.
   */

  it('converts Bengali digits to English as they are typed one digit at a time', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const [phone] = screen.getAllByLabelText(/customer phone/i) as HTMLInputElement[];

    await user.type(phone, '০১৭');
    // Already converted after these keystrokes, not just on blur/submit.
    expect(phone.value).toBe('017');
    await user.type(phone, '১২৩৪৫৬৭৮');
    expect(phone.value).toBe('01712345678');

    // The Bengali reference appears above the input, showing the current value.
    const references = document.querySelectorAll('[data-bengali-reference]');
    expect(references.length).toBeGreaterThan(0);
    expect(references[0]!.textContent).toContain('০১৭১২৩৪৫৬৭৮');
  });

  it('looks the customer up with the English-digit number while Bengali digits were typed', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const [phone] = screen.getAllByLabelText(/customer phone/i) as HTMLInputElement[];
    await user.type(phone, '০১৭১২৩৪৫৬৭৮');
    expect(phone.value).toBe('01712345678');

    await waitFor(() => expect(customerMocks.lookupCustomers).toHaveBeenCalledWith({ phone: '01712345678' }));
  });

  it('converts a complete pasted Bengali number and sends canonical English digits to the order', async () => {
    createOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-42', code: 'ORD-000042' } });
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    fireEvent.change(fieldControl('orderDate'), { target: { value: '2026-02-03' } });

    // The complete number arrives in one input event, formatted and Bengali.
    // The input converts the digits in place and KEEPS the formatting
    // (spaces, hyphens, + prefix); canonicalisation to 01XXXXXXXXX happens in
    // validation, not the input.
    const [phone] = screen.getAllByLabelText(/customer phone/i) as HTMLInputElement[];
    fireEvent.change(phone, { target: { value: '+৮৮০ ১৭১২-৩৪৫৬৭৮' } });
    expect(phone.value).toBe('+880 1712-345678');

    // Replacing the whole value with a plain Bengali paste converts to the
    // plain English number.
    fireEvent.change(phone, { target: { value: '০১৭১২৩৪৫৬৭৮' } });
    expect(phone.value).toBe('01712345678');

    const [name] = screen.getAllByLabelText(/customer name/i);
    await user.type(name, 'Test Buyer');
    const [address] = screen.getAllByLabelText(/delivery address/i);
    await user.type(address, '12 Test Road');
    const [district] = screen.getAllByRole('combobox', { name: /district/i });
    await user.click(district);
    const option = await screen.findByRole('option', { name: /bogura/i });
    await user.click(option);

    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /^create order$/i);

    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(1));
    const payload = createOrderAction.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({ customerPhone: '01712345678' });
    expect(customerMocks.lookupCustomers).toHaveBeenCalledWith({ phone: '01712345678' });
  });

  it('keeps the caret in place when Bengali digits are inserted or deleted in the middle', () => {
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const [phone] = screen.getAllByLabelText(/customer phone/i) as HTMLInputElement[];

    // Assign the value through the NATIVE setter (bypassing React's value
    // tracker the way a real input event does) so the change event fires with
    // the caret exactly where a mid-number edit leaves it.
    const insert = (raw: string) => {
      const { set: ownSetter } = Object.getOwnPropertyDescriptor(phone, 'value') || {};
      const { set: prototypeSetter } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(phone), 'value') || {};
      if (prototypeSetter && ownSetter !== prototypeSetter) prototypeSetter.call(phone, raw);
      else if (ownSetter) ownSetter.call(phone, raw);
      phone.setSelectionRange(6, 6);
      fireEvent.change(phone);
    };

    // Insert a Bengali digit in the middle of an English number; the caret
    // sits right after the inserted digit, exactly where typing happened —
    // NOT jumped to the beginning or the end.
    insert('017123৯45678');
    expect(phone.value).toBe('017123945678');
    expect(phone.selectionStart).toBe(6);
    expect(phone.selectionEnd).toBe(6);

    // Delete a digit in the middle of a Bengali number: the caret stays at
    // the deletion point.
    insert('০১৭১২৩৪৫৬৭৮');
    expect(phone.value).toBe('01712345678');
    expect(phone.selectionStart).toBe(6);
    expect(phone.selectionEnd).toBe(6);
  });

  it('keeps the Bengali reference synchronized with the value and removable without touching the phone', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const [altPhone] = screen.getAllByLabelText(/alternate phone/i) as HTMLInputElement[];

    await user.type(altPhone, '০১৮১');
    expect(altPhone.value).toBe('0181');
    expect(document.querySelector('[data-bengali-reference]')!.textContent).toContain('০১৮১');

    // Continue in English: the reference follows the CURRENT value, so it can
    // never show an outdated number.
    await user.type(altPhone, '12345678');
    expect(altPhone.value).toBe('018112345678');
    expect(document.querySelector('[data-bengali-reference]')!.textContent).toContain('০১৮১১২৩৪৫৬৭৮');

    // The remove button hides the reference only — the phone value is untouched.
    const [hideButton] = screen.getAllByRole('button', { name: 'Hide Bengali number reference' });
    await user.click(hideButton);
    expect(document.querySelectorAll('[data-bengali-reference]').length).toBe(0);
    expect(altPhone.value).toBe('018112345678');

    // Typing English only afterwards does not bring the reference back.
    await user.type(altPhone, '9');
    expect(document.querySelectorAll('[data-bengali-reference]').length).toBe(0);
    expect(altPhone.value).toBe('0181123456789');
  });

  it('never shows a Bengali reference for English-only entry', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const [phone] = screen.getAllByLabelText(/customer phone/i) as HTMLInputElement[];
    await user.type(phone, '01712345678');
    expect(phone.value).toBe('01712345678');
    expect(document.querySelectorAll('[data-bengali-reference]').length).toBe(0);

    // Clearing the field after Bengali entry also resets the reference.
    await user.clear(phone);
    expect(phone.value).toBe('');
    await user.type(phone, '১৮');
    expect(phone.value).toBe('18');
    await user.clear(phone);
    await user.type(phone, '01712345678');
    expect(phone.value).toBe('01712345678');
    expect(document.querySelectorAll('[data-bengali-reference]').length).toBe(0);
  });

  it('shows a Bengali reference above the alternate phone too, without leaking it anywhere', async () => {
    const user = userEvent.setup();
    render(<OrderForm stores={stores} activeStoreId="store-1" />);
    const [altPhone] = screen.getAllByLabelText(/alternate phone/i) as HTMLInputElement[];
    await user.type(altPhone, '০১৯১২৩৪৫৬৭৮');
    expect(altPhone.value).toBe('01912345678');
    expect(document.querySelector('[data-bengali-reference]')!.textContent).toContain('০১৯১২৩৪৫৬৭৮');

    // The reference is presentational: no payload ever carries Bengali digits.
    createOrderAction.mockResolvedValue({ ok: true, data: { id: 'order-43', code: 'ORD-000043' } });
    fireEvent.change(fieldControl('orderDate'), { target: { value: '2026-02-03' } });
    const [name] = screen.getAllByLabelText(/customer name/i);
    await user.type(name, 'Test Buyer');
    const [phone] = screen.getAllByLabelText(/customer phone/i) as HTMLInputElement[];
    await user.type(phone, '01712345678');
    const [address] = screen.getAllByLabelText(/delivery address/i);
    await user.type(address, '12 Test Road');
    const [district] = screen.getAllByRole('combobox', { name: /district/i });
    await user.click(district);
    const option = await screen.findByRole('option', { name: /bogura/i });
    await user.click(option);
    await user.click(screen.getAllByText('stub-add-item')[0]);
    await press(user, /^create order$/i);
    await waitFor(() => expect(createOrderAction).toHaveBeenCalledTimes(1));
    const payload = JSON.stringify(createOrderAction.mock.calls[0][0]);
    expect(payload).not.toMatch(/[\u09E6-\u09EF]/);
    expect(payload).toContain('01912345678');
  });
});
