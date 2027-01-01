import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  book: vi.fn(),
  changeStatus: vi.fn(),
  shortages: vi.fn(),
  preview: vi.fn(),
  dispatch: vi.fn(),
  cancelOrder: vi.fn(),
  deleteOrder: vi.fn(),
  addLabel: vi.fn(),
  removeLabel: vi.fn(),
  resolveAttention: vi.fn(),
  cancelExchange: vi.fn(),
  updateNote: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/features/courier/server/actions', () => ({ bookConsignmentAction: mocks.book }));
vi.mock('@/features/orders/server/actions', () => ({
  changeOrderStatusAction: mocks.changeStatus,
  stockShortagesAction: mocks.shortages,
  overridePreviewAction: mocks.preview,
  markOrderDispatchedAction: mocks.dispatch,
  cancelOrderAction: mocks.cancelOrder,
  deleteOrderAction: mocks.deleteOrder,
  addOrderLabelAction: mocks.addLabel,
  removeOrderLabelAction: mocks.removeLabel,
  resolveDeliveryAttentionAction: mocks.resolveAttention,
  updateOrderNoteAction: mocks.updateNote,
}));
vi.mock('@/features/returns/server/actions', () => ({ cancelExchangeOrderAction: mocks.cancelExchange }));

import { OrderActionBar } from '@/features/orders/ui/components/order-action-bar';

type Props = React.ComponentProps<typeof OrderActionBar>;

const bookingDefaults = {
  recipientName: 'Test Buyer',
  recipientPhone: '01712345678',
  recipientAddress: '12 Courier Road',
  codAmount: '1000.00',
};

const baseProps: Props = {
  orderId: 'order-1',
  orderCode: 'ORD-001',
  status: 'CONFIRMED',
  version: 3,
  isExchange: false,
  isCancelledExchange: false,
  booked: false,
  consignmentCancelled: false,
  hasLiveConsignment: false,
  canManageCourier: true,
  canDispatch: true,
  canChangeStatus: true,
  canOverride: false,
  bookingDefaults,
  providerOptions: [{ id: 'steadfast', name: 'Steadfast' }],
  showEditOrder: true,
  canPrintInvoice: true,
  courierLabelUnavailableReason: null,
  attentionNeeded: false,
  canResolveAttention: true,
  showLifecycleActions: true,
  canCancel: true,
  canRestore: true,
  canDelete: true,
  showCancelExchangeAction: false,
  canManageOrderLabels: true,
  orderLabels: [],
  canEditNotes: false,
  internalNote: null,
  courierNote: null,
  isInStore: false,
};

function renderBar(overrides: Partial<Props> = {}) {
  return render(<OrderActionBar {...baseProps} {...overrides} />);
}

afterEach(() => cleanup());
beforeEach(() => {
  vi.clearAllMocks();
  mocks.book.mockResolvedValue({ ok: true, data: { provider: 'Steadfast', trackingCode: 'SF-1' } });
  mocks.changeStatus.mockResolvedValue({ ok: true, data: { orderId: 'order-1' } });
  mocks.shortages.mockResolvedValue({ ok: true, data: { shortages: [] } });
  mocks.preview.mockResolvedValue({ ok: true, data: { stock: [], courier: '', settlement: '' } });
  mocks.dispatch.mockResolvedValue({ ok: true, data: { moved: 2 } });
  mocks.cancelOrder.mockResolvedValue({ ok: true, data: {} });
  mocks.deleteOrder.mockResolvedValue({ ok: true, data: {} });
  mocks.addLabel.mockResolvedValue({ ok: true, data: { created: true } });
  mocks.removeLabel.mockResolvedValue({ ok: true, data: {} });
  mocks.resolveAttention.mockResolvedValue({ ok: true, data: {} });
  mocks.cancelExchange.mockResolvedValue({ ok: true, data: {} });
  mocks.updateNote.mockResolvedValue({ ok: true, data: { orderId: 'order-1', note: 'internal', value: null, version: 4 } });
});

