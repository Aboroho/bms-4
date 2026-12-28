import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  mobile: true,
  searchProducts: vi.fn(),
  detailProduct: vi.fn(),
  availability: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('@/components/shared/responsive-dialog', () => ({ useIsMobile: () => mocks.mobile }));
vi.mock('@/features/orders/server/picker.actions', () => ({
  searchOrderProductsAction: (...args: unknown[]) => mocks.searchProducts(...args),
  orderProductDetailAction: (...args: unknown[]) => mocks.detailProduct(...args),
  orderPickerStockScopesAction: (...args: unknown[]) => mocks.availability(...args),
}));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError, warning: mocks.toastWarning, success: mocks.toastSuccess } }));

import { OrderProductPicker } from '@/features/orders/ui/components//order-product-picker';

/*
 * Attribute values carry the image attached to that exact product-specific
 * value, or null when none is attached. Black has one, Tan does not; Material
 * supports images and has one.
 */
const color = {
  attributeId: 'color',
  name: 'Color',
  values: [
    { id: 'black', value: 'Black', imageUrl: '/swatch-black.jpg' },
    { id: 'tan', value: 'Tan', imageUrl: null },
  ],
};
const size = {
  attributeId: 'size',
  name: 'Size',
  values: [
    { id: 'small', value: 'Small', imageUrl: null },
    { id: 'large', value: 'Large', imageUrl: null },
  ],
};
const material = {
  attributeId: 'material',
  name: 'Material',
  values: [{ id: 'leather', value: 'Full-grain leather', imageUrl: '/swatch-leather.jpg' }],
};
const product = {
  id: 'product-1',
  title: 'Everyday Tote',
  baseSku: 'TOTE-BASE',
  imageUrl: '/tote.jpg',
  categoryName: 'Bags',
  brandName: 'Sample',
  priceRange: { min: '1200.00', max: '1400.00' },
  attributes: [color, size, material],
  axes: [color, size],
  variants: [
    {
      id: 'variant-black-small',
      stockItemId: 'stock-1',
      sku: 'TOTE-BLK-S',
      label: 'Black · Small',
      sellingPrice: '1200.00',
      discountPrice: null,
      unitPrice: '1200.00',
      imageUrl: '/tote-black-small.jpg',
      isActive: true,
      attributeValueIds: ['black', 'small'],
    },
    {
      id: 'variant-tan-large',
      stockItemId: 'stock-2',
      sku: 'TOTE-TAN-L',
      label: 'Tan · Large',
      sellingPrice: '1400.00',
      discountPrice: null,
      unitPrice: '1400.00',
      imageUrl: null,
      isActive: true,
      attributeValueIds: ['tan', 'large'],
    },
  ],
};

/** A second product so the mobile grid has a neighbouring column to protect. */
const secondProduct = {
  id: 'product-2',
  title: 'Weekend Duffel',
  baseSku: 'DUFFEL-BASE',
  imageUrl: '/duffel.jpg',
  categoryName: 'Bags',
  brandName: 'Sample',
  priceRange: { min: '2000.00', max: '2000.00' },
  attributes: [],
  axes: [],
  variants: [
    {
      id: 'variant-duffel',
      stockItemId: 'stock-3',
      sku: 'DUFFEL-ONE',
      label: 'Default',
      sellingPrice: '2000.00',
      discountPrice: null,
      unitPrice: '2000.00',
      imageUrl: '/duffel-one.jpg',
      isActive: true,
      attributeValueIds: [],
    },
  ],
};

/*
 * The collapsed-list shape the server now returns (see PickerProductSummary):
 * base SKU, image, price range and unit count — no axes or variants. Mirrors
 * the server computation for these fixtures: with exactly one variant the
 * row image/price are that variant's; otherwise the product image and range.
 */
