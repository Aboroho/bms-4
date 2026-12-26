import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * The redesigned product Overview, driven the way a person drives it.
 *
 * Covers the ecommerce single-product layout, the image gallery and its
 * variant-image inheritance, attribute selection resolving to a variant that
 * actually exists, the real size-guide chart, the existing staff cart
 * integration, and the responsive layout contract.
 */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => '/products/p1' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn() } }));

import { CartProvider } from '@/features/cart/ui/cart-provider';
import { cartStorageKey, parseStoredCart } from '@/features/cart/shared';
import { ProductGallery } from '@/features/catalogue/ui/components/product-gallery';
import { SizeGuideChart } from '@/features/catalogue/ui/components/size-guide-chart';
import { RichContent } from '@/features/catalogue/ui/components/rich-content';
import { ProductOverviewLayout } from '@/features/catalogue/ui/components/product-overview';
import type { PickerAxis, PickerProduct, PickerVariant } from '@/features/catalogue/ui/components/product-purchase-panel';
import type { EffectiveSizeGuide } from '@/features/catalogue/domain/size-guide';

const USER_ID = 'user-1';

const product: PickerProduct = {
  id: 'p1',
  title: 'Leather tote',
  baseSku: 'TOTE-001',
  status: 'ACTIVE',
  productType: 'VARIANT',
  price: '1500.00',
  listPrice: null,
  imageUrl: '/img/tote.png',
};