describe('order action bar — primary actions', () => {
  it('offers Send to courier only for a confirmed, unbooked order with booking permission', () => {
    renderBar();
    expect(screen.getByRole('button', { name: 'Send to courier' })).toBeInTheDocument();
    cleanup();

    renderBar({ booked: true });
    expect(screen.queryByRole('button', { name: 'Send to courier' })).not.toBeInTheDocument();
    cleanup();

    renderBar({ status: 'READY_TO_DISPATCH' });
    expect(screen.queryByRole('button', { name: 'Send to courier' })).not.toBeInTheDocument();
    cleanup();

    renderBar({ canManageCourier: false });
    expect(screen.queryByRole('button', { name: 'Send to courier' })).not.toBeInTheDocument();
    cleanup();

    renderBar({ isCancelledExchange: true });
    expect(screen.queryByRole('button', { name: 'Send to courier' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Change status/ })).not.toBeInTheDocument();
  });

  it('books through the shared courier form from the action bar', async () => {
    const user = userEvent.setup();
    renderBar();
    await user.click(screen.getByRole('button', { name: 'Send to courier' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Recipient')).toHaveValue('Test Buyer');
    await user.click(within(dialog).getByRole('button', { name: 'Book parcel' }));
    await waitFor(() => expect(mocks.book).toHaveBeenCalledWith(expect.objectContaining({
      orderId: 'order-1',
      provider: 'steadfast',
      recipientName: 'Test Buyer',
    })));
  });

  it('offers Mark dispatched only with a live booking, dispatch permission and a dispatchable status', () => {
    renderBar({ status: 'READY_TO_DISPATCH', hasLiveConsignment: true, booked: true });
    expect(screen.getByRole('button', { name: 'Mark dispatched' })).toBeInTheDocument();
    cleanup();

    renderBar({ status: 'PACKAGED', hasLiveConsignment: true, booked: true });
    expect(screen.getByRole('button', { name: 'Mark dispatched' })).toBeInTheDocument();
    cleanup();

    // No permission for the order's store — no button (the backend refuses too).
    renderBar({ status: 'READY_TO_DISPATCH', hasLiveConsignment: true, booked: true, canDispatch: false });
    expect(screen.queryByRole('button', { name: 'Mark dispatched' })).not.toBeInTheDocument();
    cleanup();

    // No live booking — nothing to hand over.
    renderBar({ status: 'READY_TO_DISPATCH', hasLiveConsignment: false, booked: false });
    expect(screen.queryByRole('button', { name: 'Mark dispatched' })).not.toBeInTheDocument();
    cleanup();

    // A cancelled consignment cannot dispatch.
    renderBar({ status: 'READY_TO_DISPATCH', hasLiveConsignment: false, booked: true, consignmentCancelled: true });
    expect(screen.queryByRole('button', { name: 'Mark dispatched' })).not.toBeInTheDocument();
    cleanup();

    // A cancelled exchange cannot dispatch.
    renderBar({ status: 'READY_TO_DISPATCH', hasLiveConsignment: true, booked: true, isCancelledExchange: true });
    expect(screen.queryByRole('button', { name: 'Mark dispatched' })).not.toBeInTheDocument();
    cleanup();

    // Confirmed orders book a courier first; dispatch is not offered.
    renderBar({ status: 'CONFIRMED', hasLiveConsignment: true, booked: true });
    expect(screen.queryByRole('button', { name: 'Mark dispatched' })).not.toBeInTheDocument();
  });

  it('keeps Change status as the single status workflow and hides dispatch from its menu when the dedicated action is available', async () => {
    const user = userEvent.setup();
    renderBar({ status: 'READY_TO_DISPATCH', hasLiveConsignment: true, booked: true });
    expect(screen.getByRole('button', { name: 'Mark dispatched' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Change status/ }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Dispatched' })).not.toBeInTheDocument();
    cleanup();

    // Without the dedicated action (no dispatch permission) the menu keeps its
    // existing dispatch entry — the server still validates it.
    renderBar({ status: 'READY_TO_DISPATCH', hasLiveConsignment: true, booked: true, canDispatch: false });
    await user.click(screen.getByRole('button', { name: /Change status/ }));
    const menuWithoutDedicated = await screen.findByRole('menu');
    expect(within(menuWithoutDedicated).getByRole('menuitem', { name: 'Dispatched' })).toBeInTheDocument();
  });

  it('runs the status workflow from Change status through the existing action', async () => {
    const user = userEvent.setup();
    renderBar({ booked: true });
    await user.click(screen.getByRole('button', { name: /Change status/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'On hold' }));

    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm change' }));
    await waitFor(() => expect(mocks.changeStatus).toHaveBeenCalledWith(expect.objectContaining({
      orderId: 'order-1',
      status: 'ON_HOLD',
    })));
  });
});

describe('order action bar — store-scoped status target visibility', () => {
  it('hides Confirm order when the user lacks orders.confirm in the order\'s store (permittedTargets resolved server-side)', async () => {
    const user = userEvent.setup();
    // A pending order offers Confirm in the matrix; permittedTargets omits it
    // because the user does not hold orders.confirm for THIS order's store.
    renderBar({ status: 'PENDING', permittedStatusTargets: ['ON_HOLD', 'CANCELLED'] });
    await user.click(screen.getByRole('button', { name: /Change status/ }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Confirmed' })).not.toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'On hold' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Cancelled' })).toBeInTheDocument();
  });

  it('keeps Confirm order visible for a user who holds orders.confirm for the order\'s store', async () => {
    const user = userEvent.setup();
    renderBar({ status: 'PENDING', permittedStatusTargets: ['CONFIRMED', 'ON_HOLD', 'CANCELLED'] });
    await user.click(screen.getByRole('button', { name: /Change status/ }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Confirmed' })).toBeInTheDocument();
  });

  it('undefined permittedTargets keeps the unrestricted legacy behavior (no filtering)', async () => {
    const user = userEvent.setup();
    renderBar({ status: 'PENDING' });
    await user.click(screen.getByRole('button', { name: /Change status/ }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Confirmed' })).toBeInTheDocument();
  });
});

describe('order action bar — dispatch safeguards', () => {
  it('requires the rack-out acknowledgement for Ready to dispatch and dispatches through the existing command', async () => {
    const user = userEvent.setup();
    renderBar({ status: 'READY_TO_DISPATCH', hasLiveConsignment: true, booked: true });
    await user.click(screen.getByRole('button', { name: 'Mark dispatched' }));

    const dialog = await screen.findByRole('dialog');
    const ack = within(dialog).getByRole('checkbox');
    const confirm = within(dialog).getByRole('button', { name: 'Confirm dispatch' });
    expect(confirm).toBeDisabled();

    await user.click(ack);
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() => expect(mocks.dispatch).toHaveBeenCalledWith({
      orderId: 'order-1',
      note: null,
      confirmRackOutWarning: true,
    }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
  });

  it('does not add a second rack-out acknowledgement for Packaged orders', async () => {
    const user = userEvent.setup();
    renderBar({ status: 'PACKAGED', hasLiveConsignment: true, booked: true });
    await user.click(screen.getByRole('button', { name: 'Mark dispatched' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/will not create duplicate rack-out work/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Confirm dispatch' }));

    await waitFor(() => expect(mocks.dispatch).toHaveBeenCalledWith({
      orderId: 'order-1',
      note: null,
      confirmRackOutWarning: false,
    }));
  });
});

describe('order action bar — three-dot overflow menu', () => {
  it('keeps Order label in the menu and opens its dialog from the persistent bar', async () => {
    const user = userEvent.setup();
    renderBar({ orderLabels: [{ id: 'label-1', text: 'Call first', type: 'attention', source: 'MANUAL' }] });

    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    const menu = await screen.findByRole('menu');
    await user.click(within(menu).getByRole('menuitem', { name: 'Order label' }));

    // The menu closed — the dialog must still be there, owned by the bar.
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Order labels')).toBeInTheDocument();
    expect(within(dialog).getByText('Call first')).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'New order label' })).toBeInTheDocument();
  });

  it('shows label management read-only to users without the label permission', async () => {
    const user = userEvent.setup();
    renderBar({ canManageOrderLabels: false, orderLabels: [{ id: 'label-1', text: 'Fragile', type: 'danger', source: 'SYSTEM' }] });

    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Order label' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Fragile')).toBeInTheDocument();
    expect(within(dialog).getByText('System')).toBeInTheDocument();
    expect(within(dialog).queryByRole('textbox', { name: 'New order label' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Remove label/ })).not.toBeInTheDocument();
  });

  it('keeps the label item away entirely from users who cannot manage or see labels', async () => {
    const user = userEvent.setup();
    renderBar({ canManageOrderLabels: false, orderLabels: [] });
    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Order label' })).not.toBeInTheDocument();
  });

  it('adds and removes labels through the existing server actions with their error handling', async () => {
    const user = userEvent.setup();
    renderBar({ orderLabels: [{ id: 'label-1', text: 'Call first', type: 'attention', source: 'MANUAL' }] });
    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Order label' }));
    const dialog = await screen.findByRole('dialog');

    await user.type(within(dialog).getByRole('textbox', { name: 'New order label' }), 'Handle with care');
    await user.click(within(dialog).getByRole('button', { name: /Add label/ }));
    await waitFor(() => expect(mocks.addLabel).toHaveBeenCalledWith({ orderId: 'order-1', text: 'Handle with care', type: 'general' }));

    await user.click(within(dialog).getByRole('button', { name: 'Remove label Call first' }));
    await waitFor(() => expect(mocks.removeLabel).toHaveBeenCalledWith({ orderId: 'order-1', labelId: 'label-1' }));
  });

  it('offers secondary operations gated by state and permission, keeping each confirmation', async () => {
    const user = userEvent.setup();
    renderBar({ attentionNeeded: true, canResolveAttention: true, showCancelExchangeAction: true });
    // Print invoice is a top-level bar button, not an overflow menu item.
    expect(within(screen.getByRole('region', { name: 'Order actions' })).getByRole('button', { name: 'Print invoice' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    const menu = await screen.findByRole('menu');

    for (const name of ['Order label', 'Edit order', 'Resolve attention', 'Cancel order', 'Cancel exchange']) {
      expect(within(menu).getByRole('menuitem', { name })).toBeInTheDocument();
    }
    expect(within(menu).queryByRole('menuitem', { name: 'Print invoice' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Delete order' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Reinstate order' })).not.toBeInTheDocument();

    // Cancel order keeps its reason confirmation.
    await user.click(within(menu).getByRole('menuitem', { name: 'Cancel order' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Cancel ORD-001\?/)).toBeInTheDocument();
  });

  it('offers reinstate and delete for a cancelled order and nothing destructive otherwise', async () => {
    const user = userEvent.setup();
    renderBar({ status: 'CANCELLED' });
    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Reinstate order' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Delete order' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Cancel order' })).not.toBeInTheDocument();
  });

  it('hides lifecycle actions when their gate is off and keeps resolve attention behind its permission', async () => {
    const user = userEvent.setup();
    renderBar({ showLifecycleActions: false, canResolveAttention: false, attentionNeeded: true });
    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).queryByRole('menuitem', { name: 'Cancel order' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Delete order' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Reinstate order' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Resolve attention' })).not.toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Edit order' })).toBeInTheDocument();
  });

  it('prints through the shared invoice dialog from the top-level bar button', async () => {
    const user = userEvent.setup();
    renderBar({ courierLabelUnavailableReason: 'Book the courier and save a consignment ID before printing a label.' });
    await user.click(within(screen.getByRole('region', { name: 'Order actions' })).getByRole('button', { name: 'Print invoice' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: /Thermal invoice/ })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Normal invoice/ })).toBeInTheDocument();
    expect(within(dialog).getByText(/Courier label — unavailable/)).toBeInTheDocument();
  });

  it('offers the two note editors in the menu behind the order-edit permission, each with its own dialog', async () => {
    const user = userEvent.setup();
    renderBar({ canEditNotes: true, internalNote: 'Call before delivery', courierNote: 'Gate code 4321' });

    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Edit internal note' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Edit courier note' })).toBeInTheDocument();

    await user.click(within(menu).getByRole('menuitem', { name: 'Edit internal note' }));
    const dialog = await screen.findByRole('dialog');
    const textbox = within(dialog).getByRole('textbox', { name: /Internal note/ });
    expect(textbox).toHaveValue('Call before delivery');
    // The editor pre-fills only the internal note — never the courier one.
    expect(within(dialog).queryByDisplayValue('Gate code 4321')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Save note' }));
    await waitFor(() => expect(mocks.updateNote).toHaveBeenCalledWith({
      orderId: 'order-1',
      note: 'internal',
      value: 'Call before delivery',
      expectedVersion: 3,
    }));
  });

  it('hides the note actions without the permission and the courier note for in-store orders', async () => {
    const user = userEvent.setup();
    renderBar({ canEditNotes: true, isInStore: true });
    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByRole('menuitem', { name: 'Edit internal note' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Edit courier note' })).not.toBeInTheDocument();

    cleanup();
    renderBar({ canEditNotes: false });
    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    const secondMenu = await screen.findByRole('menu');
    expect(within(secondMenu).queryByRole('menuitem', { name: 'Edit internal note' })).not.toBeInTheDocument();
    expect(within(secondMenu).queryByRole('menuitem', { name: 'Edit courier note' })).not.toBeInTheDocument();
  });

  it('opens the resolve-attention dialog from the menu and resolves through the existing action', async () => {
    const user = userEvent.setup();
    renderBar({ attentionNeeded: true, canResolveAttention: true });
    await user.click(screen.getByRole('button', { name: 'More order actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Resolve attention' }));

    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/Resolution reason/), 'Courier confirmed the parcel arrived');
    await user.click(within(dialog).getByRole('button', { name: 'Resolve attention' }));
    await waitFor(() => expect(mocks.resolveAttention).toHaveBeenCalledWith({ orderId: 'order-1', reason: 'Courier confirmed the parcel arrived' }));
  });
});

describe('order action bar — layout', () => {
  it('renders one compact bar with the overflow control distinct from the primary actions', () => {
    renderBar({ status: 'READY_TO_DISPATCH', hasLiveConsignment: true, booked: true });
    const bar = screen.getByRole('region', { name: 'Order actions' });
    expect(bar.className).toContain('flex-wrap');
    // No equal-weight mobile button grid.
    expect(bar.className).not.toContain('grid-cols-2');
    expect(screen.getByRole('button', { name: 'Mark dispatched' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More order actions' }).className).toContain('size');
  });

  it('renders nothing when the user may do nothing', () => {
    const { container } = renderBar({
      canManageCourier: false,
      canDispatch: false,
      canChangeStatus: false,
      showEditOrder: false,
      canPrintInvoice: false,
      attentionNeeded: false,
      showLifecycleActions: false,
      showCancelExchangeAction: false,
      canManageOrderLabels: false,
      orderLabels: [],
    });
    expect(container).toBeEmptyDOMElement();
  });
});
