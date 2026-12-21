import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  book: vi.fn(),
  changeStatus: vi.fn(),
  shortages: vi.fn(),
  preview: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/features/courier/server/actions', () => ({
  bookConsignmentAction: mocks.book,
  cancelConsignmentAction: vi.fn(),
  resumeBookedOrderAction: vi.fn(),
  recordManualConsignmentAction: vi.fn(),
  simulateDemoTickAction: vi.fn(),
  syncCourierStatusAction: vi.fn(),
}));
vi.mock('@/features/orders/server/actions', () => ({
  changeOrderStatusAction: mocks.changeStatus,
  stockShortagesAction: mocks.shortages,
  overridePreviewAction: mocks.preview,
}));

import { OrderNextSteps } from '@/features/orders/ui/components//order-next-steps';

const bookingDefaults = {
  recipientName: 'Test Buyer',
  recipientPhone: '01712345678',
  recipientAddress: '12 Courier Road',
  codAmount: '1000.00',
};

function renderSteps(overrides: Partial<React.ComponentProps<typeof OrderNextSteps>> = {}) {
  return render(
    <OrderNextSteps
      orderId="order-1"
      orderCode="ORD-001"
      status="CONFIRMED"
      version={3}
      canChangeStatus
      canOverride={false}
      canBook
      booked={false}
      consignmentCancelled={false}
      isExchange={false}
      bookingDefaults={bookingDefaults}
      providerOptions={[{ id: 'steadfast', name: 'Steadfast' }]}
      {...overrides}
    />,
  );
}

afterEach(() => cleanup());
beforeEach(() => {
  mocks.refresh.mockReset();
  mocks.book.mockReset();
  mocks.changeStatus.mockReset();
  mocks.shortages.mockReset();
  mocks.preview.mockReset();
  mocks.book.mockResolvedValue({ ok: true, data: { provider: 'Steadfast', trackingCode: 'SF-123' } });
  mocks.changeStatus.mockResolvedValue({ ok: true, data: { orderId: 'order-1' } });
  mocks.shortages.mockResolvedValue({ ok: true, data: { shortages: [] } });
});

describe('confirmed order next steps', () => {
  it('promotes Send to courier and puts the valid status moves beside it', () => {
    renderSteps();
    expect(screen.getByRole('button', { name: 'Send to courier' })).toBeInTheDocument();
    // Confirmed → Pre-order and On hold are the forward moves; cancelling and
    // un-confirming stay in the full "Change status" menu instead.
    expect(screen.getByRole('button', { name: 'Pre-order' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'On hold' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pending' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancelled' })).not.toBeInTheDocument();
  });

  it('books through the shared courier form', async () => {
    const user = userEvent.setup();
    renderSteps();
    await user.click(screen.getByRole('button', { name: 'Send to courier' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Recipient')).toHaveValue('Test Buyer');
    expect(within(dialog).getByLabelText('Cash on delivery')).toHaveValue('1000.00');
    await user.click(within(dialog).getByRole('button', { name: 'Book parcel' }));

    await waitFor(() => expect(mocks.book).toHaveBeenCalledWith(expect.objectContaining({
      orderId: 'order-1',
      provider: 'steadfast',
      recipientName: 'Test Buyer',
      recipientPhone: '01712345678',
      recipientAddress: '12 Courier Road',
      codAmount: '1000.00',
    })));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  });

  it('explains that booking is impossible when no provider is configured', async () => {
    const user = userEvent.setup();
    renderSteps({ providerOptions: [] });
    await user.click(screen.getByRole('button', { name: 'Send to courier' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(/No courier account is configured/);
    expect(within(dialog).getByRole('button', { name: 'Book parcel' })).toBeDisabled();
  });

  it('runs a suggested status change through the ordinary status workflow', async () => {
    const user = userEvent.setup();
    renderSteps();
    await user.click(screen.getByRole('button', { name: 'On hold' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByText(/Move the order from Confirmed to On hold/).length).toBeGreaterThan(0);
    await user.click(within(dialog).getByRole('button', { name: 'Confirm change' }));

    await waitFor(() => expect(mocks.changeStatus).toHaveBeenCalledWith(expect.objectContaining({
      orderId: 'order-1',
      status: 'ON_HOLD',
    })));
  });

  it('hides the courier action when booking is not permitted or already booked', () => {
    const { unmount } = renderSteps({ canBook: false });
    expect(screen.queryByRole('button', { name: 'Send to courier' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'On hold' })).toBeInTheDocument();
    unmount();

    renderSteps({ booked: true });
    expect(screen.queryByRole('button', { name: 'Send to courier' })).not.toBeInTheDocument();
  });

  it('renders nothing for an order that is not confirmed', () => {
    const { container } = renderSteps({ status: 'READY_TO_DISPATCH' });
    expect(container).toBeEmptyDOMElement();
  });
});
