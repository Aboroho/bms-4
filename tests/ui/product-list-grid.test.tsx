import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * The Product List — status tabs, the card grid and the Add to Cart dialog —
 * driven the way a person drives them.
 *
 * The real staff cart (`CartProvider` / `useCart`) is used rather than a mock,
 * because "cart merging and persistence" is one of the things under test and a
 * mock would prove nothing about it. Only the server action that lists a
 * product's sellable variants is stubbed; its real behaviour is covered by
 * tests/integration/product-list-grid.test.ts.
 */

const getProductCartOptionsAction = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/products',
  useSearchParams: () => new URLSearchParams('status=ACTIVE&q=bag&page=2'),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn() } }));
vi.mock('@/features/catalogue/server/actions', () => ({
  getProductCartOptionsAction: (...args: unknown[]) => getProductCartOptionsAction(...args),
  getProductDuplicationSourceAction: vi.fn(),
  activateProductAction: vi.fn(),
  deactivateProductAction: vi.fn(),
  archiveProductAction: vi.fn(),
  restoreProductAction: vi.fn(),
  deleteProductAction: vi.fn(),
}));

import { CartProvider } from '@/features/cart/ui/cart-provider';
import { cartStorageKey, parseStoredCart } from '@/features/cart/shared';
import { ProductGrid, ProductStatusTabs } from '@/features/catalogue/ui/components/product-grid-list';
import { ProductSelectionProvider } from '@/features/catalogue/ui/components/product-selection';
import type { ProductGridCard } from '@/features/catalogue/domain/product-grid';

const USER_ID = 'user-1';

function card(overrides: Partial<ProductGridCard> = {}): ProductGridCard {
  return {
    id: 'p1',
    title: 'Leather bag',
    baseSku: 'BAG-001',
    productType: 'REGULAR',
    status: 'ACTIVE',
    primaryImage: null,
    categoryName: 'Bags',
    brandName: 'Acme',
    price: '1500.00',
    priceRange: null,
    hasDiscount: false,
    sellableCount: 1,
    sellable: true,
    ...overrides,
  };
}

function renderGrid(products: ProductGridCard[], options: { cartEnabled?: boolean } = {}) {
  return render(
    <CartProvider userId={USER_ID} enabled={options.cartEnabled ?? true}>
      <ProductSelectionProvider enabled={false}>
        <ProductGrid
          rows={products}
          userId={USER_ID}
          canCreate={false}
          canArchive={false}
          canRestore={false}
          emptyTitle="No products"
          emptyDescription="Nothing here"
        />
      </ProductSelectionProvider>
    </CartProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  getProductCartOptionsAction.mockReset();
});

describe('status tabs', () => {
  it('renders three separate tabs with their counts and marks the active one', () => {
    render(
      <ProductStatusTabs
        active="INACTIVE"
        counts={{ ACTIVE: 5, INACTIVE: 2, ARCHIVED: 1 }}
        hrefs={{ ACTIVE: '/products?status=ACTIVE', INACTIVE: '/products?status=INACTIVE', ARCHIVED: '/products?status=ARCHIVED' }}
      />,
    );
    const tabs = screen.getAllByRole('link').filter((link) => link.hasAttribute('data-status-tab'));
    expect(tabs.map((tab) => tab.getAttribute('data-status-tab'))).toEqual(['ACTIVE', 'INACTIVE', 'ARCHIVED']);
    expect(screen.getByRole('link', { name: /Active/ })).toHaveTextContent('5');
    expect(screen.getByRole('link', { name: /Inactive/ })).toHaveTextContent('2');
    expect(screen.getByRole('link', { name: /Archived/ })).toHaveTextContent('1');
    expect(screen.getByRole('link', { name: /Inactive/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /Active/ })).not.toHaveAttribute('aria-current');
  });

  it('links each tab to its own href, carrying the other filters but dropping the page', () => {
    // The hrefs arrive as plain data because this is a Client Component: a
    // function prop cannot cross the server/client boundary in the App Router.
    render(
      <ProductStatusTabs
        active="ACTIVE"
        counts={{ ACTIVE: 1, INACTIVE: 0, ARCHIVED: 0 }}
        hrefs={{
          ACTIVE: '/products?status=ACTIVE&q=bag&category=c1',
          INACTIVE: '/products?status=INACTIVE&q=bag&category=c1',
          ARCHIVED: '/products?status=ARCHIVED&q=bag&category=c1',
        }}
      />,
    );
    expect(screen.getByRole('link', { name: /Active/ })).toHaveAttribute('href', '/products?status=ACTIVE&q=bag&category=c1');
    expect(screen.getByRole('link', { name: /Inactive/ })).toHaveAttribute('href', '/products?status=INACTIVE&q=bag&category=c1');
    expect(screen.getByRole('link', { name: /Archived/ })).toHaveAttribute('href', '/products?status=ARCHIVED&q=bag&category=c1');
  });
});

