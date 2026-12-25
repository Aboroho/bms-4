import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  router: { refresh: vi.fn() },
  actions: {
    bookAll: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/orders/server/actions', () => ({
  bulkBookAllConfirmedAction: mocks.actions.bookAll,
}));

import { SendAllToCourier } from '@/features/orders/ui/components//send-all-to-courier';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('send all to courier', () => {
  it('renders nothing when there is nothing to send', () => {
    const { container } = render(<SendAllToCourier count={0} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('sends the whole confirmed queue with no filters or selection from the browser', async () => {
    const user = userEvent.setup();
    mocks.actions.bookAll.mockResolvedValue({
      ok: true,
      data: {
        updated: [
          { orderId: 'order-1', code: 'ORD-001' },
          { orderId: 'order-2', code: 'ORD-002' },
        ],
        failed: [],
        skipped: [],
      },
    });

    render(<SendAllToCourier count={2} />);
    await user.click(screen.getByRole('button', { name: 'Send all to courier (2)' }));
    await user.click(await screen.findByRole('button', { name: 'Book 2 orders' }));

    // The server resolves scope and candidates itself: nothing filter-shaped
    // is sent from the page.
    await waitFor(() => expect(mocks.actions.bookAll).toHaveBeenCalledWith({}));
    expect(await screen.findByText('2 booked')).toBeVisible();
    expect(mocks.router.refresh).toHaveBeenCalledOnce();
  });

  it('lists per-order failures without hiding the successes', async () => {
    const user = userEvent.setup();
    mocks.actions.bookAll.mockResolvedValue({
      ok: true,
      data: {
        updated: [{ orderId: 'order-1', code: 'ORD-001' }],
        failed: [{ orderId: 'order-2', code: 'ORD-002', reason: 'Address rejected by courier' }],
        skipped: [],
      },
    });

    render(<SendAllToCourier count={2} />);
    await user.click(screen.getByRole('button', { name: 'Send all to courier (2)' }));
    await user.click(await screen.findByRole('button', { name: 'Book 2 orders' }));

    expect(await screen.findByText('1 booked')).toBeVisible();
    expect(screen.getByText('1 could not be booked')).toBeVisible();
    expect(screen.getByText('ORD-002')).toBeVisible();
    expect(screen.getByText('Address rejected by courier')).toBeVisible();
  });
});
