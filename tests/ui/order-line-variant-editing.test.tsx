import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/*
 * In-place variant attribute editing on the create-order form.
 *
 * The picker is stubbed just enough to add lines the way the real picker
 * does (identity, SKU, prices, structured attribute selection), while the
 * product detail and stock-scope actions are controllable mocks. Everything
 * between the stub and the server call — the line-selection hook, the line
 * table's mobile card AND desktop table, the draft — is the real component.
 *
 * Fixture shoe: Black 38/40, Red 38, Blue 42 only. So Black→Red keeps size
 * 38, and Black→Blue must repair Size to 42.
 */

const { toastSuccess, toastError, detailAction, scopesAction, availability, product } = vi.hoisted(() => {
  return {
    toastSuccess: vi.fn(),
    toastError: vi.fn(),
    detailAction: vi.fn(),
    scopesAction: vi.fn(),
    availability: { current: {} as Record<string, number> },
    product: {
      id: 'prod-1',
      title: 'Canvas Shoe',
      baseSku: 'SHOE',
      imageUrl: 'https://img/base.jpg',
      categoryName: 'Shoes',
      brandName: null,
      priceRange: null,
      attributes: [],
      axes: [
        {
          attributeId: 'color',
          name: 'Color',
          values: [
            { id: 'black', value: 'Black', imageUrl: null },
            { id: 'red', value: 'Red', imageUrl: null },
            { id: 'blue', value: 'Blue', imageUrl: null },
          ],
        },
        {
          attributeId: 'size',
          name: 'Size',
          values: [
            { id: '38', value: '38', imageUrl: null },
            { id: '40', value: '40', imageUrl: null },
            { id: '42', value: '42', imageUrl: null },
          ],
        },
      ],
      variants: [
        { id: 'black-38', stockItemId: 'item-black-38', sku: 'SHOE-BLK-38', label: 'Black / 38', sellingPrice: '1000.00', discountPrice: null, unitPrice: '1000.00', imageUrl: 'https://img/black.jpg', isActive: true, attributeValueIds: ['black', '38'] },
        { id: 'black-40', stockItemId: 'item-black-40', sku: 'SHOE-BLK-40', label: 'Black / 40', sellingPrice: '1100.00', discountPrice: '950.00', unitPrice: '950.00', imageUrl: null, isActive: true, attributeValueIds: ['black', '40'] },
        { id: 'red-38', stockItemId: 'item-red-38', sku: 'SHOE-RED-38', label: 'Red / 38', sellingPrice: '1200.00', discountPrice: null, unitPrice: '1200.00', imageUrl: 'https://img/red.jpg', isActive: true, attributeValueIds: ['red', '38'] },
        { id: 'blue-42', stockItemId: 'item-blue-42', sku: 'SHOE-BLU-42', label: 'Blue / 42', sellingPrice: '1300.00', discountPrice: null, unitPrice: '1300.00', imageUrl: null, isActive: true, attributeValueIds: ['blue', '42'] },
      ],
    },
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => '/orders/new',
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: toastSuccess, error: toastError, warning: vi.fn(), message: vi.fn() }),
}));

const updateLinesAction = vi.hoisted(() => vi.fn(async () => ({ ok: true, data: { id: 'o1' } })));

vi.mock('@/features/orders/server/actions', () => ({
  createOrderAction: vi.fn(async () => ({ ok: true, data: { id: 'o1', code: 'ORD-1' } })),
  updateOrderAction: vi.fn(async () => ({ ok: true, data: { id: 'o1' } })),
  updateOrderLinesAction: (...args: unknown[]) => (updateLinesAction as (...a: unknown[]) => unknown)(...args),
}));

vi.mock('@/features/orders/server/picker.actions', () => ({
  orderPickerStockScopesAction: (...args: unknown[]) => (scopesAction as (...a: unknown[]) => unknown)(...args),
  orderProductDetailAction: (...args: unknown[]) => (detailAction as (...a: unknown[]) => unknown)(...args),
  orderCatalogueFilterOptionsAction: vi.fn(async () => ({ ok: true, data: { categories: [], brands: [] } })),
  hydrateOrderCartItemsAction: vi.fn(async () => ({ ok: true, data: { items: [], availability: {} } })),
}));

vi.mock('@/features/customers/server/actions', () => ({
  pendingOrdersAction: async () => ({ ok: true, data: [] }),
  lookupCustomersAction: async () => ({ ok: true, data: [] }),
  searchCustomersAction: async () => ({ ok: true, data: [] }),
}));