function summaryOf(full: typeof product) {
  const single = full.variants.length === 1 ? full.variants[0]! : null;
  return {
    id: full.id,
    title: full.title,
    baseSku: full.baseSku,
    imageUrl: single ? (single.imageUrl ?? full.imageUrl) : full.imageUrl,
    categoryName: full.categoryName,
    brandName: full.brandName,
    priceRange: full.priceRange,
    variantCount: full.variants.length,
    singleVariantPrice: single
      ? { unitPrice: single.unitPrice, sellingPrice: single.sellingPrice, discountPrice: single.discountPrice }
      : null,
  };
}

const selectedLine = {
  variantId: 'variant-black-small',
  stockItemId: 'stock-1',
  sku: 'TOTE-BLK-S',
  productTitle: 'Everyday Tote',
  variantLabel: 'Black · Small',
  imageUrl: '/tote-black-small.jpg',
  chips: ['Black', 'Small'],
  unitPrice: '1200.00',
  listPrice: '1200.00',
  quantity: 2,
};

function pickerProps(onLinesChange = vi.fn(), lines: unknown[] = []) {
  return {
    open: true,
    onOpenChange: vi.fn(),
    storeId: 'store-1',
    channel: 'OTHER' as const,
    lines: lines as never,
    onLinesChange,
    categories: [{ id: 'bags', name: 'Bags' }],
    brands: [{ id: 'sample', name: 'Sample' }],
  };
}

beforeEach(() => {
  mocks.mobile = true;
  mocks.searchProducts.mockReset();
  mocks.detailProduct.mockReset();
  mocks.availability.mockReset();
  mocks.toastError.mockReset();
  mocks.toastWarning.mockReset();
  mocks.toastSuccess.mockReset();
  mocks.searchProducts.mockResolvedValue({ ok: true, data: { rows: [summaryOf(product)], total: 1, page: 1, pageCount: 1 } });
  // Expansion loads the full product detail on demand.
  mocks.detailProduct.mockImplementation(async (id: string) => ({
    ok: true,
    data: [product, secondProduct].find((candidate) => candidate.id === id) ?? null,
  }));
  // Answer every requested stock item with a healthy figure: unresolved
  // availability (unknown) now blocks Add by design (§7), so a bare `{}`
  // would leave every variant un-addable.
  mocks.availability.mockImplementation(async (input: { stockItemIds: string[] }) => ({
    ok: true,
    data: Object.fromEntries((input.stockItemIds ?? []).map((id) => [id, { store: 10, visible: 10 }])),
  }));
});

afterEach(() => cleanup());

