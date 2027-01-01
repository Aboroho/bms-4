import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { VariantLabelsClient } from '@/features/pos/ui/components/variant-labels-client';
import { DEFAULT_PRINTING_SETTINGS } from '@/features/pos/shared';

/**
 * Variant label printing workspace layout:
 *  - the Label rows configuration is a FULL-WIDTH section on its own row;
 *  - Select variants and Review and print form a desktop two-column workspace
 *    of equal bounded height whose scroll regions are independent;
 *  - the label preview lives in a dedicated pane on the right (plus the
 *    enlarged dialog), rendered by the same document component as printing.
 */

const actions = vi.hoisted(() => ({ searchVariantLabelVariantsAction: vi.fn() }));
vi.mock('@/features/pos/server/actions', () => ({ searchVariantLabelVariantsAction: actions.searchVariantLabelVariantsAction }));
vi.mock('@/features/pos/ui/components/printing/print-document', () => ({ printDocument: vi.fn(async () => undefined) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));

const settings = DEFAULT_PRINTING_SETTINGS.variantLabel;
const attributes = [
  { id: 'attr-colour', name: 'Colour' },
  { id: 'attr-size', name: 'Size' },
  { id: 'attr-material', name: 'Material' },
];

function rowFixture(stockItemId: string, sku: string) {
  return {
    stockItemId,
    productTitle: `Product ${sku}`,
    baseSku: 'TS-02',
    variantSku: sku,
    attributeValues: [
      { attributeId: 'attr-colour', attributeName: 'Colour', value: 'Red' },
      { attributeId: 'attr-size', attributeName: 'Size', value: 'M' },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  actions.searchVariantLabelVariantsAction.mockResolvedValue({
    ok: true,
    data: { rows: [rowFixture('s1', 'TS-02-RED-M'), rowFixture('s2', 'TS-02-RED-L')], page: 1, pageCount: 1, total: 2 },
  });
});

afterEach(() => cleanup());

async function renderWithSelection() {
  const user = userEvent.setup();
  render(<VariantLabelsClient settings={settings} attributes={attributes} />);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Add' })).toHaveLength(2));
  await user.click(screen.getAllByRole('button', { name: 'Add' })[0]!);
  await user.click(screen.getAllByRole('button', { name: 'Add' })[1]!);
  return user;
}

describe('variant label workspace layout', () => {
  it('renders Label rows as a full-width section that does not share its row with Select variants', () => {
    render(<VariantLabelsClient settings={settings} attributes={attributes} />);
    const rowsCard = screen.getByText('Label rows').closest('[data-slot="card"]') as HTMLElement;
    const searchCard = screen.getByText('Select variants').closest('[data-slot="card"]') as HTMLElement;
    const reviewCard = screen.getByText('Review and print').closest('[data-slot="card"]') as HTMLElement;
    // Label rows sits OUTSIDE the workspace grid (its own full-width row on
    // the page root), while the two workspace cards share the grid.
    expect(rowsCard.parentElement!.className).not.toContain('xl:h-[38rem]');
    expect(searchCard.parentElement).toBe(reviewCard.parentElement);
    // The workspace grid (the two cards' parent) has the fixed desktop height.
    expect(searchCard.parentElement!.className).toContain('xl:h-[38rem]');
    // Row 1/2/3 controls all live in the full-width card.
    expect(within(rowsCard).getByLabelText('Add attribute to row 1')).toBeInTheDocument();
    expect(within(rowsCard).getByLabelText('Row 2 attribute')).toBeInTheDocument();
    expect(within(rowsCard).getByLabelText('Row 3 attribute')).toBeInTheDocument();
    expect(reviewCard).toBeInTheDocument();
  });

  it('bounds the workspace columns and gives each panel its own independent scroll container', () => {
    render(<VariantLabelsClient settings={settings} attributes={attributes} />);
    const searchScroll = screen.getByTestId('variant-search-scroll');
    const reviewScroll = screen.getByTestId('variant-review-scroll');
    const previewPane = screen.getByTestId('variant-inline-preview');
    for (const pane of [searchScroll, reviewScroll, previewPane]) {
      expect(pane.className).toContain('overflow');
      expect(pane.className).toContain('overscroll-contain');
      // Bounded on mobile; flex/grid-sized inside the fixed desktop height.
      expect(pane.className).toContain('min-h-0');
    }
    expect(searchScroll.className).toContain('max-h-80');
    expect(searchScroll.className).toContain('xl:max-h-none');
    expect(reviewScroll.className).toContain('max-h-80');
    expect(reviewScroll.className).toContain('lg:max-h-none');
    // Search controls and pagination stay OUTSIDE the scrolling results.
    const searchCard = screen.getByText('Select variants').closest('[data-slot="card"]') as HTMLElement;
    const searchInput = within(searchCard).getByPlaceholderText(/Search by product/i);
    expect(searchInput.closest('form')!.parentElement).not.toBe(searchScroll);
    expect(within(searchCard).getByRole('button', { name: 'Previous' }).closest('div')!.parentElement).not.toBe(searchScroll);
  });

  it('shows the inline preview in the right pane using the print renderer, without opening the dialog', async () => {
    const user = await renderWithSelection();
    const pane = screen.getByTestId('variant-inline-preview');
    // The same TextRowSheetPages preview (text-row-label artifacts) renders inline.
    await waitFor(() => expect(within(pane).getAllByTestId('text-row-label').length).toBeGreaterThan(0));
    expect(within(pane).getAllByTestId('text-row-page').length).toBeGreaterThan(0);
    // Scaled to fit the pane (zoom wrapper class — jsdom applies no CSS)…
    const zoomWrapper = pane.querySelector('[class*="[zoom:"]');
    expect(zoomWrapper).not.toBeNull();
    // …while the enlarged dialog stays closed until requested.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('keeps the inline preview in sync with the row configuration', async () => {
    const user = await renderWithSelection();
    // Without optional rows each label prints just the base SKU row.
    const pane = screen.getByTestId('variant-inline-preview');
    await waitFor(() => {
      expect(within(pane).getAllByTestId('text-row-label')[0]!.querySelectorAll('[data-print-field="text-row"]').length).toBe(1);
    });
    // Configuring Row 2 adds its attribute value row to the SAME inline sheet.
    await user.selectOptions(screen.getByLabelText('Row 2 attribute'), 'attr-colour');
    await waitFor(() => {
      const firstLabel = within(pane).getAllByTestId('text-row-label')[0]!;
      const rowsText = Array.from(firstLabel.querySelectorAll('[data-print-field="text-row"]')).map((node) => node.textContent);
      expect(rowsText).toEqual(['TS-02', 'Red']);
    });
  });
});
