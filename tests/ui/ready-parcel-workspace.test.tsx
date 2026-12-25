import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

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
    history: vi.fn(),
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
  loadReadyParcelHistoryAction: mocks.actions.history,
}));

import { ReadyParcelWorkspace } from '@/features/inventory/ui/components//ready-parcel-workspace';
import { lineStatusSummary, rowTargets } from '@/features/orders/ui/components//order-list-card';
import type { OrderListCardRow } from '@/features/orders/server';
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

/** A page with no unfinished batch, so the Start card is offered. */
function startablePageData(overrides: Partial<ReadyParcelPageData> = {}): ReadyParcelPageData {
  return {
    store: { id: 'store-1', name: 'Central store' },
    eligibleOrderCount: 2,
    canStart: true,
    activeBatch: null,
    startReadiness: { blocked: false, blockers: [], pendingInHref: null, pendingOutHref: null },
    workspace: null,
    ...overrides,
  };
}

/** A completed historical batch, viewed on its own. */
function historicalPageData(activeBatch: ReadyParcelPageData['activeBatch']): ReadyParcelPageData {
  const base = pageData(1, ['PACKAGED', 'SKIPPED', 'UNPROCESSED']);
  const completed = {
    ...base.workspace!.batch,
    id: 'batch-history-87654321',
    status: 'COMPLETED' as const,
    completedAt: '2026-12-12T10:00:00.000Z',
    snapshot: {
      snapshotVersion: 1 as const,
      batchId: 'batch-history-87654321',
      store: { id: 'store-1', name: 'Central store' },
      createdBy: { id: 'user-1', name: 'Test user' },
      confirmedBy: { id: 'user-2', name: 'Confirmer' },
      createdAt: '2026-12-12T09:00:00.000Z',
      completedAt: '2026-12-12T10:00:00.000Z',
      rackMutations: [],
      totalOrders: 3,
      packagedCount: 1,
      skippedCount: 1,
      orders: [],
    },
  };
  return {
    store: { id: 'store-1', name: 'Central store' },
    eligibleOrderCount: 0,
    canStart: false,
    activeBatch,
    startReadiness: { blocked: false, blockers: [], pendingInHref: null, pendingOutHref: null },
    workspace: {
      batch: completed,
      entries: base.workspace!.entries.map((row) => ({ ...row, conflicts: [] })),
      eligibleOrderCount: 0,
      canStart: false,
    },
  };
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

  /* ---------------- lazy batch history ---------------- */

  /*
   * Batch history sits on the page behind the batch modal, so these scenarios
   * render a page with no open workspace — the same state a user is in when
   * they reach for "Batch history".
   */
  it('shows a Batch history button and fetches nothing until it is pressed', () => {
    renderWorkspace(startablePageData());
    // The page payload contains no history at all, and nothing was requested.
    expect(screen.getByRole('button', { name: 'Batch history' })).toBeInTheDocument();
    expect(screen.queryByTestId('batch-history')).toBeNull();
    expect(mocks.actions.history).not.toHaveBeenCalled();
  });

  it('fetches history once on click, showing a loading state then the batches', async () => {
    let resolveHistory: (value: unknown) => void = () => {};
    mocks.actions.history.mockReturnValue(new Promise((resolve) => { resolveHistory = resolve; }));
    renderWorkspace(startablePageData());

    fireEvent.click(screen.getByRole('button', { name: 'Batch history' }));
    expect(mocks.actions.history).toHaveBeenCalledTimes(1);
    expect(mocks.actions.history).toHaveBeenCalledWith({ storeId: 'store-1' });
    expect(screen.getByText('Loading batch history…')).toBeInTheDocument();

    resolveHistory({
      ok: true,
      data: {
        batches: [{
          id: 'batch-history-87654321', storeId: 'store-1', storeName: 'Central store', status: 'COMPLETED',
          creatorName: 'Test user', discardedByName: null, createdAt: '2026-12-12T09:00:00.000Z',
          completedAt: '2026-12-12T10:00:00.000Z', currentSequence: 1, totalOrders: 3,
          packagedCount: 2, skippedCount: 1, unprocessedCount: 0, version: 1,
        }],
      },
    });
    await waitFor(() => expect(screen.getByTestId('batch-history')).toBeInTheDocument());
    expect(screen.getByText(/Batch 87654321/)).toBeInTheDocument();
    // The snapshot can still be opened.
    expect(screen.getByRole('link', { name: 'View snapshot' })).toHaveAttribute(
      'href', '/inventory/racks/ready-parcel?store=store-1&batch=batch-history-87654321',
    );
  });

  it('surfaces a clear error when history cannot be loaded, and allows a retry', async () => {
    mocks.actions.history.mockResolvedValue({ ok: false, error: 'You do not have access to the selected store.' });
    renderWorkspace(startablePageData());

    fireEvent.click(screen.getByRole('button', { name: 'Batch history' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('You do not have access to the selected store.'));
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  /* ---------------- pending rack work blocks starting ---------------- */

  it('warns before the batch is started and disables Start when required rack work is pending', () => {
    renderWorkspace(startablePageData({
      startReadiness: {
        blocked: true,
        blockers: [{ stockItemId: 'si-1', productId: 'p1', productName: 'Canvas bag', sku: 'BAG-001', variantLabel: null, pendingIn: 4, pendingOut: 0 }],
        pendingInHref: '/inventory/racks/pending?store=store-1&task=IN&q=BAG-001',
        pendingOutHref: null,
      },
    }));

    const warning = screen.getByTestId('pending-rack-work-warning');
    expect(within(warning).getByText('Finish pending rack work first')).toBeInTheDocument();
    // Named by product and SKU — never a database ID.
    expect(within(warning).getByText('Canvas bag')).toBeInTheDocument();
    expect(within(warning).getByText('BAG-001')).toBeInTheDocument();
    expect(warning.textContent).not.toContain('si-1');
    expect(warning.textContent).not.toContain('p1');
    // Pending rack-in and rack-out are separate, and link straight through.
    const link = within(warning).getByRole('link', { name: /Rack-in pending/ });
    expect(link).toHaveAttribute('href', '/inventory/racks/pending?task=IN&q=BAG-001');
    expect(link).toHaveTextContent('4');
    expect(screen.getByRole('button', { name: /Start batch/ })).toBeDisabled();
  });

  it('reports rack-in and rack-out quantities separately for the same product', () => {
    renderWorkspace(startablePageData({
      startReadiness: {
        blocked: true,
        blockers: [{ stockItemId: 'si-1', productId: 'p1', productName: 'Canvas bag', sku: 'BAG-001', variantLabel: null, pendingIn: 2, pendingOut: 5 }],
        pendingInHref: '/inventory/racks/pending?store=store-1&task=IN&q=BAG-001',
        pendingOutHref: '/inventory/racks/pending?store=store-1&task=OUT&q=BAG-001',
      },
    }));
    const warning = screen.getByTestId('pending-rack-work-warning');
    expect(within(warning).getByRole('link', { name: /Rack-in pending/ })).toHaveTextContent('2');
    expect(within(warning).getByRole('link', { name: /Rack-out pending/ })).toHaveTextContent('5');
    expect(within(warning).getByRole('link', { name: 'Open pending rack-in' })).toBeInTheDocument();
    expect(within(warning).getByRole('link', { name: 'Open pending rack-out' })).toBeInTheDocument();
  });

  it('allows starting when nothing required is pending', () => {
    renderWorkspace(startablePageData());
    expect(screen.queryByTestId('pending-rack-work-warning')).toBeNull();
    expect(screen.getByRole('button', { name: /Start batch/ })).toBeEnabled();
  });

  it('shows the server refusal in plain words when pending work appears between load and start', async () => {
    mocks.actions.start.mockResolvedValue({
      ok: false,
      code: 'CONFLICT',
      error: 'Finish the pending rack work for Canvas bag (BAG-001) before starting a batch.',
    });
    renderWorkspace(startablePageData());

    fireEvent.click(screen.getByRole('button', { name: /Start batch/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Finish the pending rack work for Canvas bag (BAG-001)'));
  });

  /* ---------------- friendly conflicts, no raw IDs ---------------- */

  it('reports conflicts by product name and SKU, once, with no database IDs', () => {
    const data = pageData(1, ['UNPROCESSED', 'SKIPPED', 'UNPROCESSED']);
    const target = data.workspace!.entries[0]!;
    target.conflicts = [{ key: 'ALLOCATION_RACK_STOCK_CHANGED:si-1:1', message: 'Rack quantity changed. Review the allocation again.' }];
    target.suggestion = {
      ...allocation,
      variants: [{ ...allocation.variants[0]!, blockedByPending: true, pendingIn: 2, shortfall: 3, planned: 0 }],
    };
    renderWorkspace(data);

    const conflicts = screen.getByTestId('parcel-conflicts');
    const text = conflicts.textContent ?? '';
    expect(text).toContain('Rack quantity changed. Review the allocation again.');
    // Product name and SKU, resolved from the order line.
    expect(text).toContain('Canvas bag');
    expect(text).toContain('BAG-001');
    // No raw identifiers anywhere in the alert.
    expect(text).not.toContain('stock-1');
    expect(text).not.toContain('si-1');
    expect(text).not.toMatch(/line-\d/);
    // One consolidated alert, not several near-identical ones.
    expect(screen.getAllByTestId('parcel-conflicts')).toHaveLength(1);
  });

  it('shows a single ready-to-pack message when nothing is wrong', () => {
    renderWorkspace(pageData(1, ['PACKAGED', 'SKIPPED', 'UNPROCESSED']));
    expect(screen.queryByTestId('parcel-conflicts')).toBeNull();
    expect(screen.getByText('Ready to pack')).toBeInTheDocument();
  });

  /* ---------------- unfinished batch recovery ---------------- */

  it('opens the unfinished batch automatically when the page is opened', () => {
    renderWorkspace(pageData());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('ORD-PACKAGED')).toBeInTheDocument();
  });

  it('reopens the unfinished batch after the user closes it', async () => {
    renderWorkspace(pageData());
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close Ready Parcel workspace' }));
    // An unfinished batch is always restored rather than dismissed.
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith(
      '/inventory/racks/ready-parcel?store=store-1&batch=batch-ready-12345678',
      { scroll: false },
    ));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('returns to the unfinished batch after a historical snapshot is closed', async () => {
    const unfinished = pageData().activeBatch;
    renderWorkspace(historicalPageData(unfinished));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // The completed snapshot is what is open, not the unfinished batch.
    expect(within(screen.getByRole('dialog')).getByText('Confirmation record')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close Ready Parcel workspace' }));
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith(
      '/inventory/racks/ready-parcel?store=store-1&batch=batch-ready-12345678',
      { scroll: false },
    ));
  });

  it('closes normally when there is no unfinished batch to restore', async () => {
    renderWorkspace(historicalPageData(null));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close Ready Parcel workspace' }));
    await waitFor(() => expect(mocks.router.replace).toHaveBeenCalledWith(
      '/inventory/racks/ready-parcel?store=store-1',
      { scroll: false },
    ));
  });

  it('offers a way back to the unfinished batch while a historical one is open', () => {
    const unfinished = pageData().activeBatch;
    const { container } = renderWorkspace(historicalPageData(unfinished));
    /*
     * The notice sits on the page behind the modal, and a Radix modal marks the
     * rest of the page aria-hidden, so it is queried from the container rather
     * than by accessible role. The user sees it once the modal is dismissed.
     */
    const link = container.querySelector('a[href="/inventory/racks/ready-parcel?store=store-1&batch=batch-ready-12345678"]');
    expect(link).not.toBeNull();
    expect(link!.textContent).toBe('Open batch');
    expect(container.textContent).toContain('You have an unfinished batch');
  });

  it('does not let a completed batch take the place of an unfinished one', () => {
    // With no ?batch= the server resolves the unfinished batch, so the workspace
    // shown is the in-progress one, never the completed snapshot.
    renderWorkspace(pageData());
    expect(screen.queryByText('Completed batch')).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('recognizes Packaged lines as dispatchable and distinguishes direct rack-out warnings in order rows', () => {
    const packagedRow = {
      status: 'PACKAGED',
      courierStatus: 'BOOKED',
      consignment: { cancelledAt: null },
      lines: [{ status: 'PACKAGED', quantity: 4 }],
      exchangeLinks: [],
      exchangeLinksAsNew: [],
    } as unknown as OrderListCardRow;
    const packagedDispatch = rowTargets(packagedRow).find((target) => target.status === 'DISPATCHED');
    expect(packagedDispatch?.warnings).toBeUndefined();
    expect(packagedDispatch?.effect).toContain('Booked stock to Outgoing transit');
    expect(lineStatusSummary(packagedRow)).toEqual([{ status: 'PACKAGED', label: 'Packaged', quantity: 4 }]);

    const readyRow = {
      ...packagedRow,
      status: 'READY_TO_DISPATCH',
      lines: [{ status: 'READY_TO_DISPATCH', quantity: 2 }],
    } as unknown as OrderListCardRow;
    const readyDispatch = rowTargets(readyRow).find((target) => target.status === 'DISPATCHED');
    expect(readyDispatch?.warnings?.join(' ')).toContain('pending rack-out work');
    expect(readyDispatch?.effect).toContain('does not deduct rack quantities');
  });
});
