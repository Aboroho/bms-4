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

/**
 * Shared selection state exactly as the list owns it: the checkboxes are
 * controlled from the same state the bar reads and writes.
 */
function BulkBarHarness({
  checkboxes,
  ...bar
}: Omit<React.ComponentProps<typeof OrderBulkBar>, 'selected' | 'onSelectedChange'> & {
  checkboxes: Array<{ id: string; label: string }>;
}) {
  const [selected, setSelected] = React.useState<string[]>([]);
  return (
    <>
      {checkboxes.map((box) => (
        <input
          key={box.id}
          type="checkbox"
          value={box.id}
          aria-label={box.label}
          checked={selected.includes(box.id)}
          onChange={(event) =>
            setSelected((current) =>
              event.target.checked ? [...current, box.id] : current.filter((id) => id !== box.id),
            )
          }
        />
      ))}
      <OrderBulkBar {...bar} selected={selected} onSelectedChange={setSelected} />
    </>
  );
}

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
      <BulkBarHarness
        checkboxes={[{ id: 'order-1', label: 'Select ORD-001' }]}
        orderIds={['order-1']}
        currentStatuses={{ 'order-1': 'DELIVERED' }}
        orderCodes={{ 'order-1': 'ORD-001' }}
        demoCourierActive={false}
        canBookCourier={false}
        canChangeStatus
        canOverride
        allowedTargets={[]}
        activeStatusLabel="Delivered"
      />,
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
    expect(screen.getByRole('button', { name: 'Apply to 1 order' })).toBeDisabled();

    await user.type(screen.getByLabelText('Reason *'), 'Correcting a historic status');
    expect(screen.getByRole('button', { name: 'Apply to 1 order' })).toBeEnabled();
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
      <BulkBarHarness
        checkboxes={[{ id: 'order-1', label: 'Select ORD-001' }]}
        orderIds={['order-1']}
        currentStatuses={{ 'order-1': 'CONFIRMED' }}
        orderCodes={{ 'order-1': 'ORD-001' }}
        demoCourierActive
        canBookCourier
        canChangeStatus={false}
        canOverride={false}
        allowedTargets={[]}
        activeStatusLabel="Confirmed"
      />,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-001' }));
    await user.click(screen.getByRole('button', { name: 'Send to Courier (1)' }));

    const consignmentInput = await screen.findByRole('textbox', { name: 'Courier consignment ID for ORD-001' });
    // The order-by-order preview lists the order (code, Confirmed -> booked)
    // with its own tick box; unticking takes it out of the booking entirely.
    expect(screen.getByLabelText('Include ORD-001 in this courier booking')).toBeChecked();
    expect(screen.getAllByText('ORD-001').length).toBeGreaterThan(0);
    const submit = screen.getByRole('button', { name: 'Send 1 to Courier' });
    expect(submit).toBeDisabled();

    await user.click(screen.getByLabelText('Include ORD-001 in this courier booking'));
    expect(screen.getByRole('button', { name: 'Send 0 to Courier' })).toBeDisabled();
    await user.click(screen.getByLabelText('Include ORD-001 in this courier booking'));
    expect(screen.getByRole('button', { name: 'Send 1 to Courier' })).toBeDisabled();

    // Unticking unmounts the demo field entirely, so re-query it after retick.
    const retickedInput = screen.getByRole('textbox', { name: 'Courier consignment ID for ORD-001' });
    expect(retickedInput).not.toBe(consignmentInput);
    await user.type(retickedInput, 'CN-ORD-001');
    expect(submit).toBeEnabled();
    await user.click(submit);

    await waitFor(() => expect(mocks.actions.bookCourier).toHaveBeenCalledWith({
      orderIds: ['order-1'],
      consignmentIds: { 'order-1': 'CN-ORD-001' },
    }));
    expect(await screen.findByText('1 updated, 0 failed')).toBeVisible();
  });

  it('keeps every bulk action visible but disabled, with its reason, when nothing is selected', () => {
    render(
      <BulkBarHarness
        checkboxes={[{ id: 'order-1', label: 'Select ORD-001' }]}
        orderIds={['order-1']}
        currentStatuses={{ 'order-1': 'PENDING' }}
        orderCodes={{ 'order-1': 'ORD-001' }}
        demoCourierActive={false}
        canBookCourier
        canChangeStatus
        canOverride={false}
        allowedTargets={['CONFIRMED']}
        activeStatusLabel="All statuses"
      />,
    );

    expect(screen.getByRole('button', { name: /Change Status/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Send to Courier/ })).toBeDisabled();
    expect(screen.getByText('Select orders on this page to use bulk actions.')).toBeInTheDocument();
    // The actions are on screen, not hidden — the bar used to disappear.
    expect(screen.getByRole('checkbox', { name: 'Select every selectable order on this page' })).toBeInTheDocument();
  });

  it('disables Send to Courier when one selected order is not courier-eligible, and says why', async () => {
    const user = userEvent.setup();
    render(
      <BulkBarHarness
        checkboxes={[
          { id: 'order-1', label: 'Select ORD-001' },
          { id: 'order-2', label: 'Select ORD-002' },
        ]}
        orderIds={['order-1', 'order-2']}
        currentStatuses={{ 'order-1': 'CONFIRMED', 'order-2': 'PENDING' }}
        orderCodes={{ 'order-1': 'ORD-001', 'order-2': 'ORD-002' }}
        demoCourierActive={false}
        canBookCourier
        canChangeStatus
        canOverride={false}
        allowedTargets={['CONFIRMED', 'ON_HOLD']}
        activeStatusLabel="All statuses"
      />,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-001' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-002' }));

    expect(screen.getByRole('button', { name: /Send to Courier/ })).toBeDisabled();
    expect(screen.getByText('One or more selected orders are not eligible for courier booking.')).toBeInTheDocument();
  });

  it('disables Change Status when the selection has no permitted common target', async () => {
    const user = userEvent.setup();
    render(
      <BulkBarHarness
        checkboxes={[{ id: 'order-1', label: 'Select ORD-001' }]}
        orderIds={['order-1']}
        currentStatuses={{ 'order-1': 'PENDING' }}
        orderCodes={{ 'order-1': 'ORD-001' }}
        demoCourierActive={false}
        canBookCourier={false}
        canChangeStatus
        canOverride={false}
        allowedTargets={[]}
        activeStatusLabel="Pending"
      />,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-001' }));

    expect(screen.getByRole('button', { name: /Change Status/ })).toBeDisabled();
    expect(screen.getByText('All selected orders must support this status change.')).toBeInTheDocument();
  });

  it('renders the Confirmed-filter sweep in the same bar as the other bulk actions', () => {
    render(
      <BulkBarHarness
        checkboxes={[{ id: 'order-1', label: 'Select ORD-001' }]}
        orderIds={['order-1']}
        currentStatuses={{ 'order-1': 'CONFIRMED' }}
        orderCodes={{ 'order-1': 'ORD-001' }}
        demoCourierActive={false}
        canBookCourier
        canChangeStatus
        canOverride={false}
        allowedTargets={['ON_HOLD']}
        activeStatusLabel="Confirmed"
        sendAll={<button type="button">Send all to courier (3)</button>}
      />,
    );

    expect(screen.getByRole('button', { name: 'Send all to courier (3)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Change Status/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Send to Courier/ })).toBeInTheDocument();
  });

  it('select-all and clear act on the shared selection state', async () => {
    const user = userEvent.setup();
    render(
      <BulkBarHarness
        checkboxes={[
          { id: 'order-1', label: 'Select ORD-001' },
          { id: 'order-2', label: 'Select ORD-002' },
        ]}
        orderIds={['order-1', 'order-2']}
        currentStatuses={{ 'order-1': 'PENDING', 'order-2': 'PENDING' }}
        orderCodes={{ 'order-1': 'ORD-001', 'order-2': 'ORD-002' }}
        demoCourierActive={false}
        canBookCourier={false}
        canChangeStatus
        canOverride={false}
        allowedTargets={['CONFIRMED']}
        activeStatusLabel="All statuses"
      />,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select every selectable order on this page' }));
    await waitFor(() => expect(screen.getByText('2 selected')).toBeInTheDocument());
    // The controlled checkboxes follow the same state.
    expect(screen.getByRole('checkbox', { name: 'Select ORD-001' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select ORD-002' })).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(screen.getByText('Select orders on this page')).toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: 'Select ORD-001' })).not.toBeChecked();
  });
});
