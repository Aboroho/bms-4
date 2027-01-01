'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { ArrowLeft, FileSpreadsheet, ListPlus, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  getOrderPreviewAction,
  getWorkbookWorksheetsAction,
  saveSpreadsheetDestinationAction,
} from '@/features/order-spreadsheet-sync/server/actions';
import {
  columnIndexToLetter,
  templateFieldToken,
  validateDestinationMapping,
  validateTemplate,
  validateWorksheetConfig,
  ENGINE_MAX_COLUMN_INDEX,
  ORDER_CODE_FIELD_PATH,
  type AvailableConnection,
  type SelectedWorkbook,
  type SpreadsheetColumnMapping,
  type SpreadsheetDestinationView,
  type WorkbookWorksheetView,
  type WorksheetRowGeneration,
} from '../../shared';
import { MappingEditor, type MappingEditorColumn } from './mapping-editor';
import { RowGenerationEditor } from './row-generation-editor';
import { EnginePreviewPanel } from './engine-preview-panel';
import { SpreadsheetManualDialog } from './spreadsheet-manual-dialog';
import { SpreadsheetListPanel } from './spreadsheet-list-panel';
import { ORDERS_SPREADSHEET_ADAPTER } from '../../shared';

type RecentOrder = { id: string; code: string; orderDate: string };

type SelectedWorksheet = {
  spreadsheetId: string;
  spreadsheetTitle: string;
  worksheetId: number;
  worksheetTitle: string;
};

const MIN_INITIAL_COLUMNS = 4;
const LIST_PANEL_ID = 'spreadsheet-list-panel';

function buildColumns(
  headers: string[],
  existingMappings: SpreadsheetColumnMapping[],
  matchingColumnIndex: number,
  fresh: boolean,
): MappingEditorColumn[] {
  const mappedIndexes = existingMappings.map((m) => m.columnIndex);
  const count = Math.max(
    headers.length,
    mappedIndexes.length > 0 ? Math.max(...mappedIndexes) + 1 : 0,
    matchingColumnIndex + 1,
    MIN_INITIAL_COLUMNS,
  );
  const byIndex = new Map(existingMappings.map((m) => [m.columnIndex, m.template]));
  const columns: MappingEditorColumn[] = Array.from({ length: count }, (_, index) => ({
    index,
    header: headers[index] ?? '',
    template: byIndex.get(index) ?? '',
    preview: '',
    isMatching: index === matchingColumnIndex,
  }));
  if (fresh && matchingColumnIndex < columns.length && !columns[matchingColumnIndex]!.template) {
    columns[matchingColumnIndex] = { ...columns[matchingColumnIndex]!, template: templateFieldToken(ORDER_CODE_FIELD_PATH) };
  }
  return columns;
}

/** Renders spreadsheet cell text exactly as it will land: newlines become line breaks. */
function CellText({ value, className }: { value: string; className?: string }) {
  return <span className={`whitespace-pre-line break-words ${className ?? ''}`}>{value}</span>;
}

