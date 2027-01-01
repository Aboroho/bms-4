import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }) }));
vi.mock('@/features/catalogue/server/actions', () => ({ createProductAction: vi.fn(), updateProductAction: vi.fn() }));
vi.mock('@/features/catalogue/ui/drafts/product-draft-store', () => ({ saveProductDraft: vi.fn(), deleteProductDraft: vi.fn() }));

import { ProductForm } from '@/features/catalogue/ui/components/product-form';

const attributes = [
  { id: 'attr-colour', name: 'Colour', supportsImages: true, values: [{ id: 'v-black', value: 'Black' }, { id: 'v-navy', value: 'Navy' }] },
  { id: 'attr-material', name: 'Material', supportsImages: true, values: [{ id: 'v-leather', value: 'Leather' }] },
  { id: 'attr-size', name: 'Size', supportsImages: false, values: [{ id: 'v-m', value: 'M' }] },
];

function variantFor(valueId: string, sku: string) {
  return {
    key: `k-${valueId}`,
    id: `v-${valueId}`,
    sku,
    barcode: null,
    hasBarcode: false,
    hidden: false,
    label: 'X',
    attributeValueIds: { 'attr-colour': valueId },
    sellingPrice: '',
    discountPrice: '',
    discountDisabled: false,
    lowStockThreshold: '',
    cost: '',
    isActive: true,
  };
}

function baseInitial(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    version: 1,
    title: 'Bag',
    baseSku: 'BAG-1',
    productType: 'VARIANT' as const,
    categoryId: 'c1',
    brandId: '',
    description: '',
    sellingPrice: '100',
    discountPrice: '',
    lowStockThreshold: '',
    isFeatured: false,
    seoTitle: '',
    seoDescription: '',
    attributeIds: ['attr-colour'],
    attributeValueSelection: { 'attr-colour': ['v-black'] },
    variants: [variantFor('v-black', 'BAG-1-BLACK')],
    images: [],
    canEditCost: false,
    canCreate: false,
    canManageAttributes: false,
    canManageSizeGuide: false,
    ...overrides,
  };
}

/** The "Attribute images" block itself, found through its heading. */
function attributeImagesSection() {
  const heading = screen.getByText('Attribute images');
  return heading.closest('div')!.parentElement!;
}

describe('product form attribute images section', () => {
  it('edit: shows only the selected, image-capable attributes and restores their saved photos', () => {
    render(
      <ProductForm
        initial={baseInitial({
          attributeIds: ['attr-colour', 'attr-material'],
          attributeImages: { 'v-black': '/media/black.jpg' },
        })}
        categories={[{ id: 'c1', name: 'Bags', parentId: null }]}
        brands={[]}
        attributes={attributes}
      />,
    );

    const section = attributeImagesSection();
    // Selected + supportsImages: Colour values and Material value are present…
    expect(within(section).getByText('Black')).toBeInTheDocument();
    expect(within(section).getByText('Navy')).toBeInTheDocument();
    expect(within(section).getByText('Leather')).toBeInTheDocument();
    // …Size is selected nowhere and does not support images: fully absent.
    expect(within(section).queryByText('Size')).toBeNull();
    expect(within(section).queryByText('M')).toBeNull();

    // The saved attribute photo is restored into the picker for its value.
    const restored = within(section).getByRole('img', { name: 'Selected colour black' });
    expect(restored).toHaveAttribute('src', '/media/black.jpg');
  });

  it('deselecting an attribute removes its block without corrupting the saved config', async () => {
    const user = userEvent.setup();
    render(
      <ProductForm
        initial={baseInitial({
          attributeIds: ['attr-colour', 'attr-material'],
          attributeImages: { 'v-black': '/media/black.jpg' },
        })}
        categories={[{ id: 'c1', name: 'Bags', parentId: null }]}
        brands={[]}
        attributes={attributes}
      />,
    );

    // Toggle Colour off via its selection chip.
    await user.click(screen.getByRole('button', { name: 'Colour', pressed: true }));
    const section = attributeImagesSection();
    expect(within(section).queryByText('Black')).toBeNull();
    expect(within(section).queryByText('Navy')).toBeNull();
    // The other image-capable attribute is untouched.
    expect(within(section).getByText('Leather')).toBeInTheDocument();

    // Re-selecting Colour brings the block back WITH its earlier photo: the
    // deselection must not have wiped the stored attribute image.
    await user.click(screen.getByRole('button', { name: 'Colour', pressed: false }));
    const restored = within(attributeImagesSection()).getByRole('img', { name: 'Selected colour black' });
    expect(restored).toHaveAttribute('src', '/media/black.jpg');
  });

  it('new product with no image-capable attribute selected hides the whole section', () => {
    render(
      <ProductForm
        initial={baseInitial({
          title: 'New Bag',
          baseSku: 'BAG-NEW',
          attributeIds: ['attr-size'],
          attributeValueSelection: { 'attr-size': ['v-m'] },
          variants: [],
        })}
        categories={[{ id: 'c1', name: 'Bags', parentId: null }]}
        brands={[]}
        attributes={attributes}
      />,
    );
    expect(screen.queryByText('Attribute images')).toBeNull();
  });
});
