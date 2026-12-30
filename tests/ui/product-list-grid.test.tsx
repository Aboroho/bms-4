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
const getProductQuickViewAction = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/products',
  useSearchParams: () => new URLSearchParams('status=ACTIVE&q=bag&page=2'),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn() } }));
vi.mock('@/features/catalogue/server/actions', () => ({
  getProductCartOptionsAction: (...args: unknown[]) => getProductCartOptionsAction(...args),
  getProductQuickViewAction: (...args: unknown[]) => getProductQuickViewAction(...args),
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
          canEdit={false}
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
  getProductQuickViewAction.mockReset();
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

  it('uses exactly two columns on phones and five on desktop, rather than a table', () => {
    renderGrid([card(), card({ id: 'p2', title: 'Canvas bag' })]);
    const list = screen.getByText('Leather bag').closest('ul')!;
    const tokens = list.className.split(/\s+/);
    expect(tokens).toContain('grid-cols-2');
    expect(tokens).not.toContain('grid-cols-1');
    expect(tokens).toContain('xl:grid-cols-5');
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
          <ProductGrid rows={[]} userId={USER_ID} canCreate={false} canEdit={false} canArchive={false} canRestore={false} emptyTitle="No active products yet" emptyDescription="Add your first product to start selling." />
        </ProductSelectionProvider>
      </CartProvider>,
    );
    expect(screen.getByText('No active products yet')).toBeInTheDocument();
    expect(document.querySelector('ul')).toBeNull();
  });
});

