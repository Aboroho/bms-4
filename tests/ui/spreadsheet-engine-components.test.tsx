import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { RowGenerationEditor } from '@/features/order-spreadsheet-sync/ui/components/row-generation-editor';
import { EnginePreviewPanel } from '@/features/order-spreadsheet-sync/ui/components/engine-preview-panel';
import { SpreadsheetManualDialog } from '@/features/order-spreadsheet-sync/ui/components/spreadsheet-manual-dialog';
import { DestinationEditor } from '@/features/order-spreadsheet-sync/ui/components/destination-editor';
import { legacyRowGeneration } from '@/features/order-spreadsheet-sync/shared';

/**
 * §9 UI workbench: mode editor (friendly labels → canonical templates),
 * engine preview panel (worker-equivalent rendering), and the in-app manual.
 * All props the server would return — no network.
 */

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const canonicalItemTemplate = {
  id: 'tplItem',
  label: 'One row per item',
  source: { kind: 'collection' as const, path: 'order.items' },
  unitExpression: null,
  mappings: [
    { columnIndex: 0, template: '{{order.code}}' },
    { columnIndex: 1, template: '{{item.name}}' },
  ],
};

const canonicalRowGeneration = {
  mode: 'ITEMS' as const,
  templates: [canonicalItemTemplate],
};

const previewPayload = {
  ok: true as const,
  data: {
    spreadsheetTitle: 'Orders workbook',
    worksheetTitle: 'Orders 2026',
    columns: [
      { columnIndex: 0, letter: 'A' },
      { columnIndex: 1, letter: 'B' },
      { columnIndex: 2, letter: 'C' },
    ],
    headerCells: [
      { columnIndex: 0, letter: 'A', value: 'Order code', isKey: false, isMatching: true, multiline: false },
      { columnIndex: 1, letter: 'B', value: 'Item name', isKey: false, isMatching: false, multiline: false },
      { columnIndex: 2, letter: 'C', value: 'Qty', isKey: false, isMatching: false, multiline: false },
    ],
    dataStartRow: 3,
    rows: [
      {
        rowNumber: 3,
        kind: 'unchanged' as const,
        templateLabel: null,
        cells: [
          { columnIndex: 0, letter: 'A', value: 'ORD-1', isKey: false, isMatching: true, multiline: false },
          { columnIndex: 1, letter: 'B', value: 'Kept as-is', isKey: false, isMatching: false, multiline: false },
        ],
      },
      {
        rowNumber: 4,
        kind: 'insert' as const,
        templateLabel: 'One row per item',
        cells: [
          { columnIndex: 0, letter: 'A', value: 'ORD-2', isKey: false, isMatching: true, multiline: false },
          { columnIndex: 1, letter: 'B', value: 'New item', isKey: false, isMatching: false, multiline: false },
        ],
      },
      {
        rowNumber: 5,
        kind: 'empty' as const,
        templateLabel: null,
        cells: [{ columnIndex: 0, letter: 'A', value: null, isKey: false, isMatching: false, multiline: false }],
      },
      {
        rowNumber: 6,
        kind: 'insert' as const,
        templateLabel: 'One row per item',
        cells: [
          { columnIndex: 0, letter: 'A', value: 'ORD-2', isKey: false, isMatching: true, multiline: false },
          { columnIndex: 1, letter: 'B', value: 'Another item', isKey: false, isMatching: false, multiline: false },
        ],
      },
    ],
    insertionPointRow: 5,
    summary: { inserts: 2, updates: 0, deletes: 0, unchanged: 1, conflicts: 0 },
    warnings: [] as string[],
    conflictMessages: [] as string[],
    samples: [
      { orderId: 'order-1', code: 'ORD-1' },
      { orderId: 'order-2', code: 'ORD-2' },
    ],
    sampleCode: 'ORD-1',
  },
};

