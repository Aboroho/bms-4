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

const routerMock = vi.hoisted(() => ({ push: vi.fn(), prefetch: vi.fn() }));
const responsive = vi.hoisted(() => ({ mobile: false }));
vi.mock('next/navigation', () => ({ useRouter: () => routerMock }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/shared/responsive-dialog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/shared/responsive-dialog')>();
  return { ...actual, useIsMobile: () => responsive.mobile };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  responsive.mobile = false;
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
    expect(routerMock.prefetch).toHaveBeenCalledTimes(1);
    expect(routerMock.push).toHaveBeenCalledTimes(1);
    // The prefetch seeds the exact search-params-keyed entry BEFORE the push —
    // the load-bearing fix for the silently-dropped aliased navigation.
    expect(routerMock.prefetch.mock.calls[0]![0]).toBe(routerMock.push.mock.calls[0]![0]);
    const url = routerMock.push.mock.calls[0]![0] as string;
    expect(url.startsWith('/orders/new?')).toBe(true);
    const params = new URLSearchParams(url.slice('/orders/new?'.length));
    expect(params.get('exchange')).toBe('order-1');
    // Quantities are clamped to the eligible count and joined lineId:qty.
    expect(params.get('selections')).toBe('line-1:2,line-2:1');
    // The dialog stays open with a pending Next while navigation runs; the
    // route change unmounts it when the form page arrives.
    const next = screen.getByRole('button', { name: /Next/ });
    expect(next).toBeDisabled();
    expect(next.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('checkbox', { name: 'Exchange BAG-BRN' })).toBeDisabled();
    // A second submit attempt cannot re-push.
    await user.click(next);
    expect(routerMock.push).toHaveBeenCalledTimes(1);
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
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(routerMock.prefetch).not.toHaveBeenCalled();
  });

  it('the mobile bottom-sheet footer submits the same form', async () => {
    responsive.mobile = true;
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
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await waitForNavigation();
    expect(routerMock.push).toHaveBeenCalledTimes(1);
    const url = routerMock.push.mock.calls[0]![0] as string;
    expect(url.startsWith('/orders/new?')).toBe(true);
    const params = new URLSearchParams(url.slice('/orders/new?'.length));
    expect(params.get('exchange')).toBe('order-1');
    expect(params.get('selections')).toBe('line-1:1');
  });
});

async function waitForNavigation() {
  // router.push is synchronous once clicked; give React a tick to flush.
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let attempt = 0; attempt < 10 && routerMock.push.mock.calls.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
