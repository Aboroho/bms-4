import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { receiveAction, refreshRouter, changeLineAction } = vi.hoisted(() => ({
  receiveAction: vi.fn(),
  refreshRouter: vi.fn(),
  changeLineAction: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: refreshRouter }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/features/returns/server/actions', () => ({ receiveExchangeGoodsAction: receiveAction }));
vi.mock('@/features/orders/server/actions', () => ({ changeOrderLineAllocationAction: changeLineAction }));

import { LineOutcomesPanel } from '@/features/orders/ui/components//line-outcomes-panel';

const exchangeReceipt = {
  exchangeLinkId: 'exchange-link-1',
  exchangeOrderCode: 'ORD-EXCHANGE-1',
  productTitle: 'Canvas shoe',
  variantLabel: 'Black · 42',
  sku: 'CANVAS-BLK-42',
  quantity: 1,
  storeId: 'store-1',
  storeName: 'Main store',
  canReceive: true,
};

const allocations = [{
  id: 'original-line-1',
  sku: 'CANVAS-BLK-42',
  variantLabel: 'Black · 42',
  imageUrl: null,
  quantity: 1,
  availableQuantity: 1,
  availableByTarget: { EXCHANGED: 1 },
  status: 'EXCHANGE_PROCESSING',
  history: [],
  exchangeReceipt,
}];

afterEach(() => cleanup());
beforeEach(() => {
  receiveAction.mockReset();
  refreshRouter.mockReset();
  changeLineAction.mockReset();
  receiveAction.mockResolvedValue({ ok: true, data: { orderId: 'original-order-1', units: 1 } });
});

describe('Return & Delivery exchange receipt', () => {
  it('requires physical receipt confirmation and calls the linked exchange action', async () => {
    render(
      <LineOutcomesPanel
        orderId="original-order-1"
        version={4}
        allocations={allocations}
        canRecordDelivery
        canStartReturn
        canReceiveReturn
        stores={[{ id: 'store-1', name: 'Main store' }]}
        defaultStoreId="store-1"
      />,
    );

    expect(screen.getByText('Original goods awaiting receipt')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Receive original goods' }));
    expect(await screen.findByText(/Confirm that Canvas shoe/)).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Confirm physical receipt' }));

    await waitFor(() => expect(receiveAction).toHaveBeenCalledWith(expect.objectContaining({
      exchangeLinkId: 'exchange-link-1',
      storeId: 'store-1',
      note: null,
      idempotencyKey: expect.stringMatching(/^exchange-receipt-exchange-link-1-/),
    })));
    await waitFor(() => expect(refreshRouter).toHaveBeenCalled());
    expect(changeLineAction).not.toHaveBeenCalled();
  });

  it('keeps the receipt button hidden without exchange authorization', () => {
    render(
      <LineOutcomesPanel
        orderId="original-order-1"
        version={4}
        allocations={[{ ...allocations[0]!, exchangeReceipt: { ...exchangeReceipt, canReceive: false } }]}
        canRecordDelivery
        canStartReturn
        canReceiveReturn
        stores={[{ id: 'store-1', name: 'Main store' }]}
        defaultStoreId="store-1"
      />,
    );

    expect(screen.getByText('Exchange permission and receiving-store access required')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Receive original goods' })).not.toBeInTheDocument();
  });
});
