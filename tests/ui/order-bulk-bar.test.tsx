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
vi.mock('@/features/orders/server/actions', () => ({
  bulkCourierBookingAction: mocks.actions.bookCourier,
  bulkOrderStatusAction: mocks.actions.changeStatus,
  previewBulkStatusAction: mocks.actions.previewStatus,
}));

import { OrderBulkBar } from '@/features/orders/ui/components//order-bulk-bar';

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
          orderCodes={{ 'order-1': 'ORD-001' }}
          demoCourierActive={false}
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

  it('collects a separate demo consignment ID for each selected confirmed order', async () => {
    const user = userEvent.setup();
    mocks.actions.bookCourier.mockResolvedValue({
      ok: true,
      data: {
        updated: [{ orderId: 'order-1', code: 'ORD-001' }],
        failed: [],
      },
    });

    render(
      <>
        <input type="checkbox" data-bulk-form="orders-bulk" value="order-1" aria-label="Select ORD-001" />
        <OrderBulkBar
          orderIds={['order-1']}
          currentStatuses={{ 'order-1': 'CONFIRMED' }}
          orderCodes={{ 'order-1': 'ORD-001' }}
          demoCourierActive
          canBookCourier
          canChangeStatus={false}
          canOverride={false}
          allowedTargets={[]}
          activeStatusLabel="Confirmed"
        />
      </>,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-001' }));
    await user.click(screen.getByRole('button', { name: 'Send to Courier (1)' }));

    const consignmentInput = await screen.findByRole('textbox', { name: 'Courier consignment ID for ORD-001' });
    expect(screen.getByText('ORD-001')).toBeVisible();
    const submit = screen.getByRole('button', { name: 'Send 1 to Courier' });
    expect(submit).toBeDisabled();

    await user.type(consignmentInput, 'CN-ORD-001');
    expect(submit).toBeEnabled();
    await user.click(submit);

    await waitFor(() => expect(mocks.actions.bookCourier).toHaveBeenCalledWith({
      orderIds: ['order-1'],
      consignmentIds: { 'order-1': 'CN-ORD-001' },
    }));
    expect(await screen.findByText('1 updated, 0 failed')).toBeVisible();
  });
});