describe('order product picker responsive layout', () => {
  it('puts the title, SKU search and card list in one scroll area with only footer actions pinned', async () => {
    render(<OrderProductPicker {...pickerProps()} />);

    const title = await screen.findByRole('heading', { name: 'Add Product' });
    expect(title).toBeInTheDocument();
    expect(screen.queryByText(/Choose a product, pick one value per attribute/)).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search products' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Filter by category' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Filter by brand' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Filter by availability' })).not.toBeInTheDocument();

    const scrollArea = screen.getByTestId('order-picker-mobile-scroll');
    expect(scrollArea).toContainElement(title);
    expect(scrollArea).toContainElement(screen.getByRole('textbox', { name: 'Search products' }));
    expect(scrollArea).toContainElement(await screen.findByTestId('order-picker-mobile-grid'));
    expect(scrollArea).toHaveClass('overflow-y-auto');
    expect(scrollArea.querySelectorAll('.overflow-y-auto')).toHaveLength(0);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('overflow-hidden');
    expect(dialog).not.toHaveClass('overflow-y-auto');
    // Two sticky bars only: the header (owning its aligned close button) and
    // the footer actions. No frame-level close floats over scrolled content.
    expect(dialog.querySelectorAll('.sticky')).toHaveLength(2);
    expect(screen.getByTestId('order-picker-mobile-actions')).toHaveClass('sticky', 'bottom-0');
    const headerBar = title.closest('.sticky')!;
    expect(headerBar).toContainElement(screen.getByRole('button', { name: 'Close product picker' }));

    const grid = screen.getByTestId('order-picker-mobile-grid');
    // Two independent CSS columns: every card takes exactly one column and
    // flows only within it (never a grid, whose rows share height).
    expect(grid).toHaveClass('columns-2', 'gap-3');
    expect(grid).not.toHaveClass('grid');
    const card = within(grid).getByTestId('order-picker-mobile-card');
    // No per-card flex sizing is left, so a lone card cannot stretch wide.
    expect(card.getAttribute('style')).toBeNull();
    expect(card.className).not.toContain('flex: 1 1');
    expect(within(card).getByRole('img', { name: 'TOTE-BASE product image' })).toBeInTheDocument();
    // Compact identity, image and price only — the attributes wait for the card
    // to be expanded.
    expect(within(card).getByText('TOTE-BASE')).toHaveClass('font-semibold');
    expect(card.textContent).toContain('৳1,200.00');
    expect(card.textContent).toContain('1,400.00');
    expect(within(card).queryByText('Color')).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /Add/ })).not.toBeInTheDocument();
    expect(card).toHaveAttribute('data-expanded', 'false');
  });

  it('preserves the desktop name search and all existing filters', async () => {
    mocks.mobile = false;
    render(<OrderProductPicker {...pickerProps()} />);

    expect(await screen.findByRole('heading', { name: 'Add products' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search products' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter by category' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter by brand' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter by availability' })).toBeInTheDocument();
    expect(screen.queryByTestId('order-picker-mobile-scroll')).not.toBeInTheDocument();
    expect(screen.getByText(/Choose a product, pick one value per attribute/)).toBeInTheDocument();

    await waitFor(() => {
      expect(mocks.searchProducts).toHaveBeenCalledWith(expect.objectContaining({
        q: '',
        categoryId: '',
        brandId: '',
        availability: '',
        storeId: 'store-1',
      }));
    });
  });

  it('searches by SKU on mobile (one shared search vocabulary) and keeps variant selection/add behaviour', async () => {
    const user = userEvent.setup();
    const onLinesChange = vi.fn();
    render(<OrderProductPicker {...pickerProps(onLinesChange)} />);

    const search = await screen.findByRole('textbox', { name: 'Search products' });
    await user.type(search, 'TOTE-BLK');
    await waitFor(() => {
      expect(mocks.searchProducts).toHaveBeenCalledWith(expect.objectContaining({
        q: 'TOTE-BLK',
        categoryId: '',
        brandId: '',
        availability: '',
        storeId: 'store-1',
      }));
    });

    const card = screen.getByTestId('order-picker-mobile-card');
    await user.click(within(card).getByTestId('order-picker-mobile-card-toggle'));
    await user.click(await screen.findByRole('button', { name: 'Choose Color: Black' }));
    await user.click(screen.getByRole('button', { name: 'Choose Size: Small' }));
    await user.click(within(card).getByRole('button', { name: /Add/ }));

    expect(onLinesChange).toHaveBeenCalledWith([
      expect.objectContaining({
        variantId: 'variant-black-small',
        stockItemId: 'stock-1',
        sku: 'TOTE-BLK-S',
        // The product title is still written into the order line itself.
        productTitle: 'Everyday Tote',
        chips: ['Black', 'Small'],
        quantity: 1,
      }),
    ]);
  });
});

