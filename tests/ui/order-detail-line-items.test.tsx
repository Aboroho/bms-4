import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { Tabs } from '@/components/ui/tabs';
import { OrderDetailLineItemsTab } from '@/features/orders/ui/components/order-detail-line-items-tab';
import type { OrderDetailTabProps } from '@/features/orders/ui/components/order-detail-tab-props';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));
vi.mock('@/features/orders/server/actions', () => ({ updateOrderAction: vi.fn(), changeOrderStatusAction: vi.fn() }));
vi.mock('@/features/orders/ui/components//order-product-picker', () => ({ OrderProductPicker: () => null }));

afterEach(() => cleanup());

/** The tab renders inside the detail page's tabs context. */
function renderTab(props: OrderDetailTabProps) {
  return render(
    <Tabs value="line-items">
      <OrderDetailLineItemsTab {...props} />
    </Tabs>,
  );
}

function tabProps() {
  return {
    order: {
      id: 'order-1',
      version: 3,
      storeId: 'store-1',
      channel: 'FACEBOOK',
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      collections: [],
      customerName: 'Rahima Begum',
      customerPhone: '01711223344',
      customerAltPhone: null,
      deliveryAddress: 'House 12',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      internalNote: null,
      courierNote: null,
      lines: [
        {
          id: 'line-1',
          sku: 'SHOE-RED-42',
          variantLabel: 'Red · 42',
          status: 'DELIVERED',
          imageUrl: 'https://example.test/shoe.jpg',
          quantity: 2,
          unitPrice: '1000.00',
          lineTotal: '1800.00',
          splitFromPosition: 3,
        },
        {
          id: 'line-2',
          sku: 'BAG-BLK-01',
          variantLabel: null,
          status: 'PENDING',
          imageUrl: null,
          quantity: 1,
          unitPrice: '500.00',
          lineTotal: '500.00',
          splitFromPosition: null,
        },
      ],
    },
    requiresEditReason: false,
    canEditLineItems: false,
    catalogueOptions: { categories: [], brands: [] },
    orderEditorLines: [],
    exchangeRelationshipBlocks: [
      {
        key: 'prev-1',
        left: {
          code: 'ORD-OLD',
          href: '/orders/old',
          status: 'EXCHANGED',
          isCurrent: false,
          roleLabel: 'Original order',
          itemLabel: 'Items selected for exchange',
          items: [{ sku: 'SHOE-RED-42', quantity: 1 }],
        },
        right: {
          code: 'ORD-NEW',
          href: '/orders/new',
          status: 'PENDING',
          isCurrent: true,
          roleLabel: 'Current order (replacement)',
          itemLabel: 'Exchange counterpart items',
          items: [{ sku: 'BAG-BLK-01', quantity: 1 }],
        },
      },
    ],
    activityTimeline: [],
  } as unknown as OrderDetailTabProps;
}

describe('order detail inline line items', () => {
  it('shows each line as a product-info section plus a full-width three-column values row', () => {
    renderTab(tabProps());

    // Line 1: product info keeps image, SKU, variant, line status, split info.
    const shoeSku = screen.getAllByText('SHOE-RED-42')[0]!;
    expect(shoeSku).toBeInTheDocument();
    expect(screen.getByText('Red · 42')).toBeInTheDocument();
    expect(screen.getByText('Split from line 3')).toBeInTheDocument();
    // Values: one full-width row of three even columns per line.
    const shoeLine = shoeSku.closest('.rounded-xl') as HTMLElement;
    expect(shoeLine.querySelector('img')).toHaveAttribute('src', 'https://example.test/shoe.jpg');
    // The image fallback stays for the line without an image.
    const bagLine = screen.getAllByText('BAG-BLK-01')[0]!.closest('.rounded-xl') as HTMLElement;
    expect(bagLine.querySelector('img')).not.toBeInTheDocument();
    const values = shoeLine.querySelector('dl') as HTMLElement;
    expect(values.className).toContain('grid-cols-3');
    expect(values.parentElement).toBe(shoeLine);
    const columns = within(values).getAllByText(/^(Unit price|Quantity|Total)$/);
    expect(columns).toHaveLength(3);
    // Actual (discounted) figures: 1800 / 2 = 900 per unit.
    expect(values.textContent).toContain('৳900.00');
    expect(values.textContent).toContain('৳1,800.00');
    expect(values.textContent).toContain('2');

    // The old parenthetical label wording is gone; price values are unchanged.
    expect(screen.queryByText(/after line discount/)).not.toBeInTheDocument();
  });

  it('drops the redundant Exchange relationship helper but keeps the relationship data', () => {
    renderTab(tabProps());

    expect(screen.getByText('Exchange relationship')).toBeInTheDocument();
    expect(screen.queryByText(/Linked exchange transactions/)).not.toBeInTheDocument();
    expect(screen.getByText('ORD-OLD')).toBeInTheDocument();
    expect(screen.getByText('ORD-NEW')).toBeInTheDocument();
  });
});