// One hoisted mock whose implementation each test installs.
const previewEngineWorksheetAction = vi.hoisted(() => vi.fn());
const getOrderPreviewAction = vi.hoisted(() => vi.fn());
const getWorkbookWorksheetsAction = vi.hoisted(() => vi.fn());
const saveSpreadsheetDestinationAction = vi.hoisted(() => vi.fn());
const listConnectionSpreadsheetsAction = vi.hoisted(() => vi.fn());
vi.mock('@/features/order-spreadsheet-sync/server/actions', () => ({
  previewEngineWorksheetAction,
  getOrderPreviewAction,
  getWorkbookWorksheetsAction,
  saveSpreadsheetDestinationAction,
  listConnectionSpreadsheetsAction,
}));

function mockPreviewAction(overrides?: Partial<(typeof previewPayload)['data']>) {
  previewEngineWorksheetAction.mockReset();
  previewEngineWorksheetAction.mockResolvedValue(
    overrides ? { ...previewPayload, data: { ...previewPayload.data, ...overrides } } : previewPayload,
  );
  return previewEngineWorksheetAction;
}

describe('RowGenerationEditor', () => {
  it('renders mode labels in plain language and maps them to canonical templates', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <RowGenerationEditor
        matchingColumnIndex={0}
        rowGeneration={null}
        onChange={onChange}
        headers={['Order code', 'Item', 'Qty']}
      />,
    );
    // With rowGeneration === null the editor starts on the legacy-compatible mode.
    await user.click(screen.getByLabelText('Rows per order'));
    await user.click(screen.getByRole('option', { name: 'One row per item' }));
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const emitted = onChange.mock.calls.at(-1)![0];
    expect(emitted).not.toBeNull();
    expect(emitted.mode).toBe('ITEMS');
    expect(emitted.templates[0].source).toEqual({ kind: 'collection', path: 'order.items' });
    expect(emitted.templates[0].unitExpression ?? null).toBeNull();
    // Seeds usable defaults instead of an empty canvas.
    expect(emitted.templates[0].mappings.some((m: { template: string }) => m.template === '{{order.code}}')).toBe(true);
    expect(emitted.templates[0].mappings.some((m: { template: string }) => m.template === '{{item.name}}')).toBe(true);
  });

  it('keeps the canonical round-trip: an ITEMS config opens with its template card editable', async () => {
    const onChange = vi.fn();
    render(
      <RowGenerationEditor
        matchingColumnIndex={0}
        rowGeneration={canonicalRowGeneration}
        onChange={onChange}
        headers={['Order code', 'Item', 'Qty']}
      />,
    );
    const card = screen.getByTestId('row-template-0');
    const nameInput = within(card).getByLabelText('Template 1 name') as HTMLInputElement;
    expect(nameInput.value).toBe('One row per item');
    fireEvent.change(nameInput, { target: { value: 'Item lines' } });
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const emitted = onChange.mock.calls.at(-1)![0];
    expect(emitted.templates[0].label).toBe('Item lines');
    expect(emitted.templates[0].source).toEqual({ kind: 'collection', path: 'order.items' });
    expect(emitted.templates[0].mappings).toHaveLength(2);
  });

  it('surfaces per-template engine issues inline and can add a second template group', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <RowGenerationEditor
        matchingColumnIndex={0}
        rowGeneration={canonicalRowGeneration}
        onChange={onChange}
        headers={['Order code', 'Item', 'Qty']}
      />,
    );
    // A template that drops the matching column is flagged with the same
    // engine validator the server re-runs before saving.
    const broken = {
      ...canonicalRowGeneration,
      templates: [{ ...canonicalItemTemplate, mappings: [{ columnIndex: 1, template: '{{item.name}}' }] }],
    };
    cleanup();
    onChange.mockClear();
    render(
      <RowGenerationEditor
        matchingColumnIndex={0}
        rowGeneration={broken}
        onChange={onChange}
        headers={['Order code', 'Item', 'Qty']}
      />,
    );
    const card = screen.getByTestId('row-template-0');
    expect(within(card).getByRole('alert').textContent).toContain('must map the matching column');
    // Adding a row group emits a two-template CUSTOM config.
    await user.click(screen.getByTestId('add-row-template'));
    expect(onChange).toHaveBeenCalled();
    const emitted = onChange.mock.calls.at(-1)![0];
    expect(emitted.templates).toHaveLength(2);
    expect(emitted.mode).toBe('CUSTOM');
  });

  it('with one template the remove control is disabled (a config needs at least one row group)', () => {
    render(
      <RowGenerationEditor
        matchingColumnIndex={0}
        rowGeneration={canonicalRowGeneration}
        onChange={vi.fn()}
        headers={['Order code', 'Item', 'Qty']}
      />,
    );
    expect(screen.getByRole('button', { name: /Remove One row per item/i })).toBeDisabled();
  });
});