describe('order product picker identity', () => {
  it('shows the base SKU, never the product title, on mobile product cards and selected items', async () => {
    render(<OrderProductPicker {...pickerProps(vi.fn(), [selectedLine])} />);

    const card = await screen.findByTestId('order-picker-mobile-card');
    expect(within(card).getByTestId('order-picker-product-sku')).toHaveTextContent('TOTE-BASE');
    expect(card.textContent).not.toContain('Everyday Tote');

    const line = screen.getByTestId('order-picker-selected-line');
    expect(within(line).getByTestId('order-picker-selected-sku')).toHaveTextContent('TOTE-BLK-S');
    // No product title and no redundant attribute chips in the selected item.
    expect(line.textContent).not.toContain('Everyday Tote');
    expect(line.textContent).not.toContain('Black');
    expect(line.textContent).not.toContain('Small');
    // The image and the quantity controls are kept, and the title still exists
    // in the underlying order-line data the caller holds.
    expect(line.querySelector('img')).not.toBeNull();
    expect(within(line).getByRole('button', { name: 'Increase TOTE-BLK-S' })).toBeInTheDocument();
    expect(selectedLine.productTitle).toBe('Everyday Tote');
  });

  it('shows the base SKU, never the product title, on desktop cards and selected items', async () => {
    mocks.mobile = false;
    const user = userEvent.setup();
    render(<OrderProductPicker {...pickerProps(vi.fn(), [selectedLine])} />);

    expect(await screen.findByTestId('order-picker-product-sku')).toHaveTextContent('TOTE-BASE');
    expect(document.body.textContent).not.toContain('Everyday Tote');
    await user.click(screen.getByRole('button', { name: /TOTE-BASE options/ }));
    // Still no product title once the card is open.
    expect(screen.getByTestId('order-picker-product-sku')).toHaveTextContent('TOTE-BASE');
    expect(document.body.textContent).not.toContain('Everyday Tote');

    const line = screen.getByTestId('order-picker-selected-line');
    expect(within(line).getByTestId('order-picker-selected-sku')).toHaveTextContent('TOTE-BLK-S');
    expect(line.textContent).not.toContain('Black');
  });
});

describe('order product picker mobile card expansion', () => {
  it('expands and collapses each card on its own without stretching its neighbour', async () => {
    const user = userEvent.setup();
    mocks.searchProducts.mockResolvedValue({ ok: true, data: { rows: [summaryOf(product), summaryOf(secondProduct)], total: 2, page: 1, pageCount: 1 } });
    render(<OrderProductPicker {...pickerProps()} />);

    const grid = await screen.findByTestId('order-picker-mobile-grid');
    // Independent columns: each card is an unbreakable block in its own
    // column flow, so opening one cannot move the neighbouring column.
    expect(grid).toHaveClass('columns-2', 'gap-3');
    expect(grid).not.toHaveClass('grid');
    const cards = within(grid).getAllByTestId('order-picker-mobile-card');
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card).toHaveClass('break-inside-avoid');
      expect(card).toHaveAttribute('data-expanded', 'false');
      expect(within(card).queryByTestId('order-picker-mobile-card-body')).not.toBeInTheDocument();
    }

    await user.click(within(cards[0]!).getByTestId('order-picker-mobile-card-toggle'));
    expect(cards[0]).toHaveAttribute('data-expanded', 'true');
    expect(await within(cards[0]!).findByTestId('order-picker-mobile-card-body')).toBeInTheDocument();
    expect(await within(cards[0]!).findByRole('button', { name: /Add/ })).toBeInTheDocument();
    // The neighbouring card is untouched and still collapsed.
    expect(cards[1]).toHaveAttribute('data-expanded', 'false');
    expect(within(cards[1]!).queryByTestId('order-picker-mobile-card-body')).not.toBeInTheDocument();

    // Opening the second leaves the first open: the state is per card.
    await user.click(within(cards[1]!).getByTestId('order-picker-mobile-card-toggle'));
    expect(cards[0]).toHaveAttribute('data-expanded', 'true');
    expect(cards[1]).toHaveAttribute('data-expanded', 'true');

    // And it collapses again on its own.
    await user.click(within(cards[0]!).getByTestId('order-picker-mobile-card-toggle'));
    expect(cards[0]).toHaveAttribute('data-expanded', 'false');
    expect(cards[1]).toHaveAttribute('data-expanded', 'true');
  });
});

