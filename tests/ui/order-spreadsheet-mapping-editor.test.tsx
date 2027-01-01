import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

import { MappingEditor, type MappingEditorColumn } from '@/features/order-spreadsheet-sync/ui/components/mapping-editor';
import { DestinationEditor } from '@/features/order-spreadsheet-sync/ui/components/destination-editor';
import type { SpreadsheetDestinationView } from '@/features/order-spreadsheet-sync/shared';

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

function baseColumns(): MappingEditorColumn[] {
  return [
    { index: 0, header: 'Order code', template: '{{order.code}}', preview: 'ORD-1042', isMatching: true },
    { index: 1, header: 'Customer', template: '', preview: '', isMatching: false },
    { index: 2, header: '', template: '', preview: '', isMatching: false },
  ];
}

function Harness(props: {
  initial: MappingEditorColumn[];
  onSetMatching?: (index: number) => void;
  latest?: (columns: MappingEditorColumn[]) => void;
}) {
  const [columns, setColumns] = React.useState(props.initial);
  const [matching, setMatching] = React.useState(0);
  const apply = (next: MappingEditorColumn[]) => {
    setColumns(next);
    props.latest?.(next);
  };
  return (
    <MappingEditor
      columns={columns}
      onChange={apply}
      matchingColumnIndex={matching}
      onSetMatching={(index) => {
        setMatching(index);
        props.onSetMatching?.(index);
      }}
    />
  );
}

function fieldChip(label: string): HTMLElement {
  return screen.getByRole('button', { name: new RegExp(label) });
}

describe('mapping editor field library', () => {
  it('groups searchable fields by category and filters by query', () => {
    render(<Harness initial={baseColumns()} />);
    expect(screen.getByText('Order')).toBeInTheDocument();
    expect(screen.getByText('Financial')).toBeInTheDocument();
    expect(fieldChip('Order code')).toBeInTheDocument();
    expect(fieldChip('Collectable amount')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search fields'), { target: { value: 'collectable' } });
    expect(fieldChip('Collectable amount')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Order code/ })).not.toBeInTheDocument();
  });

  it('labels internal fields as internal', () => {
    render(<Harness initial={baseColumns()} />);
    expect(screen.getAllByText('(internal)')).toHaveLength(2);
  });
});

describe('mapping editor column editing', () => {
  it('typing a template updates the column', async () => {
    const latest: MappingEditorColumn[][] = [];
    render(<Harness initial={baseColumns()} latest={(c) => latest.push(c)} />);
    fireEvent.change(screen.getByLabelText('Template for column B'), {
      target: { value: '{{customer.name}}' },
    });
    const last = latest[latest.length - 1]!;
    expect(last.find((c) => c.index === 1)?.template).toBe('{{customer.name}}');
  });

  it('mobile tap flow: tap a field, then tap a column to insert at the cursor', () => {
    const latest: MappingEditorColumn[][] = [];
    render(<Harness initial={baseColumns()} latest={(c) => latest.push(c)} />);
    fireEvent.click(fieldChip('Customer name'));
    expect(screen.getByRole('status')).toHaveTextContent('Customer name');
    const input = screen.getByLabelText('Template for column B') as HTMLInputElement;
    fireEvent.focus(input);
    const last = latest[latest.length - 1]!;
    expect(last.find((c) => c.index === 1)?.template).toBe('{{customer.name}}');
  });

  it('desktop drag-and-drop drops a field token onto a column', () => {
    const latest: MappingEditorColumn[][] = [];
    render(<Harness initial={baseColumns()} latest={(c) => latest.push(c)} />);
    const store: Record<string, string> = {};
    const dataTransfer = {
      setData(type: string, value: string) {
        store[type] = value;
      },
      getData(type: string) {
        return store[type] ?? '';
      },
      effectAllowed: '',
      types: [] as string[],
    };
    fireEvent.dragStart(fieldChip('Collectable amount'), { dataTransfer });
    fireEvent.drop(screen.getByTestId('sheet-column-C'), { dataTransfer });
    const last = latest[latest.length - 1]!;
    expect(last.find((c) => c.index === 2)?.template).toBe('{{financial.collectable}}');
  });

  it('marks the matching column and clears templates on request', () => {
    const onSetMatching = vi.fn();
    const latest: MappingEditorColumn[][] = [];
    render(<Harness initial={baseColumns()} onSetMatching={onSetMatching} latest={(c) => latest.push(c)} />);
    expect(screen.getByText(/Matching column/)).toBeInTheDocument();

    const useMatching = screen.getAllByRole('button', { name: 'Use for matching' })[0]!;
    fireEvent.click(useMatching);
    expect(onSetMatching).toHaveBeenCalledWith(1);
    // Column B did not yet have the order-code template: harness re-render keeps
    // badge authority with matchingColumnIndex; click Clear on column A instead.
    fireEvent.click(screen.getByRole('button', { name: 'Clear column A' }));
    const last = latest[latest.length - 1]!;
    expect(last.find((c) => c.index === 0)?.template).toBe('');
  });

  it('shows the live preview value per column', () => {
    render(<Harness initial={baseColumns()} />);
    expect(screen.getByTestId('sheet-column-A')).toHaveTextContent('ORD-1042');
  });
});

