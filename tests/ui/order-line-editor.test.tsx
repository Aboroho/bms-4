import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OrderLineEditor, type EditableLine } from '@/features/orders/ui/components/order-line-editor';

/**
 * The Edit-items window on the order detail page.
 *
 * Pinned here: the entry point disappears entirely when the order is not
 * editable (a cancelled order answers `canEdit=false` from the server read
 * model — the command re-checks regardless); an editor that opens with no
 * editable lines (e.g. every persisted line is cancelled, so the editor
 * collection upstream is empty) cannot save an empty order but CAN add a
 * new product; and the per-line attribute selectors share a wrapping row
 * whose cells grow full-width when they wrap, with stretch-to-fit select
 * triggers instead of intrinsic `w-auto` sizing.
 */

const { detailAction, updateLinesAction } = vi.hoisted(() => ({
  detailAction: vi.fn(),
  updateLinesAction: vi.fn(
    async () =>
      ({ ok: true, data: { id: 'order-1' } }) as {
        ok: boolean;
        data?: { id: string };
        error?: string;
        fieldErrors?: Record<string, string[]>;
      },
  ),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => '/orders/order-1',
}));

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn() }),
}));

vi.mock('@/features/orders/server/actions', () => ({
  updateOrderLinesAction: (...args: unknown[]) => (updateLinesAction as (...a: unknown[]) => unknown)(...args),
}));

vi.mock('@/features/orders/server/picker.actions', () => ({
  orderProductDetailAction: (...args: unknown[]) => (detailAction as (...a: unknown[]) => unknown)(...args),
  orderCatalogueFilterOptionsAction: vi.fn(async () => ({ ok: true, data: { categories: [], brands: [] } })),
}));

vi.mock('@/features/orders/ui/components/order-product-picker', () => ({
  OrderProductPicker: ({ open, onLinesChange, lines }: {
    open: boolean;
    onLinesChange: (lines: unknown[]) => void;
    lines: Array<{ sku: string }>;
  }) => {
    if (!open) return null;
    return (
      <div>
        <div data-testid="picker-lines">{lines.map((line) => line.sku).join(',')}</div>
        <button
          type="button"
          onClick={() =>
            onLinesChange([
              ...lines,
              {
                variantId: 'stub-variant',
                stockItemId: 'stub-item',
                sku: 'STUB-1',
                productTitle: 'Stub product',
                variantLabel: null,
                imageUrl: null,
                chips: [],
                productId: null,
                attributeSelection: null,
                unitPrice: '500.00',
                listPrice: '500.00',
                quantity: 1,
                discountType: null,
                discountValue: null,
              },
            ])
          }
        >
          stub-add-line
        </button>
      </div>
    );
  },
}));

const product = {
  id: 'prod-1',
  title: 'Canvas Shoe',
  baseSku: 'SHOE',
  imageUrl: null,
  categoryName: 'Shoes',
  brandName: null,
  priceRange: null,
  attributes: [],
  axes: [
    {
      attributeId: 'colour',
      name: 'Colour',
      values: [
        { id: 'black', value: 'Black', imageUrl: null },
        { id: 'red', value: 'Red', imageUrl: null },
      ],
    },
    {
      attributeId: 'size',
      name: 'Size',
      values: [
        { id: '38', value: '38', imageUrl: null },
        { id: '40', value: '40', imageUrl: null },
      ],
    },
  ],
  variants: [
    { id: 'black-38', stockItemId: 'item-black-38', sku: 'SHOE-BLK-38', label: 'Black / 38', sellingPrice: '1000.00', discountPrice: null, unitPrice: '1000.00', imageUrl: null, isActive: true, attributeValueIds: ['black', '38'] },
    { id: 'red-40', stockItemId: 'item-red-40', sku: 'SHOE-RED-40', label: 'Red / 40', sellingPrice: '1200.00', discountPrice: null, unitPrice: '1200.00', imageUrl: null, isActive: true, attributeValueIds: ['red', '40'] },
  ],
};

const shoeLine: EditableLine = {
  id: 'line-1',
  stockItemId: 'item-black-38',
  sku: 'SHOE-BLK-38',
  productTitle: 'Canvas Shoe',
  variantLabel: 'Black / 38',
  imageUrl: null,
  quantity: 2,
  unitPrice: '1000.00',
  listPrice: '1000.00',
  discountType: null,
  discountValue: null,
  productId: 'prod-1',
  attributeSelection: { colour: 'black', size: '38' },
  attributeValues: ['Black', '38'],
};