export function DestinationEditor(props: {
  storeId: string;
  connections: AvailableConnection[];
  recentOrders: RecentOrder[];
  initial?: SpreadsheetDestinationView | null;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { storeId, connections, recentOrders, initial, onSaved, onCancel } = props;
  const isEdit = Boolean(initial);

  const [connectionId, setConnectionId] = React.useState(initial?.connectionId ?? (connections.length === 1 ? connections[0]!.id : ''));
  const [workbooks, setWorkbooks] = React.useState<SelectedWorkbook[]>([]);
  const [worksheetsByWorkbook, setWorksheetsByWorkbook] = React.useState<Record<string, WorkbookWorksheetView[]>>({});
  const [loadingWorkbookId, setLoadingWorkbookId] = React.useState<string | null>(null);
  const [listOpen, setListOpen] = React.useState(false);

  const [selected, setSelected] = React.useState<SelectedWorksheet | null>(
    initial
      ? {
          spreadsheetId: initial.spreadsheetId,
          spreadsheetTitle: initial.spreadsheetTitle ?? initial.spreadsheetId,
          worksheetId: initial.worksheetId,
          worksheetTitle: initial.worksheetTitle,
        }
      : null,
  );
  const [headerRow, setHeaderRow] = React.useState(initial?.headerRow ?? 1);
  const [dataStartRow, setDataStartRow] = React.useState(initial?.dataStartRow ?? 2);
  const [matchingColumnIndex, setMatchingColumnIndex] = React.useState(initial?.matchingColumnIndex ?? 0);
  const [rowGeneration, setRowGeneration] = React.useState<WorksheetRowGeneration | null>(initial?.rowGeneration ?? null);
  const [keyColumnIndex, setKeyColumnIndex] = React.useState<number | null>(initial?.keyColumnIndex ?? null);
  const [columns, setColumns] = React.useState<MappingEditorColumn[]>([]);
  const [sampleOrderId, setSampleOrderId] = React.useState(recentOrders[0]?.id ?? '');
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  const [saveErrors, setSaveErrors] = React.useState<string[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [headersLoadedFor, setHeadersLoadedFor] = React.useState<string | null>(null);

  // A workbook selected under one Google account must never be saved through
  // another connection: changing the connection clears EVERY
  // connection-specific selection (workbooks, worksheets cache, selected
  // worksheet, loaded headers, preview). The editor's own mount state (edit
  // mode) is untouched, and the FIRST connection selection when creating a
  // destination starts the workflow — only an actual switch clears.
  const prevConnectionId = React.useRef<string | null>(connectionId);
  React.useEffect(() => {
    const previous = prevConnectionId.current;
    prevConnectionId.current = connectionId;
    if (!previous || previous === connectionId) return;
    setWorkbooks([]);
    setWorksheetsByWorkbook({});
    setLoadingWorkbookId(null);
    setSelected(null);
    setColumns([]);
    setHeadersLoadedFor(null);
    setPreviewError(null);
    setSaveErrors([]);
    setRowGeneration(null);
    setKeyColumnIndex(null);
  }, [connectionId]);

  const mappings = React.useMemo<SpreadsheetColumnMapping[]>(
    () =>
      columns
        .filter((c) => c.template.trim() !== '')
        .map((c) => ({ columnIndex: c.index, template: c.template }))
        .sort((a, b) => a.columnIndex - b.columnIndex),
    [columns],
  );

  const engineMode = rowGeneration !== null;

  const validationErrors = React.useMemo(() => {
    if (!selected) return [];
    if (!engineMode) {
      return validateDestinationMapping({ mappings, matchingColumnIndex, headerRow, dataStartRow });
    }
    if (keyColumnIndex === null) return ['Choose the hidden key column for this worksheet.'];
    const issues = validateWorksheetConfig(
      {
        worksheetId: selected.worksheetId,
        worksheetTitle: selected.worksheetTitle,
        headerRow,
        dataStartRow,
        matchingColumnIndex,
        keyColumnIndex,
        rowGeneration,
      },
      // The Orders adapter is available client-side by design; validation
      // here mirrors exactly what the server re-runs before saving.
      ORDERS_SPREADSHEET_ADAPTER,
    );
    return issues;
  }, [engineMode, mappings, matchingColumnIndex, headerRow, dataStartRow, keyColumnIndex, rowGeneration, selected]);

  const loadWorksheets = React.useCallback(
    async (spreadsheetId: string, atHeaderRow: number) => {
      setLoadingWorkbookId(spreadsheetId);
      try {
        const response = await getWorkbookWorksheetsAction({
          storeId,
          connectionId: initial?.connectionId ?? connectionId,
          spreadsheetId,
          headerRow: atHeaderRow,
        });
        if (!response.ok) throw new Error(response.error);
        setWorksheetsByWorkbook((current) => ({
          ...current,
          [spreadsheetId]: response.data.worksheets,
        }));
        return response.data;
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'The workbook could not be loaded.');
        return null;
      } finally {
        setLoadingWorkbookId(null);
      }
    },
    [connectionId, initial?.connectionId, storeId],
  );

  // Edit mode: load the destination workbook's headers once per destination.
  const initialLoadId = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!initial || initialLoadId.current === initial.id) return;
    initialLoadId.current = initial.id;
    let cancelled = false;
    void (async () => {
      const data = await loadWorksheets(initial.spreadsheetId, initial.headerRow);
      if (cancelled || !data) return;
      const worksheet = data.worksheets.find((w) => w.sheetId === initial.worksheetId);
      setColumns(
        buildColumns(worksheet?.headers ?? [], initial.mappings, initial.matchingColumnIndex, false),
      );
      setHeadersLoadedFor(`${initial.spreadsheetId}:${initial.worksheetId}:${initial.headerRow}`);
    })();
    return () => {
      cancelled = true;
    };
  }, [initial, loadWorksheets]);

  const selectWorksheet = React.useCallback(
    async (worksheet: WorkbookWorksheetView, spreadsheetId: string, spreadsheetTitle: string) => {
      const alreadySelected =
        selected !== null && selected.spreadsheetId === spreadsheetId && selected.worksheetId === worksheet.sheetId;
      const next: SelectedWorksheet = {
        spreadsheetId,
        spreadsheetTitle,
        worksheetId: worksheet.sheetId,
        worksheetTitle: worksheet.title,
      };
      setSelected(next);
      setSaveErrors([]);
      if (alreadySelected && columns.length > 0) return;
      const existingMappings = isEdit && initial ? initial.mappings : [];
      setColumns(buildColumns(worksheet.headers, existingMappings, matchingColumnIndex, !isEdit));
      setHeadersLoadedFor(`${spreadsheetId}:${worksheet.sheetId}:${headerRow}`);
    },
    [columns.length, headerRow, initial, isEdit, matchingColumnIndex, selected],
  );

  // Refresh displayed headers when the header row changes (templates stay put).
  // A sequence ref keeps a slower OLDER response from overwriting a newer
  // selection when the user adjusts the row while a request is in flight.
  const headerRowTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const headerRequestSequence = React.useRef(0);
  React.useEffect(() => {
    if (!selected || headersLoadedFor === null) return;
    const key = `${selected.spreadsheetId}:${selected.worksheetId}:${headerRow}`;
    if (key === headersLoadedFor) return;
    if (headerRowTimer.current) clearTimeout(headerRowTimer.current);
    headerRowTimer.current = setTimeout(async () => {
      const requestId = ++headerRequestSequence.current;
      const data = await loadWorksheets(selected.spreadsheetId, headerRow);
      if (headerRequestSequence.current !== requestId) return;
      if (!data) return;
      const worksheet = data.worksheets.find((w) => w.sheetId === selected.worksheetId);
      if (!worksheet) return;
      setHeadersLoadedFor(key);
      setColumns((current) =>
        current.map((column) => ({ ...column, header: worksheet.headers[column.index] ?? '' })),
      );
      if (dataStartRow <= headerRow) setDataStartRow(headerRow + 1);
    }, 600);
    return () => {
      if (headerRowTimer.current) clearTimeout(headerRowTimer.current);
    };
  }, [headerRow, headersLoadedFor, loadWorksheets, selected, dataStartRow]);

  const handleSetMatching = React.useCallback(
    (columnIndex: number) => {
      setMatchingColumnIndex(columnIndex);
      setColumns((current) =>
        current.map((column) => {
          if (column.index === columnIndex) {
            const template = column.template.trim() ? column.template : templateFieldToken(ORDER_CODE_FIELD_PATH);
            return { ...column, template, isMatching: true };
          }
          return { ...column, isMatching: false };
        }),
      );
    },
    [],
  );

  // Live preview against a real sample order (debounced, read-only). The
  // sequence ref guarantees the LAST requested preview always wins: an older
  // in-flight response can never overwrite a newer mapping/sample choice.
  const previewSignature = React.useMemo(
    () => JSON.stringify({ mappings, matchingColumnIndex, sampleOrderId }),
    [mappings, matchingColumnIndex, sampleOrderId],
  );
  const previewRequestSequence = React.useRef(0);
  React.useEffect(() => {
    if (!selected || !sampleOrderId || mappings.length === 0 || engineMode) return;
    const timer = setTimeout(async () => {
      const requestId = ++previewRequestSequence.current;
      const response = await getOrderPreviewAction({
        storeId,
        orderId: sampleOrderId,
        mappings,
        matchingColumnIndex,
      });
      if (previewRequestSequence.current !== requestId) return;
      if (!response.ok) {
        setPreviewError(response.error);
        return;
      }
      setPreviewError(null);
      const byIndex = new Map(response.data.rows.map((row) => [row.columnIndex, row]));
      setColumns((current) =>
        current.map((column) => {
          const row = byIndex.get(column.index);
          return {
            ...column,
            preview: row ? (row.rendered === null ? '' : String(row.rendered)) : '',
          };
        }),
      );
    }, 500);
    return () => clearTimeout(timer);
  }, [previewSignature, mappings, matchingColumnIndex, sampleOrderId, storeId, selected, engineMode]);

  // Shared workbook collection for the native selector: multiple workbooks,
  // deduplicated by spreadsheet id, worksheets loaded through the same BMS
  // server action. Only ids/titles are stored.
  const addWorkbooks = React.useCallback(
    (picked: SelectedWorkbook[]) => {
      setWorkbooks((current) => {
        const merged = [...current];
        for (const workbook of picked) {
          if (!merged.some((w) => w.id === workbook.id)) merged.push(workbook);
        }
        return merged;
      });
      for (const workbook of picked) {
        void loadWorksheets(workbook.id, headerRow).then((data) => {
          if (data) {
            setWorkbooks((current) =>
              current.map((w) => (w.id === workbook.id ? { ...w, name: data.title || w.name } : w)),
            );
          }
        });
      }
    },
    [headerRow, loadWorksheets],
  );

  const removeWorkbook = (workbookId: string) => {
    setWorkbooks((current) => current.filter((w) => w.id !== workbookId));
    setWorksheetsByWorkbook((current) => {
      const next = { ...current };
      delete next[workbookId];
      return next;
    });
    if (selected?.spreadsheetId === workbookId) {
      setSelected(null);
      setColumns([]);
      setHeadersLoadedFor(null);
    }
  };

  const save = async () => {
    if (!selected || saving) return;
    if (validationErrors.length > 0) {
      setSaveErrors(validationErrors);
      return;
    }
    setSaving(true);
    setSaveErrors([]);
    try {
      const response = await saveSpreadsheetDestinationAction({
        storeId,
        destinationId: initial?.id ?? null,
        connectionId,
        spreadsheetId: selected.spreadsheetId,
        worksheetId: selected.worksheetId,
        headerRow,
        dataStartRow,
        matchingColumnIndex,
        // Engine destinations persist no legacy per-column mappings — the
        // row-generation templates own every cell. Keeping the stale legacy
        // list would resurface dead templates if the mode is switched back.
        mappings: engineMode ? [] : mappings,
        keyColumnIndex: engineMode ? keyColumnIndex : null,
        rowGeneration: engineMode ? rowGeneration : null,
        isEnabled: initial?.isEnabled ?? true,
      });
      if (!response.ok) throw new Error(response.error);
      toast.success(
        isEdit
          ? engineMode
            ? 'Row layout saved. Changed orders will re-sync to this worksheet with the new layout.'
            : 'Mapping saved. Changed orders will re-sync to this worksheet.'
          : `“${selected.worksheetTitle}” will now receive this store’s orders.`,
      );
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The destination could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const columnTemplateErrors = engineMode
    ? []
    : columns.flatMap((column) =>
        validateTemplate(column.template).map((issue) => `Column ${columnIndexToLetter(column.index)}: ${issue}`),
      );

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          <ArrowLeft className="size-4" /> Destinations
        </Button>
        <h3 className="text-sm font-semibold">
          {initial ? `Edit mapping — ${initial.worksheetTitle}` : 'Add a spreadsheet destination'}
        </h3>
      </div>

      {!initial ? (
        <div className="space-y-3 rounded-lg border p-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div className="space-y-1.5">
              <Label htmlFor="sheet-connection">Google Sheets connection</Label>
              {connections.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No Sheets connection is available to you for this store. Connect one under Integrations first.
                </p>
              ) : (
                <Select value={connectionId || undefined} onValueChange={setConnectionId}>
                  <SelectTrigger id="sheet-connection" className="w-full">
                    <SelectValue placeholder="Choose a connection" />
                  </SelectTrigger>
                  <SelectContent>
                    {connections.map((connection) => (
                      <SelectItem key={connection.id} value={connection.id}>
                        {connection.displayName}
                        {connection.email ? ` (${connection.email})` : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <Button
              type="button"
              variant={listOpen ? 'outline' : 'default'}
              onClick={() => {
                if (!connectionId) {
                  toast.error('Choose a Google Sheets connection first.');
                  return;
                }
                setListOpen((open) => !open);
              }}
              disabled={connections.length === 0}
              aria-expanded={listOpen}
              aria-controls={LIST_PANEL_ID}
            >
              <ListPlus className="size-4" />
              {listOpen ? 'Hide spreadsheet list' : 'Select spreadsheet'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            The list runs under the selected connection’s Google account — search by name and add one or several
            workbooks. Only the workbook and worksheet references are saved; BMS lists names only and never
            downloads your files. Changing the connection clears the selection so a workbook is never saved under
            the wrong Google account.
          </p>

          {listOpen && connectionId ? (
            <SpreadsheetListPanel
              key={connectionId}
              storeId={storeId}
              connectionId={connectionId}
              selectedIds={workbooks.map((w) => w.id)}
              onAdd={(workbook) => addWorkbooks([workbook])}
              panelId={LIST_PANEL_ID}
            />
          ) : null}

          {workbooks.length > 0 ? (
            <div className="space-y-3">
              {workbooks.map((workbook) => {
                const sheets = worksheetsByWorkbook[workbook.id];
                return (
                  <div key={workbook.id} className="rounded-md border bg-muted/30 p-2.5">
                    <p className="mb-1.5 flex items-center gap-1.5 text-sm font-medium">
                      <FileSpreadsheet className="size-4 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 truncate">{workbook.name}</span>
                      {loadingWorkbookId === workbook.id ? <Loader2 className="size-4 animate-spin" /> : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="ml-auto h-7 w-7 shrink-0 p-0"
                        aria-label={`Remove ${workbook.name}`}
                        title="Remove this workbook from the selection"
                        onClick={() => removeWorkbook(workbook.id)}
                      >
                        <X className="size-4" />
                      </Button>
                    </p>
                    {!sheets ? (
                      <p className="text-xs text-muted-foreground">Loading worksheets…</p>
                    ) : sheets.length === 0 ? (
                      <p className="text-xs text-muted-foreground">This workbook has no worksheets.</p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {sheets.map((sheet) => {
                          const active = selected?.spreadsheetId === workbook.id && selected.worksheetId === sheet.sheetId;
                          return (
                            <Button
                              key={sheet.sheetId}
                              type="button"
                              size="sm"
                              variant={active ? 'default' : 'outline'}
                              className="h-8 max-w-full"
                              onClick={() => void selectWorksheet(sheet, workbook.id, workbook.name)}
                            >
                              <span className="truncate">{sheet.title}</span>
                            </Button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : (
        <p className="rounded-lg border bg-muted/40 px-3 py-2 text-sm">
          <span className="font-medium">{initial.worksheetTitle}</span> in{' '}
          <span className="font-medium">{initial.spreadsheetTitle ?? 'the selected workbook'}</span>. To use a
          different workbook or worksheet, remove this destination and add a new one — existing spreadsheet rows are
          never deleted.
        </p>
      )}

      {selected ? (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="sheet-header-row">Header row</Label>
              <Input
                id="sheet-header-row"
                type="number"
                min={1}
                value={headerRow}
                onChange={(event) => setHeaderRow(Math.max(0, Number(event.target.value) || 0))}
              />
              <p className="text-xs text-muted-foreground">Row 0 means the sheet has no header row.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sheet-data-row">First data row</Label>
              <Input
                id="sheet-data-row"
                type="number"
                min={1}
                value={dataStartRow}
                onChange={(event) => setDataStartRow(Math.max(0, Number(event.target.value) || 0))}
              />
              <p className="text-xs text-muted-foreground">New orders are appended from here down.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sheet-sample-order">Preview with order</Label>
              {recentOrders.length === 0 ? (
                <p className="text-xs text-muted-foreground">No orders yet — previews appear once an order exists.</p>
              ) : (
                <Select value={sampleOrderId || undefined} onValueChange={setSampleOrderId}>
                  <SelectTrigger id="sheet-sample-order" className="w-full">
                    <SelectValue placeholder="Choose an order" />
                  </SelectTrigger>
                  <SelectContent>
                    {recentOrders.map((order) => (
                      <SelectItem key={order.id} value={order.id}>
                        {order.code}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          </div>

          {/* Mode picker — always visible. RECORD (= null) keeps the
              legacy per-column editor; any row mode swaps it for the
              template editor + key column + engine preview. */}
          <RowGenerationEditor
            matchingColumnIndex={matchingColumnIndex}
            rowGeneration={rowGeneration}
            onChange={setRowGeneration}
            headers={columns.map((column) => column.header)}
          />
          {engineMode ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="sheet-key-column">Hidden key column</Label>
                <Select
                  value={keyColumnIndex === null ? undefined : String(keyColumnIndex)}
                  onValueChange={(value) => setKeyColumnIndex(Number(value))}
                >
                  <SelectTrigger id="sheet-key-column" className="w-full sm:max-w-xs">
                    <SelectValue placeholder="Choose a column" />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: Math.min(ENGINE_MAX_COLUMN_INDEX + 1, 26) }, (_, index) => ({
                      index,
                      letter: columnIndexToLetter(index),
                    }))
                      .filter((column) => column.index !== matchingColumnIndex)
                      .map((column) => (
                        <SelectItem key={column.index} value={String(column.index)}>
                          Column {column.letter} — reserved for BMS row identity
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  A column BMS uses to remember which rows it wrote. Pick one this worksheet does not use for data — nothing
                  else may live there.
                </p>
              </div>
              {selected && keyColumnIndex !== null && connectionId ? (
                <EnginePreviewPanel
                  storeId={storeId}
                  connectionId={initial?.connectionId ?? connectionId}
                  spreadsheetId={selected.spreadsheetId}
                  worksheetId={selected.worksheetId}
                  headerRow={headerRow}
                  dataStartRow={dataStartRow}
                  matchingColumnIndex={matchingColumnIndex}
                  keyColumnIndex={keyColumnIndex}
                  rowGeneration={rowGeneration}
                  preferredSampleId={sampleOrderId || null}
                />
              ) : null}
            </div>
          ) : (
            <MappingEditor
              columns={columns}
              onChange={setColumns}
              onSetMatching={handleSetMatching}
              matchingColumnIndex={matchingColumnIndex}
            />
          )}

          {previewError ? (
            <p className="text-sm text-destructive" role="alert">
              Preview failed: {previewError}
            </p>
          ) : null}
          {columnTemplateErrors.length > 0 ? (
            <ul className="space-y-0.5 text-sm text-destructive" role="alert">
              {columnTemplateErrors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          ) : null}

          {/* Sample preview. Multi-line values (one order line item per line)
              render with real line breaks so alignment can be checked.
              Desktop: the full table. Mobile: compact per-column cards — no
              nested horizontal scrolling, and the dialog never grows wider
              than the viewport. Engine mode renders the spreadsheet-like
              preview above instead. */}
          {!engineMode ? (
          <>
          <div className="hidden overflow-x-auto rounded-lg border sm:block" data-testid="sheet-preview-table">
            <table className="w-full min-w-[34rem] text-left text-xs">
              <thead>
                <tr className="border-b bg-muted/50 text-muted-foreground">
                  <th className="px-2.5 py-1.5 font-medium">Column</th>
                  <th className="px-2.5 py-1.5 font-medium">Existing header</th>
                  <th className="px-2.5 py-1.5 font-medium">Template</th>
                  <th className="px-2.5 py-1.5 font-medium">Sample value</th>
                  <th className="px-2.5 py-1.5 font-medium">Notes</th>
                </tr>
              </thead>
              <tbody>
                {columns.map((column) => (
                  <tr key={column.index} className="border-b last:border-0">
                    <td className="px-2.5 py-1.5 font-semibold">{columnIndexToLetter(column.index)}</td>
                    <td className="max-w-44 px-2.5 py-1.5">
                      <CellText value={column.header || '—'} />
                    </td>
                    <td className="max-w-56 px-2.5 py-1.5 font-mono">
                      <CellText value={column.template || '—'} />
                    </td>
                    <td className="max-w-56 px-2.5 py-1.5" data-testid={`preview-value-${column.index}`}>
                      <CellText value={column.preview || '—'} />
                    </td>
                    <td className="px-2.5 py-1.5">
                      {column.index === matchingColumnIndex ? (
                        <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">Matching</span>
                      ) : null}
                      {column.template && !column.preview ? (
                        <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">Empty</span>
                      ) : null}
                      {!column.template ? (
                        <span className="text-muted-foreground">Unmapped — never written</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="space-y-2 sm:hidden" data-testid="sheet-preview-cards">
            {columns.map((column) => (
              <li key={column.index} className="rounded-lg border p-2.5 text-xs">
                <p className="flex items-center gap-1.5 font-semibold">
                  {columnIndexToLetter(column.index)}
                  {column.index === matchingColumnIndex ? (
                    <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">Matching</span>
                  ) : null}
                  {!column.template ? <span className="font-normal text-muted-foreground">Unmapped — never written</span> : null}
                </p>
                <p className="mt-1 text-muted-foreground">
                  Header: <CellText value={column.header || '—'} />
                </p>
                <p className="mt-0.5 font-mono">
                  Template: <CellText value={column.template || '—'} />
                </p>
                <p className="mt-0.5" data-testid={`preview-card-value-${column.index}`}>
                  Sample: <CellText value={column.preview || '—'} />
                </p>
              </li>
            ))}
          </ul>
          </>
          ) : null}

          {saveErrors.length > 0 ? (
            <ul className="space-y-0.5 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              {saveErrors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          ) : null}
          {validationErrors.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              Fix the highlighted issues to save: {validationErrors[0]}
            </p>
          ) : null}

          {/*
            Sticky action bar: Cancel/Save stay reachable on a LONG editor
            without scrolling to the end. It is part of the scroll flow (it
            never hides the last field — scrolling reveals content above it),
            disables both controls while a save is in flight, and keeps the
            save validation unchanged. The dialog's own close control is
            unaffected.
          */}
          <div
            data-testid="destination-editor-actions"
            className="sticky bottom-0 z-10 mt-4 flex flex-wrap items-center justify-end gap-2 rounded-b-lg border-t bg-background/95 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 backdrop-blur"
          >
            <SpreadsheetManualDialog />
            <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void save()} disabled={saving || validationErrors.length > 0}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {isEdit ? (engineMode ? 'Save row layout' : 'Save mapping') : 'Save destination'}
            </Button>
          </div>
        </div>
      ) : (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          Choose a workbook, then a worksheet, to design its columns.
        </p>
      )}
    </div>
  );
}
