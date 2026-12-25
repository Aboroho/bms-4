import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';

const mocks = vi.hoisted(() => ({
  router: { replace: vi.fn(), refresh: vi.fn() },
  actions: {
    confirm: vi.fn(),
    discard: vi.fn(),
    loadWorkspace: vi.fn(),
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
  loadReadyParcelWorkspaceAction: mocks.actions.loadWorkspace,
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
import type { ReadyParcelBatchSummary, ReadyParcelEntryView, ReadyParcelMutationResult, ReadyParcelPageData, ReadyParcelWorkflowView } from '@/features/inventory/shared';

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

const CODES = ['ORD-PACKAGED', 'ORD-SKIPPED', 'ORD-UNPROCESSED'] as const;

function batchSummary(
  currentSequence = 1,
  decisions: ReadyParcelEntryView['decision'][] = ['PACKAGED', 'SKIPPED', 'UNPROCESSED'],
  overrides: Partial<ReadyParcelBatchSummary> = {},
): ReadyParcelBatchSummary {
  return {
    id: 'batch-ready-12345678',
    storeId: 'store-1',
    storeName: 'Central store',
    status: 'IN_PROGRESS',
    creatorName: 'Test user',
    discardedByName: null,
    createdAt: '2026-12-13T10:00:00.000Z',
    completedAt: null,
    currentSequence,
    totalOrders: decisions.length,
    packagedCount: decisions.filter((row) => row === 'PACKAGED').length,
    skippedCount: decisions.filter((row) => row === 'SKIPPED').length,
    unprocessedCount: decisions.filter((row) => row === 'UNPROCESSED').length,
    version: 1,
    ...overrides,
  };
}

/** Landing payload: summary only, no workspace. */
function landingData(
  currentSequence = 1,
  decisions: ReadyParcelEntryView['decision'][] = ['PACKAGED', 'SKIPPED', 'UNPROCESSED'],
  activeBatch: ReadyParcelBatchSummary | null = batchSummary(currentSequence, decisions),
): ReadyParcelPageData {
  return {
    store: { id: 'store-1', name: 'Central store' },
    eligibleOrderCount: 0,
    canStart: false,
    activeBatch,
    startReadiness: { blocked: false, blockers: [], pendingInHref: null, pendingOutHref: null },
  };
}

function workspaceView(
  currentSequence = 1,
  decisions: ReadyParcelEntryView['decision'][] = ['PACKAGED', 'SKIPPED', 'UNPROCESSED'],
  status: ReadyParcelBatchSummary['status'] = 'IN_PROGRESS',
): ReadyParcelWorkflowView {
  const entries = decisions.map((decision, index) => entry(index + 1, decision, CODES[index] ?? `ORD-${index + 1}`));
  const batch = batchSummary(currentSequence, decisions, { status });
  return {
    batch: {
      ...batch,
      createdById: 'user-1',
      snapshot: status === 'COMPLETED' ? {
        snapshotVersion: 1 as const,
        batchId: batch.id,
        store: { id: 'store-1', name: 'Central store' },
        createdBy: { id: 'user-1', name: 'Test user' },
        confirmedBy: { id: 'user-2', name: 'Confirmer' },
        createdAt: '2026-12-12T09:00:00.000Z',
        completedAt: '2026-12-12T10:00:00.000Z',
        rackMutations: [],
        totalOrders: entries.length,
        packagedCount: batch.packagedCount,
        skippedCount: batch.skippedCount,
        orders: [],
      } : null,
    },
    entries,
  };
}

function mutationResult(updated: ReadyParcelEntryView, decisionsAfter: ReadyParcelEntryView['decision'][]): ReadyParcelMutationResult {
  return {
    entry: updated,
    refreshed: [],
    batchVersion: 2,
    currentSequence: updated.sequence,
    counts: {
      totalOrders: decisionsAfter.length,
      packaged: decisionsAfter.filter((row) => row === 'PACKAGED').length,
      skipped: decisionsAfter.filter((row) => row === 'SKIPPED').length,
      unprocessed: decisionsAfter.filter((row) => row === 'UNPROCESSED').length,
    },
  };
}

function renderWorkspace(data: ReadyParcelPageData = landingData()) {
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

/** Clicks Resume batch and waits for the workspace dialog to open. */
async function openActiveBatch(view: ReadyParcelWorkflowView = workspaceView()) {
  mocks.actions.loadWorkspace.mockResolvedValue({ ok: true, data: view });
  fireEvent.click(screen.getByRole('button', { name: /Resume batch/ }));
  return screen.findByRole('dialog');
}

/** A page with no unfinished batch, so the Start card is offered. */
function startablePageData(overrides: Partial<ReadyParcelPageData> = {}): ReadyParcelPageData {
  return {
    store: { id: 'store-1', name: 'Central store' },
    eligibleOrderCount: 2,
    canStart: true,
    activeBatch: null,
    startReadiness: { blocked: false, blockers: [], pendingInHref: null, pendingOutHref: null },
    ...overrides,
  };
}

describe('Ready Parcel workspace', () => {
  it('shows a compact landing summary and never auto-opens the workspace', () => {
    renderWorkspace();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /Resume batch/ })).toBeInTheDocument();
    expect(screen.getByText(/1 packaged · 1 skipped · 1 unprocessed · 3 total/)).toBeInTheDocument();
    expect(mocks.actions.loadWorkspace).not.toHaveBeenCalled();
  });

  it('loads the workspace only on explicit Resume and opens the saved parcel', async () => {
    mocks.actions.loadWorkspace.mockResolvedValue({ ok: true, data: workspaceView() });
    renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: /Resume batch/ }));

    const dialog = await screen.findByRole('dialog');
    expect(mocks.actions.loadWorkspace).toHaveBeenCalledWith({ storeId: 'store-1', batchId: 'batch-ready-12345678' });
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
    // The packaging checkbox lives inside this order's own card and names the order.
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

  it('identifies item lines by SKU only, never the product title', async () => {
    renderWorkspace();
    const dialog = await openActiveBatch();
    expect(within(dialog).getByText('SKU BAG-001')).toBeInTheDocument();
    expect(within(dialog).queryByText(/Canvas bag/)).toBeNull();
  });

  it('navigates entirely client-side: no action calls, no refresh, works mid-save', async () => {
    let resolveDecision: (value: unknown) => void = () => {};
    mocks.actions.setDecision.mockReturnValue(new Promise((resolve) => { resolveDecision = resolve; }));
    renderWorkspace(landingData(1, ['UNPROCESSED', 'SKIPPED', 'UNPROCESSED']));
    await openActiveBatch(workspaceView(1, ['UNPROCESSED', 'SKIPPED', 'UNPROCESSED']));

    // Start a packaging save that stays in flight...
    fireEvent.click(screen.getByRole('checkbox', { name: 'I have completed packaging order ORD-PACKAGED.' }));
    await waitFor(() => expect(screen.getByText('Saving…')).toBeInTheDocument());
    // ...the control shows inline pending (no checkbox to double-submit)...
    expect(screen.queryByRole('checkbox', { name: 'I have completed packaging order ORD-PACKAGED.' })).toBeNull();
    // ...and navigation still works immediately, with zero further requests.
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('ORD-SKIPPED')).toBeInTheDocument();
    expect(mocks.actions.setDecision).toHaveBeenCalledTimes(1);
    expect(mocks.actions.loadWorkspace).toHaveBeenCalledTimes(1);
    expect(mocks.router.refresh).not.toHaveBeenCalled();

    // The save resolves: applied by entry ID even though the user navigated away.
    const packaged = entry(1, 'PACKAGED', 'ORD-PACKAGED');
    resolveDecision({ ok: true, data: mutationResult(packaged, ['PACKAGED', 'SKIPPED', 'UNPROCESSED']) });
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'I have completed packaging order ORD-PACKAGED.' })).toBeChecked());
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('slides parcels directionally (next forward, previous backward) and clears after', async () => {
    renderWorkspace();
    const dialog = await openActiveBatch();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('ORD-SKIPPED')).toBeInTheDocument();
    expect(dialog.querySelector('.ready-parcel-slide-next')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(dialog.querySelector('.ready-parcel-slide-prev')).not.toBeNull();
    expect(dialog.querySelector('.ready-parcel-slide-next')).toBeNull();

    // The slide class clears once the animation settles.
    await waitFor(() => expect(dialog.querySelector('.ready-parcel-slide-prev')).toBeNull());
    expect(mocks.actions.loadWorkspace).toHaveBeenCalledTimes(1);
  });

  it('jumps by parcel number and opens the final overview after the last parcel', async () => {
    renderWorkspace();
    await openActiveBatch();

    fireEvent.click(screen.getByRole('button', { name: 'Open parcel 3, unprocessed' }));
    expect(screen.getByText('ORD-UNPROCESSED')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Review batch' }));
    expect(screen.getByText('Review before rack-out')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review parcel 2' })).toBeInTheDocument();
    // All of that happened locally — the only request was the initial load.
    expect(mocks.actions.loadWorkspace).toHaveBeenCalledTimes(1);
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it('shows a separate final overview with parcel review, confirmation, and cancel actions', async () => {
    renderWorkspace(landingData(4, ['PACKAGED', 'SKIPPED', 'PACKAGED']));
    await openActiveBatch(workspaceView(4, ['PACKAGED', 'SKIPPED', 'PACKAGED']));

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

  it('requires skip confirmation, advances locally on success, and shows no success toast', async () => {
    const skipped = entry(2, 'SKIPPED', 'ORD-SKIPPED');
    mocks.actions.skip.mockResolvedValue({
      ok: true,
      data: mutationResult(skipped, ['PACKAGED', 'SKIPPED', 'UNPROCESSED']),
    });
    renderWorkspace(landingData(2, ['PACKAGED', 'UNPROCESSED', 'UNPROCESSED']));
    await openActiveBatch(workspaceView(2, ['PACKAGED', 'UNPROCESSED', 'UNPROCESSED']));

    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText(/ORD-SKIPPED stays ready to dispatch/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Skip order' }));

    await waitFor(() => expect(mocks.actions.skip).toHaveBeenCalledWith(expect.objectContaining({
      entryId: 'entry-2',
      expectedSequence: 2,
      confirmation: 'SKIP',
    })));
    // Advanced to the next parcel locally; no toast, no refresh.
    await waitFor(() => expect(screen.getByText('ORD-UNPROCESSED')).toBeInTheDocument());
    expect(toast.success).not.toHaveBeenCalled();
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it('does not advance on a failed skip and surfaces the error', async () => {
    mocks.actions.skip.mockResolvedValue({ ok: false, code: 'VALIDATION', error: 'This parcel is already skipped.' });
    renderWorkspace(landingData(2, ['PACKAGED', 'UNPROCESSED', 'UNPROCESSED']));
    await openActiveBatch(workspaceView(2, ['PACKAGED', 'UNPROCESSED', 'UNPROCESSED']));

    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip order' }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This parcel is already skipped.'));
    // Still on the same parcel: the skip dialog remains and position is unchanged.
    expect(screen.getByText('Parcel 2 of 3', { exact: false })).toBeInTheDocument();
  });

  it('keeps the saved state after packaging confirms, with no success toast', async () => {
    const packaged = entry(1, 'PACKAGED', 'ORD-PACKAGED');
    mocks.actions.setDecision.mockResolvedValue({ ok: true, data: mutationResult(packaged, ['PACKAGED', 'SKIPPED', 'UNPROCESSED']) });
    renderWorkspace(landingData(1, ['UNPROCESSED', 'SKIPPED', 'UNPROCESSED']));
    await openActiveBatch(workspaceView(1, ['UNPROCESSED', 'SKIPPED', 'UNPROCESSED']));

    fireEvent.click(screen.getByRole('checkbox', { name: 'I have completed packaging order ORD-PACKAGED.' }));
    await waitFor(() => expect(mocks.actions.setDecision).toHaveBeenCalledWith(expect.objectContaining({
      entryId: 'entry-1',
      decision: 'PACKAGED',
    })));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'I have completed packaging order ORD-PACKAGED.' })).toBeChecked());
    expect(screen.getByText('Saved')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it('shows an error toast and keeps the decision when packaging fails', async () => {
    mocks.actions.setDecision.mockResolvedValue({ ok: false, code: 'VALIDATION', error: 'Not enough stock is available in the selected racks for BAG-001.' });
    renderWorkspace(landingData(1, ['UNPROCESSED', 'SKIPPED', 'UNPROCESSED']));
    await openActiveBatch(workspaceView(1, ['UNPROCESSED', 'SKIPPED', 'UNPROCESSED']));

    fireEvent.click(screen.getByRole('checkbox', { name: 'I have completed packaging order ORD-PACKAGED.' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Not enough stock is available in the selected racks for BAG-001.'));
    expect(screen.getByRole('checkbox', { name: 'I have completed packaging order ORD-PACKAGED.' })).not.toBeChecked();
  });

  /* ---------------- lazy batch history ---------------- */

  it('shows a Batch history button and fetches nothing until it is pressed', () => {
    renderWorkspace(startablePageData());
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
    // The snapshot opens in place via the workspace loader, not a page navigation.
    mocks.actions.loadWorkspace.mockResolvedValue({ ok: true, data: workspaceView(1, ['PACKAGED', 'SKIPPED', 'PACKAGED'], 'COMPLETED') });
    fireEvent.click(screen.getByRole('button', { name: 'View snapshot' }));
    await waitFor(() => expect(mocks.actions.loadWorkspace).toHaveBeenCalledWith({ storeId: 'store-1', batchId: 'batch-history-87654321' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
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

  it('starts a batch and opens its workspace at the first parcel', async () => {
    mocks.actions.start.mockResolvedValue({ ok: true, data: { batchId: 'batch-ready-12345678', totalOrders: 3 } });
    mocks.actions.loadWorkspace.mockResolvedValue({ ok: true, data: workspaceView(1, ['UNPROCESSED', 'UNPROCESSED', 'UNPROCESSED']) });
    renderWorkspace(startablePageData());

    fireEvent.click(screen.getByRole('button', { name: /Start batch/ }));
    await waitFor(() => expect(mocks.actions.loadWorkspace).toHaveBeenCalledWith({ storeId: 'store-1', batchId: 'batch-ready-12345678' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Parcel 1 of 3', { exact: false })).toBeInTheDocument();
  });

  /* ---------------- friendly conflicts, no raw IDs ---------------- */

  it('reports conflicts by SKU, once, with no product titles or database IDs', async () => {
    const view = workspaceView(1, ['UNPROCESSED', 'SKIPPED', 'UNPROCESSED']);
    const target = view.entries[0]!;
    target.conflicts = [{ key: 'ALLOCATION_RACK_STOCK_CHANGED:si-1:1', message: 'Rack quantity changed. Review the allocation again.' }];
    target.suggestion = {
      ...allocation,
      variants: [{ ...allocation.variants[0]!, blockedByPending: true, pendingIn: 2, shortfall: 3, planned: 0 }],
    };
    renderWorkspace();
    await openActiveBatch(view);

    const conflicts = screen.getByTestId('parcel-conflicts');
    const text = conflicts.textContent ?? '';
    expect(text).toContain('Rack quantity changed. Review the allocation again.');
    // SKU only — no product title, no raw identifiers anywhere in the alert.
    expect(text).toContain('BAG-001');
    expect(text).not.toContain('Canvas bag');
    expect(text).not.toContain('stock-1');
    expect(text).not.toContain('si-1');
    expect(text).not.toMatch(/line-\d/);
    // One consolidated alert, not several near-identical ones.
    expect(screen.getAllByTestId('parcel-conflicts')).toHaveLength(1);
  });

  it('shows a single ready-to-pack message when nothing is wrong', async () => {
    renderWorkspace();
    await openActiveBatch();
    expect(screen.queryByTestId('parcel-conflicts')).toBeNull();
    expect(screen.getByText('Ready to pack')).toBeInTheDocument();
  });

  /* ---------------- closing returns to the landing summary ---------------- */

  it('closes back to the landing summary and can resume again', async () => {
    renderWorkspace();
    await openActiveBatch();

    fireEvent.click(screen.getByRole('button', { name: 'Close Ready Parcel workspace' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: /Resume batch/ })).toBeInTheDocument();
    expect(mocks.router.replace).not.toHaveBeenCalled();

    // Reopening loads the workspace afresh.
    mocks.actions.loadWorkspace.mockResolvedValue({ ok: true, data: workspaceView() });
    fireEvent.click(screen.getByRole('button', { name: /Resume batch/ }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(mocks.actions.loadWorkspace).toHaveBeenCalledTimes(2);
  });

  it('views a completed snapshot in the overview without displacing the active batch summary', async () => {
    const { container } = renderWorkspace();
    const completed = workspaceView(1, ['PACKAGED', 'SKIPPED', 'PACKAGED'], 'COMPLETED');
    completed.batch.id = 'batch-history-87654321';
    mocks.actions.loadWorkspace.mockResolvedValue({ ok: true, data: completed });
    mocks.actions.history.mockResolvedValue({
      ok: true,
      data: {
        batches: [{
          id: 'batch-history-87654321', storeId: 'store-1', storeName: 'Central store', status: 'COMPLETED',
          creatorName: 'Test user', discardedByName: null, createdAt: '2026-12-12T09:00:00.000Z',
          completedAt: '2026-12-12T10:00:00.000Z', currentSequence: 4, totalOrders: 3,
          packagedCount: 2, skippedCount: 1, unprocessedCount: 0, version: 3,
        }],
      },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Batch history' }));
    await waitFor(() => expect(screen.getByTestId('batch-history')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'View snapshot' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Confirmation record')).toBeInTheDocument();
    // The active batch is still offered on the landing summary behind the modal
    // (queried from the container: a Radix modal aria-hides the page behind it).
    expect(container.textContent).toContain('Resume batch');
    expect(within(dialog).getAllByText('Completed batch').length).toBeGreaterThan(0);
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