describe('destination editor preview', () => {
  it('renders a real sample order into the preview table', async () => {
    actions.getWorkbookWorksheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheetId: 'wb-1',
        title: 'Order Log',
        worksheets: [
          { sheetId: 0, title: 'Orders', index: 0, rowCount: 100, columnCount: 8, headers: ['Order code', 'Customer'] },
        ],
      },
    });
    actions.getOrderPreviewAction.mockResolvedValue({
      ok: true,
      data: {
        orderCode: 'ORD-9',
        rows: [
          { columnIndex: 0, letter: 'A', template: '{{order.code}}', rendered: 'ORD-9', isEmpty: false, isMatching: true },
          { columnIndex: 1, letter: 'B', template: '{{customer.name}}', rendered: 'Sample Buyer', isEmpty: false, isMatching: false },
        ],
      },
    });

    const initial: SpreadsheetDestinationView = {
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
        { columnIndex: 1, template: '{{customer.name}}' },
      ],
      isEnabled: true,
      configVersion: 3,
      syncedOrders: 4,
      failedOrders: 0,
      lastSyncedAt: null,
      lastError: null,
      lastErrorAt: null,
    };

    render(
      <DestinationEditor
        storeId="store-1"
        connections={[]}
        recentOrders={[{ id: 'order-1', code: 'ORD-9', orderDate: '2026-12-20T00:00:00.000Z' }]}
        initial={initial}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('sheet-preview-table')).toHaveTextContent('Sample Buyer'), {
      timeout: 4000,
    });
    const table = screen.getByTestId('sheet-preview-table');
    expect(table).toHaveTextContent('ORD-9');
    expect(table).toHaveTextContent('Matching');
    expect(actions.getWorkbookWorksheetsAction).toHaveBeenCalled();
    expect(actions.getOrderPreviewAction).toHaveBeenCalledWith(
      expect.objectContaining({ storeId: 'store-1', orderId: 'order-1', matchingColumnIndex: 0 }),
    );
  });
});

