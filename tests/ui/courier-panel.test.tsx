import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  router: { refresh: vi.fn() },
  actions: {
    book: vi.fn(),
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
  bookConsignmentAction: mocks.actions.book,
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

describe('courier panel', () => {
  it('asks for and submits a consignment ID when booking with the demo courier', async () => {
    const user = userEvent.setup();
    mocks.actions.book.mockResolvedValue({
      ok: true,
      data: { provider: 'Demo courier', trackingCode: 'DEMO-12345678' },
    });

    render(
      <CourierPanel
        orderId="order-1"
        orderCode="ORD-001"
        orderConfirmed
        courierStatus="NOT_BOOKED"
        status="CONFIRMED"
        consignment={null}
        defaults={{
          recipientName: 'Test Buyer',
          recipientPhone: '01712345678',
          recipientAddress: '12 Courier Road',
          codAmount: '1000.00',
        }}
        providerOptions={[{ id: 'demo', name: 'Demo courier (simulator)' }]}
        demoAllowed
        canBook
        canDispatch={false}
        canSync={false}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Send to Courier' }));
    const consignmentId = await screen.findByRole('textbox', { name: 'Courier consignment ID' });
    const submit = screen.getByRole('button', { name: 'Book parcel' });
    expect(consignmentId).toBeRequired();
    expect(submit).toBeDisabled();

    await user.type(consignmentId, 'CN-ORD-001');
    await user.click(submit);

    await waitFor(() => expect(mocks.actions.book).toHaveBeenCalledWith({
      orderId: 'order-1',
      provider: 'demo',
      recipientName: 'Test Buyer',
      recipientPhone: '01712345678',
      recipientAddress: '12 Courier Road',
      codAmount: '1000.00',
      note: '',
      consignmentId: 'CN-ORD-001',
    }));
    expect(mocks.router.refresh).toHaveBeenCalledOnce();
  });
});
