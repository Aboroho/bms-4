import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import * as React from 'react';

/*
 * The Stock page's list is the only interactive surface on `/stock`: base rows
 * expand into variants, real attribute dimensions filter them, and the two
 * read-only dialogs open from there. The breakdown is a server read, so it is
 * stubbed; everything else here is the shipped component.
 */
vi.mock('@/features/stock/server/stock.actions', () => ({
  stockStoreBreakdownAction: vi.fn(async () => ({ ok: true, data: null })),
}));

import { StockProductList } from '@/features/stock/ui/components/stock-product-list';
import type { StockAxis, StockProductRow, StockVariantRow } from '@/features/stock/shared';

afterEach(cleanup);

const figures = (order: number, visible: number) => ({
  available: { order, visible },
  booked: { order: 0, visible: 0 },
  inAir: { order: 0, visible: 0 },
  incomingTransit: { order: 0, visible: 0 },
});

const colour: StockAxis = {
  attributeId: 'colour',
  name: 'Colour',
  values: [
    { id: 'c-black', value: 'Black' },
    { id: 'c-navy', value: 'Navy' },
  ],
};

const size: StockAxis = {
  attributeId: 'size',
  name: 'Size',
  values: [
    { id: 's-40', value: '40' },
    { id: 's-41', value: '41' },
    { id: 's-42', value: '42' },
  ],
};

function variant(sku: string, attributeValueIds: string[], order = 6): StockVariantRow {
  return {
    stockItemId: `item-${sku}`,
    sku,
    label: null,
    imageUrl: null,
    attributeValueIds,
    price: '1000.00',
    figures: figures(order, order + 4),
  };
}

/** Colour × Size, but no variant is ever made in Size 42 — a sparse axis. */
const twoAxisProduct: StockProductRow = {
  productId: 'p-two',
  title: 'Canvas Shoe',
  baseSku: 'SHOE-001',
  imageUrl: null,
  categoryName: 'Shoes',
  price: '1000.00',
  priceRange: null,
  figures: figures(24, 40),
  axes: [colour, size],
  variants: [
    variant('SHOE-BLK-40', ['c-black', 's-40'], 6),
    variant('SHOE-BLK-41', ['c-black', 's-41'], 7),
    variant('SHOE-NVY-40', ['c-navy', 's-40'], 8),
    variant('SHOE-NVY-41', ['c-navy', 's-41'], 9),
  ],
};

const oneAxisProduct: StockProductRow = {
  ...twoAxisProduct,
  productId: 'p-one',
  title: 'Single Axis Shoe',
  axes: [colour],
  variants: [variant('SHOE-BLK', ['c-black'], 3), variant('SHOE-NVY', ['c-navy'], 4)],
};

const noAxisProduct: StockProductRow = {
  ...twoAxisProduct,
  productId: 'p-none',
  title: 'Plain Shoe',
  axes: [],
  variants: [variant('SHOE-PLAIN', [], 5)],
};

const threeAxisProduct: StockProductRow = {
  ...twoAxisProduct,
  productId: 'p-three',
  title: 'Three Axis Shoe',
  axes: [
    colour,
    size,
    { attributeId: 'material', name: 'Material', values: [{ id: 'm-canvas', value: 'Canvas' }] },
  ],
  variants: [variant('SHOE-BLK-40-CANVAS', ['c-black', 's-40', 'm-canvas'], 2)],
};

async function expandFirst(user: UserEvent) {
  await user.click(screen.getByRole('button', { name: /^variants/i }));
}

function visibleSkus(): string[] {
  return screen
    .getAllByRole('listitem')
    .map((item) => item.textContent ?? '')
    .filter((text) => /SHOE-/.test(text) && !text.includes('SHOE-001'))
    .map((text) => (text.match(/SHOE-[A-Z0-9-]+/) ?? [''])[0]);
}

