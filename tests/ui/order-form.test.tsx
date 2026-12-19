import * as React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach } from 'vitest';
import userEvent from '@testing-library/user-event';
import { businessDateKey } from '@/lib/dates';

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
  orderPickerAvailabilityAction: vi.fn(async () => ({ ok: true, data: {} })),
}));

vi.mock('@/features/customers/server/actions', () => ({
  pendingOrdersAction: async () => ({ ok: true, data: [] }),
  lookupCustomersAction: async () => ({ ok: true, data: [] }),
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
  push.mockClear();
  refresh.mockClear();
  toastSuccess.mockClear();
  toastError.mockClear();
  createOrderAction.mockReset();
  createExchangeOrderAction.mockReset();
  updateOrderAction.mockReset();
});

/**
 * Fill the minimum a Facebook order genuinely needs.
 *
 * The form renders a desktop and a mobile presentation of the same fields, so
 * every query is scoped to the first match rather than asserting on a singleton.
 */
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
    expect(screen.getByText(/Billed to the customer and added to their amount due/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/order date/i), { target: { value: '2026-02-03' } });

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
    const holdUntil = screen.getAllByLabelText(/hold until/i)[0] as HTMLInputElement;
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
    const holdUntil = screen.getAllByLabelText(/hold until/i)[0] as HTMLInputElement;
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
    const holdUntil = screen.getAllByLabelText(/hold until/i)[0] as HTMLInputElement;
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
        discountType: 'FIXED' as const,
        discountValue: '',
      }],
    };
    render(<OrderForm stores={stores} activeStoreId="store-1" initial={initial} requiresEditReason />);

    expect(screen.getAllByRole('button', { name: /save changes/i })[0]).toBeDisabled();
    await user.type(screen.getByLabelText(/reason for restricted edit/i), 'Correcting a cancelled order');
    await press(user, /^save changes$/i);

    await waitFor(() => expect(updateOrderAction).toHaveBeenCalledTimes(1));
    expect(updateOrderAction.mock.calls[0]?.[0]).toMatchObject({
      orderId: 'order-45',
      expectedVersion: 4,
      reason: 'Correcting a cancelled order',
    });
  });
});
