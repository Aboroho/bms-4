import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  OrderLineTable,
  pickedToDraftLines,
  type OrderDraftLine,
} from '@/features/orders/ui/components/order-line-table';
import type { PickedOrderLine } from '@/features/orders/ui/hooks/use-order-product-picker';

/**
 * The order form's line-discount controls. A line with no discount must
 * open in a valid no-discount state — type "—" (null) with the amount
 * input disabled — never the old phantom `FIXED` + empty amount. Choosing
 * a type enables the amount; switching back to "—" clears both, so the
 * pair is always either (null, '') or (type, amount).
 */

function draftLine(overrides: Partial<OrderDraftLine> = {}): OrderDraftLine {
  return {
    key: 'v1',
    stockItemId: 's1',
    sku: 'SKU-1',
    title: 'Everyday Tote',
    variantLabel: null,
    imageUrl: null,
    chips: [],
    available: 5,
    listPrice: '100.00',
    quantity: '1',
    unitPrice: '100.00',
    discountType: null,
    discountValue: '',
    ...overrides,
  };
}

function Harness({ initial, onLines }: { initial: OrderDraftLine[]; onLines: (lines: OrderDraftLine[]) => void }) {
  const [lines, setLines] = React.useState(initial);
  return (
    <OrderLineTable
      lines={lines}
      onChange={(next) => {
        onLines(next);
        setLines(next);
      }}
      inStore={false}
      storeName="Main Store"
    />
  );
}

/** The mobile card cell comes first in the DOM; both cells share state. */
function typeTriggers() {
  return screen.getAllByLabelText('Discount type for SKU-1');
}
function valueInputs() {
  return screen.getAllByLabelText('Discount value for SKU-1');
}

describe('order line discount defaults', () => {
  it('picked lines start with no discount (null type, empty value)', () => {
    const picked: PickedOrderLine = {
      variantId: 'v1',
      stockItemId: 's1',
      sku: 'SKU-1',
      productTitle: 'Everyday Tote',
      variantLabel: null,
      imageUrl: null,
      chips: [],
      unitPrice: '100.00',
      listPrice: '100.00',
      quantity: 1,
    };
    expect(pickedToDraftLines([picked], {})[0]).toMatchObject({ discountType: null, discountValue: '' });
  });

  it('a picker line that already carries a discount keeps it', () => {
    const picked: PickedOrderLine = {
      variantId: 'v1',
      stockItemId: 's1',
      sku: 'SKU-1',
      productTitle: 'Everyday Tote',
      variantLabel: null,
      imageUrl: null,
      chips: [],
      unitPrice: '100.00',
      listPrice: '100.00',
      quantity: 1,
      discountType: 'FIXED',
      discountValue: '25',
    };
    expect(pickedToDraftLines([picked], {})[0]).toMatchObject({ discountType: 'FIXED', discountValue: '25' });
  });

  it('a discount-free line shows no type selected and a disabled amount input', () => {
    render(<Harness initial={[draftLine()]} onLines={vi.fn()} />);
    for (const trigger of typeTriggers()) expect(trigger).toHaveTextContent('—');
    for (const input of valueInputs()) expect(input).toBeDisabled();
  });

  it('choosing a type enables the amount; switching back to none clears both', async () => {
    const user = userEvent.setup();
    const onLines = vi.fn<(lines: OrderDraftLine[]) => void>();
    render(<Harness initial={[draftLine()]} onLines={onLines} />);

    await user.click(typeTriggers()[0]!);
    await user.click(await screen.findByRole('option', { name: '৳' }));
    expect(onLines).toHaveBeenLastCalledWith([expect.objectContaining({ discountType: 'FIXED', discountValue: '' })]);
    for (const input of valueInputs()) expect(input).not.toBeDisabled();

    await user.type(valueInputs()[0]!, '25');
    expect(onLines).toHaveBeenLastCalledWith([expect.objectContaining({ discountType: 'FIXED', discountValue: '25' })]);

    await user.click(typeTriggers()[0]!);
    await user.click(await screen.findByRole('option', { name: '—' }));
    expect(onLines).toHaveBeenLastCalledWith([expect.objectContaining({ discountType: null, discountValue: '' })]);
    for (const input of valueInputs()) expect(input).toBeDisabled();
  });

  it('an existing PERCENT discount opens selected with its amount enabled', () => {
    render(<Harness initial={[draftLine({ discountType: 'PERCENT', discountValue: '5' })]} onLines={vi.fn()} />);
    for (const trigger of typeTriggers()) expect(trigger).toHaveTextContent('%');
    for (const input of valueInputs()) {
      expect(input).not.toBeDisabled();
      expect(input).toHaveValue('5');
    }
  });
});
