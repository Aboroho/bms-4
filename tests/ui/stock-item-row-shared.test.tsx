import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * §4: the Stock page and the Product Detail Inventory tab must use **the same
 * reusable single-stock-item component**.
 *
 * This file proves that two ways: it renders the shared `StockItemRow` and
 * asserts everything the requirement lists (variant image, attribute labels,
 * SKU and price, figures in `order (visible)` notation, the Available emphasis,
 * the store-breakdown interaction and the responsive behaviour), and it reads
 * both call sites to confirm neither has grown its own lookalike.
 */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/stock' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn() } }));

const stockStoreBreakdownAction = vi.fn();
const productInventoryBreakdownAction = vi.fn();
vi.mock('@/features/stock/server/stock.actions', () => ({
  stockStoreBreakdownAction: (...args: unknown[]) => stockStoreBreakdownAction(...args),
  productInventoryBreakdownAction: (...args: unknown[]) => productInventoryBreakdownAction(...args),
}));

import { CartProvider } from '@/features/cart/ui/cart-provider';
import { StockItemRow } from '@/features/stock/ui/components/stock-item-row';
import { ProductInventoryPanel } from '@/features/catalogue/ui/components/product-inventory-panel';
import { cartStorageKey, parseStoredCart } from '@/features/cart/shared';
import type { ProductInventoryItemRow, ProductInventoryView, StockAxis } from '@/features/stock/shared';

const USER_ID = 'user-1';
const SRC = path.resolve(__dirname, '../../src');
const read = (relative: string) => readFileSync(path.join(SRC, relative), 'utf8');

const axes: StockAxis[] = [
  {
    attributeId: 'attr-colour',
    name: 'Colour',
    values: [
      { id: 'v-red', value: 'Red' },
      { id: 'v-blue', value: 'Blue' },
    ],
  },
];

const figures = (available: [number, number], booked: [number, number], inAir: [number, number], incoming: [number, number]) => ({
  available: { order: available[0], visible: available[1] },
  booked: { order: booked[0], visible: booked[1] },
  incomingTransit: { order: incoming[0], visible: incoming[1] },
  outgoingTransit: { order: 0, visible: 0 },
  damaged: { order: 0, visible: 0 },
  complete: { order: 0, visible: 0 },
  lost: { order: 0, visible: 0 },
  inAir: { order: inAir[0], visible: inAir[1] },
  lostInAir: { order: 0, visible: 0 },
});

/** The per-store rows the server authorises and sends with each variant. */
const storeRow = (storeId: string, storeName: string, available: number) => ({
  storeId,
  storeName,
  available,
  booked: 1,
  incomingTransit: 5,
  outgoingTransit: 0,
  damaged: 0,
  complete: 0,
  lost: 0,
  inAir: 3,
  lostInAir: 0,
});

const redItem: ProductInventoryItemRow = {
  stockItemId: 'si-red',
  sku: 'TOTE-001-RED',
  label: 'Red',
  imageUrl: '/img/red.png',
  attributeValueIds: ['v-red'],
  price: '1500.00',
  figures: figures([4, 11], [1, 2], [3, 3], [5, 5]),
  isActive: true,
  variantId: 'var-red',
  byStore: [storeRow('s-dhaka', 'Dhaka', 4), storeRow('s-ctg', 'Chittagong', 7)],
};

const blueItem: ProductInventoryItemRow = {
  stockItemId: 'si-blue',
  sku: 'TOTE-001-BLUE',
  label: 'Blue',
  imageUrl: null,
  attributeValueIds: ['v-blue'],
  price: '1700.00',
  figures: figures([0, 0], [0, 0], [0, 0], [0, 0]),
  isActive: false,
  variantId: 'var-blue',
  byStore: [storeRow('s-dhaka', 'Dhaka', 0), storeRow('s-ctg', 'Chittagong', 0)],
};

/*
 * The Product Detail Inventory tab's own read model: authorised by
 * `inventory.view` per store, so it carries the store names and a per-store
 * breakdown rather than the Stock page's order/visible scope labels.
 */
