'use client';

import * as React from 'react';
import { AlertTriangle, ArrowDownToLine, Loader2 } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { previewEngineWorksheetAction } from '../../server/actions';
import { columnIndexToLetter, type EnginePreviewResult, type EnginePreviewRowKind, type WorksheetRowGeneration } from '../../shared';

/**
 * The spreadsheet-like preview (§9): the SAME generator, reconciler, and
 * reader the background sync uses, run read-only against the LIVE worksheet
 * and a sample order. Shows generated, existing, updated, removed, and
 * manual rows with the insertion point, deterministic per input.
 */

const KIND_BADGES: Record<EnginePreviewRowKind, { label: string; className: string } | null> = {
  insert: { label: 'New row', className: 'bg-primary text-primary-foreground' },
  update: { label: 'Will update', className: 'bg-amber-500/90 text-white' },
  delete: { label: 'Remove (empty row)', className: 'bg-destructive text-destructive-foreground' },
  unchanged: { label: 'Already synced', className: 'bg-muted text-muted-foreground' },
  other: { label: 'Manual / other', className: 'bg-muted text-muted-foreground' },
  empty: null,
};

function CellText({ value, className }: { value: unknown; className?: string }) {
  const text = value === null || value === undefined || value === '' ? '' : String(value);
  return <span className={cn('whitespace-pre-line break-words', className)}>{text || '—'}</span>;
}