describe('order product picker attribute options and images', () => {
  it('renders compact attribute options on mobile', async () => {
    const user = userEvent.setup();
    render(<OrderProductPicker {...pickerProps()} />);
    const card = await screen.findByTestId('order-picker-mobile-card');
    await user.click(within(card).getByTestId('order-picker-mobile-card-toggle'));

    const options = await within(card).findAllByRole('button', { name: /^Choose / });
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      // ~32px tall with tight vertical padding and compact text.
      expect(option.className).toContain('min-h-8');
      expect(option.className).toContain('py-0.5');
      expect(option.className).toContain('text-xs');
    }
  });

  it('renders compact attribute options on desktop', async () => {
    mocks.mobile = false;
    const user = userEvent.setup();
    render(<OrderProductPicker {...pickerProps()} />);
    await user.click(await screen.findByRole('button', { name: /TOTE-BASE options/ }));

    const options = await screen.findAllByRole('button', { name: /^Choose / });
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      expect(option.className).toContain('min-h-8');
      expect(option.className).toContain('py-0.5');
      expect(option.className).toContain('text-xs');
    }
  });

  it('shows a swatch only for the image attached to that exact attribute value (mobile)', async () => {
    const user = userEvent.setup();
    render(<OrderProductPicker {...pickerProps()} />);
    const card = await screen.findByTestId('order-picker-mobile-card');
    await user.click(within(card).getByTestId('order-picker-mobile-card-toggle'));

    // Black has its own attached image, Tan has none.
    const black = await within(card).findByRole('button', { name: 'Choose Color: Black' });
    expect(within(black).getByTestId('attribute-value-swatch')).toHaveAttribute('src', '/swatch-black.jpg');
    const tan = within(card).getByRole('button', { name: 'Choose Color: Tan' });
    expect(within(tan).queryByTestId('attribute-value-swatch')).not.toBeInTheDocument();
    // Size values carry no image at all, so they render no swatch either —
    // even though the Black/Small variant does have a photo.
    for (const name of ['Choose Size: Small', 'Choose Size: Large']) {
      const option = within(card).getByRole('button', { name });
      expect(within(option).queryByTestId('attribute-value-swatch')).not.toBeInTheDocument();
    }
    // A descriptive value shows its own attached image too.
    const chips = card.querySelectorAll('[data-attribute-value-chip]');
    const leather = Array.from(chips).find((chip) => chip.textContent?.includes('Full-grain leather'))!;
    expect(leather.querySelector('[data-attribute-value-swatch]')).toHaveAttribute('src', '/swatch-leather.jpg');
  });

  it('shows a swatch only for the image attached to that exact attribute value (desktop)', async () => {
    mocks.mobile = false;
    const user = userEvent.setup();
    render(<OrderProductPicker {...pickerProps()} />);
    await user.click(await screen.findByRole('button', { name: /TOTE-BASE options/ }));

    const black = await screen.findByRole('button', { name: 'Choose Color: Black' });
    expect(within(black).getByTestId('attribute-value-swatch')).toHaveAttribute('src', '/swatch-black.jpg');
    const tan = screen.getByRole('button', { name: 'Choose Color: Tan' });
    expect(within(tan).queryByTestId('attribute-value-swatch')).not.toBeInTheDocument();
    for (const name of ['Choose Size: Small', 'Choose Size: Large']) {
      expect(within(screen.getByRole('button', { name })).queryByTestId('attribute-value-swatch')).not.toBeInTheDocument();
    }
  });

  it('previews the chosen attribute image, then the selected variant’s effective image (mobile)', async () => {
    const user = userEvent.setup();
    render(<OrderProductPicker {...pickerProps()} />);
    const card = await screen.findByTestId('order-picker-mobile-card');
    const preview = () => within(card).getByRole('img', { name: 'TOTE-BASE product image' });
    // Nothing chosen yet: the product's own base image.
    expect(preview()).toHaveAttribute('src', '/tote.jpg');

    await user.click(within(card).getByTestId('order-picker-mobile-card-toggle'));
    await user.click(await within(card).findByRole('button', { name: 'Choose Color: Black' }));
    // Black has its own image attached to this product, so it is previewed
    // immediately even though Size is still unchosen.
    expect(preview()).toHaveAttribute('src', '/swatch-black.jpg');

    // Tan has no image of its own. It must not borrow one from an unrelated
    // variant — the product image stands instead.
    await user.click(within(card).getByRole('button', { name: 'Choose Color: Tan' }));
    expect(preview()).toHaveAttribute('src', '/tote.jpg');

    // Back to Black, then complete the selection: now the variant's own
    // effective image, resolved by the existing inheritance, is shown.
    await user.click(await within(card).findByRole('button', { name: 'Choose Color: Black' }));
    await user.click(within(card).getByRole('button', { name: 'Choose Size: Small' }));
    expect(preview()).toHaveAttribute('src', '/tote-black-small.jpg');
  });

  it('previews the chosen attribute image, then the selected variant’s effective image (desktop)', async () => {
    mocks.mobile = false;
    const user = userEvent.setup();
    render(<OrderProductPicker {...pickerProps()} />);

    const header = await screen.findByRole('button', { name: /TOTE-BASE options/ });
    expect(header.querySelector('img')).toHaveAttribute('src', '/tote.jpg');

    await user.click(header);
    await user.click(await screen.findByRole('button', { name: 'Choose Color: Black' }));
    // The chosen value's own image, shown before the selection is complete.
    expect(header.querySelector('img')).toHaveAttribute('src', '/swatch-black.jpg');

    await user.click(screen.getByRole('button', { name: 'Choose Size: Small' }));
    expect(header.querySelector('img')).toHaveAttribute('src', '/tote-black-small.jpg');
  });

  it('shows the effective selling price in green and keeps the list price neutral and struck through', async () => {
    mocks.mobile = false;
    const user = userEvent.setup();
    render(<OrderProductPicker {...pickerProps()} />);

    const header = await screen.findByRole('button', { name: /TOTE-BASE options/ });
    const price = within(header).getByTestId('order-picker-effective-price');
    expect(price).toHaveClass('text-success');

    await user.click(header);
    await user.click(await screen.findByRole('button', { name: 'Choose Color: Black' }));
    await user.click(screen.getByRole('button', { name: 'Choose Size: Small' }));
    // The resolved variant's effective price is green too…
    expect(screen.getByText('৳1,200.00')).toHaveClass('text-success');
    // …and it has no discount here, so nothing is struck through.
    expect(header.querySelector('.line-through')).toBeNull();
  });

  it('keeps the last product one column wide when the count is odd', async () => {
    // Three products: the third must not stretch across both columns.
    mocks.searchProducts.mockResolvedValue({
      ok: true,
      data: { rows: [summaryOf(product), summaryOf(secondProduct), summaryOf({ ...secondProduct, id: 'product-3', baseSku: 'DUFFEL-TWO' })], total: 3, page: 1, pageCount: 1 },
    });
    render(<OrderProductPicker {...pickerProps()} />);

    const grid = await screen.findByTestId('order-picker-mobile-grid');
    expect(grid).toHaveClass('columns-2');
    const cards = within(grid).getAllByTestId('order-picker-mobile-card');
    expect(cards).toHaveLength(3);
    // Every card is a plain column item: none carries a flex-grow rule that
    // would let a lone final card fill the row.
    for (const card of cards) {
      expect(card.getAttribute('style')).toBeNull();
      expect(card.className).not.toContain('flex-grow');
    }
    expect(cards[2]!.textContent).toContain('DUFFEL-TWO');
  });
});