describe('EnginePreviewPanel', () => {
  const baseProps = {
    storeId: 'store-1',
    connectionId: 'conn-1',
    spreadsheetId: 'ss-1',
    worksheetId: 0,
    headerRow: 1,
    dataStartRow: 3,
    matchingColumnIndex: 0,
    keyColumnIndex: 5,
    rowGeneration: canonicalRowGeneration,
    preferredSampleId: null,
  };

  it('renders the sheet-like preview with the insertion marker and summary', async () => {
    const action = mockPreviewAction();
    const user = userEvent.setup();
    render(<EnginePreviewPanel {...baseProps} />);
    const table = await screen.findByTestId('engine-preview-table', {}, { timeout: 3000 });
    await waitFor(() => expect(table.textContent).toContain('Kept as-is'));
    expect(screen.getByTestId('engine-preview-summary').textContent).toContain('2 new rows');
    expect(screen.getByTestId('engine-preview-insertion-point').textContent).toContain('row 5');
    // Insert rows carry their template label in the mobile cards.
    expect(screen.getByTestId('engine-preview-cards').textContent).toContain('One row per item');
    expect(action).toHaveBeenCalledWith(
      expect.objectContaining({
        storeId: 'store-1',
        worksheetId: 0,
        keyColumnIndex: 5,
        rowGeneration: canonicalRowGeneration,
      }),
    );
    // Switching the sample re-queries with the new id.
    await user.click(screen.getByLabelText('Preview with order'));
    await user.click(await screen.findByRole('option', { name: 'ORD-2' }));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
  });

  it('surfaces conflicts and warnings from the same engine the worker uses', async () => {
    mockPreviewAction({
      warnings: ['Row 7 has text in the key column — BMS will not touch it.'],
      conflictMessages: ['Row 8 looks like an order row but has no BMS identity.'],
      summary: { inserts: 0, updates: 0, deletes: 0, unchanged: 1, conflicts: 1 },
    });
    render(<EnginePreviewPanel {...baseProps} />);
    await screen.findByTestId('engine-preview-table', {}, { timeout: 3000 });
    await waitFor(() => {
      expect(screen.getByTestId('engine-preview-conflicts').textContent).toContain('no BMS identity');
      expect(screen.getByTestId('engine-preview-warnings').textContent).toContain('Row 7');
    });
  });

  it('shows a request error as an alert instead of an empty panel', async () => {
    mockPreviewAction();
    previewEngineWorksheetAction.mockResolvedValueOnce({ ok: false as const, error: 'Cannot read the worksheet right now.' });
    render(<EnginePreviewPanel {...baseProps} />);
    await waitFor(() => {
      expect(screen.getByTestId('engine-preview-error')).toBeInTheDocument();
      expect(screen.getByTestId('engine-preview-error').textContent).toContain('Cannot read the worksheet');
    });
  });
});