const stock: ProductInventoryView = {
  productId: 'p1',
  title: 'Leather tote',
  baseSku: 'TOTE-001',
  status: 'ACTIVE',
  productIsArchived: false,
  axes,
  items: [redItem, blueItem],
  figures: figures([4, 11], [1, 2], [3, 3], [5, 5]),
  storeNames: ['Dhaka', 'Chittagong'],
  hasInventoryScope: true,
};

function renderRow(overrides: Partial<React.ComponentProps<typeof StockItemRow>> = {}) {
  return render(
    <CartProvider userId={USER_ID} enabled>
      <ul>
        <StockItemRow
          variant={redItem}
          product={{ productId: 'p1', title: 'Leather tote', axes }}
          onBreakdown={vi.fn()}
          {...overrides}
        />
      </ul>
    </CartProvider>,
  );
}

function renderPanel(overrides: Partial<React.ComponentProps<typeof ProductInventoryPanel>> = {}) {
  return render(
    <CartProvider userId={USER_ID} enabled>
      <ProductInventoryPanel stock={stock} focusedStockItemId={null} showCosts={false} costByStockItemId={{}} {...overrides} />
    </CartProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  stockStoreBreakdownAction.mockReset();
  stockStoreBreakdownAction.mockResolvedValue({ ok: true, data: null });
  productInventoryBreakdownAction.mockReset();
  productInventoryBreakdownAction.mockResolvedValue({ ok: true, data: null });
});

describe('the shared stock item row', () => {
  it('shows the variant image, attribute labels, SKU and price', () => {
    renderRow();
    expect(screen.getByText('Red')).toBeInTheDocument();
    expect(screen.getByText('TOTE-001-RED')).toBeInTheDocument();
    expect(screen.getByText('৳1,500.00')).toBeInTheDocument();
    // The thumbnail is decorative (empty alt) and opens a preview, so it is
    // queried by its source rather than by role.
    const image = document.querySelector('img[src="/img/red.png"]');
    expect(image).not.toBeNull();
  });

  it('shows exactly the four Stock figures in order (visible) notation', () => {
    renderRow();
    expect(screen.getByText('Available')).toBeInTheDocument();
    expect(screen.getByText('Booked')).toBeInTheDocument();
    expect(screen.getByText('In air')).toBeInTheDocument();
    expect(screen.getByText('Incoming transit')).toBeInTheDocument();
    // `4 (11)` — order scope (visible scope). Several figures carry the same
    // title, so the first one (Available, first in display order) is asserted.
    const figuresShown = screen.getAllByTitle('Order scope (visible scope)');
    expect(figuresShown.length).toBeGreaterThanOrEqual(4);
    expect(figuresShown[0]!.textContent?.replace(/\s+/g, ' ').trim()).toBe('4 (11)');
    // The Stock page shows these four and no others.
    expect(screen.queryByText('Damaged')).toBeNull();
    expect(screen.queryByText('Outgoing transit')).toBeNull();
  });

  it('emphasises the available figure', () => {
    renderRow();
    const available = screen.getAllByTitle('Order scope (visible scope)')[0]!;
    expect(available.className).toContain('tabular-nums');
    // The sellable figure carries the emphasis class; a plain figure does not.
    expect(available.className).toMatch(/text-emerald|text-amber|text-destructive|font-semibold|font-bold/);
  });

  it('offers the store-breakdown interaction in the footer row, with no inline store panel', async () => {
    const onBreakdown = vi.fn();
    renderRow({ onBreakdown });
    await userEvent.click(screen.getByRole('button', { name: /Stores/ }));
    expect(onBreakdown).toHaveBeenCalledWith({ stockItemId: 'si-red', title: 'TOTE-001-RED' });
    // Store quantities are reached through the Stores dialog only: the row no
    // longer carries an expand control and never opens an inline store panel.
    expect(screen.queryByRole('button', { name: /Store quantities for/ })).not.toBeInTheDocument();
    expect(document.querySelector('[data-expand-toggle]')).toBeNull();
    expect(stockStoreBreakdownAction).not.toHaveBeenCalled();
  });

  it('keeps the variant actions in their own footer row, never beside the SKU or attributes', () => {
    const { container } = renderRow();
    const footer = container.querySelector('[data-slot="variant-card-footer"]')!;
    expect(footer).not.toBeNull();
    const names = Array.from(footer.querySelectorAll('button')).map((button) => (button.getAttribute('aria-label') ?? '').trim());
    expect(names).toEqual(['Add TOTE-001-RED to cart', 'Stores for TOTE-001-RED']);
    // The identity block carries the SKU and attribute values and holds no
    // action button at all.
    const identity = screen.getByRole('link', { name: /Red/ });
    expect(identity.textContent).toContain('TOTE-001-RED');
    expect(identity.querySelectorAll('button')).toHaveLength(0);
    expect(identity.contains(footer)).toBe(false);
  });

  it('keeps the mobile variant actions compact', () => {
    const { container } = renderRow();
    const footer = container.querySelector('[data-slot="variant-card-footer"]')!;
    for (const button of Array.from(footer.querySelectorAll('button'))) {
      // ~32px controls: the shared 44px mobile minimum is overridden locally at
      // this call site only, never in the global button.
      expect(button.className).toContain('h-8');
      expect(button.className).toContain('min-h-8');
      expect(button.className).toContain('text-xs');
    }
  });

  it('keeps the responsive four-column cell grid', () => {
    const { container } = renderRow();
    const grid = container.querySelector('dl')!;
    expect(grid.className).toContain('grid-cols-2');
    expect(grid.className).toContain('sm:grid-cols-4');
  });

  it('adds to the existing staff cart without touching stock', async () => {
    renderRow();
    await userEvent.click(screen.getByRole('button', { name: 'Add TOTE-001-RED to cart' }));
    const stored = parseStoredCart(window.localStorage.getItem(cartStorageKey(USER_ID)));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ stockItemId: 'si-red', quantity: 1 });
    expect(stockStoreBreakdownAction).not.toHaveBeenCalled();
  });

  it('highlights the deep-linked stock item and marks an inactive one without hiding it', () => {
    renderRow({ highlighted: true, inactive: true, inactiveLabel: 'Inactive' });
    const wrapper = document.querySelector('[data-stock-item-id="si-red"]')!;
    expect(wrapper).toHaveAttribute('data-highlighted', 'true');
    expect(wrapper.className).toContain('ring-2');
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    // The figures are still there — history is never hidden.
    expect(screen.getByText('TOTE-001-RED')).toBeInTheDocument();
  });
});