describe('order product picker quantity controls', () => {
  it('keeps the selected-items quantity controls compact on mobile', async () => {
    render(<OrderProductPicker {...pickerProps(vi.fn(), [selectedLine])} />);
    const line = await screen.findByTestId('order-picker-selected-line');
    for (const name of ['Decrease TOTE-BLK-S', 'Increase TOTE-BLK-S', 'Remove TOTE-BLK-S']) {
      const button = within(line).getByRole('button', { name });
      expect(button.className).toContain('size-8');
      expect(button.className).toContain('min-h-8');
      expect(button.className).toContain('min-w-8');
    }
  });

  it('keeps the selected-items quantity controls compact on desktop', async () => {
    mocks.mobile = false;
    render(<OrderProductPicker {...pickerProps(vi.fn(), [selectedLine])} />);
    const line = await screen.findByTestId('order-picker-selected-line');
    for (const name of ['Decrease TOTE-BLK-S', 'Increase TOTE-BLK-S', 'Remove TOTE-BLK-S']) {
      const button = within(line).getByRole('button', { name });
      expect(button.className).toContain('size-8');
      expect(button.className).toContain('min-h-8');
      expect(button.className).toContain('min-w-8');
    }
  });
});

/*
 * §9 stale-state safety: availability figures are dropped the moment a
 * refresh starts (unknown while pending, never stale-as-current), Add is
 * blocked until a figure is KNOWN, switching store invalidates in-flight
 * responses, and a slow older response can never overwrite a newer one
 * for the same item.
 */