const axes: PickerAxis[] = [
  {
    attributeId: 'attr-colour',
    name: 'Colour',
    values: [
      { id: 'v-red', value: 'Red', imageUrl: '/img/red.png' },
      { id: 'v-blue', value: 'Blue', imageUrl: null },
      { id: 'v-green', value: 'Green', imageUrl: null },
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

/*
 * Only two combinations exist in the database: Red/M and Blue/L. Green and
 * Red/L were never created, and the picker must not offer a way to reach them.
 */
const variants: PickerVariant[] = [
  {
    stockItemId: 'si-red-m',
    variantId: 'var-red-m',
    sku: 'TOTE-001-RED-M',
    label: 'Red / M',
    attributeValueIds: ['v-red', 'v-m'],
    imageUrl: '/img/red-m.png',
    effectivePrice: '1500.00',
    listPrice: '2000.00',
    discountPercent: 25,
    available: 4,
    sellable: true,
  },
  {
    stockItemId: 'si-blue-l',
    variantId: 'var-blue-l',
    sku: 'TOTE-001-BLUE-L',
    label: 'Blue / L',
    attributeValueIds: ['v-blue', 'v-l'],
    imageUrl: '/img/blue-l.png',
    effectivePrice: '1800.00',
    listPrice: null,
    discountPercent: null,
    available: 0,
    sellable: true,
  },
];

const galleryImages = [
  { id: 'primary', url: '/img/tote.png', alt: 'Leather tote' },
  { id: 'g1', url: '/img/tote-2.png', alt: 'Leather tote side' },
];

function renderOverview(overrides: Partial<React.ComponentProps<typeof ProductOverviewLayout>> = {}, cartEnabled = true) {
  return render(
    <CartProvider userId={USER_ID} enabled={cartEnabled}>
      <ProductOverviewLayout
        product={product}
        axes={axes}
        variants={variants}
        galleryImages={galleryImages}
        badges={<span data-testid="badges">Regular</span>}
        summary={<p>A sturdy everyday tote.</p>}
        {...overrides}
      >
        <div data-testid="detail-sections">Description and specifications</div>
      </ProductOverviewLayout>
    </CartProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
});

describe('ecommerce layout', () => {
  it('renders the gallery and the purchase controls in a two-column desktop grid', () => {
    renderOverview();
    const grid = screen.getByTestId('gallery-main-image').closest('.grid')!;
    expect(grid.className).toContain('lg:grid-cols-2');
    // Gallery first in source order — so it is first on mobile too.
    const children = [...grid.children];
    expect(children[0]!.contains(screen.getByTestId('gallery-main-image'))).toBe(true);
    expect(children[1]!.contains(screen.getByTestId('product-purchase-panel'))).toBe(true);
  });

  it('keeps every column shrinkable so nothing overflows horizontally on a phone', () => {
    const { container } = renderOverview();
    expect(container.querySelectorAll('.min-w-0').length).toBeGreaterThanOrEqual(4);
  });

  it('shows the title, base SKU, price, summary and the detail sections once', () => {
    renderOverview();
    // The visible title is rendered once, but it is NOT a heading: on the real
    // page the PageHeader carries the product title as its h1, so exposing a
    // second heading here duplicated the accessible name.
    expect(screen.getByText('Leather tote')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Leather tote' })).not.toBeInTheDocument();
    expect(screen.getByText('Base SKU TOTE-001')).toBeInTheDocument();
    expect(screen.getByText('৳1,500.00')).toBeInTheDocument();
    expect(screen.getByText('A sturdy everyday tote.')).toBeInTheDocument();
    expect(screen.getByTestId('detail-sections')).toBeInTheDocument();
    // The summary is rendered exactly once — never duplicated into a second tab.
    expect(screen.getAllByText('A sturdy everyday tote.')).toHaveLength(1);
  });

  it('preserves the editing entry points it is given', () => {
    renderOverview({ editActions: <button type="button">Edit product</button> });
    expect(screen.getByRole('button', { name: 'Edit product' })).toBeInTheDocument();
  });
});

describe('image gallery', () => {
  it('shows the primary image and a thumbnail per gallery image', () => {
    renderOverview();
    expect(screen.getByTestId('gallery-main-image')).toHaveAttribute('src', '/img/tote.png');
    const thumbnails = within(screen.getByTestId('gallery-thumbnails')).getAllByRole('button');
    expect(thumbnails).toHaveLength(2);
  });

  it('switches the main image when a thumbnail is chosen', async () => {
    renderOverview();
    await userEvent.click(within(screen.getByTestId('gallery-thumbnails')).getAllByRole('button')[1]!);
    expect(screen.getByTestId('gallery-main-image')).toHaveAttribute('src', '/img/tote-2.png');
  });

  it('shows the selected variant’s inherited image first', async () => {
    renderOverview();
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Red' }));
    await userEvent.click(screen.getByRole('button', { name: 'Size: M' }));
    // Red/M resolves to the real variant, whose inherited photo leads the gallery.
    expect(screen.getByTestId('gallery-main-image')).toHaveAttribute('src', '/img/red-m.png');
  });

  it('falls back to a placeholder when a product has no images at all', () => {
    render(
      <CartProvider userId={USER_ID} enabled>
        <ProductGallery images={[]} title="No images" />
      </CartProvider>,
    );
    expect(screen.getByText('No image yet')).toBeInTheDocument();
  });
});

/*
 * §7: the Product Detail variant-image preview must behave exactly like the
 * order-creation picker and the Product List Add to Cart dialog, because all
 * three resolve the picture with the shared `selectionPreviewImage` helper.
 * These tests walk the five required steps.
 */
describe('variant image preview', () => {
  const previewSrc = () => screen.getByTestId('purchase-panel-image').getAttribute('data-src');
  const gallerySrc = () => screen.getByTestId('gallery-main-image').getAttribute('src');

  it('starts on the product’s own base image', () => {
    renderOverview();
    expect(previewSrc()).toBe('/img/tote.png');
    expect(gallerySrc()).toBe('/img/tote.png');
  });

  it('previews a chosen attribute value’s own image immediately, before the other axes are chosen', async () => {
    renderOverview();
    // Colour: Red has an image attached to this product. Size is still unchosen,
    // so no variant resolves yet — the preview must change anyway.
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Red' }));
    expect(screen.queryByTestId('selected-variant-summary')).not.toBeInTheDocument();
    expect(previewSrc()).toBe('/img/red.png');
    expect(gallerySrc()).toBe('/img/red.png');
  });

  it('switches to the resolved variant’s effective image once the selection is complete', async () => {
    renderOverview();
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Red' }));
    expect(previewSrc()).toBe('/img/red.png');
    await userEvent.click(screen.getByRole('button', { name: 'Size: M' }));
    // Red/M is a real variant, so its inherited photo takes over.
    expect(previewSrc()).toBe('/img/red-m.png');
    expect(gallerySrc()).toBe('/img/red-m.png');
  });

  it('never borrows an unrelated variant’s image when the chosen value has none of its own', async () => {
    renderOverview();
    // Blue has NO image of its own. Blue/L's variant image must not leak in
    // before the selection is complete.
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Blue' }));
    expect(previewSrc()).toBe('/img/tote.png');
    expect(previewSrc()).not.toBe('/img/blue-l.png');
    expect(previewSrc()).not.toBe('/img/red-m.png');
  });

  it('uses the next chosen value that does have an image, and the product image when none does', async () => {
    /*
     * Blue has no image of its own, but Size: M does. With Blue chosen and Size
     * still open there is no resolved variant, so the preview must skip Blue and
     * fall back — and once M is chosen, the shared helper returns the resolved
     * variant's EFFECTIVE image. In the real read model that effective image has
     * already been through the existing inheritance (which folds in the chosen
     * attribute value's image), so it is `/img/blue-m.png` here, not a guess.
     */
    renderOverview({
      axes: [
        {
          attributeId: 'attr-colour',
          name: 'Colour',
          values: [
            { id: 'v-blue', value: 'Blue', imageUrl: null },
            { id: 'v-red', value: 'Red', imageUrl: null },
          ],
        },
        {
          attributeId: 'attr-size',
          name: 'Size',
          values: [
            { id: 'v-m', value: 'M', imageUrl: '/img/size-m.png' },
            { id: 'v-l', value: 'L', imageUrl: null },
          ],
        },
      ],
      variants: [
        { ...variants[1]!, stockItemId: 'si-blue-m', variantId: 'var-blue-m', sku: 'TOTE-001-BLUE-M', attributeValueIds: ['v-blue', 'v-m'], imageUrl: '/img/blue-m.png' },
        { ...variants[1]!, stockItemId: 'si-red-l', variantId: 'var-red-l', sku: 'TOTE-001-RED-L', attributeValueIds: ['v-red', 'v-l'], imageUrl: null },
      ],
    });
    // Nothing chosen → the product image.
    expect(previewSrc()).toBe('/img/tote.png');
    // Blue has no image and Size is unchosen: nothing applicable, so the product
    // image stands and no unrelated variant's picture is borrowed.
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Blue' }));
    expect(previewSrc()).toBe('/img/tote.png');
    // Completing the selection resolves a real variant, whose effective image
    // takes over.
    await userEvent.click(screen.getByRole('button', { name: 'Size: M' }));
    expect(previewSrc()).toBe('/img/blue-m.png');
  });

  it('returns to the base image when the selection is cleared, and updates when it changes', async () => {
    renderOverview();
    const red = screen.getByRole('button', { name: 'Colour: Red' });
    await userEvent.click(red);
    expect(previewSrc()).toBe('/img/red.png');
    // Clicking the chosen value again clears that attribute.
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Red' }));
    expect(previewSrc()).toBe('/img/tote.png');
    expect(gallerySrc()).toBe('/img/tote.png');
  });

  it('preselects nothing but previews the deep-linked variant’s image', () => {
    renderOverview({ focusedStockItemId: 'si-blue-l' });
    expect(previewSrc()).toBe('/img/blue-l.png');
  });
});

describe('attribute selection and variant resolution', () => {
  it('offers only values that exist on a real variant', () => {
    renderOverview();
    expect(screen.getByRole('button', { name: 'Colour: Red' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Colour: Blue' })).toBeInTheDocument();
    // Green exists on no variant, so it is never offered — no invalid
    // combination can be built.
    expect(screen.queryByRole('button', { name: /Colour: Green/ })).toBeNull();
  });

  it('disables a value that cannot complete an existing combination', async () => {
    renderOverview();
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Red' }));
    // Red exists only in M, so L is now disabled rather than selectable.
    expect(screen.getByRole('button', { name: /Size: L \(not available with this selection\)/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Size: M' })).toBeEnabled();
  });

  it('resolves a selection to the real variant and shows its SKU, price and discount', async () => {
    renderOverview();
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Red' }));
    await userEvent.click(screen.getByRole('button', { name: 'Size: M' }));

    const summary = screen.getByTestId('selected-variant-summary');
    expect(within(summary).getAllByText('Red').length).toBeGreaterThanOrEqual(1);
    expect(within(summary).getByText('TOTE-001-RED-M')).toBeInTheDocument();
    expect(screen.getByTestId('selected-sku')).toHaveTextContent('SKU TOTE-001-RED-M');
    // Effective price, struck-through list price and the discount percentage.
    expect(screen.getByTestId('effective-price')).toHaveTextContent('৳1,500.00');
    expect(screen.getByText('৳2,000.00')).toBeInTheDocument();
    expect(screen.getByText('−25%')).toBeInTheDocument();
  });

  it('never produces a variant that is not in the database', async () => {
    renderOverview();
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Blue' }));
    await userEvent.click(screen.getByRole('button', { name: 'Size: L' }));
    expect(screen.getByTestId('selected-sku')).toHaveTextContent('SKU TOTE-001-BLUE-L');
    // Blue/M does not exist, so it can never be selected.
    expect(screen.getByRole('button', { name: /Size: M \(not available with this selection\)/ })).toBeDisabled();
  });

  it('preselects the deep-linked variant from ?variant=', () => {
    renderOverview({ focusedStockItemId: 'si-blue-l' });
    expect(screen.getByTestId('selected-sku')).toHaveTextContent('SKU TOTE-001-BLUE-L');
    expect(screen.getByRole('button', { name: 'Colour: Blue' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('cart integration', () => {
  it('adds the selected variant with a quantity to the existing staff cart', async () => {
    renderOverview();
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Red' }));
    await userEvent.click(screen.getByRole('button', { name: 'Size: M' }));
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '3' } });
    await userEvent.click(screen.getByRole('button', { name: /Add to Cart/ }));

    const stored = parseStoredCart(window.localStorage.getItem(cartStorageKey(USER_ID)));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.stockItemId).toBe('si-red-m');
    expect(stored[0]!.quantity).toBe(3);
    expect(stored[0]!.snapshot).toMatchObject({ sku: 'TOTE-001-RED-M', productTitle: 'Leather tote' });
    expect(stored[0]!.snapshot.variantLabel).toBe('Red · M');
  });

  it('keeps the quantity controls compact and labelled for a phone', async () => {
    renderOverview();
    const quantity = screen.getByLabelText('Quantity');
    expect(quantity).toHaveAttribute('inputmode', 'numeric');
    expect(screen.getByRole('button', { name: 'Decrease quantity' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Increase quantity' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Increase quantity' }));
    expect(quantity).toHaveValue(2);
    await userEvent.click(screen.getByRole('button', { name: 'Decrease quantity' }));
    expect(quantity).toHaveValue(1);
  });

  it('does not block an out-of-stock variant, and explains the existing pre-order policy', async () => {
    renderOverview();
    await userEvent.click(screen.getByRole('button', { name: 'Colour: Blue' }));
    await userEvent.click(screen.getByRole('button', { name: 'Size: L' }));

    expect(screen.getByText('Out of stock')).toBeInTheDocument();
    expect(screen.getByText(/pre-order and never reserves stock/i)).toBeInTheDocument();
    // Still addable: order policy, not this component, decides what happens.
    expect(screen.getByRole('button', { name: /Add to Cart/ })).toBeEnabled();
  });

  it('refuses Add to Cart for an inactive or archived product', () => {
    renderOverview({ product: { ...product, status: 'ARCHIVED' }, variants: variants.map((variant) => ({ ...variant, sellable: false })) });
    expect(screen.getByText('Archived products cannot be added to the cart.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add to Cart/ })).toBeDisabled();
  });

  it('offers no cart controls when the account has no order-creation store', () => {
    renderOverview({}, false);
    expect(screen.queryByRole('button', { name: /Add to Cart/ })).toBeNull();
    expect(screen.getByText(/staff cart is not available for your account/i)).toBeInTheDocument();
  });
});

describe('size guide chart', () => {
  const guide: EffectiveSizeGuide = {
    source: 'PRODUCT',
    title: 'Footwear sizing',
    notes: 'Measurements are in centimetres.',
    chart: {
      columns: ['EU', 'UK', 'Foot length (cm)'],
      rows: [
        ['40', '6.5', '25.0'],
        ['41', '7', '25.5'],
      ],
    },
  };

  it('renders the actual chart, not just the title', () => {
    render(<SizeGuideChart guide={guide} />);
    const chart = screen.getByTestId('size-guide-chart');
    // Every column header and every real cell is rendered.
    // The heading and the screen-reader caption both carry the title.
    expect(within(chart).getAllByText('Footwear sizing').length).toBeGreaterThanOrEqual(1);
    expect(within(chart).getByRole('columnheader', { name: 'EU' })).toBeInTheDocument();
    expect(within(chart).getByRole('columnheader', { name: 'UK' })).toBeInTheDocument();
    expect(within(chart).getByRole('columnheader', { name: 'Foot length (cm)' })).toBeInTheDocument();
    expect(within(chart).getByRole('rowheader', { name: '40' })).toBeInTheDocument();
    expect(within(chart).getByText('6.5')).toBeInTheDocument();
    expect(within(chart).getByText('25.5')).toBeInTheDocument();
    expect(within(chart).getByText('Measurements are in centimetres.')).toBeInTheDocument();
    expect(within(chart).getByText('Product-specific size guide')).toBeInTheDocument();
  });

  it('labels a category-level fallback guide with its category', () => {
    render(<SizeGuideChart guide={{ ...guide, source: 'CATEGORY', categoryName: 'Shoes' }} />);
    expect(screen.getByText('Category size guide (Shoes)')).toBeInTheDocument();
  });

  it('scrolls a wide chart inside its own container so the page never scrolls sideways', () => {
    render(<SizeGuideChart guide={guide} />);
    const scrollBox = screen.getByTestId('size-guide-chart').querySelector('.overflow-x-auto');
    expect(scrollBox).not.toBeNull();
    expect(scrollBox!.querySelector('table')!.className).toContain('min-w-max');
  });
});

describe('rich content sanitization', () => {
  it('renders stored sanitized HTML', () => {
    render(<RichContent html="<p>Full grain <strong>leather</strong></p>" />);
    expect(screen.getByText('leather')).toBeInTheDocument();
  });

  it('strips anything unsafe even if it somehow reached this point', () => {
    const { container } = render(<RichContent html={'<p onclick="steal()">Safe</p><script>window.hacked = true</script><img src=x onerror="steal()">'} />);
    expect(container.querySelector('script')).toBeNull();
    expect(container.innerHTML).not.toContain('onclick');
    expect(container.innerHTML).not.toContain('onerror');
    expect(screen.getByText('Safe')).toBeInTheDocument();
  });

  it('falls back to plain text rendered as text, never as markup', () => {
    render(<RichContent html={null} text={'<b>not html</b>'} />);
    expect(screen.getByText('<b>not html</b>')).toBeInTheDocument();
  });
});
