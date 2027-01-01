import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { DestinationEditor } from '@/features/order-spreadsheet-sync/ui/components/destination-editor';
import { SpreadsheetListPanel } from '@/features/order-spreadsheet-sync/ui/components/spreadsheet-list-panel';

/**
 * Destination-editor UX regressions: ONE workbook selection action with
 * accessible toggle state, connection switches clearing every stale
 * connection-specific selection, last-write-wins preview/header requests,
 * and a multi-line sample preview that shows the newline alignment contract.
 */

const actions = vi.hoisted(() => ({
  getOrderPreviewAction: vi.fn(),
  getWorkbookWorksheetsAction: vi.fn(),
  saveSpreadsheetDestinationAction: vi.fn(),
  listConnectionSpreadsheetsAction: vi.fn(),
}));

vi.mock('@/features/order-spreadsheet-sync/server/actions', () => actions);
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const connectionA = {
  id: 'conn-1',
  provider: 'google',
  serviceId: 'spreadsheet' as const,
  displayName: 'Sheets A',
  email: 'a@example.com',
  scopeType: 'BUSINESS' as const,
  storeId: null,
};
const connectionB = { ...connectionA, id: 'conn-2', displayName: 'Sheets B', email: 'b@example.com' };

function renderEditor(connections = [connectionA, connectionB]) {
  render(
    <DestinationEditor storeId="store-1" connections={connections} recentOrders={[]} initial={null} onSaved={vi.fn()} onCancel={vi.fn()} />,
  );
}

describe('single workbook selection action', () => {
  it('toggles the list with an accessible open state and an explicit hide label', () => {
    renderEditor([connectionA]);
    const toggle = screen.getByRole('button', { name: /Select spreadsheet/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-controls', 'spreadsheet-list-panel');
    expect(document.getElementById('spreadsheet-list-panel')).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByTestId('spreadsheet-list-panel')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveTextContent('Hide spreadsheet list');
    expect(document.getElementById('spreadsheet-list-panel')).toBe(screen.getByTestId('spreadsheet-list-panel'));

    fireEvent.click(toggle);
    expect(screen.queryByTestId('spreadsheet-list-panel')).not.toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  it('bounds the results region so long lists scroll inside it instead of stretching the editor', async () => {
    actions.listConnectionSpreadsheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheets: Array.from({ length: 20 }, (_, i) => ({ spreadsheetId: `wb-${i}`, name: `Book ${i}`, modifiedAt: null })),
        nextPageToken: 'cursor-2',
        incomplete: false,
      },
    });
    renderEditor([connectionA]);
    fireEvent.click(screen.getByRole('button', { name: /Select spreadsheet/i }));
    const results = await screen.findByTestId('spreadsheet-list-results', {}, { timeout: 4000 });
    expect(results.className).toContain('max-h-72');
    expect(results.className).toContain('overflow-y-auto');
    // Pagination controls stay OUTSIDE the scrollable results region.
    expect(screen.getByRole('button', { name: /Load more/i }).parentElement).not.toBe(results);
  });
});

describe('changing the Google Sheets connection clears connection-specific state', () => {
  it('drops selected workbooks, worksheets, header state and the selected worksheet', async () => {
    const user = userEvent.setup();
    actions.listConnectionSpreadsheetsAction
      .mockResolvedValueOnce({
        ok: true,
        data: { spreadsheets: [{ spreadsheetId: 'wb-1', name: 'Order Log', modifiedAt: null }], nextPageToken: null, incomplete: false },
      })
      .mockResolvedValue({
        ok: true,
        data: { spreadsheets: [{ spreadsheetId: 'wb-9', name: 'Other Account Book', modifiedAt: null }], nextPageToken: null, incomplete: false },
      });
    actions.getWorkbookWorksheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheetId: 'wb-1',
        title: 'Order Log',
        worksheets: [{ sheetId: 0, title: 'Orders', index: 0, rowCount: 10, columnCount: 4, headers: ['Order code'] }],
      },
    });

    renderEditor();
    await user.click(screen.getByRole('combobox', { name: /Google Sheets connection/i }));
    await user.click(await screen.findByRole('option', { name: /Sheets A/ }));
    fireEvent.click(screen.getByRole('button', { name: /Select spreadsheet/i }));
    fireEvent.click(await screen.findByTestId('spreadsheet-add-wb-1', {}, { timeout: 4000 }));
    const worksheetButton = await screen.findByRole('button', { name: 'Orders' }, { timeout: 4000 });
    fireEvent.click(worksheetButton);
    await waitFor(() => expect(screen.getByTestId('destination-editor-actions')).toBeInTheDocument(), { timeout: 4000 });
    expect(screen.getByText(/Header row/)).toBeInTheDocument();

    // Switch the connection: EVERYTHING connection-specific must clear.
    // The list panel itself stays open (re-keyed, fresh results) so the user
    // can pick the workbook under the account they will actually sync with.
    await user.click(screen.getByRole('combobox', { name: /Google Sheets connection/i }));
    await user.click(await screen.findByRole('option', { name: /Sheets B/ }));
    await waitFor(() => expect(screen.queryByText(/Header row/)).not.toBeInTheDocument());
    expect(screen.queryByText('Order Log')).not.toBeInTheDocument();
    expect(screen.getByTestId('spreadsheet-list-panel')).toHaveTextContent('Other Account Book');
    expect(screen.queryByRole('button', { name: 'Orders' })).not.toBeInTheDocument();
    expect(screen.getByTestId('spreadsheet-list-panel')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Hide spreadsheet list/i })).toHaveAttribute('aria-expanded', 'true');
  });

  it('re-keys the list panel per connection so its errors/results never leak across accounts', async () => {
    const user = userEvent.setup();
    actions.listConnectionSpreadsheetsAction
      .mockResolvedValueOnce({
        ok: false,
        code: 'METADATA_SCOPE_REAUTHORIZATION_REQUIRED',
        error: 'This Google Sheets connection was authorized before account-wide spreadsheet listing was enabled.',
      })
      .mockResolvedValue({
        ok: true,
        data: { spreadsheets: [{ spreadsheetId: 'wb-2', name: 'Fresh Book', modifiedAt: null }], nextPageToken: null, incomplete: false },
      });

    renderEditor();
    await user.click(screen.getByRole('combobox', { name: /Google Sheets connection/i }));
    await user.click(await screen.findByRole('option', { name: /Sheets A/ }));
    fireEvent.click(screen.getByRole('button', { name: /Select spreadsheet/i }));
    const panel = await screen.findByTestId('spreadsheet-list-panel', {}, { timeout: 4000 });
    await waitFor(() => expect(panel).toHaveTextContent(/Reauthorize the connection under Integrations/i), { timeout: 4000 });
    expect(panel).toHaveTextContent(/read-only spreadsheet metadata access/i);

    await user.click(screen.getByRole('combobox', { name: /Google Sheets connection/i }));
    await user.click(await screen.findByRole('option', { name: /Sheets B/ }));
    await waitFor(() => expect(screen.getByTestId('spreadsheet-list-panel')).toHaveTextContent('Fresh Book'), { timeout: 4000 });
    expect(screen.queryByText(/Reauthorize the connection/)).not.toBeInTheDocument();
  });
});

