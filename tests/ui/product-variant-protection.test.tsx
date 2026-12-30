import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { VariantMatrix } from '@/features/catalogue/ui/components/variant-matrix';
import type { AttributeOption, VariantRow } from '@/features/catalogue/ui/hooks/use-variant-matrix';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), message: vi.fn() } }));

/**
 * Variant-deletion protection in the form.
 *
 * A saved variant with order/purchase/transfer/stock references arrives with
 * `protected: true`. Its remove action must be disabled (both the desktop
 * table and the mobile card render the same control) with a concise
 * explanation, while deactivation — the Active checkbox — stays fully
 * available. Unprotected variants keep the normal one-click removal.
 */

const axes: AttributeOption[] = [
  {
    id: 'attr-colour',
    name: 'Colour',
    supportsImages: true,
    values: [
      { id: 'val-red', value: 'Red' },
      { id: 'val-blue', value: 'Blue' },
    ],
  },
];

const row = (overrides: Partial<VariantRow>): VariantRow => ({
  key: overrides.key ?? 'row',
  id: overrides.id,
  sku: 'SKU-1',
  barcode: null,
  label: 'Red',
  attributeValueIds: { 'attr-colour': 'val-red' },
  sellingPrice: '',
  discountPrice: '',
  discountDisabled: false,
  lowStockThreshold: '',
  cost: '',
  isActive: true,
  ...overrides,
});

function renderMatrix(rows: VariantRow[], onChange = vi.fn()) {
  render(
    <VariantMatrix
      axes={axes}
      baseSku="BASE"
      defaultPrice="100"
      showCosts={false}
      initialRows={rows}
      onChange={onChange}
    />,
  );
  return onChange;
}

afterEach(cleanup);

describe('variant matrix deletion protection', () => {
  it('disables the remove action for a protected variant and explains why', () => {
    renderMatrix([
      row({ key: 'red', id: 'v-red', label: 'Red', protected: true, protectedReason: 'order history, stock on hand' }),
    ]);
    // Both responsive layouts render the control; every copy must be disabled.
    const removeButtons = screen.getAllByRole('button', { name: /cannot delete variant red/i });
    expect(removeButtons.length).toBeGreaterThan(0);
    for (const button of removeButtons) {
      expect(button).toBeDisabled();
      expect(button.getAttribute('title')).toContain('order history, stock on hand');
    }
    // The concise explanation is visible (mobile card) and announced (sr-only).
    expect(screen.getAllByText(/cannot remove — this variant has order history, stock on hand/i).length).toBeGreaterThan(0);
    // Deactivation stays available: the Active checkbox is not disabled.
    for (const checkbox of screen.getAllByRole('checkbox', { name: /active for red/i })) {
      expect(checkbox).not.toBeDisabled();
    }
  });

  it('keeps normal one-click removal for unprotected variants', async () => {
    const user = userEvent.setup();
    const onChange = renderMatrix([
      row({ key: 'blue', id: 'v-blue', label: 'Blue', attributeValueIds: { 'attr-colour': 'val-blue' } }),
    ]);
    const removeButtons = screen.getAllByRole('button', { name: /delete variant blue/i });
    for (const button of removeButtons) expect(button).not.toBeDisabled();
    await user.click(removeButtons[0]);
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it('keeps a protected variant in the payload even when its combination is deselected and regenerated', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <VariantMatrix
        axes={axes}
        baseSku="BASE"
        defaultPrice="100"
        showCosts={false}
        initialRows={[
          row({ key: 'red', id: 'v-red', label: 'Red', protected: true, protectedReason: 'stock movements' }),
          row({ key: 'blue', id: 'v-blue', label: 'Blue', attributeValueIds: { 'attr-colour': 'val-blue' } }),
        ]}
        onChange={onChange}
      />,
    );
    // Deselect Red (the searchable multi-select's chip remove button) and
    // regenerate from the remaining Blue combination: the protected Red row
    // must survive, deactivated, instead of silently vanishing from the
    // payload.
    await user.click(screen.getByRole('button', { name: 'Remove Red' }));
    await user.click(screen.getByRole('button', { name: /regenerate variants/i }));
    const lastPayload = onChange.mock.calls.at(-1)?.[0] as VariantRow[];
    const redRow = lastPayload.find((entry) => entry.id === 'v-red');
    expect(redRow).toBeDefined();
    expect(redRow!.protected).toBe(true);
    expect(redRow!.isActive).toBe(false);
    expect(lastPayload.some((entry) => entry.id === 'v-blue')).toBe(true);
  });
});
