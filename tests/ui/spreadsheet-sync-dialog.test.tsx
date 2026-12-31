import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { SpreadsheetSyncDialog } from '@/features/order-spreadsheet-sync/ui/components/spreadsheet-sync-dialog';
import { SpreadsheetSyncButton } from '@/features/order-spreadsheet-sync/ui/components/spreadsheet-sync-button';

/**
 * Order-list spreadsheet manager UX regressions: the destination-card
 * "Sync existing" hand-off selects the destination in the historical-sync
 * section, brings it into view and highlights it — without starting the
 * sync — and the count-before-confirmation flow is preserved. The Orders
 * page entry button keeps an explicit accessible label (it is icon-only on
 * narrow screens).
 */

const actions = vi.hoisted(() => ({
  countHistoricalOrdersAction: vi.fn(),
  getSpreadsheetSyncManagerDataAction: vi.fn(),
  getSyncHistoryAction: vi.fn(),
  listManageableSpreadsheetStoresAction: vi.fn(),
  processSpreadsheetOutboxNowAction: vi.fn(),
  removeSpreadsheetDestinationAction: vi.fn(),
  retrySpreadsheetSyncAction: vi.fn(),
  setSpreadsheetDestinationEnabledAction: vi.fn(),
  setSpreadsheetProfileEnabledAction: vi.fn(),
  testSpreadsheetDestinationAction: vi.fn(),
  triggerHistoricalSyncAction: vi.fn(),
  getSpreadsheetSyncStatusAction: vi.fn(),
  getWorkbookWorksheetsAction: vi.fn(),
  getOrderPreviewAction: vi.fn(),
  saveSpreadsheetDestinationAction: vi.fn(),
  listConnectionSpreadsheetsAction: vi.fn(),
}));

vi.mock('@/features/order-spreadsheet-sync/server/actions', () => actions);
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function managerData(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    store: { id: 'store-1', name: 'Main store', code: 'MAIN' },
    profileEnabled: true,
    workerEndpointConfigured: true,
    pendingOrders: 0,
    parkedOrders: 0,
    triggersInstalled: true,
    recentOrders: [{ id: 'order-1', code: 'ORD-1001', orderDate: '2026-12-20T00:00:00.000Z' }],
    connections: [],
    destinations: [
      {
        id: 'dest-1',
        connectionId: 'conn-1',
        spreadsheetId: 'wb-1',
        spreadsheetTitle: 'Order Log',
        worksheetId: 0,
        worksheetTitle: 'Orders sheet',
        headerRow: 1,
        dataStartRow: 2,
        matchingColumnIndex: 0,
        mappings: [{ columnIndex: 0, template: '{{order.code}}' }],
        isEnabled: true,
        configVersion: 3,
        syncedOrders: 12,
        failedOrders: 0,
        lastSyncedAt: null,
        lastError: null,
        lastErrorAt: null,
      },
      {
        id: 'dest-2',
        connectionId: 'conn-1',
        spreadsheetId: 'wb-2',
        spreadsheetTitle: 'Archive',
        worksheetId: 0,
        worksheetTitle: 'Archive sheet',
        headerRow: 1,
        dataStartRow: 2,
        matchingColumnIndex: 0,
        mappings: [{ columnIndex: 0, template: '{{order.code}}' }],
        isEnabled: true,
        configVersion: 1,
        syncedOrders: 2,
        failedOrders: 0,
        lastSyncedAt: null,
        lastError: null,
        lastErrorAt: null,
      },
    ],
    ...overrides,
  };
}

function renderDialog() {
  actions.listManageableSpreadsheetStoresAction.mockResolvedValue({ ok: true, data: [{ id: 'store-1', name: 'Main store', code: 'MAIN' }] });
  actions.getSpreadsheetSyncManagerDataAction.mockResolvedValue({ ok: true, data: managerData() });
  render(<SpreadsheetSyncDialog open onOpenChange={vi.fn()} initialStoreId="store-1" />);
}

describe('destination-card → historical-sync hand-off', () => {
  it('selects the destination, brings the section into view and highlights it without queueing anything', async () => {
    const user = userEvent.setup();
    renderDialog();
    await waitFor(() => expect(screen.getByText('Orders sheet')).toBeInTheDocument(), { timeout: 4000 });

    fireEvent.click(screen.getByRole('button', { name: /Select Orders sheet for syncing existing orders/i }));

    // The historical-sync section shows WHICH destination was picked.
    await waitFor(() => expect(screen.getByText(/Selected in the destination selector below/i)).toBeInTheDocument());
    expect(screen.getByText(/Selected in the destination selector below/i)).toHaveTextContent('Orders sheet');
    const section = screen.getByLabelText('Sync existing orders', { selector: 'section' });
    expect(section.className).toContain('ring-2');

    // Nothing was counted or queued: the count-before-confirmation flow waits for the user.
    expect(actions.countHistoricalOrdersAction).not.toHaveBeenCalled();
    expect(actions.triggerHistoricalSyncAction).not.toHaveBeenCalled();

    // The explicit confirmation workflow still works end to end.
    actions.countHistoricalOrdersAction.mockResolvedValue({ ok: true, data: { count: 7 } });
    await user.click(screen.getByRole('button', { name: /Count orders/i }));
    await waitFor(() => expect(screen.getByText(/7 orders match/)).toBeInTheDocument(), { timeout: 4000 });
    const queueButton = screen.getByRole('button', { name: /Sync existing orders/i });
    expect(queueButton).toBeEnabled();
    expect(actions.triggerHistoricalSyncAction).not.toHaveBeenCalled(); // still only counts
  });

  it('keeps the historical destination selector usable on its own', async () => {
    const user = userEvent.setup();
    renderDialog();
    await waitFor(() => expect(screen.getByText('Orders sheet')).toBeInTheDocument(), { timeout: 4000 });

    await user.click(screen.getByRole('combobox', { name: 'Destination' }));
    await user.click(await screen.findByRole('option', { name: 'Archive sheet' }));
    expect(actions.triggerHistoricalSyncAction).not.toHaveBeenCalled();
  });
});

describe('Orders-page entry button', () => {
  it('exposes an explicit accessible label for the icon-only narrow rendering', () => {
    actions.listManageableSpreadsheetStoresAction.mockResolvedValue({ ok: true, data: [] });
    actions.getSpreadsheetSyncStatusAction.mockResolvedValue({ ok: true, data: { destinationsNeedingAttention: 0, enabledDestinations: 0 } });
    render(<SpreadsheetSyncButton initialStoreId="store-1" />);
    const button = screen.getByRole('button', { name: 'Manage order spreadsheet sync' });
    expect(button).toHaveAttribute('title', 'Manage order spreadsheet sync');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // closed until clicked
  });
});
