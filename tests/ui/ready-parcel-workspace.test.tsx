import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn(), refresh: vi.fn() },
  actions: {
    confirm: vi.fn(),
    discard: vi.fn(),
    navigate: vi.fn(),
    pause: vi.fn(),
    refreshSuggestion: vi.fn(),
    resetAllocation: vi.fn(),
    resume: vi.fn(),
    setDecision: vi.fn(),
    skip: vi.fn(),
    start: vi.fn(),
  },
}));

vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/inventory/server/ready-parcel.actions', () => ({
  confirmReadyParcelBatchAction: mocks.actions.confirm,
  discardReadyParcelBatchAction: mocks.actions.discard,
  navigateReadyParcelBatchAction: mocks.actions.navigate,
  pauseReadyParcelBatchAction: mocks.actions.pause,
  refreshReadyParcelSuggestionAction: mocks.actions.refreshSuggestion,
  resetReadyParcelAllocationAction: mocks.actions.resetAllocation,
  resumeReadyParcelBatchAction: mocks.actions.resume,
  setReadyParcelDecisionAction: mocks.actions.setDecision,
  skipReadyParcelOrderAction: mocks.actions.skip,
  startReadyParcelBatchAction: mocks.actions.start,
}));

import { ReadyParcelWorkspace } from '@/features/inventory/ui/components//ready-parcel-workspace';
import { lineStatusSummary, rowTargets } from '@/features/orders/ui/components//order-list-card';
import type { OrderListRow } from '@/features/orders/server';
import type { ReadyParcelEntryView, ReadyParcelPageData } from '@/features/inventory/shared';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const allocation = {
  policyVersion: 'lowest-quantity-v1' as const,
  variants: [{
    stockItemId: 'stock-1',
    requested: 1,
    planned: 1,
    shortfall: 0,
    pendingIn: 0,
    pendingOut: 0,
    blockedByPending: false,
    allocations: [{ rackId: 'rack-1', rackNumber: 1, quantity: 1, expectedRackQuantity: 3, expectedStockVersion: 0 }],
  }],
  lines: [{
    lineId: 'line-1',
    stockItemId: 'stock-1',
    requiredQuantity: 1,
    shortfall: 0,
    allocations: [{ rackId: 'rack-1', rackNumber: 1, quantity: 1, expectedRackQuantity: 3, expectedStockVersion: 0 }],
  }],
};

function entry(sequence: number, decision: ReadyParcelEntryView['decision'], code: string): ReadyParcelEntryView {
  return {
    id: `entry-${sequence}`,
    sequence,
    decision,
    version: 0,
    order: {
      id: `order-${sequence}`,
      code,
      storeId: 'store-1',
      status: 'READY_TO_DISPATCH',
      version: 0,
      orderDate: '2026-12-13T10:00:00.000Z',
      createdAt: '2026-12-13T10:00:00.000Z',
      updatedAt: '2026-12-13T10:00:00.000Z',
      channel: 'FACEBOOK',
      customerName: `Customer ${sequence}`,
      customerPhone: '01712345678',
      deliveryAddress: '1 Test Road',
      deliveryDistrict: 'Dhaka',
      deliveryUpazila: 'Dhanmondi',
      deliveryNote: null,
      deliveryCharge: '60.00',
      lines: [{
        id: `line-${sequence}`,
        stockItemId: 'stock-1',
        position: 0,
        productTitle: 'Canvas bag',
        variantLabel: null,
        sku: 'BAG-001',
        imageUrl: null,
        productType: 'REGULAR',
        quantity: 1,
        status: 'READY_TO_DISPATCH',
        unitPrice: '1000.00',
        lineTotal: '1000.00',
      }],
    },
    savedAllocation: decision === 'PACKAGED' ? allocation : null,
    suggestion: allocation,
    conflicts: [],
  };
}