describe('stock product list', () => {
  it('renders a compact base row with the effective price and four buckets', () => {
    render(<StockProductList rows={[twoAxisProduct]} />);
    // The SKU is the primary identifier; the product title is not repeated on rows.
    expect(screen.queryByText('Canvas Shoe')).not.toBeInTheDocument();
    expect(screen.getByText('SHOE-001')).toBeInTheDocument();
    expect(screen.getAllByText(/৳\s?1,000|1,000\.00/).length).toBeGreaterThan(0);
    for (const bucket of ['Available', 'Booked', 'In Air', 'Incoming transit']) {
      expect(screen.getAllByText(bucket).length).toBeGreaterThan(0);
    }
    // The two-scope notation on the base row (the visible figure sits in its
    // own span, so the whole string is matched on the rendered text).
    expect(document.body.textContent).toContain('24 (40)');
    // No inline store breakdown under the base row — it is a dialog.
    expect(screen.queryByText('Order creation')).not.toBeInTheDocument();
  });

  it('expands into variants that keep their SKU and attribute labels', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    await expandFirst(user);
    for (const sku of ['SHOE-BLK-40', 'SHOE-BLK-41', 'SHOE-NVY-40', 'SHOE-NVY-41']) {
      expect(screen.getByText(sku)).toBeInTheDocument();
    }
    // Attribute values stay selectable by their stable ids, labelled for humans.
    expect(screen.getByRole('button', { name: 'Black' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: '42' })).toBeInTheDocument();
  });

  it('matches OR within one attribute and AND across attributes', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    await expandFirst(user);

    // OR: Black OR Navy within Colour shows every variant.
    await user.click(screen.getByRole('button', { name: 'Black' }));
    expect(visibleSkus()).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Navy' }));
    expect(visibleSkus()).toHaveLength(4);

    // AND: Black AND 40 leaves exactly one variant.
    await user.click(screen.getByRole('button', { name: 'Black' }));
    await user.click(screen.getByRole('button', { name: 'Navy' }));
    await user.click(screen.getByRole('button', { name: 'Black' }));
    await user.click(screen.getByRole('button', { name: '40' }));
    expect(visibleSkus()).toEqual(['SHOE-BLK-40']);
  });

  it('clears one value and clears all, and reports a sparse combination honestly', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    await expandFirst(user);

    await user.click(screen.getByRole('button', { name: 'Black' }));
    await user.click(screen.getByRole('button', { name: '40' }));
    expect(visibleSkus()).toEqual(['SHOE-BLK-40']);

    // Clear the individual value by selecting it again.
    await user.click(screen.getByRole('button', { name: '40' }));
    expect(visibleSkus()).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: /clear all/i }));
    expect(visibleSkus()).toHaveLength(4);

    // Size 42 exists as a configured value but no variant uses it: the list
    // says so instead of inventing a row.
    await user.click(screen.getByRole('button', { name: '42' }));
    expect(visibleSkus()).toHaveLength(0);
    expect(screen.getByText(/Showing 0 of 4 variants/i)).toBeInTheDocument();
  });

  it('offers quick view only up to two attribute dimensions', () => {
    const { rerender } = render(<StockProductList rows={[twoAxisProduct]} />);
    expect(screen.getAllByRole('button', { name: /quick view/i }).length).toBeGreaterThan(0);

    rerender(<StockProductList rows={[threeAxisProduct]} />);
    expect(screen.queryByRole('button', { name: /quick view/i })).not.toBeInTheDocument();

    rerender(<StockProductList rows={[oneAxisProduct]} />);
    expect(screen.getAllByRole('button', { name: /quick view/i }).length).toBeGreaterThan(0);
    cleanup();

    render(<StockProductList rows={[noAxisProduct]} />);
    expect(screen.getAllByRole('button', { name: /quick view/i }).length).toBeGreaterThan(0);
  });

  it('puts the lower-cardinality attribute in the columns of the quick view', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);

    const dialog = await screen.findByRole('dialog');
    // Colour has 2 values, Size has 3 — Colour becomes the horizontal axis.
    const headers = within(dialog).getAllByRole('columnheader').map((cell) => cell.textContent ?? '');
    // Size (3 values) runs down the rows, Colour (2 values) across the top.
    expect(headers.join(' ')).toContain('Size / Colour');
    expect(headers).toContain('Black');
    expect(headers).toContain('Navy');
    expect(headers).not.toContain('42');

    // Every real combination carries the two-scope notation; the sparse Size 42
    // row is present but its cells are empty rather than invented.
    const cells = within(dialog).getAllByRole('cell').map((cell) => cell.textContent ?? '');
    expect(cells.filter((text) => /\d+\s*\(\d+\)/.test(text)).length).toBe(4);
    expect(cells.filter((text) => text.trim() === '—').length).toBe(2);
  });

  it('renders a single table for one dimension and no crash for none', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[oneAxisProduct]} />);
    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);
    let dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('columnheader').map((cell) => cell.textContent ?? '').join(' ')).toContain('Colour');
    expect(within(dialog).queryByText('SHOE-BLK')).not.toBeInTheDocument();
    cleanup();

    render(<StockProductList rows={[noAxisProduct]} />);
    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('SHOE-PLAIN')).toBeInTheDocument();
    expect(dialog.textContent).toContain('5 (9)');
  });

  it('keeps the store breakdown a dialog rather than inline rows', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    await user.click(screen.getAllByRole('button', { name: /^stores$/i })[0]!);
    const dialog = await screen.findByRole('dialog');
    // The stubbed read returns no stores, so the empty state is what shows —
    // proving the breakdown lives behind the dialog, not under the row.
    expect(within(dialog).getByText(/only stores you are assigned to/i)).toBeInTheDocument();
    expect(screen.queryByText('Order creation')).not.toBeInTheDocument();
  });

  it('shows only the Available quantity in quick view', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);
    const dialog = await screen.findByRole('dialog');
    // Available is the only quantity the matrix lists …
    expect(dialog.textContent).toContain('Available');
    // … every other inventory bucket stays out of it.
    for (const bucket of ['Booked', 'In Air', 'Incoming transit']) {
      expect(within(dialog).queryByText(bucket)).not.toBeInTheDocument();
    }
    // Cells hold one figure each (the two-scope notation), not a bucket stack.
    const cells = within(dialog).getAllByRole('cell').map((cell) => cell.textContent ?? '');
    expect(cells.filter((text) => /\d+\s*\(\d+\)/.test(text)).length).toBe(4);
    expect(cells.every((text) => !/Available|Booked/i.test(text))).toBe(true);
  });

  it('routes the SKU to product detail and carries no Info button', () => {
    render(<StockProductList rows={[twoAxisProduct]} />);
    const skuLink = screen.getByRole('link', { name: 'SHOE-001' });
    expect(skuLink).toHaveAttribute('href', '/products/p-two');
    expect(screen.queryByRole('button', { name: /product info/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /info/i })).not.toBeInTheDocument();
  });

  it('places the expand control beside the Stores button and nowhere else', () => {
    render(<StockProductList rows={[twoAxisProduct]} />);
    const names = screen.getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent ?? '');
    const storesAt = names.findIndex((name) => /stores/i.test(name));
    const expandAt = names.findIndex((name) => /^variants/i.test(name));
    expect(storesAt).toBeGreaterThan(-1);
    expect(expandAt).toBe(storesAt + 1);
  });

  it('marks the expanded card and hovers variant rows with distinct backgrounds', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    const card = () => screen.getAllByRole('listitem')[0]!;
    expect(card().className).toContain('bg-card');
    expect(card().className).not.toContain('bg-muted/30');
    await expandFirst(user);
    // Slightly muted while open, so the expanded card reads differently.
    expect(card().className).toContain('bg-muted/30');
    // Variant rows answer the pointer with their own background.
    const variantRows = screen.getAllByRole('listitem').slice(1);
    expect(variantRows.length).toBeGreaterThan(0);
    for (const row of variantRows) {
      expect(row.className).toContain('hover:bg-muted/50');
    }
  });
});
