import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { PriceTagsClient } from '@/features/pos/ui/components/price-tags-client';
import { DEFAULT_PRINTING_SETTINGS } from '@/features/pos/shared';
import type { PriceTagVariantRow } from '@/features/pos/server/actions';

/**
 * Price-tag print list — the Clear all action empties the whole selection
 * (counts reset, empty state returns, Preview/Print/Clear all disable) while
 * the search results and the underlying variant records stay untouched, and
 * selecting new variants afterwards works normally.
 */

const actions = vi.hoisted(() => ({ searchPriceTagVariantsAction: vi.fn() }));
vi.mock('@/features/pos/server/actions', () => ({ searchPriceTagVariantsAction: actions.searchPriceTagVariantsAction }));
vi.mock('@/features/pos/ui/components/printing/print-document', () => ({ printDocument: vi.fn(async () => undefined) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));

afterEach(() => cleanup());
beforeEach(() => {
  vi.clearAllMocks();
  actions.searchPriceTagVariantsAction.mockResolvedValue({ ok: true, data: { rows: rowsFixture(), page: 1, pageCount: 1, total: 3 } });
});

function rowsFixture(): PriceTagVariantRow[] {
  return [
    { stockItemId: 's1', variantId: null, productTitle: 'Canvas Shoe', variantLabel: 'Red · 42', sku: 'SHOE-RED-42', barcode: '1234567890', sellingPrice: '1000.00', discountPrice: null, effectivePrice: '1000.00', imageUrl: null, isActive: true, productStatus: 'ACTIVE' },
    { stockItemId: 's2', variantId: null, productTitle: 'Canvas Shoe', variantLabel: 'Blue · 42', sku: 'SHOE-BLU-42', barcode: '1234567891', sellingPrice: '1000.00', discountPrice: null, effectivePrice: '1000.00', imageUrl: null, isActive: true, productStatus: 'ACTIVE' },
    { stockItemId: 's3', variantId: null, productTitle: 'Leather Bag', variantLabel: null, sku: 'BAG-BLK-01', barcode: '1234567892', sellingPrice: '2500.00', discountPrice: null, effectivePrice: '2500.00', imageUrl: null, isActive: true, productStatus: 'ACTIVE' },
  ];
}

async function renderWithSelection() {
  const user = userEvent.setup();
  render(<PriceTagsClient settings={DEFAULT_PRINTING_SETTINGS.priceTag} />);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Add' })).toHaveLength(3));
  for (const add of screen.getAllByRole('button', { name: 'Add' })) await user.click(add);
  expect(screen.getByText(/3 variant\(s\)/)).toBeInTheDocument();
  return user;
}

describe('price tag print list — Clear all', () => {
  it('clears every selected variant: empty state, zero counts, disabled actions', async () => {
    const user = await renderWithSelection();
    // Custom quantities first — Clear all must discard them together with the rows.
    const qty = screen.getAllByLabelText(/^Labels/);
    await user.clear(qty[0]!);
    await user.type(qty[0]!, '5');

    expect(screen.getByText(/3 variant\(s\)/)).toBeInTheDocument();
    expect(screen.getByText('Total labels to print')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Clear all' }));

    expect(screen.getByText('No labels selected')).toBeInTheDocument();
    expect(screen.getByText(/0 variant\(s\)/)).toBeInTheDocument();
    // The totals row only renders for a non-empty list; it disappears too.
    expect(screen.queryByText('Total labels to print')).toBeNull();
    // The print-list rows are gone (the SKU remains only in the untouched
    // search results on the left).
    expect(screen.queryByRole('button', { name: 'Remove SHOE-RED-42' })).toBeNull();
    expect(screen.queryByLabelText(/^Labels/)).toBeNull();
    for (const name of ['Clear all', 'Preview', 'Print']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });

  it('leaves the search results intact so selecting new variants works immediately after', async () => {
    const user = await renderWithSelection();
    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(screen.getByText('3 sellable variant(s)')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add' })).toHaveLength(3);

    await user.click(screen.getAllByRole('button', { name: 'Add' })[0]!);
    expect(screen.getByText(/1 variant\(s\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeEnabled();
    expect(screen.queryByText('No labels selected')).toBeNull();
  });

  it('is unavailable when the print list is already empty', () => {
    render(<PriceTagsClient settings={DEFAULT_PRINTING_SETTINGS.priceTag} />);
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeDisabled();
  });
});
