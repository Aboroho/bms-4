import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { receiveAction, cancelExchangeAction, refreshRouter, changeLineAction } = vi.hoisted(() => ({
  receiveAction: vi.fn(),
  cancelExchangeAction: vi.fn(),
  refreshRouter: vi.fn(),
  changeLineAction: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: refreshRouter }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/features/returns/server/actions', () => ({
  receiveExchangeGoodsAction: receiveAction,
  cancelExchangeAction,
}));
vi.mock('@/features/orders/server/actions', () => ({ changeOrderLineAllocationAction: changeLineAction }));

import { LineOutcomesPanel } from '@/features/orders/ui/components//line-outcomes-panel';

const exchangeReceipt = {
  exchangeLinkId: 'exchange-link-1',
  exchangeOrderCode: 'ORD-EXCHANGE-1',
  productTitle: 'Canvas shoe',
  variantLabel: 'Black · 42',
  sku: 'CANVAS-BLK-42',
  quantity: 1,
  storeId: 'store-1',
  storeName: 'Main store',
  canReceive: true,
  exchangeItems: [{
    id: 'replacement-line-1',
    sku: 'LEATHER-BRN-42',
    productTitle: 'Leather boot',
    variantLabel: 'Brown · 42',
    quantity: 1,
    unitPrice: '2450.00',
    lineTotal: '2450.00',
  }],
};

const exchangeAllocations = [{
  id: 'original-line-1',
  sku: 'CANVAS-BLK-42',
  variantLabel: 'Black · 42',
  imageUrl: null,
  quantity: 1,
  availableQuantity: 1,
  availableByTarget: { EXCHANGED: 1 },
  status: 'EXCHANGE_PROCESSING',
  history: [],
  exchangeReceipt,
}];

const returnProcessingAllocations = [{
  id: 'returning-line-1',
  sku: 'CANVAS-BLK-42',
  variantLabel: 'Black · 42',
  imageUrl: null,
  quantity: 2,
  availableQuantity: 2,
  availableByTarget: { RETURNED: 2, DAMAGED: 2, LOST: 2 },
  status: 'RETURN_PROCESSING',
  history: [],
  exchangeReceipt: null,
}];

/** Every granular line-outcome permission granted — the "fully authorised" case. */
const ALL_LINE_PERMISSIONS = {
  markDelivered: true,
  startReturnProcessing: true,
  markReturned: true,
  markDamaged: true,
  markLost: true,
};

function renderPanel(overrides: Partial<React.ComponentProps<typeof LineOutcomesPanel>> = {}) {
  return render(
    <LineOutcomesPanel
      orderId="original-order-1"
      version={4}
      allocations={exchangeAllocations}
      lineOutcomePermissions={ALL_LINE_PERMISSIONS}
      canCancelExchange
      stores={[{ id: 'store-1', name: 'Main store' }]}
      defaultStoreId="store-1"
      {...overrides}
    />,
  );
}

/** Opens the collapsed transition section and returns it. */
async function openTransitions() {
  const toggle = screen.getByRole('button', { name: /Line status transitions/ });
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  // Collapsed means the per-line controls are not rendered at all.
  expect(screen.queryByLabelText('Target status for CANVAS-BLK-42')).not.toBeInTheDocument();
  await userEvent.setup().click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  return screen.getByLabelText('Target status for CANVAS-BLK-42');
}

afterEach(() => cleanup());
beforeEach(() => {
  receiveAction.mockReset();
  cancelExchangeAction.mockReset();
  refreshRouter.mockReset();
  changeLineAction.mockReset();
  receiveAction.mockResolvedValue({ ok: true, data: { orderId: 'original-order-1', units: 1 } });
  cancelExchangeAction.mockResolvedValue({ ok: true, data: { id: 'exchange-link-1', orderId: 'original-order-1' } });
});