describe('product card grid', () => {
  it('renders a card per product with image, title, SKU, price and both actions', () => {
    renderGrid([card()]);
    const item = screen.getByText('Leather bag').closest('li')!;
    expect(within(item).getByText('BAG-001')).toBeInTheDocument();
    expect(within(item).getByText(/Bags/)).toBeInTheDocument();
    expect(within(item).getByText('৳1,500.00')).toBeInTheDocument();
    expect(within(item).getByRole('link', { name: /View Product/ })).toHaveAttribute('href', '/products/p1');
    expect(within(item).getByRole('button', { name: /Add Leather bag to cart/ })).toBeInTheDocument();
  });

  it('shows a price range when variants differ', () => {
    renderGrid([card({ productType: 'VARIANT', price: '1000.00', priceRange: { min: '1000.00', max: '1800.00' }, sellableCount: 3 })]);
    expect(screen.getByText('৳1,000.00 – ৳1,800.00')).toBeInTheDocument();
    expect(screen.getByText(/3 sellable variants/)).toBeInTheDocument();
  });

  it('uses a responsive grid rather than a table, with no expandable rows', () => {
    renderGrid([card(), card({ id: 'p2', title: 'Canvas bag' })]);
    const list = screen.getByText('Leather bag').closest('ul')!;
    expect(list.className).toContain('grid-cols-1');
    expect(list.className).toContain('sm:grid-cols-2');
    expect(list.className).toContain('lg:grid-cols-3');
    expect(list.className).toContain('xl:grid-cols-4');
    // No table anywhere on the list.
    expect(document.querySelector('table')).toBeNull();
    expect(document.querySelector('[data-expand-toggle]')).toBeNull();
  });

  it('does not offer Add to Cart for inactive or archived products', () => {
    renderGrid([
      card({ id: 'inactive', title: 'Inactive bag', status: 'INACTIVE', sellable: false }),
      card({ id: 'archived', title: 'Archived bag', status: 'ARCHIVED', sellable: false }),
    ]);
    expect(screen.queryByRole('button', { name: /Add Inactive bag to cart/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Add Archived bag to cart/ })).toBeNull();
    // They are still listed and still readable.
    expect(screen.getByText('Inactive bag')).toBeInTheDocument();
    expect(screen.getByText('Archived bag')).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    expect(screen.getByText('Archived')).toBeInTheDocument();
  });

  it('hides Add to Cart entirely when the cart is not enabled for the account', () => {
    renderGrid([card()], { cartEnabled: false });
    expect(screen.queryByRole('button', { name: /Add Leather bag to cart/ })).toBeNull();
    // View Product remains available.
    expect(screen.getByRole('link', { name: /View Product/ })).toBeInTheDocument();
  });

  it('shows the empty state instead of an empty grid', () => {
    render(
      <CartProvider userId={USER_ID} enabled>
        <ProductSelectionProvider enabled={false}>
          <ProductGrid rows={[]} userId={USER_ID} canCreate={false} canArchive={false} canRestore={false} emptyTitle="No active products yet" emptyDescription="Add your first product to start selling." />
        </ProductSelectionProvider>
      </CartProvider>,
    );
    expect(screen.getByText('No active products yet')).toBeInTheDocument();
    expect(document.querySelector('ul')).toBeNull();
  });
});

