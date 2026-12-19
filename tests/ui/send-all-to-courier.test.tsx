import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  router: { refresh: vi.fn() },
  actions: {
    bookAll: vi.fn(),
    candidates: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/orders/server/actions', () => ({
  bulkBookAllConfirmedAction: mocks.actions.bookAll,
  bulkCourierBookingCandidatesAction: mocks.actions.candidates,
}));

import { SendAllToCourier } from '@/features/orders/ui/components//send-all-to-courier';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('send all to courier', () => {
  it('lists eligible orders and collects one demo consignment ID per order', async () => {
    const user = userEvent.setup();
    mocks.actions.candidates.mockResolvedValue({
      ok: true,
      data: [
        { id: 'order-1', code: 'ORD-001' },
        { id: 'order-2', code: 'ORD-002' },
      ],
    });
    mocks.actions.bookAll.mockResolvedValue({
      ok: true,
      data: {
        updated: [
          { orderId: 'order-1', code: 'ORD-001' },
          { orderId: 'order-2', code: 'ORD-002' },
        ],
        failed: [],
      },
    });

    render(<SendAllToCourier count={2} filterQ="alice" district="Dhaka" demoCourierActive />);
    await user.click(screen.getByRole('button', { name: 'Send all to courier (2)' }));

    const firstId = await screen.findByRole('textbox', { name: 'Courier consignment ID for ORD-001' });
    const secondId = screen.getByRole('textbox', { name: 'Courier consignment ID for ORD-002' });
    expect(screen.getByText('ORD-001')).toBeVisible();
    expect(screen.getByText('ORD-002')).toBeVisible();

    await user.type(firstId, 'CN-ORD-001');
    await user.type(secondId, 'CN-ORD-002');
    await user.click(screen.getByRole('button', { name: 'Book 2 orders' }));

    await waitFor(() => expect(mocks.actions.bookAll).toHaveBeenCalledWith({
      filterQ: 'alice',
      district: 'Dhaka',
      limit: 2,
      orderIds: ['order-1', 'order-2'],
      consignmentIds: { 'order-1': 'CN-ORD-001', 'order-2': 'CN-ORD-002' },
    }));
    expect(await screen.findByText('2 booked')).toBeVisible();
    expect(mocks.router.refresh).toHaveBeenCalledOnce();
  });
});