describe('Return & Delivery line transitions', () => {
  it('keeps transitions collapsed until the operator opens them', async () => {
    renderPanel();
    const toggle = screen.getByRole('button', { name: /Line status transitions/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // The collapsed section still tells the reader what is waiting there.
    expect(await screen.findByText(/2 status changes available — open Line status transitions/)).toBeInTheDocument();
    await openTransitions();
    expect(screen.getByText(/Pick a target status for one line/)).toBeInTheDocument();
  });

  it('hides the transition section when no line has a valid transition', () => {
    renderPanel({
      allocations: [{
        ...exchangeAllocations[0]!,
        exchangeReceipt: { ...exchangeReceipt, canReceive: false },
      }],
      canCancelExchange: false,
    });
    expect(screen.queryByRole('button', { name: /Line status transitions/ })).not.toBeInTheDocument();
    expect(screen.getByText('Exchange permission and receiving-store access required')).toBeInTheDocument();
  });

  it('offers Returned and Delivered for an exchange-processing line instead of a receipt button', async () => {
    const user = userEvent.setup();
    renderPanel();
    await openTransitions();

    // The old one-click receipt button is gone; it is now a status choice.
    expect(screen.queryByRole('button', { name: 'Receive original goods' })).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('Target status for CANVAS-BLK-42'));
    expect(await screen.findByRole('option', { name: 'Returned' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Delivered' })).toBeInTheDocument();
  });

  it('shows the exchange item sold price by SKU, not the returned item or product titles', async () => {
    const user = userEvent.setup();
    renderPanel();
    // The history row carries the replacement SKU and its price while collapsed.
    expect((await screen.findAllByText('LEATHER-BRN-42')).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Leather boot/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/৳2,450\.00 each/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Exchange item sold price/)).toBeInTheDocument();

    // Opening the section adds the price beside the status choice — without
    // repeated business-rule paragraphs.
    await user.click(screen.getByRole('button', { name: /Line status transitions/ }));
    expect(screen.queryByText(/What the replacement item was sold for/)).not.toBeInTheDocument();
    expect(screen.queryByText(/records the original goods arriving/)).not.toBeInTheDocument();
  });

  it('records Returned through the linked exchange receipt action', async () => {
    const user = userEvent.setup();
    renderPanel();
    await openTransitions();

    await user.click(screen.getByLabelText('Target status for CANVAS-BLK-42'));
    await user.click(await screen.findByRole('option', { name: 'Returned' }));
    await user.click(screen.getByRole('button', { name: /Change to Returned/ }));
    expect(await screen.findByText(/Confirm change to Returned/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm change' }));

    await waitFor(() => expect(receiveAction).toHaveBeenCalledWith(expect.objectContaining({
      exchangeLinkId: 'exchange-link-1',
      storeId: 'store-1',
      note: null,
      idempotencyKey: expect.stringMatching(/^exchange-receipt-exchange-link-1-/),
    })));
    await waitFor(() => expect(refreshRouter).toHaveBeenCalled());
    expect(cancelExchangeAction).not.toHaveBeenCalled();
    expect(changeLineAction).not.toHaveBeenCalled();
  });

  it('requires a reason before an exchange line can be recorded as Delivered', async () => {
    const user = userEvent.setup();
    renderPanel();
    await openTransitions();

    await user.click(screen.getByLabelText('Target status for CANVAS-BLK-42'));
    await user.click(await screen.findByRole('option', { name: 'Delivered' }));
    await user.click(screen.getByRole('button', { name: /Change to Delivered/ }));

    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Confirm change' });
    expect(confirm).toBeDisabled();
    // The concise irreversible-action warning replaces the old paragraphs.
    expect(within(dialog).getByText(/This cancels replacement order ORD-EXCHANGE-1 and cannot be undone/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/Inventory effect/)).not.toBeInTheDocument();

    // A short reason still will not do.
    await user.type(within(dialog).getByLabelText(/Reason/), 'lost');
    expect(confirm).toBeDisabled();

    await user.type(within(dialog).getByLabelText(/Reason/), 'Customer kept the shoes');
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    await waitFor(() => expect(cancelExchangeAction).toHaveBeenCalledWith({
      exchangeLinkId: 'exchange-link-1',
      reason: 'lostCustomer kept the shoes',
    }));
    expect(receiveAction).not.toHaveBeenCalled();
  });

  it('leaves the ordinary quantity transition untouched for return-processing lines', async () => {
    const user = userEvent.setup();
    changeLineAction.mockResolvedValue({ ok: true, data: { orderId: 'original-order-1' } });
    renderPanel({ allocations: returnProcessingAllocations });
    await openTransitions();

    await user.click(screen.getByLabelText('Target status for CANVAS-BLK-42'));
    await user.click(await screen.findByRole('option', { name: 'Returned' }));
    await user.click(screen.getByRole('button', { name: /Change to Returned/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Confirm change' }));

    await waitFor(() => expect(changeLineAction).toHaveBeenCalledWith(expect.objectContaining({
      orderLineId: 'returning-line-1',
      quantity: 2,
      targetStatus: 'RETURNED',
      storeId: 'store-1',
      expectedVersion: 4,
    })));
    expect(receiveAction).not.toHaveBeenCalled();
    expect(cancelExchangeAction).not.toHaveBeenCalled();
  });

  it('keeps each line history collapsed by default, independently expandable and newest first', async () => {
    const user = userEvent.setup();
    const history = [
      { id: 'h-new', fromStatus: 'DISPATCHED', toStatus: 'RETURNED', quantity: 1, reason: null, note: null, actorName: 'Admin', createdAt: '2026-01-05T10:00:00.000Z' },
      { id: 'h-old', fromStatus: null, toStatus: 'DISPATCHED', quantity: 2, reason: null, note: null, actorName: 'Admin', createdAt: '2026-01-01T10:00:00.000Z' },
    ];
    renderPanel({
      allocations: [
        { ...returnProcessingAllocations[0]!, id: 'line-a', history },
        { ...returnProcessingAllocations[0]!, id: 'line-b', sku: 'OTHER-SKU', history: [] },
      ],
    });

    const toggles = screen.getAllByRole('button', { name: /Status transition history/ });
    expect(toggles).toHaveLength(2);
    // Collapsed by default: the history itself is not in the document yet.
    for (const toggle of toggles) {
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toBeNull();
    }

    await user.click(toggles[0]!);
    expect(toggles[0]).toHaveAttribute('aria-expanded', 'true');
    const openPanel = document.getElementById(toggles[0]!.getAttribute('aria-controls')!);
    expect(openPanel).not.toBeNull();
    // Expanding one line does not open the other.
    expect(toggles[1]).toHaveAttribute('aria-expanded', 'false');
    expect(document.getElementById(toggles[1]!.getAttribute('aria-controls')!)).toBeNull();

    // Newest first: the later transition renders above the earlier one.
    const rows = Array.from(openPanel!.querySelectorAll('li'));
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Returned');
    expect(rows[1]!.textContent).not.toContain('Returned');
    expect(rows[1]!.textContent).toContain('Dispatched');
  });
});
