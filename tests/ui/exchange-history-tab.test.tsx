import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ExchangeHistoryTab } from '@/features/returns/ui/components//exchange-history-tab';

afterEach(() => cleanup());

const createdOrder = {
  id: 'replacement-order-1',
  code: 'ORD-EXCHANGE-1',
  status: 'CONFIRMED',
  lines: [{
    id: 'exchange-link-1',
    sku: 'CANVAS-BLK-42',
    quantity: 1,
    linkStatus: 'PROCESSING',
    sourceLineStatus: 'EXCHANGE_PROCESSING',
    received: 0,
    restocked: 0,
    damaged: 0,
    outstanding: 1,
  }],
  exchangeItems: [
    {
      id: 'replacement-line-1',
      sku: 'LEATHER-BRN-42',
      productTitle: 'Leather boot',
      variantLabel: 'Brown · 42',
      quantity: 1,
      unitPrice: '2450.00',
      lineTotal: '2450.00',
    },
    {
      id: 'replacement-line-2',
      sku: 'LEATHER-BRN-43',
      productTitle: 'Leather boot',
      variantLabel: 'Brown · 43',
      quantity: 2,
      unitPrice: '2450.00',
      lineTotal: '4900.00',
    },
  ],
};

describe('exchange history tab', () => {
  it('lists the exchange items by SKU at the price they were sold for', () => {
    render(<ExchangeHistoryTab previousOrder={null} createdOrders={[createdOrder]} />);

    expect(screen.getByText('Exchange items')).toBeInTheDocument();
    // SKU is the identifier — no product titles or variant descriptions here.
    expect(screen.getByText('LEATHER-BRN-42')).toBeInTheDocument();
    expect(screen.getByText('LEATHER-BRN-43')).toBeInTheDocument();
    expect(screen.queryByText(/Leather boot/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Brown · 42/)).not.toBeInTheDocument();
    // Unit prices, and the line total when more than one unit was sold.
    expect(screen.getAllByText(/৳2,450\.00 each/).length).toBe(2);
    expect(screen.getByText(/2 = ৳4,900\.00/)).toBeInTheDocument();
    // The returned item's line stays a separate, quantity-only summary with
    // its own line status — and no link-lifecycle badge.
    expect(screen.getByText('CANVAS-BLK-42')).toBeInTheDocument();
    expect(screen.queryByText(/^link /)).not.toBeInTheDocument();
  });

  it('omits the price block for a previous order and for children without priced items', () => {
    render(
      <ExchangeHistoryTab
        previousOrder={{ id: 'original-1', code: 'ORD-ORIGINAL-1', status: 'EXCHANGED', lines: [] }}
        createdOrders={[{ id: 'child-1', code: 'ORD-CHILD-1', status: 'CANCELLED', lines: [], exchangeItems: [] }]}
      />,
    );
    expect(screen.queryByText('Exchange items')).not.toBeInTheDocument();
  });
});