describe('DestinationEditor engine mode', () => {
  const connection = {
    id: 'conn-1',
    provider: 'google',
    serviceId: 'spreadsheet' as const,
    displayName: 'Sheets A',
    email: 'a@example.com',
    scopeType: 'BUSINESS' as const,
    storeId: null,
  };

  const legacyInitial = {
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
  };

  async function renderToWorksheet() {
    getWorkbookWorksheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheetId: 'wb-1',
        title: 'Order Log',
        worksheets: [
          { sheetId: 0, title: 'Orders', index: 0, rowCount: 100, columnCount: 8, headers: ['Order code', 'Item', 'Qty'] },
        ],
      },
    });
    const user = userEvent.setup();
    render(
      <DestinationEditor storeId="store-1" connections={[connection]} recentOrders={[]} initial={legacyInitial} onSaved={vi.fn()} onCancel={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getByTestId('destination-editor-actions')).toBeInTheDocument(), { timeout: 4000 });
    return user;
  }

  it('switching to a row mode shows the key-column picker and saves an engine destination', async () => {
    const user = await renderToWorksheet();
    expect(screen.getByLabelText('Rows per order')).toBeInTheDocument();

    // Switch the rows-per-order mode to ITEMS → engine controls appear.
    await user.click(screen.getByLabelText('Rows per order'));
    await user.click(screen.getByRole('option', { name: 'One row per item' }));
    expect(screen.getByText(/Hidden key column/)).toBeInTheDocument();

    // Pick a key column away from the matching column.
    await user.click(screen.getByLabelText('Hidden key column'));
    await user.click(screen.getByRole('option', { name: /Column F — reserved/ }));

    saveSpreadsheetDestinationAction.mockResolvedValueOnce({ ok: true, data: { destinationId: 'dest-1' } });
    await user.click(screen.getByRole('button', { name: 'Save row layout' }));
    await waitFor(() => expect(saveSpreadsheetDestinationAction).toHaveBeenCalled());
    const payload = saveSpreadsheetDestinationAction.mock.calls[0]![0];
    expect(payload.mappings).toEqual([]);
    expect(payload.keyColumnIndex).toBe(5);
    expect(payload.rowGeneration).not.toBeNull();
    expect(payload.rowGeneration.mode).toBe('ITEMS');
    expect(payload.rowGeneration.templates[0].source).toEqual({ kind: 'collection', path: 'order.items' });
    expect(screen.queryByTestId('sheet-preview-table')).not.toBeInTheDocument();
  });

  it('legacy mode keeps the legacy editor and saves without engine fields', async () => {
    const user = await renderToWorksheet();
    expect(screen.queryByText(/Hidden key column/)).not.toBeInTheDocument();
    expect(screen.getByTestId('sheet-preview-table')).toBeInTheDocument();
    void user;
    saveSpreadsheetDestinationAction.mockResolvedValueOnce({ ok: true, data: { destinationId: 'dest-1' } });
    await user.click(screen.getByRole('button', { name: 'Save mapping' }));
    await waitFor(() => expect(saveSpreadsheetDestinationAction).toHaveBeenCalled());
    const payload = saveSpreadsheetDestinationAction.mock.calls[0]![0];
    expect(payload.keyColumnIndex).toBeNull();
    expect(payload.rowGeneration).toBeNull();
    expect(payload.mappings.length).toBeGreaterThan(0);
  });
});

describe('SpreadsheetManualDialog', () => {
  it('opens the guide, shows walkthrough content generated from the registries, and closes cleanly', async () => {
    const user = userEvent.setup();
    render(<SpreadsheetManualDialog />);
    await user.click(screen.getByTestId('spreadsheet-manual-open'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Getting started')).toBeInTheDocument();
    expect(within(dialog).getByText('Repeating text inside ONE cell')).toBeInTheDocument();
    // The function catalogue is generated from SPREADSHEET_FUNCTIONS — every
    // registered function is documented by its signature.
    expect(within(dialog).getAllByText(/upper\(/).length).toBeGreaterThan(0);
    expect(within(dialog).getAllByText(/default\(/).length).toBeGreaterThan(0);
    // Closing (Escape) restores the page without leaving overlays behind.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('legacyRowGeneration maps legacy mappings to the canonical tLegacy config (compat contract)', () => {
    const legacy = legacyRowGeneration([
      { columnIndex: 0, template: '{{order.code}}' },
      { columnIndex: 2, template: '{{order.customerName}}' },
    ]);
    expect(legacy.mode).toBe('RECORD');
    expect(legacy.templates).toHaveLength(1);
    expect(legacy.templates[0]!.id).toBe('tLegacy');
    expect(legacy.templates[0]!.source).toEqual({ kind: 'record' });
    expect(legacy.templates[0]!.unitExpression ?? null).toBeNull();
    expect(legacy.templates[0]!.mappings).toHaveLength(2);
  });
});