describe('Product Detail Inventory tab', () => {
  it('renders one shared StockItemRow per stock item', () => {
    renderPanel();
    expect(document.querySelectorAll('[data-stock-item-id]')).toHaveLength(2);
    expect(screen.getByText('TOTE-001-RED')).toBeInTheDocument();
    expect(screen.getByText('TOTE-001-BLUE')).toBeInTheDocument();
  });

  it('shows the same figures and notation as the Stock page', () => {
    renderPanel();
    const scopes = screen.getAllByTitle('Order scope (visible scope)').map((node) => node.textContent?.replace(/\s+/g, ' ').trim());
    // The first row is the red item's Available figure — identical to the row
    // rendered on the Stock page above.
    expect(scopes).toContain('4 (11)');
  });

  it('names the authorised stores rather than the Stock page’s two scopes', () => {
    renderPanel();
    expect(screen.getByText('Stock by variant')).toBeInTheDocument();
    // This tab has one store set — the ones `inventory.view` was granted in —
    // so it names them instead of explaining an order/visible split.
    expect(screen.getByText('Dhaka, Chittagong')).toBeInTheDocument();
    expect(screen.getByText(/Only stores where you hold/)).toBeInTheDocument();
    expect(screen.queryByText(/Order scope: /)).not.toBeInTheDocument();
  });

  it('keeps an inactive stock item visible and marked', () => {
    renderPanel();
    expect(screen.getByText('TOTE-001-BLUE')).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
  });

  it('keeps an archived product’s stock visible and says so', () => {
    renderPanel({ stock: { ...stock, status: 'ARCHIVED', productIsArchived: true } });
    // Badged on the section header and on every row — marked, never hidden.
    expect(screen.getAllByText('Archived product').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('TOTE-001-RED')).toBeInTheDocument();
    expect(screen.getByText('TOTE-001-BLUE')).toBeInTheDocument();
  });

  it('highlights the ?variant= stock item', () => {
    renderPanel({ focusedStockItemId: 'si-blue' });
    const highlighted = document.querySelector('[data-highlighted="true"]')!;
    expect(highlighted).toHaveAttribute('data-stock-item-id', 'si-blue');
  });

  it('shows the product totals folded in the same notation', () => {
    renderPanel();
    expect(screen.getByText('Totals across this product')).toBeInTheDocument();
    expect(screen.getByText('On hand')).toBeInTheDocument();
  });

  it('hides costs without the permission and shows them with it', () => {
    const { unmount } = renderPanel({ showCosts: false });
    expect(screen.getByText(/Cost figures are hidden for your permissions/)).toBeInTheDocument();
    unmount();
    renderPanel({ showCosts: true, costByStockItemId: { 'si-red': '400.00' } });
    expect(screen.getByText(/Estimated stock value/)).toBeInTheDocument();
  });

  it('shows no stock at all when the user may view inventory in no store', () => {
    renderPanel({ stock: { ...stock, hasInventoryScope: false, storeNames: [], items: [] } });
    expect(screen.getByText('No inventory visibility')).toBeInTheDocument();
    expect(screen.getByText(/do not have Inventory view permission in any store/)).toBeInTheDocument();
    expect(document.querySelectorAll('[data-stock-item-id]')).toHaveLength(0);
  });

  it('shows store-wise stock for the authorised stores', async () => {
    renderPanel();
    await userEvent.click(screen.getAllByRole('button', { name: /Stores/ })[0]!);
    const dialog = within(screen.getByRole('dialog'));
    // The per-store rows arrived with the variant, authorised server-side.
    expect(dialog.getByText('Dhaka')).toBeInTheDocument();
    expect(dialog.getByText('Chittagong')).toBeInTheDocument();
  });

  it('opens the shared store-breakdown dialog without calling the Stock page’s action', async () => {
    renderPanel();
    await userEvent.click(screen.getAllByRole('button', { name: /Stores/ })[0]!);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // The rows were prefetched, so no request is made at all — and in
    // particular the `inventory.stock.view`-gated Stock action is never used.
    expect(stockStoreBreakdownAction).not.toHaveBeenCalled();
    expect(productInventoryBreakdownAction).not.toHaveBeenCalled();
  });
});

