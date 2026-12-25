import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';

/**
 * The Inventory page's product list shares the Stock page's card primitives.
 * This suite pins the behaviour the two surfaces must now share: product-level
 * and variant-level actions each live in their own footer row, a variant's
 * Stores action opens the shared breakdown dialog straight from the
 * `variant.byStore` figures already loaded, and quick view shows only the
 * attribute values the product is actually made in.
 */

const stockStoreBreakdownAction = vi.fn();
vi.mock('@/features/stock/server/stock.actions', () => ({
  stockStoreBreakdownAction: (...args: unknown[]) => stockStoreBreakdownAction(...args),
}));

import { InventoryProductList } from '@/features/inventory/ui/components/inventory-product-list';
import type { ProductStockRow, StoreStock, VariantStock } from '@/features/inventory/application/queries/stock-list';

afterEach(() => {
  cleanup();
  stockStoreBreakdownAction.mockReset();
});

const store = (storeId: string, storeName: string, available: number): StoreStock => ({
  storeId,
  storeName,
  onHand: available + 2,
  booked: 2,
  available,
  damaged: 1,
  incomingTransit: 3,
  outgoingTransit: 1,
  complete: 0,
  lost: 0,
  inAir: 4,
  lostInAir: 0,
});

function variant(sku: string, attributeValueIds: string[], byStore: StoreStock[]): VariantStock {
  return {
    stockItemId: `item-${sku}`,
    sku,
    variantLabel: null,
    attributes: [],
    attributeValueIds,
    onHand: 10,
    booked: 2,
    available: 8,
    damaged: 1,
    incomingTransit: 3,
    outgoingTransit: 1,
    complete: 0,
    lost: 0,
    inAir: 4,
    lostInAir: 0,
    threshold: null,
    status: 'NORMAL',
    imageUrl: null,
    stockValue: 1000,
    unitCost: 100,
    byStore,
    byStoreTotalLabel: 'Total',
    productId: 'p-1',
  };
}

const colour = {
  attributeId: 'colour',
  name: 'Colour',
  values: [
    { id: 'c-black', value: 'Black' },
    { id: 'c-navy', value: 'Navy' },
  ],
};
/** Size 42 is configured on the product but no variant is ever made in it. */
const size = {
  attributeId: 'size',
  name: 'Size',
  values: [
    { id: 's-40', value: '40' },
    { id: 's-41', value: '41' },
    { id: 's-42', value: '42' },
  ],
};

const product: ProductStockRow = {
  productId: 'p-1',
  title: 'Canvas Shoe',
  baseSku: 'SHOE-001',
  imageUrl: null,
  onHand: 30,
  booked: 6,
  available: 24,
  damaged: 3,
  inTransit: 4,
  incomingTransit: 3,
  outgoingTransit: 1,
  complete: 0,
  lost: 0,
  inAir: 12,
  lostInAir: 0,
  status: 'NORMAL',
  statusCounts: { NORMAL: 3, LOW: 0, OUT: 0, NEGATIVE: 0 },
  stockValue: 3000,
  axes: [colour, size],
  variants: [
    variant('SHOE-BLK-40', ['c-black', 's-40'], [store('store-a', 'Bogura Outlet', 6)]),
    variant('SHOE-BLK-41', ['c-black', 's-41'], [store('store-a', 'Bogura Outlet', 7)]),
    variant('SHOE-NVY-40', ['c-navy', 's-40'], [store('store-b', 'Dhaka Warehouse', 8)]),
  ],
};

async function expandFirst(user: UserEvent) {
  await user.click(screen.getByRole('button', { name: /show variant list/i }));
}