function pageData(
  currentSequence = 1,
  decisions: ReadyParcelEntryView['decision'][] = ['PACKAGED', 'SKIPPED', 'UNPROCESSED'],
): ReadyParcelPageData {
  const entries = [
    entry(1, decisions[0] ?? 'UNPROCESSED', 'ORD-PACKAGED'),
    entry(2, decisions[1] ?? 'UNPROCESSED', 'ORD-SKIPPED'),
    entry(3, decisions[2] ?? 'UNPROCESSED', 'ORD-UNPROCESSED'),
  ];
  const batch = {
    id: 'batch-ready-12345678',
    storeId: 'store-1',
    storeName: 'Central store',
    status: 'IN_PROGRESS' as const,
    creatorName: 'Test user',
    discardedByName: null,
    createdAt: '2026-12-13T10:00:00.000Z',
    completedAt: null,
    currentSequence,
    totalOrders: entries.length,
    packagedCount: entries.filter((row) => row.decision === 'PACKAGED').length,
    skippedCount: entries.filter((row) => row.decision === 'SKIPPED').length,
    unprocessedCount: entries.filter((row) => row.decision === 'UNPROCESSED').length,
    version: 1,
  };
  return {
    store: { id: 'store-1', name: 'Central store' },
    eligibleOrderCount: 0,
    canStart: false,
    activeBatch: batch,
    startReadiness: { blocked: false, blockers: [], pendingInHref: null, pendingOutHref: null },
    workspace: {
      batch: { ...batch, createdById: 'user-1', snapshot: null },
      entries,
      eligibleOrderCount: 0,
      canStart: false,
    },
  };
}

function renderWorkspace(data = pageData()) {
  return render(
    <ReadyParcelWorkspace
      storeId="store-1"
      data={data}
      canStart
      canUpdate
      canConfirm
      canDiscard
    />,
  );
}