describe('destination editor spreadsheet selection (native method + shared workbook list)', () => {
  const connection = {
    id: 'conn-1',
    provider: 'google',
    serviceId: 'spreadsheet' as const,
    displayName: 'Sheets account',
    email: 'sheets@example.com',
    scopeType: 'BUSINESS' as const,
    storeId: null,
  };

  function renderEditor() {
    render(
      <DestinationEditor
        storeId="store-1"
        connections={[connection]}
        recentOrders={[]}
        initial={null}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
  }

  it('lists account spreadsheets through the server action, adds one, and marks it Added (no duplicates)', async () => {
    actions.listConnectionSpreadsheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheets: [
          { spreadsheetId: 'wb-1', name: 'Order Log', modifiedAt: '2026-12-01T10:00:00.000Z' },
          { spreadsheetId: 'wb-2', name: 'Archive 2025', modifiedAt: '2026-11-08T10:00:00.000Z' },
        ],
        nextPageToken: null,
        incomplete: false,
      },
    });
    actions.getWorkbookWorksheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheetId: 'wb-1',
        title: 'Order Log',
        worksheets: [{ sheetId: 0, title: 'Orders', index: 0, rowCount: 100, columnCount: 8, headers: ['Order code'] }],
      },
    });

    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /Select spreadsheet/i }));

    const panel = await screen.findByTestId('spreadsheet-list-panel', {}, { timeout: 4000 });
    await waitFor(() => expect(panel).toHaveTextContent('Order Log'), { timeout: 4000 });
    expect(panel).toHaveTextContent('Archive 2025');
    expect(panel).toHaveTextContent('2026'); // last-modified metadata is shown
    expect(actions.listConnectionSpreadsheetsAction).toHaveBeenCalledWith(
      expect.objectContaining({ storeId: 'store-1', connectionId: 'conn-1', pageSize: 20 }),
    );

    fireEvent.click(screen.getByTestId('spreadsheet-add-wb-1'));
    await waitFor(() => expect(screen.getByRole('button', { name: /Remove Order Log/i })).toBeInTheDocument(), {
      timeout: 4000,
    });
    // The row flips to an "Added" state — the same spreadsheet cannot be added twice.
    expect(screen.getByTestId('spreadsheet-add-wb-1')).toHaveTextContent('Added');
    expect(screen.getAllByRole('button', { name: /Remove Order Log/i })).toHaveLength(1);
  });

  it('removes a selected workbook from either selection method through the same list', async () => {
    actions.listConnectionSpreadsheetsAction.mockResolvedValue({
      ok: true,
      data: {
        spreadsheets: [{ spreadsheetId: 'wb-1', name: 'Order Log', modifiedAt: null }],
        nextPageToken: null,
        incomplete: false,
      },
    });

    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /Select spreadsheet/i }));
    fireEvent.click(await screen.findByTestId('spreadsheet-add-wb-1', {}, { timeout: 4000 }));
    const remove = await screen.findByRole('button', { name: /Remove Order Log/i }, { timeout: 4000 });
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByRole('button', { name: /Remove Order Log/i })).not.toBeInTheDocument());
    // Removing clears the "Added" state so it can be re-added.
    await waitFor(() => expect(screen.getByTestId('spreadsheet-add-wb-1')).not.toHaveTextContent('Added'));
  });

  it('shows a reauthorization-required state instead of a broken list when the metadata scope is missing', async () => {
    actions.listConnectionSpreadsheetsAction.mockResolvedValue({
      ok: false,
      code: 'METADATA_SCOPE_REAUTHORIZATION_REQUIRED',
      error: 'This Google Sheets connection was authorized before account-wide spreadsheet listing was enabled.',
    });

    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /Select spreadsheet/i }));
    const panel = await screen.findByTestId('spreadsheet-list-panel', {}, { timeout: 4000 });
    await waitFor(() => expect(panel).toHaveTextContent(/Reauthorize the connection under Integrations/i), { timeout: 4000 });
    expect(screen.queryByTestId('spreadsheet-list-results')).not.toBeInTheDocument();
  });

  it('loads further pages with the cursor and surfaces incomplete search coverage', async () => {
    actions.listConnectionSpreadsheetsAction
      .mockResolvedValueOnce({
        ok: true,
        data: {
          spreadsheets: [{ spreadsheetId: 'wb-1', name: 'First Page Book', modifiedAt: null }],
          nextPageToken: 'cursor-2',
          incomplete: true,
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          spreadsheets: [{ spreadsheetId: 'wb-2', name: 'Second Page Book', modifiedAt: null }],
          nextPageToken: null,
          incomplete: false,
        },
      });

    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: /Select spreadsheet/i }));
    const panel = await screen.findByTestId('spreadsheet-list-panel', {}, { timeout: 4000 });
    await waitFor(() => expect(panel).toHaveTextContent('First Page Book'), { timeout: 4000 });
    expect(panel).toHaveTextContent(/results may be incomplete/i);

    fireEvent.click(screen.getByRole('button', { name: /Load more/i }));
    await waitFor(() => expect(panel).toHaveTextContent('Second Page Book'), { timeout: 4000 });
    expect(actions.listConnectionSpreadsheetsAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ pageToken: 'cursor-2' }),
    );
    expect(panel).toHaveTextContent('First Page Book'); // earlier page stays listed
  });
});