describe('inventory product list', () => {
  it('puts the product actions in a dedicated footer row, apart from the identity and figures', () => {
    const { container } = render(<InventoryProductList rows={[product]} />);
    const card = container.querySelectorAll('li')[0]!;
    const footer = card.querySelector('[data-slot="product-card-footer"]')!;
    expect(footer).not.toBeNull();
    const names = Array.from(footer.querySelectorAll('button')).map((button) =>
      (button.getAttribute('aria-label') ?? button.textContent ?? '').trim(),
    );
    expect(names).toEqual(['Quick view', 'Show variant list']);

    // No action sits beside the SKU or the stock figures.
    const identity = screen.getByRole('link', { name: 'SHOE-001' });
    expect(identity.querySelectorAll('button')).toHaveLength(0);
    expect(identity.contains(footer)).toBe(false);
    expect(card.querySelector('dl')!.contains(footer)).toBe(false);
  });

  it('keeps the mobile product actions compact', () => {
    const { container } = render(<InventoryProductList rows={[product]} />);
    const footer = container.querySelector('[data-slot="product-card-footer"]')!;
    for (const button of Array.from(footer.querySelectorAll('button'))) {
      expect(button.className).toContain('min-h-8');
      expect(button.className).toContain('text-xs');
    }
    const quickView = within(footer as HTMLElement).getByRole('button', { name: /quick view/i });
    expect(quickView.className).toContain('h-8');
    expect(quickView.className).toContain('px-2');
  });

  it('gives every variant card its own action footer and no inline store expansion', async () => {
    const user = userEvent.setup();
    render(<InventoryProductList rows={[product]} />);
    await expandFirst(user);

    const variantCards = screen.getAllByRole('listitem').slice(1);
    expect(variantCards).toHaveLength(3);
    for (const card of variantCards) {
      const footer = card.querySelector('[data-slot="variant-card-footer"]')!;
      expect(footer).not.toBeNull();
      const identity = card.querySelector('a')!;
      expect(identity.querySelectorAll('button')).toHaveLength(0);
      expect(identity.contains(footer)).toBe(false);
      // The old inline "Store quantities for …" expander is gone.
      expect(card.querySelector('[data-expand-toggle]')).toBeNull();
    }
    expect(screen.queryByRole('button', { name: /Store quantities for/ })).not.toBeInTheDocument();
  });

  it('opens a variant’s Stores dialog from the byStore figures already loaded, without a request', async () => {
    const user = userEvent.setup();
    const { container } = render(<InventoryProductList rows={[product]} />);
    await expandFirst(user);

    // Before the dialog opens, the card has a footer and no inline store panel.
    const navyCard = Array.from(container.querySelectorAll('li')).find((item) => item.textContent?.includes('SHOE-NVY-40'))!;
    expect(navyCard.querySelector('[data-slot="variant-card-footer"]')).not.toBeNull();
    expect(navyCard.querySelector('[data-store-panel]')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Stores for SHOE-NVY-40' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Dhaka Warehouse')).toBeInTheDocument();
    expect(within(dialog).getByText('Available')).toBeInTheDocument();
    expect(within(dialog).getByText('Booked')).toBeInTheDocument();
    expect(within(dialog).getByText('In air')).toBeInTheDocument();
    expect(within(dialog).getByText('Incoming transit')).toBeInTheDocument();
    // The rows came from `variant.byStore`, so nothing was fetched again.
    expect(stockStoreBreakdownAction).not.toHaveBeenCalled();
    // The card itself still has no inline store panel behind it.
    expect(navyCard.querySelector('[data-slot="variant-card-footer"]')).not.toBeNull();
  });

  it('shows only the attribute values this product is made in, keeping real sparse combinations', async () => {
    const user = userEvent.setup();
    render(<InventoryProductList rows={[product]} />);
    // The unused Size 42 is still a normal filter option on the list itself.
    await expandFirst(user);
    expect(screen.getByRole('button', { name: '42' })).toBeInTheDocument();

    await user.click(screen.getAllByRole('button', { name: /quick view/i })[0]!);
    const dialog = await screen.findByRole('dialog');
    const axisLabels = within(dialog)
      .getAllByRole('columnheader')
      .concat(within(dialog).getAllByRole('rowheader'))
      .map((cell) => cell.textContent ?? '');
    expect(axisLabels).toContain('Black');
    expect(axisLabels).toContain('Navy');
    expect(axisLabels).toContain('40');
    expect(axisLabels).toContain('41');
    expect(axisLabels).not.toContain('42');
    // Navy/41 is never produced, so exactly one cell stays empty rather than
    // being invented — the used values themselves all survive.
    const cells = within(dialog).getAllByRole('cell').map((cell) => cell.textContent ?? '');
    expect(cells.filter((text) => text.trim() === '—')).toHaveLength(1);
    expect(cells.filter((text) => /^\d+$/.test(text.trim())).length).toBe(3);
  });
});