describe('Add to Cart dialog', () => {
  /*
   * The ecommerce-style selector: base image and base SKU first, then one
   * compact row of options per attribute axis, resolved against the real
   * sellable variants the server returned. Red/M and Blue/L exist; Red/L and
   * Blue/M do NOT, so those combinations must stay unavailable.
   */
  const colourAxis = {
    attributeId: 'attr-colour',
    name: 'Colour',
    values: [
      { id: 'v-red', value: 'Red', imageUrl: '/swatch-red.jpg' },
      { id: 'v-blue', value: 'Blue', imageUrl: null },
    ],
  };
  const sizeAxis = {
    attributeId: 'attr-size',
    name: 'Size',
    values: [
      { id: 'v-m', value: 'M', imageUrl: null },
      { id: 'v-l', value: 'L', imageUrl: null },
    ],
  };
  const variantOptions = {
    ok: true,
    data: {
      productId: 'p1',
      title: 'Leather bag',
      baseSku: 'BAG-001',
      productType: 'VARIANT',
      imageUrl: '/bag-base.jpg',
      sellable: true,
      reason: null,
      axes: [colourAxis, sizeAxis],
      options: [
        {
          stockItemId: 'si-red-m',
          sku: 'BAG-001-RED-M',
          variantId: 'var-red-m',
          attributeValueIds: ['v-red', 'v-m'],
          attributeValues: [{ attributeName: 'Colour', value: 'Red' }, { attributeName: 'Size', value: 'M' }],
          variantLabel: 'Red · M',
          imageUrl: '/bag-red-m.jpg',
          price: '1500.00',
          listPrice: '1800.00',
          inStock: true,
        },
        {
          stockItemId: 'si-blue-l',
          sku: 'BAG-001-BLUE-L',
          variantId: 'var-blue-l',
          attributeValueIds: ['v-blue', 'v-l'],
          attributeValues: [{ attributeName: 'Colour', value: 'Blue' }, { attributeName: 'Size', value: 'L' }],
          variantLabel: 'Blue · L',
          imageUrl: null,
          price: '1700.00',
          listPrice: null,
          inStock: false,
        },
      ],
    },
  };

  const openDialog = async () => {
    renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);
    await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));
    await waitFor(() => expect(screen.getByTestId('add-to-cart-sku')).toBeInTheDocument());
    return within(screen.getByRole('dialog'));
  };

  it('shows the base image and base SKU before anything is chosen', async () => {
    getProductCartOptionsAction.mockResolvedValue(variantOptions);
    const dialog = await openDialog();
    expect(dialog.getByTestId('add-to-cart-sku')).toHaveTextContent('BAG-001');
    expect(dialog.getByTestId('add-to-cart-image')).toHaveAttribute('data-src', '/bag-base.jpg');
    // Nothing is resolved yet, so there is no price and Add to cart is refused.
    expect(dialog.queryByTestId('add-to-cart-price')).not.toBeInTheDocument();
    expect(dialog.getByRole('button', { name: /Add to cart/ })).toBeDisabled();
  });

  it('offers only values that belong to a real variant, as compact option buttons', async () => {
    getProductCartOptionsAction.mockResolvedValue(variantOptions);
    const dialog = await openDialog();
    expect(dialog.getByRole('button', { name: 'Colour: Red' })).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Colour: Blue' })).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Size: M' })).toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Size: L' })).toBeInTheDocument();
    // Only Red has an image attached to this product, so only it shows a swatch.
    expect(within(dialog.getByRole('button', { name: 'Colour: Red' })).getByTestId('attribute-option-swatch')).toBeInTheDocument();
    expect(within(dialog.getByRole('button', { name: 'Colour: Blue' })).queryByTestId('attribute-option-swatch')).not.toBeInTheDocument();
  });

  it('previews a chosen attribute image immediately, before the selection is complete', async () => {
    getProductCartOptionsAction.mockResolvedValue(variantOptions);
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole('button', { name: 'Colour: Red' }));
    expect(dialog.getByTestId('add-to-cart-image')).toHaveAttribute('data-src', '/swatch-red.jpg');
    // Still incomplete, so still no resolved variant.
    expect(dialog.getByTestId('add-to-cart-sku')).toHaveTextContent('BAG-001');
  });

  it('resolves one actual variant and shows its SKU, price, original price, attributes and availability', async () => {
    getProductCartOptionsAction.mockResolvedValue(variantOptions);
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole('button', { name: 'Colour: Red' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Size: M' }));

    expect(dialog.getByTestId('add-to-cart-sku')).toHaveTextContent('BAG-001-RED-M');
    // The variant's effective image replaces the attribute swatch.
    expect(dialog.getByTestId('add-to-cart-image')).toHaveAttribute('data-src', '/bag-red-m.jpg');
    // Effective price in the success colour, original neutral and struck through.
    const price = dialog.getByTestId('add-to-cart-price');
    expect(price).toHaveTextContent('৳1,500.00');
    expect(price).toHaveClass('text-success');
    expect(dialog.getByText('৳1,800.00')).toHaveClass('line-through');
    expect(dialog.getByTestId('add-to-cart-attributes')).toHaveTextContent('Colour: Red');
    expect(dialog.getByTestId('add-to-cart-availability')).toHaveTextContent('In stock');
    expect(dialog.getByRole('button', { name: /Add to cart/ })).toBeEnabled();
  });

  it('never offers a combination that does not exist', async () => {
    getProductCartOptionsAction.mockResolvedValue(variantOptions);
    const dialog = await openDialog();
    // Red only exists in M, so L is unavailable once Red is chosen.
    await userEvent.click(dialog.getByRole('button', { name: 'Colour: Red' }));
    expect(dialog.getByRole('button', { name: 'Size: L' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Size: M' })).toBeEnabled();
    // And Blue only exists in L, so M becomes unavailable when Blue is chosen.
    await userEvent.click(dialog.getByRole('button', { name: 'Colour: Blue' }));
    expect(dialog.getByRole('button', { name: 'Size: M' })).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Size: L' })).toBeEnabled();
  });

  it('never borrows an image from an unrelated variant', async () => {
    getProductCartOptionsAction.mockResolvedValue(variantOptions);
    const dialog = await openDialog();
    // Blue has no attached image and Blue/L has no variant image, so the base
    // image stands rather than some other variant's picture being shown.
    await userEvent.click(dialog.getByRole('button', { name: 'Colour: Blue' }));
    expect(dialog.getByTestId('add-to-cart-image')).toHaveAttribute('data-src', '/bag-base.jpg');
    await userEvent.click(dialog.getByRole('button', { name: 'Size: L' }));
    expect(dialog.getByTestId('add-to-cart-image')).toHaveAttribute('data-src', '/bag-base.jpg');
    expect(dialog.getByTestId('add-to-cart-availability')).toHaveTextContent('Out of stock');
  });

  it('sets a quantity and adds the resolved variant through the existing cart', async () => {
    getProductCartOptionsAction.mockResolvedValue(variantOptions);
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole('button', { name: 'Colour: Red' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Size: M' }));
    fireEvent.change(dialog.getByLabelText('Quantity'), { target: { value: '3' } });
    await userEvent.click(dialog.getByRole('button', { name: /Add to cart/ }));

    const stored = parseStoredCart(window.localStorage.getItem(cartStorageKey(USER_ID)));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.stockItemId).toBe('si-red-m');
    expect(stored[0]!.quantity).toBe(3);
    // The cart's existing snapshot contract is unchanged.
    expect(stored[0]!.snapshot).toMatchObject({
      sku: 'BAG-001-RED-M',
      productTitle: 'Leather bag',
      variantLabel: 'Red · M',
      unitPrice: expect.any(String),
    });
  });

  it('supports a product with no selectable attributes', async () => {
    getProductCartOptionsAction.mockResolvedValue({
      ok: true,
      data: {
        productId: 'p1',
        title: 'Leather bag',
        baseSku: 'BAG-001',
        productType: 'REGULAR',
        imageUrl: '/bag-base.jpg',
        sellable: true,
        reason: null,
        axes: [],
        options: [
          {
            stockItemId: 'si-default',
            sku: 'BAG-001',
            variantId: null,
            attributeValueIds: [],
            attributeValues: [],
            variantLabel: null,
            imageUrl: '/bag-base.jpg',
            price: '1500.00',
            listPrice: null,
            inStock: true,
          },
        ],
      },
    });
    renderGrid([card()]);
    await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));
    await waitFor(() => expect(screen.getByTestId('add-to-cart-sku')).toBeInTheDocument());
    const dialog = within(screen.getByRole('dialog'));
    // Nothing to choose: the single sellable item is resolved immediately.
    expect(dialog.queryAllByRole('group')).toHaveLength(0);
    expect(dialog.getByTestId('add-to-cart-sku')).toHaveTextContent('BAG-001');
    expect(dialog.getByRole('button', { name: /Add to cart/ })).toBeEnabled();
    await userEvent.click(dialog.getByRole('button', { name: /Add to cart/ }));
    const stored = parseStoredCart(window.localStorage.getItem(cartStorageKey(USER_ID)));
    expect(stored[0]!.stockItemId).toBe('si-default');
  });

  it('merges into an existing cart and persists across a remount', async () => {
    getProductCartOptionsAction.mockResolvedValue(variantOptions);
    const view = renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);
    for (let round = 0; round < 2; round += 1) {
      await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));
      await waitFor(() => expect(screen.getByTestId('add-to-cart-sku')).toBeInTheDocument());
      const dialog = within(screen.getByRole('dialog'));
      await userEvent.click(dialog.getByRole('button', { name: 'Colour: Red' }));
      await userEvent.click(dialog.getByRole('button', { name: 'Size: M' }));
      await userEvent.click(dialog.getByRole('button', { name: /Add to cart/ }));
    }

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
      data: {
        productId: 'p1',
        title: 'Leather bag',
        baseSku: 'BAG-001',
        productType: 'REGULAR',
        imageUrl: null,
        sellable: false,
        reason: 'Archived products cannot be added to the cart.',
        axes: [],
        options: [],
      },
    });
    renderGrid([card()]);
    await userEvent.click(screen.getByRole('button', { name: /Add Leather bag to cart/ }));
    await waitFor(() => expect(screen.getByText('Archived products cannot be added to the cart.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /Add to cart/ })).toBeDisabled();
    expect(parseStoredCart(window.localStorage.getItem(cartStorageKey(USER_ID)))).toEqual([]);
  });

  it('never mutates stock — the only call it makes is the read', async () => {
    getProductCartOptionsAction.mockResolvedValue(variantOptions);
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole('button', { name: 'Colour: Red' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Size: M' }));
    await userEvent.click(dialog.getByRole('button', { name: /Add to cart/ }));
    expect(getProductCartOptionsAction).toHaveBeenCalledTimes(1);
    expect(getProductCartOptionsAction).toHaveBeenCalledWith({ productId: 'p1' });
  });
});

describe('product card quick view', () => {
  const axes = [
    {
      attributeId: 'attr-colour',
      name: 'Colour',
      values: [
        { id: 'v-red', value: 'Red', imageUrl: null },
        { id: 'v-blue', value: 'Blue', imageUrl: null },
      ],
    },
    {
      attributeId: 'attr-size',
      name: 'Size',
      values: [
        { id: 'v-m', value: 'M', imageUrl: null },
        { id: 'v-l', value: 'L', imageUrl: null },
      ],
    },
  ];

  const variantQuickView = (availableByStockItemId: Record<string, { order: number; visible: number }> | null) => ({
    ok: true,
    data: {
      productId: 'p1',
      title: 'Leather bag',
      baseSku: 'BAG-001',
      productType: 'VARIANT',
      imageUrl: '/bag-base.jpg',
      sellable: true,
      reason: null,
      axes,
      variants: [
        { stockItemId: 'si-red-m', sku: 'BAG-001-RED-M', variantId: 'var-red-m', label: 'Red · M', attributeValueIds: ['v-red', 'v-m'], imageUrl: null, price: '1500.00', listPrice: '1800.00' },
        { stockItemId: 'si-blue-l', sku: 'BAG-001-BLUE-L', variantId: 'var-blue-l', label: 'Blue · L', attributeValueIds: ['v-blue', 'v-l'], imageUrl: null, price: '1700.00', listPrice: null },
      ],
      availableByStockItemId,
    },
  });

  async function openQuickView() {
    await userEvent.click(screen.getByRole('button', { name: /Quick view Leather bag/ }));
    return within(await screen.findByRole('dialog'));
  }

  it('is a distinct action that lazily opens the real matrix with prices and scoped stock', async () => {
    // Red·L does not exist: the cell must stay empty, never an invented variant.
    getProductQuickViewAction.mockResolvedValue(variantQuickView({ 'si-red-m': { order: 3, visible: 5 }, 'si-blue-l': { order: 0, visible: 2 } }));
    renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);
    // Nothing is fetched for every card at list load.
    expect(getProductQuickViewAction).not.toHaveBeenCalled();

    const dialog = await openQuickView();
    expect(getProductQuickViewAction).toHaveBeenCalledTimes(1);
    expect(getProductQuickViewAction).toHaveBeenCalledWith({ productId: 'p1' });
    expect(dialog.getByText('Quick view')).toBeInTheDocument();
    expect(dialog.getByText(/Red/)).toBeInTheDocument();
    expect(dialog.getByText(/Blue/)).toBeInTheDocument();
    expect(dialog.getByText('৳1,500.00')).toBeInTheDocument();
    // Available figures keep the Stock page notation: order (visible).
    expect(dialog.getByText('Available shown as order scope (visible scope).')).toBeInTheDocument();
    expect(dialog.getAllByText('—').length).toBeGreaterThan(0);
    expect(dialog.queryByText('BAG-001-RED-L')).toBeNull();
  });

  it('shows product and variant info without quantities when stock was not queried', async () => {
    getProductQuickViewAction.mockResolvedValue(variantQuickView(null));
    renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);

    const dialog = await openQuickView();
    expect(dialog.getByText('৳1,500.00')).toBeInTheDocument();
    expect(dialog.getByText(/Stock quantities are hidden without stock-view permission/)).toBeInTheDocument();
    // Unqueried stock is never presented as a zero figure.
    expect(dialog.queryByText(/\(0\)/)).toBeNull();
    expect(dialog.queryByText('Available shown as order scope (visible scope).')).toBeNull();
  });

  it('gives regular products a useful quick view', async () => {
    getProductQuickViewAction.mockResolvedValue({
      ok: true,
      data: {
        productId: 'p1',
        title: 'Leather bag',
        baseSku: 'BAG-001',
        productType: 'REGULAR',
        imageUrl: null,
        sellable: true,
        reason: null,
        axes: [],
        variants: [
          { stockItemId: 'si-reg', sku: 'BAG-001-REG', variantId: null, label: null, attributeValueIds: [], imageUrl: null, price: '1500.00', listPrice: null },
        ],
        availableByStockItemId: { 'si-reg': { order: 7, visible: 9 } },
      },
    });
    renderGrid([card()]);

    const dialog = await openQuickView();
    expect(dialog.getByText('BAG-001-REG')).toBeInTheDocument();
    expect(dialog.getByText('৳1,500.00')).toBeInTheDocument();
  });

  it('shows a loading state, then an error with retry', async () => {
    let resolveFirst: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    getProductQuickViewAction.mockReturnValueOnce(pending);
    getProductQuickViewAction.mockResolvedValueOnce(variantQuickView({ 'si-red-m': { order: 3, visible: 5 }, 'si-blue-l': { order: 0, visible: 2 } }));
    renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);

    await userEvent.click(screen.getByRole('button', { name: /Quick view Leather bag/ }));
    const loadingDialog = within(await screen.findByRole('dialog'));
    expect(loadingDialog.getByRole('status')).toHaveTextContent(/Loading product/);
    resolveFirst({ ok: false, error: 'Quick view failed.' });
    expect(await screen.findByText('Quick view failed.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const retried = within(await screen.findByRole('dialog'));
    expect(await retried.findByText('৳1,500.00')).toBeInTheDocument();
    expect(getProductQuickViewAction).toHaveBeenCalledTimes(2);
  });

  it('caches the loaded product for the session — reopening makes no second request', async () => {
    getProductQuickViewAction.mockResolvedValue(variantQuickView({ 'si-red-m': { order: 3, visible: 5 }, 'si-blue-l': { order: 0, visible: 2 } }));
    renderGrid([card({ productType: 'VARIANT', sellableCount: 2 })]);

    const dialog = await openQuickView();
    expect(dialog.getByText('৳1,500.00')).toBeInTheDocument();
    await userEvent.click(dialog.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const reopened = await openQuickView();
    expect(reopened.getByText('৳1,500.00')).toBeInTheDocument();
    expect(getProductQuickViewAction).toHaveBeenCalledTimes(1);
  });

  it('opens the shared image viewer from the photo instead of navigating, while the title still links', async () => {
    renderGrid([card({ primaryImage: '/bag.jpg' })]);
    const item = screen.getByText('Leather bag').closest('li')!;
    const preview = within(item).getByRole('button', { name: 'Preview image of Leather bag image' });
    expect(preview.closest('a')).toBeNull();
    expect(within(item).getByRole('link', { name: 'Leather bag' })).toHaveAttribute('href', '/products/p1');
    expect(within(item).getByRole('link', { name: /View Product/ })).toHaveAttribute('href', '/products/p1');

    await userEvent.click(preview);
    const viewer = within(await screen.findByRole('dialog'));
    expect(viewer.getByRole('img')).toHaveAttribute('src', '/bag.jpg');
  });
});