function renderEditor(overrides: Partial<React.ComponentProps<typeof OrderLineEditor>> = {}) {
  return render(
    <OrderLineEditor
      orderId="order-1"
      version={3}
      lines={[shoeLine]}
      inStore={false}
      deliveryCharge="60.00"
      orderDiscountType={null}
      orderDiscountValue={null}
      amountPaid="0"
      canEdit
      storeId="store-1"
      {...overrides}
    />,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('OrderLineEditor entry point', () => {
  it('renders no Edit items entry point when the order is not editable', () => {
    renderEditor({ canEdit: false });
    expect(screen.queryByRole('button', { name: /edit items/i })).toBeNull();
  });

  it('opens the editor for an editable order', async () => {
    detailAction.mockResolvedValue({ ok: true, data: product });
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(await screen.findByText('SHOE-BLK-38')).toBeInTheDocument();
  });
});

describe('empty editable collection', () => {
  it('cannot save an empty order, but adding a new product re-enables save', async () => {
    const user = userEvent.setup();
    renderEditor({ lines: [] });
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    expect(await screen.findByText(/0 lines/)).toBeInTheDocument();

    const save = screen.getByRole('button', { name: /save items/i });
    expect(save).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /add item/i }));
    // The stub picker renders inline (the real one is its own dialog), so
    // Radix aria-hides it while the editor dialog is open — query it hidden
    // and dispatch the click directly.
    const stubAdd = await screen.findByRole('button', { name: /stub-add-line/i, hidden: true });
    fireEvent.click(stubAdd);
    expect(screen.getByTestId('picker-lines')).toHaveTextContent('STUB-1');
    expect(save).toBeEnabled();
  });

  it('disables save when the last remaining line is removed', async () => {
    detailAction.mockResolvedValue({ ok: true, data: product });
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    await screen.findByText('SHOE-BLK-38');
    const save = screen.getByRole('button', { name: /save items/i });
    expect(save).toBeEnabled();

    await user.click(screen.getByRole('button', { name: /remove SHOE-BLK-38/i }));
    expect(save).toBeDisabled();
  });
});

describe('attribute selector layout', () => {
  it('lays selectors out in one wrapping row of growing cells with stretch-fit triggers', async () => {
    detailAction.mockResolvedValue({ ok: true, data: product });
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));

    const colourTrigger = await screen.findByLabelText(/colour for SHOE-BLK-38/i);
    const sizeTrigger = await screen.findByLabelText(/size for SHOE-BLK-38/i);

    // One shared wrapping row for both selectors.
    const row = colourTrigger.closest('div')?.parentElement;
    expect(row?.className).toContain('flex-wrap');
    expect(row?.contains(sizeTrigger)).toBe(true);

    // Each selector cell flexes from a comfortable minimum and grows to the
    // full row when it wraps; the trigger stretches instead of `w-auto`.
    for (const trigger of [colourTrigger, sizeTrigger]) {
      expect(trigger.className).toContain('flex-1');
      expect(trigger.className).not.toContain('w-auto');
      expect(trigger.className).not.toContain('max-w-44');
      expect(trigger.closest('div')?.className).toContain('flex-[1_1_10rem]');
    }
  });

  it('groups delivery charge and order discount in the shared FieldRow', async () => {
    detailAction.mockResolvedValue({ ok: true, data: product });
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    await screen.findByText('SHOE-BLK-38');
    // The dialog is portalled out of the RTL container.
    const fieldRows = document.querySelectorAll('[data-field-row]');
    expect(fieldRows.length).toBeGreaterThan(0);
    expect(screen.getByText(/delivery charge \(৳\)/i)).toBeInTheDocument();
    expect(screen.getByText(/order discount/i)).toBeInTheDocument();
  });
});

