import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  router: { refresh: vi.fn() },
  actions: {
    bookCourier: vi.fn(),
    changeStatus: vi.fn(),
    previewStatus: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/orders/actions', () => ({
  bulkCourierBookingAction: mocks.actions.bookCourier,
  bulkOrderStatusAction: mocks.actions.changeStatus,
  previewBulkStatusAction: mocks.actions.previewStatus,
}));

import { OrderBulkBar } from '@/features/orders/components/order-bulk-bar';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('order bulk bar', () => {
  it('keeps the administrator override available when a selection has no permitted normal target', async () => {
    const user = userEvent.setup();
    mocks.actions.previewStatus.mockResolvedValue({
      ok: true,
      data: {
        reachable: [],
        eligible: [{ orderId: 'order-1', code: 'ORD-001', from: 'DELIVERED' }],
        blocked: [],
        unitsToReserve: 0,
        unitsToRelease: 0,
        unitsToDispatch: 0,
        courierCalls: 0,
      },
    });

    render(
      <>
        <input type="checkbox" data-bulk-form="orders-bulk" value="order-1" aria-label="Select ORD-001" />
        <OrderBulkBar
          orderIds={['order-1']}
          currentStatuses={{ 'order-1': 'DELIVERED' }}
          canBookCourier={false}
          canChangeStatus
          canOverride
          allowedTargets={[]}
          activeStatusLabel="Delivered"
        />
      </>,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-001' }));
    await user.click(screen.getByRole('button', { name: 'Change Status' }));

    const targetStatus = screen.getByRole('combobox', { name: 'Target status' });
    await user.click(targetStatus);
    expect(screen.getByRole('option', { name: 'No permitted status is available for this selection' })).toHaveAttribute('aria-disabled', 'true');
    await user.click(screen.getByRole('option', { name: 'Any status (administrator override)' }));

    const overrideTarget = screen.getByRole('combobox', { name: 'Override target' });
    await user.click(overrideTarget);
    await user.click(screen.getByRole('option', { name: 'Packaged' }));

    await waitFor(() => expect(mocks.actions.previewStatus).toHaveBeenCalledWith({
      orderIds: ['order-1'],
      target: 'PACKAGED',
      override: true,
    }));
    expect(screen.getByPlaceholderText('Required — stored on every updated order')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply to 1 eligible order' })).toBeDisabled();

    await user.type(screen.getByLabelText('Reason *'), 'Correcting a historic status');
    expect(screen.getByRole('button', { name: 'Apply to 1 eligible order' })).toBeEnabled();
  });
});
