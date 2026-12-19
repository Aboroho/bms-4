import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ExchangePanel } from '@/features/returns/ui/components//exchange-panel';

afterEach(() => cleanup());

const pendingReceipts = [{
  id: 'exchange-link-1',
  exchangeOrderCode: 'ORD-EXCHANGE-1',
  productTitle: 'Canvas shoe',
  variantLabel: 'Black · 42',
  sku: 'CANVAS-BLK-42',
  quantity: 1,
  storeId: 'store-1',
  storeName: 'Main store',
}];

describe('exchange panel receipt summary', () => {
  it('shows pending original goods and points staff to Return & Delivery for receipt', () => {
    render(
      <ExchangePanel
        orderId="original-order-1"
        orderCode="ORD-ORIGINAL-1"
        lines={[]}
        canStartExchange={false}
        pendingReceipts={pendingReceipts}
      />,
    );

    expect(screen.getByText('Original goods awaiting receipt')).toBeInTheDocument();
    expect(screen.getByText('Receive in Return & Delivery')).toBeInTheDocument();
    expect(screen.getByText(/Replacement delivery does not close this step/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Receive original goods' })).not.toBeInTheDocument();
  });
});