vi.mock('@/features/returns/server/actions', () => ({
  createExchangeOrderAction: vi.fn(async () => ({ ok: true, data: { id: 'o1' } })),
}));

vi.mock('@/features/orders/ui/components//order-product-picker', () => {
  type StubLine = {
    variantId: string; stockItemId: string; sku: string; productTitle: string; variantLabel: string | null;
    imageUrl: string | null; chips: string[]; productId: string; attributeSelection: Record<string, string>;
    unitPrice: string; listPrice: string; quantity: number;
  };
  const black: StubLine = {
    variantId: 'black-38', stockItemId: 'item-black-38', sku: 'SHOE-BLK-38', productTitle: 'Canvas Shoe',
    variantLabel: 'Black / 38', imageUrl: 'https://img/black.jpg', chips: ['Black', '38'],
    productId: 'prod-1', attributeSelection: { color: 'black', size: '38' },
    unitPrice: '1000.00', listPrice: '1000.00', quantity: 1,
  };
  const red: StubLine = {
    ...black,
    variantId: 'red-38', stockItemId: 'item-red-38', sku: 'SHOE-RED-38', variantLabel: 'Red / 38',
    imageUrl: 'https://img/red.jpg', chips: ['Red', '38'],
    attributeSelection: { color: 'red', size: '38' }, unitPrice: '1200.00', listPrice: '1200.00',
  };
  return {
    OrderProductPicker: ({ onLinesChange, lines }: { onLinesChange: (lines: StubLine[]) => void; lines: StubLine[] }) => {
      const add = (template: StubLine) => {
        const existing = lines.find((line) => line.variantId === template.variantId);
        if (existing) {
          onLinesChange(lines.map((line) => (line.variantId === template.variantId ? { ...line, quantity: line.quantity + 1 } : line)));
          return;
        }
        onLinesChange([...lines, template]);
      };
      return (
        <div>
          <div data-testid="picker-lines">{lines.map((line) => line.sku).join(',')}</div>
          <button type="button" onClick={() => add(black)}>stub-add-black</button>
          <button type="button" onClick={() => add(red)}>stub-add-red</button>
        </div>
      );
    },
  };
});

import { OrderForm } from '@/features/orders/ui/components//order-form';
import { OrderLineEditor, type EditableLine } from '@/features/orders/ui/components/order-line-editor';

const stores = [{ id: 'store-1', name: 'Main Store' }];

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  localStorage.clear();
  toastSuccess.mockClear();
  toastError.mockClear();
  updateLinesAction.mockClear();
  availability.current = { 'item-black-38': 10, 'item-black-40': 10, 'item-red-38': 10, 'item-blue-42': 10 };
  detailAction.mockReset();
  detailAction.mockImplementation(async () => ({ ok: true, data: product }));
  scopesAction.mockReset();
  scopesAction.mockImplementation(async (input: { stockItemIds: string[] }) => ({
    ok: true,
    data: Object.fromEntries(
      input.stockItemIds.map((id) => [id, { store: availability.current[id] ?? 0, visible: availability.current[id] ?? 0 }]),
    ),
  }));
});

function renderForm(channels: Array<'FACEBOOK' | 'IN_STORE' | 'OTHER' | 'WEBSITE'> = ['FACEBOOK']) {
  return render(<OrderForm stores={stores} activeStoreId="store-1" authorizedChannelsByStore={{ 'store-1': channels }} />);
}

const skuTexts = () => [...document.querySelectorAll('[data-line-sku]')].map((node) => node.textContent);

async function addBlackAndWaitForEditors(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'stub-add-black' }));
  // Detail loads async; the editors replace the chips once it arrives.
  const triggers = await screen.findAllByRole('combobox', { name: /color for SHOE-BLK-38/i });
  expect(triggers.length).toBeGreaterThan(0);
  return triggers;
}

async function chooseOption(user: ReturnType<typeof userEvent.setup>, trigger: HTMLElement, option: RegExp) {
  await user.click(trigger);
  await user.click(await screen.findByRole('option', { name: option }));
}

