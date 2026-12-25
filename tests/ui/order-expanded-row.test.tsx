import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { OrderExpandedRow } from '@/features/orders/ui/components//order-expanded-row';
import type { OrderListCardRow } from '@/features/orders/server';

afterEach(() => cleanup());

function orderFixture(): OrderListCardRow {
  return {
    id: 'order-1',
    channel: 'WEBSITE',
    orderDate: new Date('2026-12-12T18:00:00.000Z'),
    createdByName: 'Asha Rahman',
    customerName: 'Mina Akter',
    customerPhone: '01700000000',
    customerAltPhone: '01800000000',
    deliveryAddress: 'House 12, Road 5',
    deliveryUpazila: 'Dhanmondi',
    deliveryDistrict: 'Dhaka',
    store: { name: 'Dhanmondi store' },
    refunds: [{ id: 'refund-1' }],
    lines: [{
      id: 'line-1',
      quantity: 2,
      productTitle: 'Leather travel bag',
      variantLabel: 'Black',
      sku: 'SKU-BAG-VERY-LONG-001',
      status: 'READY_TO_DISPATCH',
      unitPrice: '125.00',
      lineTotal: '250.00',
      stockItem: {
        imageUrl: 'https://example.test/item.png',
        product: { primaryImage: null },
      },
    }],
  } as unknown as OrderListCardRow;
}

describe('expanded order card details', () => {
  it('shows store/channel before line items on mobile and reverses the columns on desktop', () => {
    const { container } = render(<OrderExpandedRow order={orderFixture()} />);
    const grid = container.querySelector('[data-order-expanded-section]')?.parentElement;
    const storeChannel = container.querySelector('[data-order-expanded-section="store-channel"]');
    const lineItems = container.querySelector('[data-order-expanded-section="line-items"]');

    expect(grid).toHaveClass('grid-cols-1', 'xl:grid-cols-2');
    expect(grid?.firstElementChild).toBe(storeChannel);
    expect(grid?.children[1]).toBe(lineItems);
    expect(storeChannel).toHaveClass('order-1', 'xl:order-2');
    expect(lineItems).toHaveClass('order-2', 'xl:order-1');
    expect(screen.getByRole('region', { name: 'Store and Channel' })).toBeInTheDocument();
    expect(storeChannel?.querySelector('dl')).toHaveClass('grid-cols-2');
    expect(storeChannel?.querySelector('dl')?.children).toHaveLength(2);
    expect(screen.getByText('Store', { selector: 'dt' })).toBeVisible();
    expect(screen.getByText('Channel', { selector: 'dt' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Line items' })).toBeVisible();
  });

  it('keeps each line image, SKU, status, quantity, and price visible', () => {
    const { container } = render(<OrderExpandedRow order={orderFixture()} />);

    expect(container.querySelector('img')).toHaveAttribute('src', 'https://example.test/item.png');
    expect(screen.getByText('SKU-BAG-VERY-LONG-001')).toHaveClass('break-all');
    expect(screen.getByText('Ready to dispatch')).toBeVisible();
    expect(screen.getByText('2 × ৳125.00')).toBeVisible();
    expect(screen.getByText('৳250.00')).toBeVisible();
    expect(screen.getByText('Dhanmondi store')).toBeVisible();
    expect(screen.getByText('Website')).toBeVisible();
    expect(screen.queryByText('Mina Akter')).not.toBeInTheDocument();
    expect(screen.queryByText('Asha Rahman')).not.toBeInTheDocument();
    expect(screen.queryByText('House 12, Road 5, Dhanmondi, Dhaka')).not.toBeInTheDocument();
    expect(screen.queryByText('1 refund')).not.toBeInTheDocument();
    expect(container.querySelectorAll('a')).toHaveLength(0);
  });
});