describe('multi-line sample preview (one spreadsheet line per order line item)', () => {
  it('renders newline-separated values with preserved line breaks', async () => {
    actions.getWorkbookWorksheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheetId: 'wb-1',
        title: 'Order Log',
        worksheets: [{ sheetId: 0, title: 'Orders', index: 0, rowCount: 100, columnCount: 8, headers: ['Order code', 'Items'] }],
      },
    });
    actions.getOrderPreviewAction.mockResolvedValue({
      ok: true,
      data: {
        orderCode: 'ORD-1001',
        rows: [
          { columnIndex: 0, letter: 'A', template: '{{order.code}}', rendered: 'ORD-1001', isEmpty: false, isMatching: true },
          { columnIndex: 1, letter: 'B', template: '{{items.names}}', rendered: 'Leather Bag\nCanvas Tote', isEmpty: false, isMatching: false },
        ],
      },
    });

    render(
      <DestinationEditor
        storeId="store-1"
        connections={[]}
        recentOrders={[{ id: 'order-1', code: 'ORD-1001', orderDate: '2026-12-20T00:00:00.000Z' }]}
        initial={{
          id: 'dest-1',
          connectionId: 'conn-1',
          spreadsheetId: 'wb-1',
          spreadsheetTitle: 'Order Log',
          worksheetId: 0,
          worksheetTitle: 'Orders',
          headerRow: 1,
          dataStartRow: 2,
          matchingColumnIndex: 0,
  keyColumnIndex: null,
  rowGeneration: null,
          mappings: [
            { columnIndex: 0, template: '{{order.code}}' },
            { columnIndex: 1, template: '{{items.names}}' },
          ],
          isEnabled: true,
          configVersion: 3,
          syncedOrders: 4,
          failedOrders: 0,
          lastSyncedAt: null,
          lastError: null,
          lastErrorAt: null,
        }}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    await waitFor(() => expect(actions.getOrderPreviewAction).toHaveBeenCalled(), { timeout: 4000 });
    const cell = screen.getByTestId('preview-value-1'); // table cell (cards use preview-card-value-*)
    // The newline SURVIVES into the DOM (pre-line rendering, not truncation).
    expect(cell.textContent).toContain('Leather Bag\nCanvas Tote');
    const inner = cell.querySelector('span');
    expect(inner?.className).toContain('whitespace-pre-line');
    expect(inner?.className).toContain('break-words');
  });

  it('offers a mobile card presentation of the same preview without a wide table', async () => {
    actions.getWorkbookWorksheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheetId: 'wb-1',
        title: 'Order Log',
        worksheets: [{ sheetId: 0, title: 'Orders', index: 0, rowCount: 100, columnCount: 8, headers: ['Order code'] }],
      },
    });
    actions.getOrderPreviewAction.mockResolvedValue({
      ok: true,
      data: { orderCode: 'ORD-1001', rows: [{ columnIndex: 0, letter: 'A', template: '{{order.code}}', rendered: 'ORD-1001', isEmpty: false, isMatching: true }] },
    });
    render(
      <DestinationEditor
        storeId="store-1"
        connections={[]}
        recentOrders={[{ id: 'order-1', code: 'ORD-1001', orderDate: '2026-12-20T00:00:00.000Z' }]}
        initial={{
          id: 'dest-1', connectionId: 'conn-1', spreadsheetId: 'wb-1', spreadsheetTitle: 'Order Log',
          worksheetId: 0, worksheetTitle: 'Orders', headerRow: 1, dataStartRow: 2, matchingColumnIndex: 0, keyColumnIndex: null, rowGeneration: null,
          mappings: [{ columnIndex: 0, template: '{{order.code}}' }], isEnabled: true, configVersion: 3,
          syncedOrders: 0, failedOrders: 0, lastSyncedAt: null, lastError: null, lastErrorAt: null,
        }}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('sheet-preview-cards')).toBeInTheDocument(), { timeout: 4000 });
    expect(screen.getByTestId('sheet-preview-table').className).toContain('hidden');
    expect(screen.getByTestId('sheet-preview-cards').className).toContain('sm:hidden');
  });
});

