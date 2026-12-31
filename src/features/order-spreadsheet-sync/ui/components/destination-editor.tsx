'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { ArrowLeft, FileSpreadsheet, FolderOpen, ListPlus, Loader2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  getOrderPreviewAction,
  getSpreadsheetPickerConfigAction,
  getWorkbookWorksheetsAction,
  saveSpreadsheetDestinationAction,
} from '@/features/order-spreadsheet-sync/server/actions';
import {
  columnIndexToLetter,
  templateFieldToken,
  validateDestinationMapping,
  validateTemplate,
  ORDER_CODE_FIELD_PATH,
  type AvailableConnection,
  type SpreadsheetColumnMapping,
  type SpreadsheetDestinationView,
  type WorkbookWorksheetView,
} from '../../shared';
import { useGooglePicker, type PickedWorkbook } from '../hooks/use-google-picker';
import { MappingEditor, type MappingEditorColumn } from './mapping-editor';
import { SpreadsheetListPanel } from './spreadsheet-list-panel';

type RecentOrder = { id: string; code: string; orderDate: string };

type SelectedWorksheet = {
  spreadsheetId: string;
  spreadsheetTitle: string;
  worksheetId: number;
  worksheetTitle: string;
};

const MIN_INITIAL_COLUMNS = 4;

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
  const { openPicker, closePicker } = useGooglePicker();

  const [connectionId, setConnectionId] = React.useState(initial?.connectionId ?? (connections.length === 1 ? connections[0]!.id : ''));
  const [workbooks, setWorkbooks] = React.useState<PickedWorkbook[]>([]);
  const [worksheetsByWorkbook, setWorksheetsByWorkbook] = React.useState<Record<string, WorkbookWorksheetView[]>>({});
  const [loadingWorkbookId, setLoadingWorkbookId] = React.useState<string | null>(null);
  // `pickerBusy` covers INITIALIZATION only (script load + module init +
  // open). The hook resolves `openPicker` the moment the Picker window is
  // visible, so the spinner never keeps spinning while the user selects.
  const [pickerBusy, setPickerBusy] = React.useState(false);
  const [listOpen, setListOpen] = React.useState(false);
  const [reauthorizationNeeded, setReauthorizationNeeded] = React.useState(false);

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
  const [columns, setColumns] = React.useState<MappingEditorColumn[]>([]);
  const [sampleOrderId, setSampleOrderId] = React.useState(recentOrders[0]?.id ?? '');
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  const [saveErrors, setSaveErrors] = React.useState<string[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [headersLoadedFor, setHeadersLoadedFor] = React.useState<string | null>(null);

  // The Picker's access token belongs to the selected connection: switching
  // connections (or the editor mounting with no connection) ends any live
  // session so it can never run under a stale token.
  React.useEffect(() => {
    closePicker();
  }, [connectionId, closePicker]);

  const mappings = React.useMemo<SpreadsheetColumnMapping[]>(
    () =>
      columns
        .filter((c) => c.template.trim() !== '')
        .map((c) => ({ columnIndex: c.index, template: c.template }))
        .sort((a, b) => a.columnIndex - b.columnIndex),
    [columns],
  );

  const validationErrors = React.useMemo(() => {
    if (!selected) return [];
    const errors = validateDestinationMapping({ mappings, matchingColumnIndex, headerRow, dataStartRow });
    return errors;
  }, [mappings, matchingColumnIndex, headerRow, dataStartRow, selected]);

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
  const headerRowTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => {
    if (!selected || headersLoadedFor === null) return;
    const key = `${selected.spreadsheetId}:${selected.worksheetId}:${headerRow}`;
    if (key === headersLoadedFor) return;
    if (headerRowTimer.current) clearTimeout(headerRowTimer.current);
    headerRowTimer.current = setTimeout(async () => {
      const data = await loadWorksheets(selected.spreadsheetId, headerRow);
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

  // Live preview against a real sample order (debounced, read-only).
  const previewSignature = React.useMemo(
    () => JSON.stringify({ mappings, matchingColumnIndex, sampleOrderId }),
    [mappings, matchingColumnIndex, sampleOrderId],
  );
  React.useEffect(() => {
    if (!selected || !sampleOrderId || mappings.length === 0) return;
    const timer = setTimeout(async () => {
      const response = await getOrderPreviewAction({
        storeId,
        orderId: sampleOrderId,
        mappings,
        matchingColumnIndex,
      });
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
  }, [previewSignature, mappings, matchingColumnIndex, sampleOrderId, storeId, selected]);

  // Shared workbook collection for BOTH selection methods: Google Picker
  // and the native selector add into the same list, dedupe by spreadsheet
  // id, then load worksheets through the same BMS server action.
  const addWorkbooks = React.useCallback(
    (picked: PickedWorkbook[]) => {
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

  const pickWorkbooks = async () => {
    if (!connectionId) {
      toast.error('Choose a Google Sheets connection first.');
      return;
    }
    setPickerBusy(true);
    setReauthorizationNeeded(false);
    try {
      const session = await getSpreadsheetPickerConfigAction({ storeId, connectionId });
      if (!session.ok) {
        if (session.code === 'PICKER_REAUTHORIZATION_REQUIRED') setReauthorizationNeeded(true);
        throw new Error(session.error);
      }
      if (!session.data.projectNumber) {
        toast.error('Google Picker is not configured: the Google Cloud project number is missing. Ask an administrator to set it in Settings \u2192 Integrations \u2192 Google (numeric project number, not the project ID).');
        return;
      }
      if (!session.data.apiKey) {
        toast.error('Workbook picking needs a Google browser API key configured by the operator. Ask an administrator to add the Sheets developer key, then try again.');
        return;
      }
      // Resolves as soon as the Picker window is visible (or throws with an
      // actionable message if loading/initialization failed or timed out).
      // Selection happens in the callback below; `finally` then stops the
      // initialization spinner — the Picker itself owns the user's time.
      await openPicker({
        apiKey: session.data.apiKey,
        accessToken: session.data.accessToken,
        projectNumber: session.data.projectNumber,
        onPicked: (picked) => addWorkbooks(picked),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Workbook picking could not start.');
    } finally {
      setPickerBusy(false);
    }
  };

  const save = async () => {
    if (!selected) return;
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
        mappings,
        isEnabled: initial?.isEnabled ?? true,
      });
      if (!response.ok) throw new Error(response.error);
      toast.success(
        isEdit
          ? 'Mapping saved. Changed orders will re-sync to this worksheet.'
          : `“${selected.worksheetTitle}” will now receive this store’s orders.`,
      );
      onSaved();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The destination could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const columnTemplateErrors = columns.flatMap((column) =>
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
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => void pickWorkbooks()} disabled={pickerBusy || connections.length === 0}>
                {pickerBusy ? <Loader2 className="size-4 animate-spin" /> : <FolderOpen className="size-4" />}
                Browse Google Drive
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (!connectionId) {
                    toast.error('Choose a Google Sheets connection first.');
                    return;
                  }
                  setListOpen((open) => !open);
                }}
                disabled={connections.length === 0}
              >
                <ListPlus className="size-4" />
                Select spreadsheet
              </Button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Both options run under the selected connection’s Google account — select several workbooks in any
            combination. Only the workbook and worksheet references are saved; BMS lists names only and never
            downloads your files.
          </p>
          {reauthorizationNeeded ? (
            <p className="rounded-md bg-warning/15 px-3 py-2 text-sm text-warning-foreground" role="alert">
              This connection was authorized before workbook picking existed. Reauthorize it under Integrations to
              grant file-selection access, then pick again.
            </p>
          ) : null}

          {listOpen && connectionId ? (
            <SpreadsheetListPanel
              storeId={storeId}
              connectionId={connectionId}
              selectedIds={workbooks.map((w) => w.id)}
              onAdd={(workbook) => addWorkbooks([workbook])}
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

          <MappingEditor
            columns={columns}
            onChange={setColumns}
            onSetMatching={handleSetMatching}
            matchingColumnIndex={matchingColumnIndex}
          />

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

          <div className="overflow-x-auto rounded-lg border" data-testid="sheet-preview-table">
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
                    <td className="max-w-40 truncate px-2.5 py-1.5">{column.header || '—'}</td>
                    <td className="max-w-56 truncate px-2.5 py-1.5 font-mono">{column.template || '—'}</td>
                    <td className="max-w-56 truncate px-2.5 py-1.5">{column.preview || '—'}</td>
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

          {saveErrors.length > 0 ? (
            <ul className="space-y-0.5 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              {saveErrors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
            <Button type="button" variant="outline" onClick={onCancel} disabled={saving}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void save()} disabled={saving || validationErrors.length > 0}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {isEdit ? 'Save mapping' : 'Save destination'}
            </Button>
          </div>
          {validationErrors.length > 0 ? (
            <p className="text-right text-xs text-muted-foreground">
              Fix the highlighted issues to save: {validationErrors[0]}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
          Choose a workbook, then a worksheet, to design its columns.
        </p>
      )}
    </div>
  );
}
