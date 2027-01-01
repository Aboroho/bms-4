import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, render, screen } from '@testing-library/react';

import { SelectExchangeDialog } from '@/features/returns/ui/components/exchange-dialogs';

/**
 * Exchange initiation (spec 10.1): the selection dialog hands the picked
 * quantities to the normal create form through the URL, which the /orders/new
 * page reads server-side (the authoritative per-store checks run there and in
 * the create action).
 */

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const lines = [
  { id: 'line-1', productTitle: 'Leather Bag', variantLabel: 'Brown', sku: 'BAG-BRN', imageUrl: null, eligible: 2 },
  { id: 'line-2', productTitle: 'Canvas Tote', variantLabel: null, sku: 'TOTE-NAT', imageUrl: null, eligible: 1 },
];

describe('SelectExchangeDialog', () => {
  it('navigates to the exchange creation page with the picked lines and quantities', async () => {
    const user = userEvent.setup();
    render(
      <SelectExchangeDialog
        orderId="order-1"
        orderCode="ORD-1"
        lines={lines}
        trigger={<button type="button">Select quantities</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Select quantities' }));
    await user.click(screen.getByRole('checkbox', { name: 'Exchange BAG-BRN' }));
    await user.click(screen.getByRole('checkbox', { name: 'Exchange TOTE-NAT' }));
    const qtyInput = screen.getByLabelText('Exchange quantity of BAG-BRN');
    await user.clear(qtyInput);
    await user.type(qtyInput, '2');
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await waitForNavigation();
    expect(push).toHaveBeenCalledTimes(1);
    const url = push.mock.calls[0]![0] as string;
    expect(url.startsWith('/orders/new?')).toBe(true);
    const params = new URLSearchParams(url.slice('/orders/new?'.length));
    expect(params.get('exchange')).toBe('order-1');
    // Quantities are clamped to the eligible count and joined lineId:qty.
    expect(params.get('selections')).toBe('line-1:2,line-2:1');
  });

  it('refuses to continue without at least one picked unit', async () => {
    const user = userEvent.setup();
    render(
      <SelectExchangeDialog
        orderId="order-1"
        orderCode="ORD-1"
        lines={lines}
        trigger={<button type="button">Select quantities</button>}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Select quantities' }));
    await user.click(screen.getByRole('button', { name: /Next/ }));
    expect(push).not.toHaveBeenCalled();
  });
});

async function waitForNavigation() {
  // router.push is synchronous once clicked; give React a tick to flush.
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let attempt = 0; attempt < 10 && push.mock.calls.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
