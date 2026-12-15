import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { receiveAction, refreshRouter } = vi.hoisted(() => ({
  receiveAction: vi.fn(),
  refreshRouter: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: refreshRouter }) }));
vi.mock('@/features/returns/actions', () => ({ receiveExchangeGoodsAction: receiveAction }));

import { ExchangePanel } from '@/features/returns/components/exchange-panel';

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

afterEach(() => cleanup());
beforeEach(() => {
  receiveAction.mockReset();
  refreshRouter.mockReset();
  receiveAction.mockResolvedValue({ ok: true, data: { orderId: 'original-order-1', units: 1 } });
});

describe('exchange panel receipt action', () => {
  it('requires explicit physical receipt confirmation and calls the linked exchange action', async () => {
    render(
      <ExchangePanel
        orderId="original-order-1"
        orderCode="ORD-ORIGINAL-1"
        lines={[]}
        canStartExchange={false}
        pendingReceipts={pendingReceipts}
        canReceiveExchange
      />,
    );

    expect(screen.getByText('Original goods awaiting receipt')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Receive original goods' }));
    expect(await screen.findByText(/Replacement delivery does not close this step/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Confirm physical receipt' }));

    await waitFor(() => expect(receiveAction).toHaveBeenCalledWith(expect.objectContaining({
      exchangeLinkId: 'exchange-link-1',
      storeId: 'store-1',
      note: null,
      idempotencyKey: expect.stringMatching(/^exchange-receipt-exchange-link-1-/),
    })));
    await waitFor(() => expect(refreshRouter).toHaveBeenCalled());
  });

  it('shows pending original goods but withholds the receipt action without permission', () => {
    render(
      <ExchangePanel
        orderId="original-order-1"
        orderCode="ORD-ORIGINAL-1"
        lines={[]}
        canStartExchange={false}
        pendingReceipts={pendingReceipts}
        canReceiveExchange={false}
      />,
    );

    expect(screen.getByText('Original goods awaiting receipt')).toBeInTheDocument();
    expect(screen.getByText('Exchanges manage permission required')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Receive original goods' })).not.toBeInTheDocument();
  });
});