describe('in-place variant attribute editing', () => {
  it('shows the current values, then updates SKU, image and price when color changes', async () => {
    const user = userEvent.setup();
    renderForm();
    const [colorTrigger] = await addBlackAndWaitForEditors(user);

    expect(colorTrigger).toHaveTextContent(/black/i);
    const [sizeTrigger] = screen.getAllByRole('combobox', { name: /size for SHOE-BLK-38/i });
    expect(sizeTrigger).toHaveTextContent(/38/);
    expect(skuTexts().every((text) => text === 'SHOE-BLK-38')).toBe(true);
    expect(document.querySelector('img[src="https://img/black.jpg"]')).not.toBeNull();
    expect(screen.getByTestId('picker-lines')).toHaveTextContent('SHOE-BLK-38');

    await chooseOption(user, colorTrigger!, /red/i);

    await waitFor(() => expect(skuTexts().every((text) => text === 'SHOE-RED-38')).toBe(true));
    expect(document.querySelector('img[src="https://img/red.jpg"]')).not.toBeNull();
    expect(document.querySelector('img[src="https://img/black.jpg"]')).toBeNull();
    const [unitPrice] = screen.getAllByLabelText(/unit price for SHOE-RED-38/i);
    expect(unitPrice).toHaveTextContent('1,200.00');
    // The picker's own selection follows the table: reopening it shows the
    // changed variant, never the replaced one.
    expect(screen.getByTestId('picker-lines')).toHaveTextContent('SHOE-RED-38');
    expect(screen.getByTestId('picker-lines')).not.toHaveTextContent('SHOE-BLK-38');
    const [colorAfter] = screen.getAllByRole('combobox', { name: /color for SHOE-RED-38/i });
    expect(colorAfter).toHaveTextContent(/red/i);
  });

  it('resolves size changes and repairs a dependent axis when the combination empties', async () => {
    const user = userEvent.setup();
    renderForm();
    await addBlackAndWaitForEditors(user);

    const [sizeTrigger] = screen.getAllByRole('combobox', { name: /size for SHOE-BLK-38/i });
    await chooseOption(user, sizeTrigger!, /^40$/);
    await waitFor(() => expect(skuTexts().every((text) => text === 'SHOE-BLK-40')).toBe(true));
    const [discounted] = screen.getAllByLabelText(/unit price for SHOE-BLK-40/i);
    expect(discounted).toHaveTextContent('950.00');
    const [colorStill] = screen.getAllByRole('combobox', { name: /color for SHOE-BLK-40/i });
    expect(colorStill).toHaveTextContent(/black/i);

    // Blue exists only at 42: choosing it must move Size along.
    await chooseOption(user, colorStill!, /blue/i);
    await waitFor(() => expect(skuTexts().every((text) => text === 'SHOE-BLU-42')).toBe(true));
    const [sizeAfter] = screen.getAllByRole('combobox', { name: /size for SHOE-BLU-42/i });
    expect(sizeAfter).toHaveTextContent(/42/);
  });

  it('preserves quantity on change and merges into an existing line for the resolved variant', async () => {
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole('button', { name: 'stub-add-black' }));
    await user.click(screen.getByRole('button', { name: 'stub-add-red' }));
    await screen.findAllByRole('combobox', { name: /color for/i });

    const [redQty] = screen.getAllByLabelText(/quantity for SHOE-RED-38/i);
    fireEvent.change(redQty!, { target: { value: '2' } });
    const [blackQty] = screen.getAllByLabelText(/quantity for SHOE-BLK-38/i);
    fireEvent.change(blackQty!, { target: { value: '3' } });

    const [blackColor] = screen.getAllByRole('combobox', { name: /color for SHOE-BLK-38/i });
    await chooseOption(user, blackColor!, /red/i);

    await waitFor(() => expect(skuTexts().every((text) => text === 'SHOE-RED-38')).toBe(true));
    // 2 (existing red) + 3 (edited black line) combined into the surviving line.
    const [mergedQty] = screen.getAllByLabelText(/quantity for SHOE-RED-38/i);
    expect((mergedQty as HTMLInputElement).value).toBe('5');
    expect(toastSuccess).toHaveBeenCalledWith(expect.stringMatching(/SHOE-RED-38.*combined/i));
  });

  it('shows checking while the new variant availability loads, then the fresh figure', async () => {
    const user = userEvent.setup();
    const resolvers: Array<(value: unknown) => void> = [];
    scopesAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve as never);
        }),
    );
    renderForm();
    const [colorTrigger] = await addBlackAndWaitForEditors(user);

    // First scopes call (black-38) resolves with 10.
    resolvers[0]!({ ok: true, data: { 'item-black-38': { store: 10, visible: 10 } } });
    await waitFor(() => expect(screen.getAllByText(/10 available at Main Store/).length).toBeGreaterThan(0));

    await chooseOption(user, colorTrigger!, /red/i);
    // The recheck for the new variant is in flight: unknown, not the old 10,
    // and certainly not a guessed zero.
    await waitFor(() => expect(screen.getAllByText(/checking stock/i).length).toBeGreaterThan(0));

    resolvers[1]!({ ok: true, data: { 'item-red-38': { store: 4, visible: 4 } } });
    await waitFor(() => expect(screen.getAllByText(/4 available at Main Store/).length).toBeGreaterThan(0));
  });

  it('does not let a stale stock response overwrite the current variant figures', async () => {
    const user = userEvent.setup();
    const pending: Array<{ resolve: (value: unknown) => void }> = [];
    scopesAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push({ resolve: resolve as never });
        }),
    );
    renderForm();
    const [colorTrigger] = await addBlackAndWaitForEditors(user);

    // Change variant while the first (black) check is still in flight.
    await chooseOption(user, colorTrigger!, /red/i);
    await waitFor(() => expect(skuTexts().every((text) => text === 'SHOE-RED-38')).toBe(true));

    // The NEWER check answers first with the red figure…
    pending[1]!.resolve({ ok: true, data: { 'item-red-38': { store: 7, visible: 7 } } });
    await waitFor(() => expect(screen.getAllByText(/7 available at Main Store/).length).toBeGreaterThan(0));

    // …then the stale black response lands late. It must be ignored.
    pending[0]!.resolve({ ok: true, data: { 'item-black-38': { store: 99, visible: 99 } } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryAllByText(/99 available/).length).toBe(0);
    expect(screen.getAllByText(/7 available at Main Store/).length).toBeGreaterThan(0);
  });

  it('surfaces the in-store shelf warning when the new variant is out of stock', async () => {
    const user = userEvent.setup();
    availability.current['item-red-38'] = 0;
    renderForm(['IN_STORE']);
    const [colorTrigger] = await addBlackAndWaitForEditors(user);
    await chooseOption(user, colorTrigger!, /red/i);
    await waitFor(() => expect(screen.getAllByText(/not on the shelf — short by 1/i).length).toBeGreaterThan(0));
  });

  it('keeps the online pre-order shortfall behaviour for the new variant', async () => {
    const user = userEvent.setup();
    availability.current['item-red-38'] = 0;
    renderForm(['FACEBOOK']);
    const [colorTrigger] = await addBlackAndWaitForEditors(user);
    await chooseOption(user, colorTrigger!, /red/i);
    await waitFor(() => expect(screen.getAllByText(/pre-order, short by 1/i).length).toBeGreaterThan(0));
  });

  it('both presentations (mobile card and desktop table) edit the same line', async () => {
    const user = userEvent.setup();
    renderForm();
    const triggers = await addBlackAndWaitForEditors(user);
    // jsdom renders both presentations: one trigger per layout.
    expect(triggers.length).toBe(2);
    // Edit through the SECOND (desktop) trigger; both SKUs must move.
    await chooseOption(user, triggers[1]!, /red/i);
    await waitFor(() => expect(skuTexts().every((text) => text === 'SHOE-RED-38')).toBe(true));
  });

  it('keeps the changed variant across a draft restore and re-fetches stock', async () => {
    const user = userEvent.setup();
    renderForm();
    const [colorTrigger] = await addBlackAndWaitForEditors(user);
    await chooseOption(user, colorTrigger!, /red/i);
    await waitFor(() => expect(skuTexts().every((text) => text === 'SHOE-RED-38')).toBe(true));

    // The draft persists the structured selection (never availability).
    await waitFor(() => {
      const raw = localStorage.getItem('bms-order-creation-draft');
      expect(raw).toContain('red-38');
    });

    availability.current['item-red-38'] = 3;
    cleanup();
    renderForm();

    await waitFor(() => expect(skuTexts().every((text) => text === 'SHOE-RED-38')).toBe(true));
    const [colorRestored] = await screen.findAllByRole('combobox', { name: /color for SHOE-RED-38/i });
    expect(colorRestored).toHaveTextContent(/red/i);
    // Stock came back from the (mock) server for the restored store, not storage.
    await waitFor(() => expect(screen.getAllByText(/3 available at Main Store/).length).toBeGreaterThan(0));
  });
});