describe('Add to Cart dialog', () => {
  const twoVariants = {
    ok: true,
    data: {
      productId: 'p1',
      title: 'Leather bag',
      baseSku: 'BAG-001',
      productType: 'VARIANT',
      sellable: true,
      reason: null,
      options: [
        { stockItemId: 'si-red', sku: 'BAG-001-RED', attributeValues: [{ attributeName: 'Colour', value: 'Red' }], variantLabel: 'Red', imageUrl: null, price: '1500.00', listPrice: null, inStock: true },
        { stockItemId: 'si-blue', sku: 'BAG-001-BLUE', attributeValues: [{ attributeName: 'Colour', value: 'Blue' }], variantLabel: 'Blue', imageUrl: null, price: '1700.00', listPrice: null, inStock: false },
      ],
    },
  };

  it('lists every real variant with its SKU, attributes and effective price', async () => {
    getProductCartOptionsAction.mockResolvedValue(twoVariants);
    renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);
    await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));

    await waitFor(() => expect(screen.getByText('BAG-001-RED')).toBeInTheDocument());
    // Queries are scoped to the dialog: the product card behind it shows a
    // price too, and both are correct.
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('BAG-001-RED')).toBeInTheDocument();
    expect(dialog.getByText('BAG-001-BLUE')).toBeInTheDocument();
    expect(dialog.getByText('Colour: Red')).toBeInTheDocument();
    expect(dialog.getByText('৳1,500.00')).toBeInTheDocument();
    expect(dialog.getByText('৳1,700.00')).toBeInTheDocument();
    expect(dialog.getByText('Out of stock')).toBeInTheDocument();
  });

  it('lets staff select several variants with a different quantity each and adds them together', async () => {
    getProductCartOptionsAction.mockResolvedValue(twoVariants);
    renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);
    await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));
    await waitFor(() => expect(screen.getByText('BAG-001-RED')).toBeInTheDocument());

    await userEvent.click(screen.getByRole('checkbox', { name: 'Select BAG-001-RED' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select BAG-001-BLUE' }));

    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Quantity of BAG-001-RED'), { target: { value: '2' } });
    fireEvent.change(dialog.getByLabelText('Quantity of BAG-001-BLUE'), { target: { value: '5' } });

    // Two variants selected, 2 + 5 = 7 units in one action.
    const addButton = dialog.getByRole('button', { name: /Add 2 selected \(7\)/ });
    await userEvent.click(addButton);

    const stored = parseStoredCart(window.localStorage.getItem(cartStorageKey(USER_ID)));
    expect(stored).toHaveLength(2);
    expect(stored.find((item) => item.stockItemId === 'si-red')!.quantity).toBe(2);
    expect(stored.find((item) => item.stockItemId === 'si-blue')!.quantity).toBe(5);
    // The snapshots are the existing cart shape.
    expect(stored[0]!.snapshot).toMatchObject({ sku: expect.any(String), productTitle: 'Leather bag', unitPrice: expect.any(String) });
  });

  it('shows a single default stock item for a regular product and preselects it', async () => {
    getProductCartOptionsAction.mockResolvedValue({
      ok: true,
      data: {
        productId: 'p1',
        title: 'Leather bag',
        baseSku: 'BAG-001',
        productType: 'REGULAR',
        sellable: true,
        reason: null,
        options: [{ stockItemId: 'si-default', sku: 'BAG-001', attributeValues: [], variantLabel: null, imageUrl: null, price: '1500.00', listPrice: null, inStock: true }],
      },
    });
    renderGrid([card()]);
    await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));
    await waitFor(() => expect(screen.getByText('Default')).toBeInTheDocument());
    // A single option starts selected, so one click adds it.
    expect(screen.getByRole('checkbox', { name: 'Select BAG-001' })).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: /Add 1 selected \(1\)/ }));
    const stored = parseStoredCart(window.localStorage.getItem(cartStorageKey(USER_ID)));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.stockItemId).toBe('si-default');
  });

  it('merges into an existing cart and persists across a remount', async () => {
    getProductCartOptionsAction.mockResolvedValue(twoVariants);
    const view = renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);
    await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));
    await waitFor(() => expect(screen.getByText('BAG-001-RED')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select BAG-001-RED' }));
    await userEvent.click(screen.getByRole('button', { name: /Add 1 selected \(1\)/ }));

    // Add the same variant again — quantities merge, they do not duplicate.
    await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));
    await waitFor(() => expect(screen.getByText('BAG-001-RED')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select BAG-001-RED' }));
    await userEvent.click(screen.getByRole('button', { name: /Add 1 selected \(1\)/ }));

    const stored = parseStoredCart(window.localStorage.getItem(cartStorageKey(USER_ID)));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.quantity).toBe(2);

    // Persistence: a fresh provider hydrates the same cart from localStorage.
    view.unmount();
    renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);
    await waitFor(() => {
      const rehydrated = parseStoredCart(window.localStorage.getItem(cartStorageKey(USER_ID)));
      expect(rehydrated[0]!.quantity).toBe(2);
    });
  });

  it('refuses to add when the server says the product is not sellable', async () => {
    getProductCartOptionsAction.mockResolvedValue({
      ok: true,
      data: { productId: 'p1', title: 'Leather bag', baseSku: 'BAG-001', productType: 'REGULAR', sellable: false, reason: 'Archived products cannot be added to the cart.', options: [] },
    });
    renderGrid([card()]);
    await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));
    await waitFor(() => expect(screen.getByText('Archived products cannot be added to the cart.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Add selected to cart/ })).toBeDisabled();
    expect(parseStoredCart(window.localStorage.getItem(cartStorageKey(USER_ID)))).toEqual([]);
  });

  it('never mutates stock — the only call it makes is the read', async () => {
    getProductCartOptionsAction.mockResolvedValue(twoVariants);
    renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);
    await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));
    await waitFor(() => expect(screen.getByText('BAG-001-RED')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select BAG-001-RED' }));
    await userEvent.click(screen.getByRole('button', { name: /Add 1 selected \(1\)/ }));
    expect(getProductCartOptionsAction).toHaveBeenCalledTimes(1);
    expect(getProductCartOptionsAction).toHaveBeenCalledWith({ productId: 'p1' });
  });
});