describe('order product picker availability freshness (§9)', () => {
  it('shows unknown while pending, blocks Add, and discards a late stale response after a store switch', async () => {
    const user = userEvent.setup();
    const onLinesChange = vi.fn();
    type PendingScopesCall = {
      input: { stockItemIds: string[]; storeId?: string };
      resolve: (value: unknown) => void;
    };
    const pending: PendingScopesCall[] = [];
    mocks.availability.mockImplementation(
      (input: PendingScopesCall['input']) =>
        new Promise((resolve) => {
          pending.push({ input, resolve });
        }),
    );
    const answer = (call: PendingScopesCall, figure: number) =>
      call.resolve({
        ok: true,
        data: Object.fromEntries((call.input.stockItemIds ?? []).map((id) => [id, { store: figure, visible: figure }])),
      });

    const props = pickerProps(onLinesChange);
    const view = render(<OrderProductPicker {...props} />);

    const card = await screen.findByTestId('order-picker-mobile-card');
    await user.click(within(card).getByTestId('order-picker-mobile-card-toggle'));
    await user.click(await screen.findByRole('button', { name: 'Choose Color: Black' }));
    await user.click(screen.getByRole('button', { name: 'Choose Size: Small' }));

    // First scopes fetch (store-1) is in flight: unknown, "Checking…".
    await waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(1));
    expect(await screen.findByText(/Checking/)).toBeInTheDocument();

    // Switch store before the first response lands. Figures must drop to
    // unknown immediately and Add must stay blocked while pending.
    view.rerender(<OrderProductPicker {...props} storeId="store-2" />);
    await waitFor(() => expect(pending.length).toBeGreaterThanOrEqual(2));
    expect(await screen.findByText(/Checking/)).toBeInTheDocument();
    // The store switch refetches the list, so re-query the live card node.
    // Add is blocked at the button while the figure is unknown — the disabled
    // state IS the block (the hook's toast guard stays as defense in depth).
    const liveCard = screen.getByTestId('order-picker-mobile-card');
    expect(within(liveCard).getByRole('button', { name: /Add/ })).toBeDisabled();
    expect(onLinesChange).not.toHaveBeenCalled();

    // The newer (store-2) response lands first with 7 available.
    const newer = pending[pending.length - 1]!;
    await act(async () => answer(newer, 7));
    expect(await screen.findByText(/In stock 7 \(7\)/)).toBeInTheDocument();

    // The stale store-1 response arrives late claiming 99 — it must never
    // overwrite the current store's figure.
    await act(async () => answer(pending[0]!, 99));
    await waitFor(() => expect(screen.getByText(/In stock 7 \(7\)/)).toBeInTheDocument());
    expect(screen.queryByText(/99/)).not.toBeInTheDocument();

    // With a known figure, Add works again.
    await user.click(within(screen.getByTestId('order-picker-mobile-card')).getByRole('button', { name: /Add/ }));
    expect(onLinesChange).toHaveBeenCalledWith([
      expect.objectContaining({ stockItemId: 'stock-1', quantity: 1 }),
    ]);
  });
});

/*
 * Successful-add feedback: every add through `addVariant` (the one funnel
 * both picker bodies share) confirms itself immediately — new line,
 * quantity increment, and increments of an already-short line alike. The
 * first click that discovers a shortfall warns INSTEAD of confirming (one
 * message per click); refusals keep their errors and never confirm.
 */