export function EnginePreviewPanel(props: {
  storeId: string;
  connectionId: string;
  spreadsheetId: string;
  worksheetId: number;
  headerRow: number;
  dataStartRow: number;
  matchingColumnIndex: number;
  keyColumnIndex: number;
  rowGeneration: WorksheetRowGeneration;
  /** Seed sample from the editor's own recent-orders list; the panel switches freely. */
  preferredSampleId?: string | null;
}) {
  const { storeId, connectionId, spreadsheetId, worksheetId, headerRow, dataStartRow, matchingColumnIndex, keyColumnIndex, rowGeneration, preferredSampleId } = props;
  const [preview, setPreview] = React.useState<EnginePreviewResult | null>(null);
  const [sampleOrderId, setSampleOrderId] = React.useState<string | null>(preferredSampleId ?? null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  const signature = React.useMemo(
    () =>
      JSON.stringify({
        storeId,
        connectionId,
        spreadsheetId,
        worksheetId,
        headerRow,
        dataStartRow,
        matchingColumnIndex,
        keyColumnIndex,
        rowGeneration,
        sampleOrderId,
      }),
    [storeId, connectionId, spreadsheetId, worksheetId, headerRow, dataStartRow, matchingColumnIndex, keyColumnIndex, rowGeneration, sampleOrderId],
  );

  // Debounced, sequence-guarded: the LAST requested preview always wins; a
  // slower older response can never overwrite newer state.
  const requestSequence = React.useRef(0);
  React.useEffect(() => {
    const timer = setTimeout(async () => {
      const requestId = ++requestSequence.current;
      setLoading(true);
      const response = await previewEngineWorksheetAction({
        storeId,
        connectionId,
        spreadsheetId,
        worksheetId,
        headerRow,
        dataStartRow,
        matchingColumnIndex,
        keyColumnIndex,
        rowGeneration,
        sampleOrderId,
      });
      if (requestSequence.current !== requestId) return;
      setLoading(false);
      if (!response.ok) {
        setError(response.error);
        return;
      }
      setError(null);
      setPreview(response.data);
    }, 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  if (error) {
    return (
      <div className="space-y-2" data-testid="engine-preview-error">
        <p className="text-sm font-medium">Preview</p>
        <div className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          {error}
        </div>
      </div>
    );
  }

  if (!preview) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" data-testid="engine-preview-loading">
        <Loader2 className="size-4 animate-spin" /> Building preview…
      </p>
    );
  }

  const summary = preview.summary;
  const sampleChanged = preferredSampleId && preview.samples.some((sample) => sample.orderId === preferredSampleId);
  const activeSample = sampleChanged ? preferredSampleId! : sampleOrderId ?? preview.samples[0]?.orderId;

  return (
    <div className="space-y-3" data-testid="engine-preview-panel">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1 space-y-1.5">
          <Label htmlFor="engine-preview-sample">Preview with order</Label>
          <Select value={activeSample ?? undefined} onValueChange={setSampleOrderId}>
            <SelectTrigger id="engine-preview-sample" className="w-full sm:max-w-xs">
              <SelectValue placeholder="Choose an order" />
            </SelectTrigger>
            <SelectContent>
              {preview.samples.map((sample) => (
                <SelectItem key={sample.orderId} value={sample.orderId}>
                  {sample.code}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          Read-only — nothing is written to the spreadsheet.
          {loading ? (
            <span className="ml-2 inline-flex items-center gap-1">
              <Loader2 className="size-3 animate-spin" /> refreshing…
            </span>
          ) : null}
        </p>
      </div>

      <div className="flex flex-wrap gap-1.5 text-xs" data-testid="engine-preview-summary">
        <span className="rounded-full bg-primary/10 px-2 py-0.5 font-medium text-primary">
          {summary.inserts} new row{summary.inserts === 1 ? '' : 's'}
        </span>
        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-400">
          {summary.updates} updated
        </span>
        <span className="rounded-full bg-destructive/10 px-2 py-0.5 font-medium text-destructive">
          {summary.deletes} removed
        </span>
        <span className="rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground">
          {summary.unchanged} already synced
        </span>
        {summary.conflicts > 0 ? (
          <span className="rounded-full bg-destructive px-2 py-0.5 font-semibold text-destructive-foreground">
            {summary.conflicts} need attention
          </span>
        ) : null}
      </div>

      {preview.conflictMessages.length > 0 ? (
        <div className="space-y-1 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert" data-testid="engine-preview-conflicts">
          {preview.conflictMessages.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      ) : null}
      {preview.warnings.length > 0 ? (
        <div className="space-y-1 rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400" data-testid="engine-preview-warnings">
          {preview.warnings.map((warning) => (
            <p key={warning} className="flex gap-1.5">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {warning}
            </p>
          ))}
        </div>
      ) : null}
      {preview.insertionPointRow !== null ? (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="engine-preview-insertion-point">
          <ArrowDownToLine className="size-3.5" aria-hidden /> New rows insert at row {preview.insertionPointRow}; rows
          below shift down. Nothing outside this automation is ever overwritten.
        </p>
      ) : null}

      {/* Desktop: spreadsheet-like grid. */}
      <div className="hidden overflow-x-auto rounded-lg border md:block" data-testid="engine-preview-table">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b bg-muted/50 text-muted-foreground">
              <th className="sticky left-0 bg-muted/50 px-2.5 py-1.5 font-medium">#</th>
              {preview.columns.map((column) => (
                <th key={column.columnIndex} className="px-2.5 py-1.5 font-medium">
                  {column.letter}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.headerCells ? (
              <tr className="border-b bg-muted/30 font-medium">
                <td className="sticky left-0 bg-muted/30 px-2.5 py-1.5 text-muted-foreground">{headerRow}</td>
                {preview.headerCells.map((cell) => (
                  <td key={cell.columnIndex} className="max-w-44 px-2.5 py-1.5">
                    <CellText value={cell.value} />
                  </td>
                ))}
              </tr>
            ) : null}
            {preview.rows.map((row) => {
              return (
                <React.Fragment key={`${row.kind}-${row.rowNumber}`}>
                  {row.kind === 'insert' ? (
                    <tr aria-hidden className="border-b bg-primary/5">
                      <td colSpan={preview.columns.length + 1} className="px-2.5 py-1 text-[10px] font-semibold text-primary">
                        ↓ new rows land here
                      </td>
                    </tr>
                  ) : null}
                  <tr
                    className={cn('border-b last:border-0', row.kind === 'insert' && 'bg-primary/5', row.kind === 'delete' && 'opacity-60')}
                    data-testid={`engine-preview-row-${row.rowNumber}`}
                    data-kind={row.kind}
                  >
                    <td className="sticky left-0 bg-background px-2.5 py-1.5 text-muted-foreground">{row.rowNumber}</td>
                    {row.cells.map((cell) => (
                      <td
                        key={cell.columnIndex}
                        className={cn('max-w-44 px-2.5 py-1.5', cell.isKey && 'font-mono text-[10px] text-muted-foreground')}
                      >
                        <CellText value={cell.value} />
                      </td>
                    ))}
                  </tr>
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile: compact per-row cards (no nested horizontal scrolling). */}
      <ul className="space-y-2 md:hidden" data-testid="engine-preview-cards">
        {preview.rows.map((row) => {
          const badge = KIND_BADGES[row.kind];
          return (
            <li
              key={`${row.kind}-${row.rowNumber}`}
              className={cn('rounded-lg border p-2.5 text-xs', row.kind === 'insert' && 'border-primary/40 bg-primary/5')}
              data-kind={row.kind}
            >
              <p className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold">Row {row.rowNumber}</span>
                {badge ? <span className={cn('rounded-full px-1.5 py-0.5 text-[10px] font-semibold', badge.className)}>{badge.label}</span> : null}
                {row.templateLabel ? <span className="text-[10px] text-muted-foreground">{row.templateLabel}</span> : null}
              </p>
              <dl className="mt-1.5 space-y-1">
                {row.cells
                  .filter((cell) => cell.value !== null && cell.value !== '' || cell.isKey)
                  .map((cell) => (
                    <div key={cell.columnIndex} className="flex gap-1.5">
                      <dt className="shrink-0 font-mono text-muted-foreground">{columnIndexToLetter(cell.columnIndex)}</dt>
                      <dd className="min-w-0" data-testid={`engine-preview-cell-${row.rowNumber}-${cell.columnIndex}`}>
                        <CellText value={cell.value} />
                      </dd>
                    </div>
                  ))}
              </dl>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