describe('order-line editor in-place attribute editing', () => {
  function shoeLine(overrides: Partial<EditableLine> = {}): EditableLine {
    return {
      id: 'line-1',
      stockItemId: 'item-black-38',
      sku: 'SHOE-BLK-38',
      productTitle: 'Canvas Shoe',
      variantLabel: 'Black / 38',
      imageUrl: 'https://img/black.jpg',
      quantity: 2,
      unitPrice: '1000.00',
      listPrice: '1000.00',
      discountType: 'FIXED',
      discountValue: '50.00',
      productId: 'prod-1',
      attributeSelection: { color: 'black', size: '38' },
      attributeValues: ['Black', '38'],
      ...overrides,
    };
  }

  function renderEditor(lines: EditableLine[]) {
    return render(
      <OrderLineEditor
        orderId="o1"
        version={1}
        lines={lines}
        inStore={false}
        deliveryCharge="60.00"
        orderDiscountType={null}
        orderDiscountValue={null}
        amountPaid={null}
        canEdit
        storeId="store-1"
      />,
    );
  }

  async function openEditor(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Edit items' }));
  }

  /** Drives a Radix Select the way the order-form tests do. */
  async function chooseSelectOption(user: ReturnType<typeof userEvent.setup>, comboboxName: RegExp, option: RegExp) {
    const trigger = screen.getAllByRole('combobox', { name: comboboxName })[0]!;
    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: option }));
  }

  it('renders one Select per attribute (no pill buttons), loaded once per distinct product', async () => {
    const user = userEvent.setup();
    renderEditor([
      shoeLine(),
      shoeLine({ id: 'line-2', stockItemId: 'item-black-40', sku: 'SHOE-BLK-40', quantity: 1, attributeSelection: { color: 'black', size: '40' } }),
      shoeLine({ id: 'line-3', stockItemId: 'item-bag', sku: 'BAG-001', productTitle: 'Bag', variantLabel: null, productId: null, attributeSelection: null, attributeValues: [] }),
    ]);
    await openEditor(user);

    const color = await screen.findByRole('combobox', { name: 'Color for SHOE-BLK-38' });
    expect(color).toHaveTextContent('Black');
    expect(screen.getByRole('combobox', { name: 'Size for SHOE-BLK-38' })).toHaveTextContent('38');
    // The ecommerce-style pill controls are gone from this internal form.
    expect(screen.queryByRole('button', { name: /Color Black for/ })).toBeNull();
    expect(document.querySelector('[data-attribute-value-option]')).toBeNull();
    // One lazy detail load for the shared product; the regular line never loads one.
    expect(detailAction.mock.calls.filter((call) => call[0] === 'prod-1')).toHaveLength(1);
    expect(screen.queryByRole('combobox', { name: /for BAG-001/ })).toBeNull();
  });

  it('keeps the current value represented when its variant retired from the detail', async () => {
    const user = userEvent.setup();
    detailAction.mockImplementation(async () => ({
      ok: true,
      data: { ...product, variants: product.variants.filter((variant) => variant.id !== 'black-38') },
    }));
    renderEditor([shoeLine()]);
    await openEditor(user);

    // The historical Black / 38 selection stays selected; the line is never
    // silently swapped onto another SKU.
    expect(await screen.findByRole('combobox', { name: 'Color for SHOE-BLK-38' })).toHaveTextContent('Black');
    expect(screen.getByRole('combobox', { name: 'Size for SHOE-BLK-38' })).toHaveTextContent('38');
    expect(screen.getAllByText('SHOE-BLK-38').length).toBeGreaterThan(0);
    // And Black remains a selectable option inside the dropdown.
    await user.click(screen.getByRole('combobox', { name: 'Color for SHOE-BLK-38' }));
    expect(await screen.findByRole('option', { name: 'Black' })).toBeInTheDocument();
  });

  it('offers only values a real sellable variant carries — unavailable values cannot be selected', async () => {
    const user = userEvent.setup();
    detailAction.mockImplementation(async () => ({
      ok: true,
      data: {
        ...product,
        axes: product.axes.map((axis) =>
          axis.attributeId === 'color' ? { ...axis, values: [...axis.values, { id: 'green', value: 'Green', imageUrl: null }] } : axis,
        ),
      },
    }));
    renderEditor([shoeLine()]);
    await openEditor(user);

    await user.click(await screen.findByRole('combobox', { name: 'Color for SHOE-BLK-38' }));
    expect(await screen.findByRole('option', { name: 'Blue' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Green' })).toBeNull();
  });

  it('changing a select updates SKU, image and price while preserving quantity and line discount', async () => {
    const user = userEvent.setup();
    renderEditor([shoeLine()]);
    await openEditor(user);
    await screen.findByRole('combobox', { name: 'Color for SHOE-BLK-38' });

    await chooseSelectOption(user, /color for SHOE-BLK-38/i, /^red$/i);
    expect((await screen.findAllByText('SHOE-RED-38')).length).toBeGreaterThan(0);
    expect(screen.queryAllByText('SHOE-BLK-38')).toHaveLength(0);
    expect(document.querySelector('img[src="https://img/red.jpg"]')).not.toBeNull();
    expect(screen.getByLabelText('Quantity for SHOE-RED-38')).toHaveValue('2');
    expect(screen.getByLabelText('Discount for SHOE-RED-38')).toHaveValue('50.00');
    expect(screen.getByRole('combobox', { name: 'Color for SHOE-RED-38' })).toHaveTextContent('Red');
  });

  it('repairs dependent attributes when the new combination would otherwise be empty', async () => {
    const user = userEvent.setup();
    renderEditor([shoeLine()]);
    await openEditor(user);
    await screen.findByRole('combobox', { name: 'Color for SHOE-BLK-38' });

    await chooseSelectOption(user, /color for SHOE-BLK-38/i, /^blue$/i);
    expect((await screen.findAllByText('SHOE-BLU-42')).length).toBeGreaterThan(0);
    expect(screen.getByRole('combobox', { name: 'Size for SHOE-BLU-42' })).toHaveTextContent('42');
    expect(screen.getByLabelText('Quantity for SHOE-BLU-42')).toHaveValue('2');
  });

  it('merges into an existing line when the resolved variant is already on the order', async () => {
    const user = userEvent.setup();
    renderEditor([
      shoeLine(),
      shoeLine({
        id: 'line-2',
        stockItemId: 'item-red-38',
        sku: 'SHOE-RED-38',
        quantity: 1,
        unitPrice: '1200.00',
        listPrice: '1200.00',
        attributeSelection: { color: 'red', size: '38' },
      }),
    ]);
    await openEditor(user);
    await screen.findByRole('combobox', { name: 'Color for SHOE-BLK-38' });

    await chooseSelectOption(user, /color for SHOE-BLK-38/i, /^red$/i);
    await waitFor(() => expect(screen.queryAllByText('SHOE-BLK-38')).toHaveLength(0));
    expect(screen.getAllByLabelText(/Quantity for /)).toHaveLength(1);
    expect(screen.getByLabelText('Quantity for SHOE-RED-38')).toHaveValue('3');
    expect(toastSuccess).toHaveBeenCalledWith(expect.stringContaining('SHOE-RED-38'));
  });

  it('sends the newly resolved stock item through the focused save action', async () => {
    const user = userEvent.setup();
    renderEditor([shoeLine()]);
    await openEditor(user);
    await screen.findByRole('combobox', { name: 'Color for SHOE-BLK-38' });

    await chooseSelectOption(user, /color for SHOE-BLK-38/i, /^red$/i);
    await user.click(await screen.findByRole('button', { name: 'Save items' }));
    await waitFor(() => expect(updateLinesAction).toHaveBeenCalledTimes(1));
    expect(updateLinesAction).toHaveBeenCalledWith(
      expect.objectContaining({
        lines: [expect.objectContaining({ stockItemId: 'item-red-38', quantity: 2, discountValue: '50.00' })],
      }),
    );
  });

  it('leaves the line unchanged and saveable when the product detail fails to load', async () => {
    const user = userEvent.setup();
    detailAction.mockImplementation(async () => ({ ok: false, error: 'lookup unavailable' }));
    renderEditor([shoeLine()]);
    await openEditor(user);

    expect(await screen.findByText('Attribute editing is unavailable for this item.')).toBeInTheDocument();
    expect(screen.getAllByText('SHOE-BLK-38').length).toBeGreaterThan(0);
    expect(screen.queryByRole('combobox', { name: /for SHOE-BLK-38/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save items' }));
    await waitFor(() => expect(updateLinesAction).toHaveBeenCalledTimes(1));
    expect(updateLinesAction).toHaveBeenCalledWith(
      expect.objectContaining({ lines: [expect.objectContaining({ stockItemId: 'item-black-38' })] }),
    );
  });
});