describe('Ready Parcel workspace', () => {
  it('opens one saved parcel in a full-screen modal with fixed controls and compact numbered navigation', () => {
    renderWorkspace();

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveClass('h-[100dvh]', 'w-screen', 'sm:h-[min(92dvh,900px)]');
    expect(dialog.querySelector('main.overflow-y-auto')).toBeInTheDocument();
    expect(dialog.querySelector('.shrink-0.border-t')).toBeInTheDocument();
    expect(screen.getByText('Parcel 1 of 3', { exact: false })).toBeInTheDocument();
    // Rack allocations render as two separate chips: the rack and the quantity.
    expect(screen.getAllByTestId('rack-allocation-rack')[0]).toHaveTextContent('Rack 1');
    expect(screen.getAllByTestId('rack-allocation-quantity')[0]).toHaveTextContent('1');
    expect(screen.getByText('ORD-PACKAGED')).toBeInTheDocument();
    expect(screen.queryByText('ORD-SKIPPED')).not.toBeInTheDocument();
    expect(screen.queryByText('ORD-UNPROCESSED')).not.toBeInTheDocument();
    // The packaging checkbox now lives inside this order's own card and its
    // label names the order, so it is unambiguous which parcel it applies to.
    expect(screen.getByRole('checkbox', { name: 'I have completed packaging order ORD-PACKAGED.' })).toBeChecked();
    const card = document.querySelector('[data-order-code="ORD-PACKAGED"]')!;
    expect(card.contains(screen.getByRole('checkbox', { name: 'I have completed packaging order ORD-PACKAGED.' }))).toBe(true);
    expect(screen.getByRole('navigation', { name: 'Parcel step navigation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open parcel 2, skipped' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Confirm physical rack-out' })).not.toBeInTheDocument();
    expect(screen.queryByText('Packaged orders')).not.toBeInTheDocument();
  });

  it('saves the package decision before navigating and replaces the current parcel after refresh', async () => {
    mocks.actions.setDecision.mockResolvedValue({ ok: true, data: { saved: true } });
    mocks.actions.navigate.mockResolvedValue({ ok: true, data: { saved: true } });
    const view = renderWorkspace(pageData(1, ['UNPROCESSED', 'SKIPPED', 'UNPROCESSED']));

    fireEvent.click(screen.getByRole('checkbox', { name: 'I have completed packaging order ORD-PACKAGED.' }));
    await waitFor(() => expect(mocks.actions.setDecision).toHaveBeenCalledWith(expect.objectContaining({
      entryId: 'entry-1',
      decision: 'PACKAGED',
    })));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(mocks.actions.navigate).toHaveBeenCalledWith(expect.objectContaining({ sequence: 2 })));

    view.rerender(
      <ReadyParcelWorkspace
        storeId="store-1"
        data={pageData(2, ['PACKAGED', 'SKIPPED', 'UNPROCESSED'])}
        canStart
        canUpdate
        canConfirm
        canDiscard
      />,
    );
    expect(screen.getByText('ORD-SKIPPED')).toBeInTheDocument();
    expect(screen.queryByText('ORD-PACKAGED')).not.toBeInTheDocument();
    expect(screen.queryByText('ORD-UNPROCESSED')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
  });

  it('moves backward, jumps by parcel number, and opens the final overview after the last parcel', async () => {
    mocks.actions.navigate.mockResolvedValue({ ok: true, data: { saved: true } });
    const view = renderWorkspace(pageData(2));

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(mocks.actions.navigate).toHaveBeenLastCalledWith(expect.objectContaining({ sequence: 1 })));
    view.rerender(
      <ReadyParcelWorkspace storeId="store-1" data={pageData(2)} canStart canUpdate canConfirm canDiscard />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open parcel 3, unprocessed' }));
    await waitFor(() => expect(mocks.actions.navigate).toHaveBeenLastCalledWith(expect.objectContaining({ sequence: 3 })));

    view.rerender(
      <ReadyParcelWorkspace storeId="store-1" data={pageData(3)} canStart canUpdate canConfirm canDiscard />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Review batch' }));
    await waitFor(() => expect(mocks.actions.navigate).toHaveBeenLastCalledWith(expect.objectContaining({ sequence: 4 })));
  });

  it('shows a separate final overview with parcel review, confirmation, and cancel actions', () => {
    renderWorkspace(pageData(4, ['PACKAGED', 'SKIPPED', 'PACKAGED']));

    expect(screen.getByText('Review before rack-out')).toBeInTheDocument();
    expect(screen.getByText('ORD-PACKAGED')).toBeInTheDocument();
    expect(screen.getByText('ORD-SKIPPED')).toBeInTheDocument();
    expect(screen.getByText('ORD-UNPROCESSED')).toBeInTheDocument();
    expect(screen.queryByLabelText('Products in this parcel')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review parcel 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review parcels' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm rack-out' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard batch' })).toBeInTheDocument();
  });

  it('requires skip confirmation and invokes the save-and-advance action for the current parcel', async () => {
    mocks.actions.skip.mockResolvedValue({ ok: true, data: { saved: true } });
    renderWorkspace(pageData(2, ['PACKAGED', 'UNPROCESSED', 'UNPROCESSED']));

    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText(/ORD-SKIPPED stays ready to dispatch/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip order' }));

    await waitFor(() => expect(mocks.actions.skip).toHaveBeenCalledWith(expect.objectContaining({
      entryId: 'entry-2',
      expectedSequence: 2,
      confirmation: 'SKIP',
    })));
  });

  it('recognizes Packaged lines as dispatchable and distinguishes direct rack-out warnings in order rows', () => {
    const packagedRow = {
      status: 'PACKAGED',
      courierStatus: 'BOOKED',
      consignment: { cancelledAt: null },
      lines: [{ status: 'PACKAGED', quantity: 4 }],
      exchangeLinks: [],
      exchangeLinksAsNew: [],
    } as unknown as OrderListRow;
    const packagedDispatch = rowTargets(packagedRow).find((target) => target.status === 'DISPATCHED');
    expect(packagedDispatch?.warnings).toBeUndefined();
    expect(packagedDispatch?.effect).toContain('Booked stock to Outgoing transit');
    expect(lineStatusSummary(packagedRow)).toEqual([{ status: 'PACKAGED', label: 'Packaged', quantity: 4 }]);

    const readyRow = {
      ...packagedRow,
      status: 'READY_TO_DISPATCH',
      lines: [{ status: 'READY_TO_DISPATCH', quantity: 2 }],
    } as unknown as OrderListRow;
    const readyDispatch = rowTargets(readyRow).find((target) => target.status === 'DISPATCHED');
    expect(readyDispatch?.warnings?.join(' ')).toContain('pending rack-out work');
    expect(readyDispatch?.effect).toContain('does not deduct rack quantities');
  });
});