describe('asynchronous preview request ordering', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => (resolve = res));
    return { promise, resolve };
  }

  it('lets the LAST requested preview win when responses arrive out of order', async () => {
    const first = deferred<{ ok: true; data: { orderCode: string; rows: Array<{ columnIndex: number; letter: string; template: string; rendered: string; isEmpty: boolean; isMatching: boolean }> } }>();
    const second = deferred<{ ok: true; data: { orderCode: string; rows: Array<{ columnIndex: number; letter: string; template: string; rendered: string; isEmpty: boolean; isMatching: boolean }> } }>();
    actions.getOrderPreviewAction
      .mockImplementationOnce(() => first.promise as never) // ORD-1 request
      .mockImplementationOnce(() => second.promise as never); // ORD-2 request

    actions.getWorkbookWorksheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheetId: 'wb-1',
        title: 'Order Log',
        worksheets: [{ sheetId: 0, title: 'Orders', index: 0, rowCount: 100, columnCount: 8, headers: ['Order code', 'Customer'] }],
      },
    });

    render(
      <DestinationEditor
        storeId="store-1"
        connections={[]}
        recentOrders={[
          { id: 'order-1', code: 'ORD-1', orderDate: '2026-12-20T00:00:00.000Z' },
          { id: 'order-2', code: 'ORD-2', orderDate: '2026-12-21T00:00:00.000Z' },
        ]}
        initial={{
          id: 'dest-1', connectionId: 'conn-1', spreadsheetId: 'wb-1', spreadsheetTitle: 'Order Log',
          worksheetId: 0, worksheetTitle: 'Orders', headerRow: 1, dataStartRow: 2, matchingColumnIndex: 0, keyColumnIndex: null, rowGeneration: null,
          mappings: [{ columnIndex: 0, template: '{{order.code}}' }], isEnabled: true, configVersion: 3,
          syncedOrders: 0, failedOrders: 0, lastSyncedAt: null, lastError: null, lastErrorAt: null,
        }}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const user = userEvent.setup();
    // First preview request for ORD-1 is pending when the user switches the
    // sample order to ORD-2 (a second, newer request).
    await waitFor(() => expect(actions.getOrderPreviewAction).toHaveBeenCalledTimes(1), { timeout: 4000 });
    expect(actions.getOrderPreviewAction).toHaveBeenNthCalledWith(1, expect.objectContaining({ orderId: 'order-1' }));

    await user.click(screen.getByRole('combobox', { name: /Preview with order/i }));
    await user.click(await screen.findByRole('option', { name: 'ORD-2' }));
    await waitFor(() => expect(actions.getOrderPreviewAction).toHaveBeenCalledTimes(2), { timeout: 4000 });
    expect(actions.getOrderPreviewAction).toHaveBeenNthCalledWith(2, expect.objectContaining({ orderId: 'order-2' }));

    // The OLDER response resolves LAST: it must be discarded.
    const rows = (code: string) => [{ columnIndex: 0, letter: 'A', template: '{{order.code}}', rendered: code, isEmpty: false, isMatching: true }];
    second.resolve({ ok: true, data: { orderCode: 'ORD-2', rows: rows('ORD-2') } });
    first.resolve({ ok: true, data: { orderCode: 'ORD-1', rows: rows('ORD-1') } });
    await waitFor(() => expect(screen.getByTestId('preview-value-0').textContent).toContain('ORD-2'), { timeout: 4000 });
    expect(screen.getByTestId('preview-value-0').textContent).not.toContain('ORD-1');
  });

  it('applies the same last-write-wins rule to header-row reloads', async () => {
    vi.useFakeTimers();
    try {
      const first = deferred<{ ok: true; data: { spreadsheetId: string; title: string; worksheets: Array<{ sheetId: number; title: string; index: number; rowCount: number; columnCount: number; headers: string[] }> } }>();
      const second = deferred<{ ok: true; data: { spreadsheetId: string; title: string; worksheets: Array<{ sheetId: number; title: string; index: number; rowCount: number; columnCount: number; headers: string[] }> } }>();

      actions.getWorkbookWorksheetsAction
        .mockResolvedValueOnce({
          ok: true,
          data: { spreadsheetId: 'wb-1', title: 'Order Log', worksheets: [{ sheetId: 0, title: 'Orders', index: 0, rowCount: 10, columnCount: 4, headers: ['Code v1'] }] },
        })
        .mockImplementationOnce(() => first.promise as never)
        .mockImplementationOnce(() => second.promise as never);

      render(
        <DestinationEditor
          storeId="store-1"
          connections={[]}
          recentOrders={[]}
          initial={{
            id: 'dest-1', connectionId: 'conn-1', spreadsheetId: 'wb-1', spreadsheetTitle: 'Order Log',
            worksheetId: 0, worksheetTitle: 'Orders', headerRow: 1, dataStartRow: 2, matchingColumnIndex: 0, keyColumnIndex: null, rowGeneration: null,
            mappings: [{ columnIndex: 0, template: '{{order.code}}' }], isEnabled: true, configVersion: 3,
            syncedOrders: 0, failedOrders: 0, lastSyncedAt: null, lastError: null, lastErrorAt: null,
          }}
          onSaved={vi.fn()}
          onCancel={vi.fn()}
        />,
      );

      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(0);
      const columnA = screen.getByTestId('sheet-column-A');
      expect(columnA).toHaveTextContent('Code v1');

      fireEvent.change(document.getElementById('sheet-header-row')!, { target: { value: '2' } });
      await vi.advanceTimersByTimeAsync(600); // first debounced reload (row 2) starts
      fireEvent.change(document.getElementById('sheet-header-row')!, { target: { value: '3' } });
      await vi.advanceTimersByTimeAsync(600); // second debounced reload (row 3) starts

      // The OLDER (row 2) response resolves LAST: the row-3 response wins.
      second.resolve({ ok: true, data: { spreadsheetId: 'wb-1', title: 'Order Log', worksheets: [{ sheetId: 0, title: 'Orders', index: 0, rowCount: 10, columnCount: 4, headers: ['Code v3'] }] } });
      await vi.advanceTimersByTimeAsync(50);
      first.resolve({ ok: true, data: { spreadsheetId: 'wb-1', title: 'Order Log', worksheets: [{ sheetId: 0, title: 'Orders', index: 0, rowCount: 10, columnCount: 4, headers: ['Code v2'] }] } });
      await vi.advanceTimersByTimeAsync(50);
      expect(screen.getByTestId('sheet-column-A')).toHaveTextContent('Code v3');
      expect(screen.getByTestId('sheet-column-A')).not.toHaveTextContent('Code v2');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('sticky editor actions', () => {
  it('keeps Cancel/Save in a sticky bar that disables during saving and keeps validation', async () => {
    actions.listConnectionSpreadsheetsAction.mockResolvedValue({
      ok: true,
      data: { spreadsheets: [{ spreadsheetId: 'wb-1', name: 'Order Log', modifiedAt: null }], nextPageToken: null, incomplete: false },
    });
    actions.getWorkbookWorksheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheetId: 'wb-1',
        title: 'Order Log',
        worksheets: [{ sheetId: 0, title: 'Orders', index: 0, rowCount: 10, columnCount: 4, headers: ['Order code'] }],
      },
    });
    let releaseSave!: (value: { ok: true; data: { id: string } }) => void;
    actions.saveSpreadsheetDestinationAction.mockImplementationOnce(
      () => new Promise((resolve) => (releaseSave = resolve)) as never,
    );

    renderEditor([connectionA]);
    fireEvent.click(screen.getByRole('button', { name: /Select spreadsheet/i }));
    fireEvent.click(await screen.findByTestId('spreadsheet-add-wb-1', {}, { timeout: 4000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Orders' }, { timeout: 4000 }));

    const bar = await screen.findByTestId('destination-editor-actions', {}, { timeout: 4000 });
    expect(bar.className).toContain('sticky');
    expect(bar.className).toContain('bottom-0');
    expect(bar.className).toContain('env(safe-area-inset-bottom)');

    const save = screen.getByRole('button', { name: /Save destination/i });
    expect(save).not.toBeDisabled();
    fireEvent.click(save);
    // Duplicate submission is prevented while the save is in flight.
    expect(save).toBeDisabled();
    expect(actions.saveSpreadsheetDestinationAction).toHaveBeenCalledTimes(1);
    fireEvent.click(save);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    releaseSave({ ok: true, data: { id: 'dest-new' } });
  });

  it('blocks saving when validation fails, using the unchanged save validation', async () => {
    actions.listConnectionSpreadsheetsAction.mockResolvedValue({
      ok: true,
      data: { spreadsheets: [{ spreadsheetId: 'wb-1', name: 'Order Log', modifiedAt: null }], nextPageToken: null, incomplete: false },
    });
    actions.getWorkbookWorksheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheetId: 'wb-1',
        title: 'Order Log',
        worksheets: [{ sheetId: 0, title: 'Orders', index: 0, rowCount: 10, columnCount: 4, headers: ['Order code'] }],
      },
    });
    renderEditor([connectionA]);
    fireEvent.click(screen.getByRole('button', { name: /Select spreadsheet/i }));
    fireEvent.click(await screen.findByTestId('spreadsheet-add-wb-1', {}, { timeout: 4000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Orders' }, { timeout: 4000 }));
    await screen.findByTestId('destination-editor-actions', {}, { timeout: 4000 });
    // Fresh creation auto-fills the matching column, so clear it to break validation.
    fireEvent.click(screen.getByRole('button', { name: 'Clear column A' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Save destination/i })).toBeDisabled());
    expect(actions.saveSpreadsheetDestinationAction).not.toHaveBeenCalled();
  });
});

describe('SpreadsheetListPanel rendering contract', () => {
  it('shows compact results with name, modified date and an Added state, deduped across pages', async () => {
    actions.listConnectionSpreadsheetsAction
      .mockResolvedValueOnce({
        ok: true,
        data: {
          spreadsheets: [
            { spreadsheetId: 'wb-1', name: 'Order Log', modifiedAt: '2026-12-01T10:00:00.000Z' },
          ],
          nextPageToken: 'cursor-2',
          incomplete: false,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          spreadsheets: [
            { spreadsheetId: 'wb-1', name: 'Order Log', modifiedAt: '2026-12-01T10:00:00.000Z' }, // duplicate across cursor pages
            { spreadsheetId: 'wb-2', name: 'Archive', modifiedAt: null },
          ],
          nextPageToken: null,
          incomplete: false,
        },
      });

    const onAdd = vi.fn();
    render(<SpreadsheetListPanel storeId="store-1" connectionId="conn-1" selectedIds={['wb-1']} onAdd={onAdd} panelId="panel-under-test" />);
    const results = await screen.findByTestId('spreadsheet-list-results', {}, { timeout: 4000 });
    expect(screen.getByTestId('spreadsheet-add-wb-1')).toHaveTextContent('Added');
    expect(results).toHaveTextContent(/Modified/);

    fireEvent.click(screen.getByRole('button', { name: /Load more/i }));
    await waitFor(() => expect(results).toHaveTextContent('Archive'), { timeout: 4000 });
    // The duplicate page entry never renders twice.
    expect(screen.getAllByText('Order Log')).toHaveLength(1);
    expect(document.getElementById('panel-under-test')).toBe(screen.getByTestId('spreadsheet-list-panel'));
    expect(onAdd).not.toHaveBeenCalled();
  });
});