describe('order product picker add feedback', () => {
  type PickedLines = React.ComponentProps<typeof OrderProductPicker>['lines'];

  function StatefulPicker({ channel = 'OTHER' as const }: { channel?: 'OTHER' | 'IN_STORE' }) {
    const [lines, setLines] = React.useState<PickedLines>([]);
    return (
      <OrderProductPicker
        open
        onOpenChange={() => undefined}
        storeId="store-1"
        channel={channel}
        lines={lines}
        onLinesChange={(next) => setLines(next)}
        categories={[{ id: 'bags', name: 'Bags' }]}
        brands={[{ id: 'sample', name: 'Sample' }]}
      />
    );
  }

  function availabilityFigures(store: number) {
    mocks.availability.mockImplementation(async (input: { stockItemIds: string[] }) => ({
      ok: true,
      data: Object.fromEntries((input.stockItemIds ?? []).map((id) => [id, { store, visible: store }])),
    }));
  }

  async function addBlackSmallMobile(user: ReturnType<typeof userEvent.setup>) {
    const card = await screen.findByTestId('order-picker-mobile-card');
    if (card.getAttribute('data-expanded') !== 'true') {
      await user.click(within(card).getByTestId('order-picker-mobile-card-toggle'));
    }
    await user.click(await screen.findByRole('button', { name: 'Choose Color: Black' }));
    await user.click(screen.getByRole('button', { name: 'Choose Size: Small' }));
    await user.click(within(card).getByRole('button', { name: /Add/ }));
  }

  it('confirms a new line and every quantity increment on mobile', async () => {
    const user = userEvent.setup();
    render(<StatefulPicker />);

    await addBlackSmallMobile(user);
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
    expect(mocks.toastSuccess).toHaveBeenCalledWith('TOTE-BLK-S added.');
    expect(mocks.toastWarning).not.toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();

    await addBlackSmallMobile(user);
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(2);
    expect(mocks.toastSuccess).toHaveBeenLastCalledWith('TOTE-BLK-S quantity updated to 2.');

    await addBlackSmallMobile(user);
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(3);
    expect(mocks.toastSuccess).toHaveBeenLastCalledWith('TOTE-BLK-S quantity updated to 3.');
  });

  it('warns once on the first short online add, then confirms later increments', async () => {
    availabilityFigures(0);
    const user = userEvent.setup();
    render(<StatefulPicker />);

    await addBlackSmallMobile(user);
    expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
    expect(mocks.toastWarning.mock.calls[0]?.[0]).toContain('TOTE-BLK-S');
    expect(mocks.toastWarning.mock.calls[0]?.[0]).toContain('no stock at this store');
    // The warning replaces the confirmation for that click — no double toast.
    expect(mocks.toastSuccess).not.toHaveBeenCalled();

    await addBlackSmallMobile(user);
    expect(mocks.toastWarning).toHaveBeenCalledTimes(1);
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
    expect(mocks.toastSuccess).toHaveBeenCalledWith('TOTE-BLK-S quantity updated to 2.');
  });

  it('keeps the in-store over-availability refusal as an error with no success toast', async () => {
    availabilityFigures(1);
    const user = userEvent.setup();
    render(<StatefulPicker channel="IN_STORE" />);

    await addBlackSmallMobile(user);
    expect(mocks.toastSuccess).toHaveBeenCalledWith('TOTE-BLK-S added.');

    await addBlackSmallMobile(user);
    expect(mocks.toastError).toHaveBeenCalledWith('Only 1 of TOTE-BLK-S available at this store.');
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
  });

  it('confirms adds from the desktop picker body through the same shared path', async () => {
    mocks.mobile = false;
    const user = userEvent.setup();
    render(<StatefulPicker />);

    await user.click(await screen.findByTestId('order-picker-product-sku'));
    await user.click(await screen.findByRole('button', { name: 'Choose Color: Black' }));
    await user.click(screen.getByRole('button', { name: 'Choose Size: Small' }));
    await user.click(await screen.findByRole('button', { name: /^Add$/ }));

    expect(mocks.toastSuccess).toHaveBeenCalledTimes(1);
    expect(mocks.toastSuccess).toHaveBeenCalledWith('TOTE-BLK-S added.');
    expect(mocks.toastError).not.toHaveBeenCalled();
  });
});
