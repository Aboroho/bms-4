'use client';

import * as React from 'react';
import { LoaderCircle, Printer, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { listPrintAllReadyToDispatchIdsAction } from '@/features/pos/server/actions';
import type { CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';
import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';
import { pageSizeCaption } from '@/features/pos/domain/print-documents';
import { assembleOrderedRows } from '@/features/pos/domain/courier-label-print-all';
import {
  CourierLabelSheet,
  printCourierLabelJob,
  useCourierLabelPreparation,
} from '@/features/pos/ui/components/print-documents/courier-label-document';
import {
  loadCourierLabelRows,
  type CourierLabelLoadFailure,
} from '@/features/pos/ui/components/printing/courier-label-batch-loader';

/** One id page of the server-side selection walk. */
const ID_PAGE_LIMIT = 200;

/**
 * "Print all" for the Ready-to-dispatch filter: prints every eligible
 * READY_TO_DISPATCH order of the selected store through the same courier-label
 * pipeline as manual bulk print — but with no card selection involved.
 *
 * The complete eligible set is selected server-side (store access, exact
 * status, non-cancelled order, active saved consignment ID) and walked in
 * deterministic order with bounded batches; labels print only after every
 * order is loaded and every label prepared. Failures are listed and must be
 * retried or explicitly excluded — nothing is ever silently dropped or
 * partially printed.
 */
export function PrintAllReadyToDispatch({
  storeId,
  settings,
  eligibleCount,
  excludedCount,
}: {
  storeId: string;
  settings: CourierLabelSettings;
  /** Server-side count of eligible orders (active saved consignment ID). */
  eligibleCount: number;
  /** Server-side count of READY_TO_DISPATCH orders excluded for eligibility. */
  excludedCount: number;
}) {
  const [open, setOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [collecting, setCollecting] = React.useState(false);
  const [listComplete, setListComplete] = React.useState(false);
  const [orderedIds, setOrderedIds] = React.useState<string[]>([]);
  const [rows, setRows] = React.useState<CourierInvoicePrintRow[]>([]);
  const rowsByIdRef = React.useRef(new Map<string, CourierInvoicePrintRow>());
  const [loadedCount, setLoadedCount] = React.useState(0);
  const [failures, setFailures] = React.useState<CourierLabelLoadFailure[]>([]);
  const [excludedFromJob, setExcludedFromJob] = React.useState(0);
  const [printing, setPrinting] = React.useState(false);
  /** Pages mounted into the print document so far — progress for large jobs. */
  const [printRenderProgress, setPrintRenderProgress] = React.useState<{ mounted: number; total: number } | null>(null);
  const [prepAttempt, setPrepAttempt] = React.useState(0);
  const requestRef = React.useRef(0);

  const preparation = useCourierLabelPreparation(rows, settings, 20, prepAttempt);
  // The walked id list *is* the job: failures are members of it, not additions.
  const totalForJob = Math.max(orderedIds.length, rows.length + failures.length);
  const canPrint =
    listComplete &&
    orderedIds.length > 0 &&
    failures.length === 0 &&
    rows.length === orderedIds.length &&
    preparation.ready &&
    !printing;

  const resetJob = React.useCallback(() => {
    requestRef.current++;
    setLoading(false);
    setCollecting(false);
    setListComplete(false);
    setOrderedIds([]);
    setRows([]);
    rowsByIdRef.current = new Map();
    setLoadedCount(0);
    setFailures([]);
    setExcludedFromJob(0);
    setPrepAttempt(0);
  }, []);

  /** Walks the complete server-side selection, then loads every label. */
  const loadAll = React.useCallback(async () => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setCollecting(true);
    setListComplete(false);
    setRows([]);
    rowsByIdRef.current = new Map();
    setLoadedCount(0);
    setFailures([]);
    setPrepAttempt(0);
    try {
      // 1) The complete eligible set, in one deterministic order.
      const ids: string[] = [];
      // The cursor carries all three canonical ordering fields.
      let cursor: { createdAt: string; orderDate: string; id: string } | null = null;
      for (;;) {
        const response = await listPrintAllReadyToDispatchIdsAction({ storeId, cursor, limit: ID_PAGE_LIMIT });
        if (requestRef.current !== requestId) return;
        if (!response.ok) {
          toast.error(response.error);
          return;
        }
        ids.push(...response.data.ids);
        cursor = response.data.nextCursor as { createdAt: string; orderDate: string; id: string } | null;
        if (!cursor) break;
      }
      setOrderedIds(ids);
      setCollecting(false);
      // 2) Every label, in bounded batches; the printed order follows `ids`.
      const { rows: byId, failures: loadFailures } = await loadCourierLabelRows(ids, {
        storeId,
        isCancelled: () => requestRef.current !== requestId,
        onProgress: (count) => setLoadedCount(count),
      });
      if (requestRef.current !== requestId) return;
      rowsByIdRef.current = byId;
      setRows(assembleOrderedRows(ids, byId));
      setFailures(loadFailures);
      setListComplete(true);
      if (loadFailures.length > 0) {
        toast.error(`${loadFailures.length} of ${ids.length} orders could not be loaded.`);
      }
    } catch {
      if (requestRef.current === requestId) toast.error('Could not load the print-all order set.');
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [storeId]);

  /** Re-requests only the failed orders; loaded rows are kept. */
  const retryFailed = React.useCallback(async () => {
    const ids = failures.map((failure) => failure.id);
    if (ids.length === 0) return;
    const requestId = ++requestRef.current;
    setLoading(true);
    try {
      const { rows: byId, failures: loadFailures } = await loadCourierLabelRows(ids, {
        storeId,
        isCancelled: () => requestRef.current !== requestId,
        onProgress: () => {},
      });
      if (requestRef.current !== requestId) return;
      const merged = new Map(rowsByIdRef.current);
      for (const [id, row] of byId) merged.set(id, row);
      rowsByIdRef.current = merged;
      setRows((current) => assembleOrderedRows(current.map((row) => row.id).concat(ids.filter((id) => !current.some((row) => row.id === id))), merged));
      setLoadedCount(merged.size);
      setFailures(loadFailures);
      if (loadFailures.length === 0) toast.success('Every eligible order loaded.');
      else toast.error(`${loadFailures.length} order${loadFailures.length === 1 ? '' : 's'} still could not be loaded.`);
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [failures, storeId]);

  /**
   * Explicit, user-initiated removal of the orders the server refuses — with
   * the reduced job visible on screen. Recovery must never print silently
   * incomplete output: only this visible, counted exclusion narrows the job.
   */
  const excludeFailed = React.useCallback(() => {
    const failed = new Set(failures.map((failure) => failure.id));
    setOrderedIds((current) => current.filter((id) => !failed.has(id)));
    setRows((current) => current.filter((row) => !failed.has(row.id)));
    setExcludedFromJob((current) => current + failed.size);
    setFailures([]);
    toast.message(`${failed.size} unavailable order${failed.size === 1 ? '' : 's'} excluded from this print job.`);
  }, [failures]);

  const print = React.useCallback(async () => {
    if (!canPrint) {
      toast.error('Wait until every label has finished preparing.');
      return;
    }
    setPrinting(true);
    setPrintRenderProgress(null);
    try {
      // The ONE shared courier-label print path — identical to single-order,
      // bulk and the settings print test. The document renders in bounded
      // chunks and the native dialog opens only when every page is ready.
      await printCourierLabelJob({
        labels: preparation.labels,
        settings,
        title: `Courier labels (${preparation.labels.length})`,
        onProgress: (mounted, total) => setPrintRenderProgress({ mounted, total }),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open the print document.');
    } finally {
      setPrinting(false);
      setPrintRenderProgress(null);
    }
  }, [canPrint, preparation.labels, settings]);

  if (eligibleCount === 0) return null;

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-8 shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-xs"
        onClick={() => {
          resetJob();
          setOpen(true);
          void loadAll();
        }}
      >
        <Printer className="size-3.5" /> Print all ({eligibleCount})
      </Button>

      <ResponsiveDialog
        mobileDefaultHeight={0.8}
        mobilePresentation="dialog"
        open={open}
        onOpenChange={(next) => {
          if (printing) return;
          if (!next) resetJob();
          setOpen(next);
        }}
        title="Print all ready-to-dispatch labels"
        description="Every eligible Ready-to-dispatch order in this store, in one job."
        maxWidth="max-w-4xl"
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                resetJob();
                setOpen(false);
              }}
            >
              <X className="size-4" /> Cancel
            </Button>
            <Button type="button" disabled={!canPrint || loading} onClick={() => void print()} data-testid="print-all-labels">
              {printing ? <LoaderCircle className="size-4 animate-spin" /> : <Printer className="size-4" />}
              {printing && printRenderProgress
                ? `Rendering document ${printRenderProgress.mounted}/${printRenderProgress.total} pages…`
                : `Print ${preparation.labels.length > 0 ? `${preparation.labels.length} label` : 'labels'}${preparation.labels.length === 1 ? '' : 's'}`}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {/* Eligibility accounting is visible before and after preparation. */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border bg-muted/30 px-3 py-2 text-xs" data-testid="print-all-summary">
            <span>
              Eligible: <strong className="tabular-nums">{listComplete ? orderedIds.length + excludedFromJob : eligibleCount}</strong>
            </span>
            <span className="text-muted-foreground">
              Excluded (no active saved consignment ID): <span className="tabular-nums">{excludedCount}</span>
            </span>
            {excludedFromJob > 0 ? (
              <span className="text-muted-foreground">
                Excluded from this job after load failures: <span className="tabular-nums">{excludedFromJob}</span>
              </span>
            ) : null}
          </div>

          {(collecting || loading || !preparation.ready) && failures.length === 0 ? (
            <div className="rounded-md border bg-background p-4 text-center text-sm text-muted-foreground" role="status">
              <LoaderCircle className="mx-auto mb-2 size-5 animate-spin" />
              {collecting
                ? 'Collecting the eligible order list…'
                : loading || rows.length < orderedIds.length
                  ? `Loading labels ${loadedCount}/${orderedIds.length || totalForJob}…`
                  : `Preparing labels ${preparation.processed}/${preparation.total}…`}
            </div>
          ) : null}

          {failures.length > 0 ? (
            <div
              className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
              role="alert"
              data-testid="print-all-load-failures"
            >
              <p className="font-medium">
                {failures.length} of {totalForJob} orders could not be loaded — nothing is printed until every eligible
                order is present or explicitly excluded.
              </p>
              <ul className="mt-1 max-h-32 list-disc overflow-auto pl-5">
                {failures.slice(0, 20).map((failure) => (
                  <li key={failure.id}>{failure.id}: {failure.reason}</li>
                ))}
                {failures.length > 20 ? <li>…and {failures.length - 20} more</li> : null}
              </ul>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void retryFailed()}>
                  {loading ? <LoaderCircle className="size-4 animate-spin" /> : null} Retry failed orders
                </Button>
                <Button type="button" size="sm" variant="outline" disabled={loading} onClick={excludeFailed}>
                  Exclude them and keep the rest
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => { resetJob(); setOpen(false); }}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}

          {preparation.errors.length > 0 ? (
            <div
              className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
              role="alert"
              data-testid="print-all-preparation-errors"
            >
              <p className="font-medium">Resolve these labels before printing:</p>
              <ul className="mt-1 max-h-32 list-disc overflow-auto pl-5">
                {preparation.errors.slice(0, 20).map((error) => <li key={error}>{error}</li>)}
                {preparation.errors.length > 20 ? <li>…and {preparation.errors.length - 20} more</li> : null}
              </ul>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setPrepAttempt((current) => current + 1)}>
                  Retry preparation
                </Button>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground" data-testid="print-all-preview-caption">
            <span>
              {pageSizeCaption('courier-label', settings)} · {preparation.labels.length} label{preparation.labels.length === 1 ? '' : 's'} ·{' '}
              {preparation.labels.reduce((total, label) => total + label.pages.length, 0)} page(s)
            </span>
            <span>Every label prints in full — the gaps shown here are preview-only.</span>
          </div>
          <div className="courier-print-sheet max-h-[45vh] overflow-auto rounded-md bg-muted/40 p-2">
            {preparation.labels.length > 0 ? (
              <CourierLabelSheet labels={preparation.labels.slice(0, 6)} settings={settings} preview />
            ) : null}
            {preparation.labels.length > 6 ? (
              <div className="no-print w-full rounded-md border bg-background p-3 text-center text-xs text-muted-foreground">
                Showing 6 of {preparation.labels.length} labels · all of them are included when printing.
              </div>
            ) : null}
          </div>
        </div>
      </ResponsiveDialog>
    </>
  );
}
