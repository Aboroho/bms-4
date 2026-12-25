import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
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
import { stockStoreBreakdownAction } from '@/features/stock/server/stock.actions';
import type { StockAxis, StockBucketFigures, StockProductRow, StockVariantRow } from '@/features/stock/shared';

afterEach(cleanup);

/** The nine real buckets; Booked is non-zero so the On hand derivation shows. */
const figures = (order: number, visible: number): StockBucketFigures => ({
  available: { order, visible },
  booked: { order: 2, visible: 3 },
  incomingTransit: { order: 1, visible: 2 },
  outgoingTransit: { order: 4, visible: 5 },
  damaged: { order: 1, visible: 1 },
  complete: { order: 0, visible: 1 },
  lost: { order: 0, visible: 0 },
  inAir: { order: 1, visible: 2 },
  lostInAir: { order: 0, visible: 1 },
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

/**
 * Colour × Size, but no variant is ever made in Size 42. That configured value
 * is unused by the product and must not appear in quick view, while it stays
 * available as a filter option on the list itself.
 */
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

/**
 * A genuinely sparse range: both colours and both sizes ARE used, but the
 * Navy/41 combination is never produced. Every value survives the used-only
 * narrowing and the missing combination stays an empty cell.
 */
const sparseProduct: StockProductRow = {
  ...twoAxisProduct,
  productId: 'p-sparse',
  title: 'Sparse Shoe',
  axes: [
    colour,
    { attributeId: 'size', name: 'Size', values: [{ id: 's-40', value: '40' }, { id: 's-41', value: '41' }] },
  ],
  variants: [
    variant('SPRS-BLK-40', ['c-black', 's-40'], 6),
    variant('SPRS-BLK-41', ['c-black', 's-41'], 7),
    variant('SPRS-NVY-40', ['c-navy', 's-40'], 8),
  ],
};

/** Every configured value is produced, so the cardinalities differ 2 vs 3. */
const wideProduct: StockProductRow = {
  ...twoAxisProduct,
  productId: 'p-wide',
  title: 'Wide Shoe',
  variants: [
    variant('WIDE-BLK-40', ['c-black', 's-40'], 1),
    variant('WIDE-BLK-41', ['c-black', 's-41'], 2),
    variant('WIDE-BLK-42', ['c-black', 's-42'], 3),
    variant('WIDE-NVY-40', ['c-navy', 's-40'], 4),
    variant('WIDE-NVY-41', ['c-navy', 's-41'], 5),
    variant('WIDE-NVY-42', ['c-navy', 's-42'], 6),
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
  await user.click(screen.getByRole('button', { name: /show variant list/i }));
}

function visibleSkus(): string[] {
  return screen
    .getAllByRole('listitem')
    .map((item) => item.textContent ?? '')
    .filter((text) => /SHOE-/.test(text) && !text.includes('SHOE-001'))
    .map((text) => (text.match(/SHOE-[A-Z0-9-]+/) ?? [''])[0]);
}

describe('stock product list', () => {
  it('renders a compact base row with the effective price and exactly the four Stock-page buckets', () => {
    render(<StockProductList rows={[twoAxisProduct]} />);
    // The SKU is the primary identifier; the product title is not repeated on rows.
    expect(screen.queryByText('Canvas Shoe')).not.toBeInTheDocument();
    expect(screen.getByText('SHOE-001')).toBeInTheDocument();
    expect(screen.getAllByText(/৳\s?1,000|1,000\.00/).length).toBeGreaterThan(0);
    // Exactly four figures, in order: Available, Booked, In air, Incoming
    // transit — Incoming transit alone, never combined with Outgoing transit.
    const baseCard = screen.getAllByRole('listitem')[0]!;
    const labels = Array.from(baseCard.querySelectorAll('dt')).map((dt) => dt.textContent ?? '');
    expect(labels).toEqual(['Available', 'Booked', 'In air', 'Incoming transit']);
    // The two-scope notation on the base row (the visible figure sits in its
    // own span, so the whole string is matched on the rendered text).
    expect(document.body.textContent).toContain('24 (40)');
    // None of the other inventory buckets appear anywhere on the Stock list.
    for (const bucket of ['On hand', 'Outgoing transit', 'Damaged', 'Complete', 'Lost in air']) {
      expect(screen.queryByText(bucket)).not.toBeInTheDocument();
    }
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

  it('offers quick view for every product regardless of attribute count', () => {
    // Two axes, three axes, one axis, none — Quick view is never gated on the
    // number of attribute dimensions; the matrix falls back to a variant list
    // beyond two axes.
    const { rerender } = render(<StockProductList rows={[twoAxisProduct]} />);
    expect(screen.getAllByRole('button', { name: /quick view/i }).length).toBeGreaterThan(0);

    rerender(<StockProductList rows={[threeAxisProduct]} />);
    expect(screen.getAllByRole('button', { name: /quick view/i }).length).toBeGreaterThan(0);

    rerender(<StockProductList rows={[oneAxisProduct]} />);
    expect(screen.getAllByRole('button', { name: /quick view/i }).length).toBeGreaterThan(0);
    cleanup();

    render(<StockProductList rows={[noAxisProduct]} />);
    expect(screen.getAllByRole('button', { name: /quick view/i }).length).toBeGreaterThan(0);
  });

  it('falls back to a labelled variant list in quick view beyond two axes, still Available-only', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[threeAxisProduct]} />);
    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);
    const dialog = await screen.findByRole('dialog');
    // No matrix headers — a plain list of the product's variants instead.
    expect(within(dialog).getByText('SHOE-BLK-40-CANVAS')).toBeInTheDocument();
    // Available stays the only quantity shown.
    expect(dialog.textContent).toContain('Available');
    for (const bucket of ['Booked', 'Outgoing transit', 'Lost in air', 'On hand']) {
      expect(within(dialog).queryByText(bucket)).not.toBeInTheDocument();
    }
  });

  it('drops attribute values the product never uses, but keeps real sparse combinations', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    // The unused Size 42 is still offered as a normal filter option on the
    // list — only quick view narrows itself to what the product is made in.
    await expandFirst(user);
    expect(screen.getByRole('button', { name: '42' })).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);
    let dialog = await screen.findByRole('dialog');
    let axisLabels = within(dialog)
      .getAllByRole('columnheader')
      .concat(within(dialog).getAllByRole('rowheader'))
      .map((cell) => cell.textContent ?? '');
    expect(axisLabels).toContain('Black');
    expect(axisLabels).toContain('Navy');
    expect(axisLabels).toContain('40');
    expect(axisLabels).toContain('41');
    // Size 42 is configured but no variant carries it, so it is gone entirely
    // rather than rendered as a permanently empty row.
    expect(axisLabels).not.toContain('42');
    // The two-by-two range is complete: four real figures, no empty cells.
    let cells = within(dialog).getAllByRole('cell').map((cell) => cell.textContent ?? '');
    expect(cells.filter((text) => /\d+\s*\(\d+\)/.test(text)).length).toBe(4);
    expect(cells.filter((text) => text.trim() === '—')).toHaveLength(0);
    cleanup();

    // A genuinely sparse range keeps every used value and reports the missing
    // combination as an empty cell instead of inventing a variant for it.
    render(<StockProductList rows={[sparseProduct]} />);
    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);
    dialog = await screen.findByRole('dialog');
    axisLabels = within(dialog)
      .getAllByRole('columnheader')
      .concat(within(dialog).getAllByRole('rowheader'))
      .map((cell) => cell.textContent ?? '');
    expect(axisLabels).toContain('Black');
    expect(axisLabels).toContain('Navy');
    expect(axisLabels).toContain('40');
    expect(axisLabels).toContain('41');
    cells = within(dialog).getAllByRole('cell').map((cell) => cell.textContent ?? '');
    expect(cells.filter((text) => /\d+\s*\(\d+\)/.test(text)).length).toBe(3);
    expect(cells.filter((text) => text.trim() === '—')).toHaveLength(1);
  });

  it('drops an axis the product never uses at all', async () => {
    const user = userEvent.setup();
    // Size is configured on the product but no variant carries any size, so the
    // matrix collapses to the single Colour dimension instead of drawing an
    // empty Size axis.
    const noSizeUsed: StockProductRow = {
      ...twoAxisProduct,
      productId: 'p-nosize',
      axes: [
        colour,
        { attributeId: 'size', name: 'Size', values: [{ id: 's-40', value: '40' }, { id: 's-41', value: '41' }] },
      ],
      variants: [variant('SHOE-BLK', ['c-black'], 3), variant('SHOE-NVY', ['c-navy'], 4)],
    };
    render(<StockProductList rows={[noSizeUsed]} />);
    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);
    const dialog = await screen.findByRole('dialog');
    const headers = within(dialog).getAllByRole('columnheader').map((cell) => cell.textContent ?? '');
    expect(headers.join(' ')).toContain('Colour');
    expect(dialog.textContent).not.toContain('Size');
  });

  it('puts the lower-cardinality attribute in the columns of the quick view', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[wideProduct]} />);
    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);

    const dialog = await screen.findByRole('dialog');
    // Colour has 2 used values, Size has 3 — Colour becomes the horizontal axis.
    const headers = within(dialog).getAllByRole('columnheader').map((cell) => cell.textContent ?? '');
    // Size (3 values) runs down the rows, Colour (2 values) across the top.
    expect(headers).toContain('Black');
    expect(headers).toContain('Navy');
    expect(within(dialog).getAllByRole('rowheader').map((cell) => cell.textContent ?? '')).toEqual(['40', '41', '42']);
    // Six real combinations, every one of them a figure.
    const cells = within(dialog).getAllByRole('cell').map((cell) => cell.textContent ?? '');
    expect(cells.filter((text) => /\d+\s*\(\d+\)/.test(text)).length).toBe(6);
    expect(cells.filter((text) => text.trim() === '—')).toHaveLength(0);
  });

  it('keeps the quick view heading compact enough for a narrow screen', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[wideProduct]} />);
    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);

    const dialog = await screen.findByRole('dialog');
    // The two axis names are a small caption ABOVE the table…
    const caption = within(dialog).getByTestId('quick-view-axis-caption');
    expect(caption.textContent).toBe('Size↓Colour→');
    expect(caption.className).toContain('text-[11px]');
    expect(caption.className).toContain('leading-tight');
    // … and the sticky top-left cell is narrow rather than a wide heading column,
    // while still carrying the axis relationship for screen readers.
    const corner = within(dialog).getByTestId('quick-view-corner-cell');
    expect(corner.className).toContain('w-7');
    expect(corner.className).toContain('max-w-[2.25rem]');
    expect(corner.className).toContain('px-1');
    expect(corner.className).toContain('sticky');
    expect(corner.querySelector('.sr-only')?.textContent).toBe('Size / Colour');
    // Sticky headers, readable row labels and horizontal scrolling all survive.
    expect(within(dialog).getAllByRole('rowheader')[0]!.className).toContain('sticky');
    const scroller = dialog.querySelector('.overflow-x-auto')!;
    expect(scroller.className).toContain('overflow-y-auto');
    expect(dialog.querySelector('table')!.className).toContain('min-w-');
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
    // … every other inventory figure stays out of it.
    for (const bucket of ['Booked', 'In air', 'Incoming transit', 'On hand']) {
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

  it('puts the product actions in a dedicated footer row at the bottom of the product card', () => {
    render(<StockProductList rows={[twoAxisProduct]} />);
    const baseCard = screen.getAllByRole('listitem')[0]!;

    // One footer row, the same on desktop and mobile, sitting after the
    // identity and the stock figures rather than beside them.
    const footer = baseCard.querySelector('[data-slot="product-card-footer"]')!;
    expect(footer).not.toBeNull();
    const names = Array.from(footer.querySelectorAll('button')).map(
      (button) => (button.getAttribute('aria-label') ?? button.textContent ?? '').trim(),
    );
    expect(names).toEqual(['Quick view', 'Stores', 'Show variant list']);

    // The identity (SKU link) and the figure grid contain no action at all,
    // and the footer is not nested inside either of them.
    const identity = screen.getByRole('link', { name: 'SHOE-001' });
    expect(identity.querySelectorAll('button')).toHaveLength(0);
    expect(identity.contains(footer)).toBe(false);
    const figures = baseCard.querySelector('dl')!;
    expect(figures.contains(footer)).toBe(false);
    // The footer really is at the bottom of the card body.
    expect(footer.className).toContain('border-t');
    expect(footer.className).toContain('flex-wrap');
    // The expander is pushed to the far right of that footer.
    expect(footer.querySelector('[data-expand-toggle]')!.className).toContain('ml-auto');
  });

  it('keeps the mobile product actions compact without touching the global button', () => {
    render(<StockProductList rows={[twoAxisProduct]} />);
    const footer = screen.getAllByRole('listitem')[0]!.querySelector('[data-slot="product-card-footer"]')!;
    const buttons = Array.from(footer.querySelectorAll('button'));
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      // ~32px: the shared 44px mobile minimum is overridden here, per call site.
      expect(button.className).toContain('min-h-8');
      expect(button.className).toContain('text-xs');
    }
    for (const button of buttons.slice(0, 2)) {
      expect(button.className).toContain('h-8');
      expect(button.className).toContain('px-2');
      expect(button.querySelector('svg')!.getAttribute('class')).toContain('size-3.5');
    }
    // The shared button itself is untouched, so other modules keep their sizing.
    const source = readFileSync(path.resolve(__dirname, '../../src/components/ui/button.tsx'), 'utf8');
    expect(source).toContain('min-h-11');
    expect(source).toContain('"icon-sm": "size-8 min-w-11 md:min-w-0"');
  });

  it('puts each variant action in its own footer row and opens store quantities in the dialog', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    await expandFirst(user);

    const variantCards = screen.getAllByRole('listitem').slice(1);
    expect(variantCards.length).toBeGreaterThan(0);
    for (const card of variantCards) {
      const footer = card.querySelector('[data-slot="variant-card-footer"]')!;
      expect(footer).not.toBeNull();
      // Actions live in the footer, never beside the SKU or attribute values.
      const identity = card.querySelector('a')!;
      expect(identity.querySelectorAll('button')).toHaveLength(0);
      expect(identity.contains(footer)).toBe(false);
      expect(footer.className).toContain('border-t');
      // No inline store expansion control anywhere on a variant card.
      expect(card.querySelector('[data-expand-toggle]')).toBeNull();
    }

    // A variant's Stores action opens the shared dialog rather than expanding
    // the card in place.
    const target = screen.getByRole('button', { name: 'Stores for SHOE-BLK-40' });
    await user.click(target);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/only stores you are assigned to/i)).toBeInTheDocument();
    expect(screen.queryByText('Order creation')).not.toBeInTheDocument();
  });

  it('keeps the same card background expanded or collapsed, with a dotted border marking the open card', async () => {
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    const card = () => screen.getAllByRole('listitem')[0]!;
    // Collapsed: plain card background, ordinary border.
    expect(card().className).toContain('bg-card');
    expect(card().className).not.toContain('bg-muted/30');
    expect(card().className).not.toContain('border-dotted');
    await expandFirst(user);
    // Expanded: the SAME base background — the state is marked by a clearly
    // visible dotted border instead of a different card fill.
    expect(card().className).toContain('bg-card');
    expect(card().className).not.toContain('bg-muted/30');
    expect(card().className).toContain('border-2');
    expect(card().className).toContain('border-dotted');
    expect(card().className).toContain('border-primary/60');
    // Expanded content sits on its own tint so it is distinguishable inside
    // the same card.
    expect(card().querySelector('[id^="stock-variants-"]')?.className).toContain('bg-muted/20');
    // Variant rows keep the default card background and answer the pointer
    // with the accent token (applied only on hover-capable devices).
    const variantRows = screen.getAllByRole('listitem').slice(1);
    expect(variantRows.length).toBeGreaterThan(0);
    for (const row of variantRows) {
      expect(row.className).toContain('bg-card');
      expect(row.className).toContain('hover:bg-accent');
      expect(row.className).toContain('focus-within:ring-2');
      expect(row.className).not.toContain('hover:bg-muted/50');
    }
  });

  it('shows the four Stock-page figures and the scope label per store in the breakdown dialog', async () => {
    vi.mocked(stockStoreBreakdownAction).mockResolvedValueOnce({
      ok: true,
      data: {
        stockItemId: 'item-SHOE-BLK-40',
        sku: 'SHOE-BLK-40',
        rows: [
          {
            storeId: 'store-a',
            storeName: 'Bogura Outlet',
            scope: 'ORDER',
            onHand: 8,
            available: 6,
            booked: 2,
            incomingTransit: 1,
            outgoingTransit: 0,
            damaged: 1,
            complete: 3,
            lost: 0,
            inAir: 2,
            lostInAir: 1,
          },
          {
            storeId: 'store-b',
            storeName: 'Dhaka Warehouse',
            scope: 'BOTH',
            onHand: 13,
            available: 10,
            booked: 3,
            incomingTransit: 2,
            outgoingTransit: 4,
            damaged: 0,
            complete: 5,
            lost: 1,
            inAir: 5,
            lostInAir: 2,
          },
        ],
      },
    } as never);
    const user = userEvent.setup();
    render(<StockProductList rows={[twoAxisProduct]} />);
    await user.click(screen.getAllByRole('button', { name: /^stores$/i })[0]!);

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Bogura Outlet')).toBeInTheDocument();
    expect(within(dialog).getByText('Dhaka Warehouse')).toBeInTheDocument();
    // Each store keeps its scope label; the Both label survives.
    expect(within(dialog).getByText('Order creation')).toBeInTheDocument();
    expect(within(dialog).getByText('Both')).toBeInTheDocument();
    expect(within(dialog).queryByText('Stock visibility')).not.toBeInTheDocument();
    // Exactly the four Stock-page buckets per store, in the required order —
    // the other inventory figures stay out of the Stock surface entirely.
    const cards = within(dialog).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    const labels = Array.from(cards[0]!.querySelectorAll('dt')).map((dt) => dt.textContent ?? '');
    expect(labels).toEqual(['Available', 'Booked', 'In air', 'Incoming transit']);
    for (const bucket of ['On hand', 'Outgoing transit', 'Damaged', 'Complete', 'Lost', 'Lost in air']) {
      expect(within(dialog).queryByText(bucket)).not.toBeInTheDocument();
    }
    expect(cards[0]!.textContent).toContain('6');
    expect(cards[0]!.textContent).toContain('2');
    expect(cards[1]!.textContent).toContain('10');
    expect(cards[1]!.textContent).toContain('5');
    // The dialog says whose stores these are.
    expect(dialog.textContent).toContain('only stores you are assigned to');
  });
});
