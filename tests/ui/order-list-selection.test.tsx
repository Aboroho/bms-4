import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OrderListSelectionSurface } from '@/features/orders/ui/components/order-list-selection-surface';
import type { OrderCardGridItem } from '@/features/orders/ui/components/order-card-grid';
import type { OrderListCardData } from '@/features/orders/ui/view-models/order-list-card-data';
import type { OrderStatus } from '@prisma/client';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));
vi.mock('@/features/orders/server/actions', () => ({
  changeOrderStatusAction: vi.fn(),
  bulkCourierBookingAction: vi.fn(),
  bulkOrderStatusAction: vi.fn(),
  previewBulkStatusAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/**
 * Controllable matchMedia so a test can cross the responsive breakpoint and
 * fire the change listeners the card grid subscribes to — the exact moment the
 * old DOM-listener design lost its checkboxes.
 */
function createBreakpointController() {
  const listeners = new Set<(event: { matches: boolean }) => void>();
  let desktop = false;
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    get matches() {
      return desktop && query === '(min-width: 768px)';
    },
    media: query,
    onchange: null,
    addEventListener: (type: string, listener: (event: { matches: boolean }) => void) => {
      if (type === 'change') listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => {
      listeners.delete(listener);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList);
  return {
    setDesktop(next: boolean) {
      desktop = next;
      for (const listener of listeners) listener({ matches: next });
    },
  };
}

function cardItem(id: string, code: string): OrderCardGridItem {
  const data: OrderListCardData = {
    id,
    code,
    orderHref: `/orders/${id}`,
    orderDate: '13 Dec 2026',
    createdAtLabel: '13 Dec 2026, 06:00 PM',
    creatorName: 'Order creator',
    dispatchedAtLabel: null,
    labels: [],
    storeName: 'Dhanmondi store',
    status: 'PENDING',
    isExchange: false,
    customerName: 'A customer',
    customerPhone: '01700000000',
    customerPhoneLabel: '01700-000000',
    location: 'Bogura Sadar',
    collectableLabel: '৳12,500',
    collectedLabel: '৳1,200',
    actionTotal: '12500',
    quantityOutcomes: [],
    courierStatus: 'NOT_BOOKED',
    courierProvider: 'Steadfast',
    consignmentId: 'CN-001',
    trackingCode: 'TRK-001',
    warnings: [],
    canSelect: true,
    targets: [],
  };
  return { id, data, details: <p>Order details</p> };
}

function surfaceProps(items: OrderCardGridItem[]) {
  return {
    orderIds: items.map((item) => item.id),
    currentStatuses: Object.fromEntries(items.map((item) => [item.id, 'PENDING' as OrderStatus])),
    orderCodes: Object.fromEntries(items.map((item) => [item.id, item.data.code])),
    demoCourierActive: false,
    canBookCourier: true,
    canChangeStatus: true,
    canOverride: false,
    allowedTargets: [] as OrderStatus[],
    activeStatusLabel: 'All statuses',
    items,
    gridLabel: 'Orders',
  };
}

describe('order list bulk selection (card + bulk bar integration)', () => {
  it('reflects a card checkbox in the bulk bar immediately', async () => {
    createBreakpointController().setDesktop(true);
    const user = userEvent.setup();
    render(<OrderListSelectionSurface {...surfaceProps([cardItem('order-1', 'ORD-001'), cardItem('order-2', 'ORD-002')])} />);

    expect(screen.getByText('Select orders on this page')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-001' }));

    await waitFor(() => expect(screen.getByText('1 selected')).toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: 'Select ORD-001' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select ORD-002' })).not.toBeChecked();
  });

  it('keeps selection across the responsive card swap — checkboxes and bulk bar work on phones too', async () => {
    const breakpoint = createBreakpointController();
    breakpoint.setDesktop(true);
    const user = userEvent.setup();
    const props = surfaceProps([cardItem('order-1', 'ORD-001'), cardItem('order-2', 'ORD-002')]);
    const view = render(<OrderListSelectionSurface {...props} />);

    // Select on the desktop variant…
    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-001' }));
    await waitFor(() => expect(screen.getByText('1 selected')).toBeInTheDocument());

    // …then cross to the phone variant: phones render the same controlled
    // checkbox and the same bulk toolbar (incl. select-all), and the shared
    // selection itself is preserved, never silently dropped.
    act(() => breakpoint.setDesktop(false));
    expect(screen.getByRole('checkbox', { name: 'Select ORD-001' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select every selectable order on this page' })).toBeInTheDocument();

    // Selecting the second order from the phone variant updates the same state.
    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-002' }));
    await waitFor(() => expect(screen.getByText('2 selected')).toBeInTheDocument());

    // Back on desktop both controlled checkboxes reflect the same selection.
    act(() => breakpoint.setDesktop(true));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Select ORD-001' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select ORD-002' })).toBeChecked();

    // Deselect one again so the assertions below start from a single selection.
    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-002' }));
    await waitFor(() => expect(screen.getByText('1 selected')).toBeInTheDocument());

    // The checkbox is controlled and updates the same state.
    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-002' }));
    await waitFor(() => expect(screen.getByText('2 selected')).toBeInTheDocument());

    // A rerender with the same list must not lose the selection.
    view.rerender(<OrderListSelectionSurface {...props} />);
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('select-all and clear drive the same shared state', async () => {
    createBreakpointController().setDesktop(true);
    const user = userEvent.setup();
    render(<OrderListSelectionSurface {...surfaceProps([cardItem('order-1', 'ORD-001'), cardItem('order-2', 'ORD-002')])} />);

    await user.click(screen.getByRole('checkbox', { name: 'Select every selectable order on this page' }));
    await waitFor(() => expect(screen.getByText('2 selected')).toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: 'Select ORD-001' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select ORD-002' })).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(screen.getByText('Select orders on this page')).toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: 'Select ORD-001' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select ORD-002' })).not.toBeChecked();
  });

  it('resets the page selection when the displayed list changes', async () => {
    createBreakpointController().setDesktop(true);
    const user = userEvent.setup();
    const first = surfaceProps([cardItem('order-1', 'ORD-001'), cardItem('order-2', 'ORD-002')]);
    const view = render(<OrderListSelectionSurface {...first} />);

    await user.click(screen.getByRole('checkbox', { name: 'Select ORD-001' }));
    await waitFor(() => expect(screen.getByText('1 selected')).toBeInTheDocument());

    // Navigating to another page of results starts unselected, as before.
    view.rerender(<OrderListSelectionSurface {...surfaceProps([cardItem('order-3', 'ORD-003')])} />);
    await waitFor(() => expect(screen.getByText('Select orders on this page')).toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: 'Select ORD-003' })).not.toBeChecked();
  });
});
