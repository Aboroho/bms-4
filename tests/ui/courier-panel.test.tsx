import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  router: { refresh: vi.fn() },
  actions: {
    cancel: vi.fn(),
    resume: vi.fn(),
    manual: vi.fn(),
    demoTick: vi.fn(),
    sync: vi.fn(),
    dispatch: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/courier/server/actions', () => ({
  cancelConsignmentAction: mocks.actions.cancel,
  resumeBookedOrderAction: mocks.actions.resume,
  recordManualConsignmentAction: mocks.actions.manual,
  simulateDemoTickAction: mocks.actions.demoTick,
  syncCourierStatusAction: mocks.actions.sync,
}));
vi.mock('@/features/orders/server/actions', () => ({ markOrderDispatchedAction: mocks.actions.dispatch }));

import { CourierPanel } from '@/features/courier/ui/components//courier-panel';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const consignment = {
  provider: 'steadfast',
  providerName: 'Steadfast',
  trackingCode: 'SF-123',
  consignmentId: 'CN-1',
  trackingUrl: null,
  status: 'booked',
  cancelledAt: null,
  submittedAt: new Date('2026-01-01T00:00:00Z').toISOString(),
  note: null,
  codAmount: '1000.00',
};

function renderPanel(overrides: Partial<React.ComponentProps<typeof CourierPanel>> = {}) {
  return render(
    <CourierPanel
      orderId="order-1"
      orderCode="ORD-001"
      orderConfirmed
      courierStatus="BOOKED"
      status="READY_TO_DISPATCH"
      consignment={consignment}
      demoAllowed={false}
      canBook
      canSync={false}
      {...overrides}
    />,
  );
}

describe('courier panel', () => {
  it('asks for and submits a manual tracking code for a booked parcel without one', async () => {
    const user = userEvent.setup();
    mocks.actions.manual.mockResolvedValue({ ok: true });

    renderPanel({ consignment: { ...consignment, trackingCode: null } });

    await user.click(screen.getByRole('button', { name: /Add missing tracking code/ }));
    await user.type(await screen.findByRole('textbox', { name: 'Tracking code' }), 'SF-999');
    await user.type(screen.getByRole('textbox', { name: 'Reason for recording this booking' }), 'Courier issued it later');
    await user.click(screen.getByRole('button', { name: 'Save tracking' }));

    await waitFor(() => expect(mocks.actions.manual).toHaveBeenCalledWith(expect.objectContaining({
      orderId: 'order-1',
      trackingCode: 'SF-999',
      reason: 'Courier issued it later',
    })));
    expect(mocks.router.refresh).toHaveBeenCalledOnce();
  });

  it('never renders a dispatch control or its confirmation UI — dispatch lives in the order action bar', () => {
    renderPanel();
    expect(screen.queryByRole('button', { name: /Mark dispatched/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Confirm dispatch/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    // The dispatch workflow itself must not even be reachable from this card.
    expect(mocks.actions.dispatch).not.toHaveBeenCalled();
  });

  it('does not duplicate the Send to courier control — booking lives in the order action bar', () => {
    renderPanel({ consignment: null, courierStatus: 'NOT_BOOKED', status: 'CONFIRMED' });
    expect(screen.queryByRole('button', { name: /Send to Courier/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Send to courier/ })).not.toBeInTheDocument();
  });

  it('still offers resume for a paused booked order and cancel for a live parcel', async () => {
    const user = userEvent.setup();
    mocks.actions.resume.mockResolvedValue({ ok: true });

    renderPanel({ status: 'ON_HOLD' });
    expect(screen.getByRole('button', { name: /Cancel parcel/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Resume to ready/ }));
    await waitFor(() => expect(mocks.actions.resume).toHaveBeenCalledWith({ orderId: 'order-1' }));
  });

  it('cannot offer resume or parcel cancel once the consignment was cancelled', () => {
    renderPanel({
      status: 'ON_HOLD',
      courierStatus: 'CANCELLED',
      consignment: { ...consignment, cancelledAt: new Date('2026-01-02T00:00:00Z').toISOString() },
    });
    expect(screen.queryByRole('button', { name: /Resume to ready/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Cancel parcel/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mark dispatched/ })).not.toBeInTheDocument();
  });

  it('points packaged orders at the order actions for dispatch instead of offering it here', () => {
    renderPanel({ status: 'PACKAGED' });
    expect(screen.queryByRole('button', { name: /Mark dispatched/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Mark the order dispatched from the order actions/)).toBeInTheDocument();
  });

  it('shows a booking-time courier service alert with its delay information', () => {
    renderPanel({
      consignment: {
        ...consignment,
        serviceAlert: { message: 'Dhaka hub congestion expected', estimated_delay: '1-2 days' },
      },
    });
    expect(screen.getByText('Courier service alert')).toBeVisible();
    expect(screen.getByText('Dhaka hub congestion expected')).toBeVisible();
    expect(screen.getByText(/Estimated delay/)).toBeVisible();
    expect(screen.getByText('1-2 days')).toBeVisible();
    // The parcel itself is still booked and fully usable.
    expect(screen.getByText('SF-123')).toBeVisible();
  });

  it('shows a plain-string service alert and stays silent without one', () => {
    renderPanel({ consignment: { ...consignment, serviceAlert: 'Rain disruption in Chattogram' } });
    expect(screen.getByText('Rain disruption in Chattogram')).toBeVisible();

    cleanup();
    renderPanel();
    expect(screen.queryByText('Courier service alert')).not.toBeInTheDocument();
  });
});