describe('one implementation, two call sites', () => {
  it('the Stock page renders the shared StockItemRow', () => {
    const list = read('features/stock/ui/components/stock-product-list.tsx');
    expect(list).toContain("import { StockItemRow } from './stock-item-row';");
    expect(list).toContain('<StockItemRow');
    // The old private variant row is gone, so there is no second implementation.
    expect(list).not.toContain('function VariantRow(');
  });

  it('the Product Detail Inventory tab renders the same shared StockItemRow', () => {
    const panel = read('features/catalogue/ui/components/product-inventory-panel.tsx');
    expect(panel).toContain("import { StockItemRow } from '@/features/stock/ui/components/stock-item-row';");
    expect(panel).toContain('<StockItemRow');
  });

  it('both surfaces read stock through the Stock feature, not a local calculation', () => {
    const panel = read('features/catalogue/ui/components/product-inventory-panel.tsx');
    expect(panel).toContain("from '@/features/stock/shared'");
    const detailPage = read('app/(dashboard)/products/[id]/page.tsx');
    // The Inventory tab reads through the Stock feature's own inventory-scoped
    // read model — authorised by `inventory.view`, not by the Stock scope…
    expect(detailPage).toContain('getProductInventoryView');
    expect(detailPage).not.toContain('getProductStockVisibility');
    // …and no longer builds its own balance table.
    expect(detailPage).not.toContain('StockBalanceFigure');
    expect(detailPage).not.toContain('getAvailabilityForStores');
  });
});