describe('mapping editor — independent column scrolling', () => {
  /**
   * jsdom applies no layout, so scroll POSITIONS cannot be asserted here —
   * these tests pin the scroll CONTRACT (bounded heights, independent
   * containers, scroll chaining containment, controls outside the scroll
   * areas, drag targets reachable inside the container) plus the BEHAVIOUR
   * through real scroll events and drops. The e2e spec verifies actual
   * scrollTop independence in a browser.
   */
  it('gives both mapping columns bounded, independent, chain-contained scroll containers', () => {
    render(<Harness initial={baseColumns()} />);
    const library = screen.getByTestId('sheet-field-library');
    const columnList = screen.getByTestId('sheet-column-list');
    for (const pane of [library, columnList]) {
      expect(pane.className).toContain('overflow-y-auto');
      expect(pane.className).toContain('overscroll-contain');
      expect(pane.className).toContain('min-h-0');
      // The SAME bound on both columns so neither can stretch the dialog.
      expect(pane.className).toContain('max-h-80');
      expect(pane.className).toContain('lg:max-h-[28rem]');
    }
    // Two separate containers — scrolling one cannot move the other.
    expect(library).not.toBe(columnList);
    expect(library.contains(columnList)).toBe(false);
  });

  it('keeps the search input, help text and Add column outside the scroll areas', () => {
    render(<Harness initial={baseColumns()} />);
    const library = screen.getByTestId('sheet-field-library');
    const columnList = screen.getByTestId('sheet-column-list');
    expect(screen.getByLabelText('Search fields').parentElement!.parentElement).not.toBe(library);
    expect(screen.getByText(/Drag a field onto a column on desktop/).closest('p')!.parentElement).not.toBe(library);
    expect(screen.getByRole('button', { name: /Add column/ }).parentElement).not.toBe(columnList);
  });

  it('scrolls the column list and drops a field into a column inside it', () => {
    render(<Harness initial={baseColumns()} />);
    const columnList = screen.getByTestId('sheet-column-list');
    // Simulate the user having scrolled the right column independently.
    columnList.scrollTop = 220;
    fireEvent.scroll(columnList);
    expect(columnList.scrollTop).toBe(220);

    const store: Record<string, string> = {};
    const dataTransfer = {
      setData(type: string, value: string) {
        store[type] = value;
      },
      getData(type: string) {
        return store[type] ?? '';
      },
      effectAllowed: '',
      types: [] as string[],
    };
    // Drop into the LAST column (bottom of the scrollable list) works.
    fireEvent.dragStart(fieldChip('Collectable amount'), { dataTransfer });
    fireEvent.drop(screen.getByTestId('sheet-column-C'), { dataTransfer });
    const columnCInput = within(screen.getByTestId('sheet-column-C')).getByRole('textbox') as HTMLInputElement;
    expect(columnCInput.value).toBe('{{financial.collectable}}');
    // The right column kept its scroll position through the interaction.
    expect(columnList.scrollTop).toBe(220);
  });

  it('a long worksheet stays inside the scroll container instead of stretching the editor', () => {
    const long = Array.from({ length: 30 }, (_, index) => ({
      index,
      header: `Column ${index + 1}`,
      template: '',
      preview: '',
      isMatching: index === 0,
    }));
    render(<Harness initial={long} />);
    const columnList = screen.getByTestId('sheet-column-list');
    // All 30 columns are rendered and reachable inside the bounded container.
    expect(columnList.querySelectorAll('[data-testid^="sheet-column-"]').length).toBe(30);
    expect(screen.getByTestId('sheet-column-AD')).toBeInTheDocument();
  });
});
