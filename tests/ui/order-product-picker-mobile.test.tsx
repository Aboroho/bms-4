import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  mobile: true,
  searchProducts: vi.fn(),
  availability: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}));

vi.mock('@/components/shared/responsive-dialog', () => ({ useIsMobile: () => mocks.mobile }));
vi.mock('@/features/orders/server/picker.actions', () => ({
  searchOrderProductsAction: (...args: unknown[]) => mocks.searchProducts(...args),
  orderPickerAvailabilityAction: (...args: unknown[]) => mocks.availability(...args),
}));
vi.mock('sonner', () => ({ toast: { error: mocks.toastError, warning: mocks.toastWarning } }));

import { OrderProductPicker } from '@/features/orders/ui/components//order-product-picker';

const color = {
  attributeId: 'color',
  name: 'Color',
  values: [
    { id: 'black', value: 'Black' },
    { id: 'tan', value: 'Tan' },
  ],
};
const size = {
  attributeId: 'size',
  name: 'Size',
  values: [
    { id: 'small', value: 'Small' },
    { id: 'large', value: 'Large' },
  ],
};
const material = {
  attributeId: 'material',
  name: 'Material',
  values: [{ id: 'leather', value: 'Full-grain leather' }],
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

function pickerProps(onLinesChange = vi.fn()) {
  return {
    open: true,
    onOpenChange: vi.fn(),
    storeId: 'store-1',
    channel: 'OTHER' as const,
    lines: [],
    onLinesChange,
    categories: [{ id: 'bags', name: 'Bags' }],
    brands: [{ id: 'sample', name: 'Sample' }],
  };
}

beforeEach(() => {
  mocks.mobile = true;
  mocks.searchProducts.mockReset();
  mocks.availability.mockReset();
  mocks.toastError.mockReset();
  mocks.toastWarning.mockReset();
  mocks.searchProducts.mockResolvedValue({ ok: true, data: { rows: [product], total: 1, page: 1, pageCount: 1 } });
  mocks.availability.mockResolvedValue({ ok: true, data: {} });
});

afterEach(() => cleanup());

describe('order product picker responsive layout', () => {
  it('puts the title, SKU search and card list in one scroll area with only footer actions pinned', async () => {
    render(<OrderProductPicker {...pickerProps()} />);

    const title = await screen.findByRole('heading', { name: 'Add Product' });
    expect(title).toBeInTheDocument();
    expect(screen.queryByText(/Choose a product, pick one value per attribute/)).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search products by SKU' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Filter by category' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Filter by brand' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Filter by availability' })).not.toBeInTheDocument();

    const scrollArea = screen.getByTestId('order-picker-mobile-scroll');
    expect(scrollArea).toContainElement(title);
    expect(scrollArea).toContainElement(screen.getByRole('textbox', { name: 'Search products by SKU' }));
    expect(scrollArea).toContainElement(await screen.findByTestId('order-picker-mobile-grid'));
    expect(scrollArea).toHaveClass('overflow-y-auto');
    expect(scrollArea.querySelectorAll('.overflow-y-auto')).toHaveLength(0);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('overflow-hidden');
    expect(dialog).not.toHaveClass('overflow-y-auto');
    expect(dialog.querySelectorAll('.sticky')).toHaveLength(1);
    expect(screen.getByTestId('order-picker-mobile-actions')).toHaveClass('sticky', 'bottom-0');

    const grid = screen.getByTestId('order-picker-mobile-grid');
    expect(grid).toHaveClass('flex', 'flex-wrap');
    const card = within(grid).getByTestId('order-picker-mobile-card');
    expect(card.getAttribute('style')).toContain('flex: 1 1 8.25rem');
    expect(card.getAttribute('style')).toContain('min-width: min(100%, 8.25rem)');
    expect(within(card).getByRole('img', { name: 'Everyday Tote product image' })).toBeInTheDocument();
    expect(within(card).getByText('TOTE-BASE')).toHaveClass('font-semibold');
    expect(within(card).getByText('Price')).toBeInTheDocument();
    expect(within(card).getByText('Color')).toBeInTheDocument();
    expect(within(card).getByText('Size')).toBeInTheDocument();
    expect(within(card).getByText('Material')).toBeInTheDocument();
    expect(within(card).getByText('Full-grain leather')).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /Add/ })).toBeDisabled();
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
        skuOnly: false,
        categoryId: '',
        brandId: '',
        availability: '',
        storeId: 'store-1',
      }));
    });
  });

  it('searches active SKUs only on mobile and keeps variant selection/add behaviour', async () => {
    const user = userEvent.setup();
    const onLinesChange = vi.fn();
    render(<OrderProductPicker {...pickerProps(onLinesChange)} />);

    const search = await screen.findByRole('textbox', { name: 'Search products by SKU' });
    await user.type(search, 'TOTE-BLK');
    await waitFor(() => {
      expect(mocks.searchProducts).toHaveBeenCalledWith(expect.objectContaining({
        q: 'TOTE-BLK',
        skuOnly: true,
        categoryId: '',
        brandId: '',
        availability: '',
        storeId: 'store-1',
      }));
    });

    await user.click(screen.getByRole('button', { name: 'Choose Color: Black' }));
    await user.click(screen.getByRole('button', { name: 'Choose Size: Small' }));
    const card = screen.getByTestId('order-picker-mobile-card');
    await user.click(within(card).getByRole('button', { name: /Add/ }));

    expect(onLinesChange).toHaveBeenCalledWith([
      expect.objectContaining({
        variantId: 'variant-black-small',
        stockItemId: 'stock-1',
        sku: 'TOTE-BLK-S',
        productTitle: 'Everyday Tote',
        chips: ['Black', 'Small'],
        quantity: 1,
      }),
    ]);
  });
});