describe('server validation errors', () => {
  it('shows a nested line error beside the quantity field instead of the generic message', async () => {
    detailAction.mockResolvedValue({ ok: true, data: product });
    updateLinesAction.mockResolvedValueOnce({
      ok: false,
      error: 'Please fix the highlighted fields.',
      fieldErrors: { 'lines.0.quantity': ['Quantity must be at least 1.'] },
    });
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    await screen.findByText('SHOE-BLK-38');

    await user.click(screen.getByRole('button', { name: /save items/i }));

    // Inline beside the quantity control, wired with aria-invalid/describedby.
    const quantity = await screen.findByLabelText(/quantity for SHOE-BLK-38/i);
    expect(quantity).toHaveAttribute('aria-invalid', 'true');
    expect(quantity).toHaveAttribute('aria-describedby', 'edit-quantity-line-1-error');
    expect(await screen.findByText('Quantity must be at least 1.')).toBeInTheDocument();
    // The banner names the field, and the generic sentence never appears.
    const alerts = screen.getAllByRole('alert').map((alert) => alert.textContent ?? '');
    expect(alerts.join(' ')).toContain('Quantity — line 1: Quantity must be at least 1.');
    expect(screen.queryByText('Please fix the highlighted fields.')).toBeNull();
    // The editor stays open with the errors visible after the failed save.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows a top-level field error beside the delivery charge control', async () => {
    detailAction.mockResolvedValue({ ok: true, data: product });
    updateLinesAction.mockResolvedValueOnce({
      ok: false,
      error: 'Please fix the highlighted fields.',
      fieldErrors: { deliveryCharge: ['Delivery charge is invalid.'] },
    });
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    await screen.findByText('SHOE-BLK-38');

    await user.click(screen.getByRole('button', { name: /save items/i }));

    const delivery = await screen.findByLabelText(/delivery charge \(৳\)/i);
    expect(delivery).toHaveAttribute('aria-invalid', 'true');
    expect(delivery).toHaveAttribute('aria-describedby', 'edit-delivery-charge-error');
    expect(screen.getByText('Delivery charge is invalid.')).toBeInTheDocument();
    expect(screen.queryByText('Please fix the highlighted fields.')).toBeNull();
  });

  it('shows a non-field server error verbatim in the banner', async () => {
    detailAction.mockResolvedValue({ ok: true, data: product });
    updateLinesAction.mockResolvedValueOnce({
      ok: false,
      error: 'This order was changed by another user. Reload and try again.',
    });
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    await screen.findByText('SHOE-BLK-38');

    await user.click(screen.getByRole('button', { name: /save items/i }));

    expect(
      await screen.findByText('This order was changed by another user. Reload and try again.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('always shows the reason field, optional for a normal edit', async () => {
    detailAction.mockResolvedValue({ ok: true, data: product });
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));

    const reason = await screen.findByLabelText(/reason \(optional\)/i);
    expect(reason).toBeInTheDocument();
    expect(screen.queryByText(/restricted edit \(required\)/i)).toBeNull();
  });

  it('marks the reason required for a restricted edit and shows the server reason error beside it', async () => {
    detailAction.mockResolvedValue({ ok: true, data: product });
    updateLinesAction.mockResolvedValueOnce({
      ok: false,
      error: 'Please fix the highlighted fields.',
      fieldErrors: {
        reason: ['An edit after dispatch, courier booking, or settlement requires a reason of at least 5 characters.'],
      },
    });
    const user = userEvent.setup();
    renderEditor({ requiresReason: true });
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    await screen.findByText('SHOE-BLK-38');

    const reason = screen.getByLabelText(/reason for this restricted edit \(required\)/i);
    expect(reason).toBeInTheDocument();

    // Save stays disabled until a plausible reason exists.
    const save = screen.getByRole('button', { name: /save items/i });
    expect(save).toBeDisabled();

    await user.type(reason, 'courier already booked');
    expect(save).toBeEnabled();
    await user.click(save);

    expect(
      await screen.findByText(
        'An edit after dispatch, courier booking, or settlement requires a reason of at least 5 characters.',
      ),
    ).toBeInTheDocument();
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(reason).toHaveAttribute('aria-describedby', 'edit-reason-error');
    expect(screen.queryByText('Please fix the highlighted fields.')).toBeNull();
  });
});

/*
 * The no-discount line's lifecycle in this editor: untouched saves keep
 * the valid (null, null) pair; typing an amount adopts an explicit FIXED
 * type (there is no per-line type control here, and a value with a null
 * type could never price); clearing the amount drops the type again.
 */
describe('line discount default state', () => {
  beforeEach(() => {
    detailAction.mockResolvedValue({ ok: true, data: product });
  });

  it('saves an untouched discount-free line as (null, null)', async () => {
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    await screen.findByText('SHOE-BLK-38');
    await user.click(screen.getByRole('button', { name: /save items/i }));

    await waitFor(() => expect(updateLinesAction).toHaveBeenCalledTimes(1));
    expect((updateLinesAction as unknown as { mock: { calls: Array<[unknown]> } }).mock.calls[0]?.[0]).toMatchObject({
      lines: [expect.objectContaining({ stockItemId: 'item-black-38', discountType: null, discountValue: null })],
    });
  });

  it('typing an amount on a discount-free line saves it as a FIXED discount', async () => {
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    const discount = await screen.findByLabelText('Discount for SHOE-BLK-38');
    await user.type(discount, '100');
    await user.click(screen.getByRole('button', { name: /save items/i }));

    await waitFor(() => expect(updateLinesAction).toHaveBeenCalledTimes(1));
    expect((updateLinesAction as unknown as { mock: { calls: Array<[unknown]> } }).mock.calls[0]?.[0]).toMatchObject({
      lines: [expect.objectContaining({ stockItemId: 'item-black-38', discountType: 'FIXED', discountValue: '100' })],
    });
  });

  it('clearing a typed amount returns the line to (null, null)', async () => {
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole('button', { name: /edit items/i }));
    const discount = await screen.findByLabelText('Discount for SHOE-BLK-38');
    await user.type(discount, '100');
    await user.clear(discount);
    await user.click(screen.getByRole('button', { name: /save items/i }));

    await waitFor(() => expect(updateLinesAction).toHaveBeenCalledTimes(1));
    expect((updateLinesAction as unknown as { mock: { calls: Array<[unknown]> } }).mock.calls[0]?.[0]).toMatchObject({
      lines: [expect.objectContaining({ stockItemId: 'item-black-38', discountType: null, discountValue: null })],
    });
  });
});
