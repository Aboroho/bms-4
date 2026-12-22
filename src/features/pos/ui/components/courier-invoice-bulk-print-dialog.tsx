'use client';

import * as React from 'react';
import { Check, ChevronLeft, ChevronRight, LoaderCircle, Printer, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { loadCourierInvoicePrintBatchAction, searchCourierInvoiceOrdersAction } from '@/features/pos/server/actions';
import { COURIER_INVOICE_SELECTION_KEY } from '@/features/pos/domain/courier-invoice-selection';
import type { CourierInvoiceOrderSummary, CourierInvoicePrintRow } from '@/features/pos/application/queries/courier-invoice';
import type { CourierLabelSettings } from '@/features/pos/schemas/printing-settings.schema';
import { printPageCss } from '@/features/pos/domain/print-documents';
import {
  CourierLabelSheet,
  useCourierLabelPreparation,
} from '@/features/pos/ui/components/print-documents/courier-label-document';
import { printDocument } from '@/features/pos/ui/components/printing/print-document';
import { can } from '@/lib/auth/authorize';

type StoreOption = { id: string; name: string };
type SearchResponse = Awaited<ReturnType<typeof searchCourierInvoiceOrdersAction>>;
type SearchData = Extract<SearchResponse, { ok: true }>['data'];

const BATCH_SIZE = 25;
/** Data batches loaded at once. Results are stored by index, so order holds. */
const LOAD_CONCURRENCY = 3;
/**
 * There is deliberately **no maximum selection size**: batching is an internal
 * transport detail, never a user-facing document limit. The job is loaded in
 * batches of `BATCH_SIZE`, prepared in chunks and capped only in the
 * *interactive* preview; the print document always receives every label.
 */
/** The interactive preview is capped; the print document gets every label. */
const PREVIEW_LABEL_LIMIT = 6;
const MAX_PREVIEW_LABEL_LIMIT = 24;

type LoadFailure = { id: string; reason: string };

/** Runs `task` for indexes `0..count-1` with at most `limit` in flight. */
async function runPool(count: number, limit: number, task: (index: number) => Promise<void>): Promise<void> {
  if (count === 0) return;
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, count) }, async () => {
      for (;;) {
        const index = cursor;
        cursor += 1;
        if (index >= count) return;
        await task(index);
      }
    }),
  );
}

function readSelection(): string[] {
  try {
    const raw = window.sessionStorage.getItem(COURIER_INVOICE_SELECTION_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    const candidates = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && 'ids' in parsed && Array.isArray(parsed.ids)
        ? parsed.ids
        : [];
    // No cap: the selection is the user's, complete and in the order chosen.
    return [...new Set(candidates.filter((id): id is string => typeof id === 'string'))];
  } catch {
    return [];
  }
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.valueOf()) ? iso : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date);
}

export function CourierInvoiceBulkPrintDialog({
  stores,
  settings,
}: {
  stores: StoreOption[];
  settings: CourierLabelSettings;
}) {
  const [open, setOpen] = React.useState(false);
  const [page, setPage] = React.useState(1);
  const [query, setQuery] = React.useState('');
  const [storeId, setStoreId] = React.useState('all');
  const [result, setResult] = React.useState<SearchData | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [searchError, setSearchError] = React.useState('');
  const [selection, setSelection] = React.useState<string[]>([]);
  const selectionRef = React.useRef<string[]>([]);
  const [selectionStorageReady, setSelectionStorageReady] = React.useState(false);
  const [selectionNotice, setSelectionNotice] = React.useState('');
  const [previewing, setPreviewing] = React.useState(false);
  const [previewRows, setPreviewRows] = React.useState<CourierInvoicePrintRow[]>([]);
  const [loadedOrders, setLoadedOrders] = React.useState(0);
  const [loadedBatches, setLoadedBatches] = React.useState(0);
  const [totalBatches, setTotalBatches] = React.useState(0);
  const [previewLimit, setPreviewLimit] = React.useState(PREVIEW_LABEL_LIMIT);
  const [printing, setPrinting] = React.useState(false);
  const [loadingRows, setLoadingRows] = React.useState(false);
  const [loadFailures, setLoadFailures] = React.useState<LoadFailure[]>([]);
  const [prepAttempt, setPrepAttempt] = React.useState(0);
  const searchRequest = React.useRef(0);
  const batchRequest = React.useRef(0);
  /** Order codes seen while searching, so a failed load can name the document. */
  const codeById = React.useRef<Record<string, string>>({});
  const selectAllRef = React.useRef<HTMLInputElement>(null);
  const mobileSelectAllRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const savedSelection = readSelection();
    selectionRef.current = savedSelection;
    setSelection(savedSelection);
    setSelectionStorageReady(true);
  }, []);

  React.useEffect(() => {
    if (!selectionStorageReady) return;
    try {
      if (selection.length === 0) window.sessionStorage.removeItem(COURIER_INVOICE_SELECTION_KEY);
      else window.sessionStorage.setItem(COURIER_INVOICE_SELECTION_KEY, JSON.stringify(selection));
    } catch {
      // Selection remains active in the current dialog even if browser storage is unavailable.
    }
  }, [selection, selectionStorageReady]);

  React.useEffect(() => {
    if (!open || previewing) return;
    const requestId = ++searchRequest.current;
    setLoading(true);
    setSearchError('');
    setResult(null);
    const timer = window.setTimeout(async () => {
      try {
        const response = await searchCourierInvoiceOrdersAction({
          query,
          storeId: storeId === 'all' ? '' : storeId,
          page,
        });
        if (requestId !== searchRequest.current) return;
        if (response.ok) setResult(response.data);
        else {
          const message = response.error || 'Could not load ready-to-dispatch orders.';
          setSearchError(message);
          toast.error(message);
        }
      } catch {
        if (requestId === searchRequest.current) {
          setSearchError('Could not load ready-to-dispatch orders.');
          toast.error('Could not load ready-to-dispatch orders.');
        }
      } finally {
        if (requestId === searchRequest.current) setLoading(false);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [open, page, previewing, query, storeId]);

  const visibleRows = React.useMemo(() => result?.rows ?? [], [result]);
  React.useEffect(() => {
    for (const row of visibleRows) codeById.current[row.id] = row.code;
  }, [visibleRows]);
  const selectedVisible = visibleRows.filter((row) => selection.includes(row.id)).length;
  const allVisibleSelected = visibleRows.length > 0 && selectedVisible === visibleRows.length;
  /*
   * One preparation pass for the whole job: pages, item fitting, barcode
   * artwork and overflow warnings. It is chunked so a 100+-label batch stays
   * responsive, and `ready` is derived from completed work — never a delay.
   * `prepAttempt` only re-runs the pass on an explicit retry.
   */
  const preparation = useCourierLabelPreparation(previewRows, settings, 20, prepAttempt);
  const loadedIdSet = React.useMemo(() => new Set(previewRows.map((row) => row.id)), [previewRows]);
  /* Every selected id must have a row — a missing one blocks printing. */
  const allRowsLoaded =
    selection.length > 0 &&
    loadFailures.length === 0 &&
    previewRows.length === selection.length &&
    selection.every((id) => loadedIdSet.has(id));
  const canPrint = allRowsLoaded && preparation.ready && !printing;

  React.useEffect(() => {
    const indeterminate = selectedVisible > 0 && !allVisibleSelected;
    if (selectAllRef.current) selectAllRef.current.indeterminate = indeterminate;
    if (mobileSelectAllRef.current) mobileSelectAllRef.current.indeterminate = indeterminate;
  }, [allVisibleSelected, selectedVisible]);

  const toggleOrder = React.useCallback((row: CourierInvoiceOrderSummary) => {
    setSelectionNotice('');
    const current = selectionRef.current;
    if (current.includes(row.id)) {
      const next = current.filter((id) => id !== row.id);
      selectionRef.current = next;
      setSelection(next);
      return;
    }
    const next = [...current, row.id];
    selectionRef.current = next;
    setSelection(next);
  }, []);

  const toggleVisible = React.useCallback(() => {
    setSelectionNotice('');
    const current = selectionRef.current;
    const shouldSelect = !visibleRows.every((row) => current.includes(row.id));
    if (!shouldSelect) {
      const visibleIds = new Set(visibleRows.map((row) => row.id));
      const next = current.filter((id) => !visibleIds.has(id));
      selectionRef.current = next;
      setSelection(next);
      return;
    }
    // Every visible order is added: there is no selection ceiling.
    const additions = visibleRows.filter((row) => !current.includes(row.id));
    const next = [...current, ...additions.map((row) => row.id)];
    selectionRef.current = next;
    setSelection(next);
  }, [visibleRows]);

  const closeDialog = React.useCallback(() => {
    searchRequest.current++;
    batchRequest.current++;
    setOpen(false);
    setPreviewing(false);
    setPreviewRows([]);
    setLoadedOrders(0);
    setLoadedBatches(0);
    setLoadFailures([]);
    setPreviewLimit(PREVIEW_LABEL_LIMIT);
  }, []);

  /**
   * Loads `ids` in bounded-concurrency batches. A failed batch is isolated
   * order by order so the *specific* documents that failed can be named, and
   * the pass never drops an id: whatever is missing comes back as a failure.
   */
  const loadRows = React.useCallback(
    async (ids: string[], requestId: number): Promise<{ rows: Map<string, CourierInvoicePrintRow>; failures: LoadFailure[] }> => {
      const rows = new Map<string, CourierInvoicePrintRow>();
      const failures: LoadFailure[] = [];
      const position = new Map(ids.map((id, index) => [id, index]));
      const batches: string[][] = [];
      for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
        batches.push(ids.slice(offset, offset + BATCH_SIZE));
      }
      setTotalBatches(batches.length);
      const failedBatches: { batch: string[]; reason: string }[] = [];

      // Bounded concurrency: independent batches load in parallel and are
      // stored by id, so the printed order always follows the selection.
      await runPool(batches.length, LOAD_CONCURRENCY, async (index) => {
        if (batchRequest.current !== requestId) return;
        const batch = batches[index]!;
        try {
          const response = await loadCourierInvoicePrintBatchAction({ orderIds: batch });
          if (batchRequest.current !== requestId) return;
          if (!response.ok) {
            failedBatches.push({ batch, reason: response.error || 'One or more selected orders could not be loaded.' });
            return;
          }
          for (const row of response.data) rows.set(row.id, row);
          setLoadedBatches((current) => current + 1);
          setLoadedOrders(rows.size);
        } catch {
          if (batchRequest.current !== requestId) return;
          failedBatches.push({ batch, reason: 'Could not load the selected courier labels. Please try again.' });
        }
      });
      if (batchRequest.current !== requestId) return { rows, failures };

      if (failedBatches.length > 0) {
        if (failedBatches.length === batches.length && batches.length > 1) {
          // Every batch failed: per-order retries would only add traffic to an
          // already failing service. Report once for the whole selection.
          const reason = failedBatches[0]!.reason;
          for (const id of ids) if (!rows.has(id)) failures.push({ id, reason });
        } else {
          // Isolate: ask for the failed orders one by one so the affected
          // documents are identified instead of failing the whole job blindly.
          const pending = failedBatches
            .flatMap((entry) => entry.batch)
            .filter((id) => !rows.has(id))
            .sort((a, b) => (position.get(a) ?? 0) - (position.get(b) ?? 0));
          await runPool(pending.length, LOAD_CONCURRENCY, async (index) => {
            const id = pending[index]!;
            if (batchRequest.current !== requestId) return;
            try {
              const response = await loadCourierInvoicePrintBatchAction({ orderIds: [id] });
              if (batchRequest.current !== requestId) return;
              const row = response.ok ? response.data[0] : undefined;
              if (row) rows.set(id, row);
              else failures.push({ id, reason: (!response.ok && response.error) || 'This order could not be loaded.' });
            } catch {
              failures.push({ id, reason: 'This order could not be loaded.' });
            }
          });
        }
      }

      // Defensive completeness check: a selection is never silently truncated.
      for (const id of ids) {
        if (!rows.has(id) && !failures.some((failure) => failure.id === id)) {
          failures.push({ id, reason: 'The server did not return this order.' });
        }
      }
      failures.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
      return { rows, failures };
    },
    [],
  );

  const continueToPreview = React.useCallback(async () => {
    if (selectionRef.current.length === 0) return;
    const ids = [...selectionRef.current];
    const requestId = ++batchRequest.current;
    setPreviewRows([]);
    setLoadedOrders(0);
    setLoadedBatches(0);
    setLoadFailures([]);
    setPreviewLimit(PREVIEW_LABEL_LIMIT);
    setPreviewing(true);
    setSelectionNotice('');
    setLoadingRows(true);
    try {
      const { rows, failures } = await loadRows(ids, requestId);
      if (batchRequest.current !== requestId) return;
      // Selection order, never batch resolution order.
      setPreviewRows(ids.map((id) => rows.get(id)).filter((row): row is CourierInvoicePrintRow => row !== undefined));
      setLoadedOrders([...rows.keys()].length);
      setLoadFailures(failures);
      if (failures.length > 0) {
        toast.error(`${failures.length} of ${ids.length} orders could not be loaded.`);
      }
    } finally {
      if (batchRequest.current === requestId) setLoadingRows(false);
    }
  }, [loadRows]);

  /** Re-requests only the orders that failed; already loaded rows are kept. */
  const retryFailedLoads = React.useCallback(async () => {
    const ids = loadFailures.map((failure) => failure.id);
    if (ids.length === 0) return;
    const requestId = ++batchRequest.current;
    setLoadingRows(true);
    try {
      const { rows, failures } = await loadRows(ids, requestId);
      if (batchRequest.current !== requestId) return;
      setPreviewRows((current) => {
        const merged = new Map(current.map((row) => [row.id, row]));
        for (const [id, row] of rows) merged.set(id, row);
        return selectionRef.current
          .map((id) => merged.get(id))
          .filter((row): row is CourierInvoicePrintRow => row !== undefined);
      });
      setLoadedOrders((current) => Math.max(current, rows.size));
      setLoadFailures(failures);
      if (failures.length === 0) toast.success('Every selected order loaded.');
      else toast.error(`${failures.length} order${failures.length === 1 ? '' : 's'} still could not be loaded.`);
    } finally {
      if (batchRequest.current === requestId) setLoadingRows(false);
    }
  }, [loadFailures, loadRows]);

  /**
   * Explicit, user-initiated removal of orders the server refuses. Nothing is
   * dropped silently: the selection count changes on screen and the user still
   * has to press Print.
   */
  const excludeFailedLoads = React.useCallback(() => {
    const failed = new Set(loadFailures.map((failure) => failure.id));
    const next = selectionRef.current.filter((id) => !failed.has(id));
    selectionRef.current = next;
    setSelection(next);
    setPreviewRows((current) => current.filter((row) => !failed.has(row.id)));
    setLoadedOrders((current) => Math.max(0, current - failed.size));
    setLoadFailures([]);
    toast.message(`Removed ${failed.size} unavailable order${failed.size === 1 ? '' : 's'} from this print job.`);
  }, [loadFailures]);

  const backToSelection = React.useCallback(() => {
    batchRequest.current++;
    setPreviewing(false);
    setPreviewRows([]);
    setLoadedOrders(0);
    setLoadFailures([]);
    setPreviewLimit(PREVIEW_LABEL_LIMIT);
  }, []);

  const print = React.useCallback(async () => {
    if (!canPrint) {
      toast.error('Wait until every label has finished preparing.');
      return;
    }
    setPrinting(true);
    try {
      await printDocument({
        node: <CourierLabelSheet labels={preparation.labels} settings={settings} />,
        title: `Courier labels (${preparation.labels.length})`,
        pageCss: printPageCss('courier-label', settings),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open the print document.');
    } finally {
      setPrinting(false);
    }
  }, [canPrint, preparation.labels, settings]);

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)} disabled={!selectionStorageReady}>
        <Printer className="size-4" /> Bulk print
      </Button>
      <Dialog open={open} onOpenChange={(nextOpen) => (nextOpen ? setOpen(true) : closeDialog())}>
        <DialogContent
          className={`${previewing ? 'max-w-[min(1500px,96vw)]' : 'max-w-6xl'} max-h-[92vh] overflow-y-auto courier-bulk-dialog`}
          closeButtonClassName="no-print"
        >
          {!previewing ? (
            <>
              <DialogHeader>
                <DialogTitle>Select ready-to-dispatch orders</DialogTitle>
                <DialogDescription>
                  Select eligible orders with an active saved consignment ID. Your selection stays intact while you search and change pages.
                </DialogDescription>
              </DialogHeader>

              {selectionNotice ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" role="alert">
                  <span>{selectionNotice}</span>
                  <Button type="button" size="sm" variant="outline" onClick={() => { selectionRef.current = []; setSelection([]); setSelectionNotice(''); }}>Clear selection</Button>
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-[minmax(220px,1fr)_240px]">
                <label className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    className="pl-9"
                    value={query}
                    onChange={(event) => { setQuery(event.target.value); setPage(1); }}
                    placeholder="Search order, customer, consignment…"
                    aria-label="Search by order, customer, or consignment"
                  />
                  {query ? (
                    <button
                      type="button"
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
                      aria-label="Clear search"
                      onClick={() => { setQuery(''); setPage(1); }}
                    >
                      <X className="size-4" />
                    </button>
                  ) : null}
                </label>
                <Select value={storeId} onValueChange={(value) => { setStoreId(value); setPage(1); }}>
                  <SelectTrigger aria-label="Filter by store"><SelectValue placeholder="All accessible stores" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All accessible stores</SelectItem>
                    {stores.map((store) => <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>

              <div className="hidden overflow-x-auto rounded-md border md:block">
                <table className="w-full min-w-[830px] text-sm">
                  <thead className="bg-muted/60 text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="w-10 px-3 py-2.5">
                        <input
                          ref={selectAllRef}
                          type="checkbox"
                          aria-label="Select all orders on this page"
                          checked={allVisibleSelected}
                          onChange={toggleVisible}
                          disabled={visibleRows.length === 0 || loading}
                        />
                      </th>
                      <th className="px-3 py-2.5 font-medium">Order / date</th>
                      <th className="px-3 py-2.5 font-medium">Customer</th>
                      <th className="px-3 py-2.5 font-medium">Store</th>
                      <th className="px-3 py-2.5 font-medium">Courier / consignment</th>
                      <th className="px-3 py-2.5 text-right font-medium">COD</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {loading ? (
                      <tr><td colSpan={6} className="px-3 py-10 text-center text-muted-foreground"><LoaderCircle className="mx-auto mb-2 size-5 animate-spin" />Loading orders…</td></tr>
                    ) : null}
                    {!loading && visibleRows.length === 0 ? (
                      <tr><td colSpan={6} className="px-3 py-10 text-center text-muted-foreground">{searchError || 'No eligible ready-to-dispatch orders found.'}</td></tr>
                    ) : null}
                    {!loading ? visibleRows.map((row) => {
                      const checked = selection.includes(row.id);
                      return (
                        <tr key={row.id} className={checked ? 'bg-primary/5' : ''}>
                          <td className="px-3 py-3 align-top">
                            <input
                              type="checkbox"
                              aria-label={`Select order ${row.code}`}
                              checked={checked}
                              onChange={() => toggleOrder(row)}
                            />
                          </td>
                          <td className="px-3 py-3 align-top">
                            <div className="font-semibold">{row.code}</div>
                            <div className="mt-0.5 text-xs text-muted-foreground">{formatDate(row.createdAt)} · {row.itemCount} item{row.itemCount === 1 ? '' : 's'}</div>
                          </td>
                          <td className="px-3 py-3 align-top">
                            <div>{row.customerName}</div>
                            <div className="mt-0.5 text-xs text-muted-foreground">{row.customerPhone || 'No phone'}</div>
                          </td>
                          <td className="px-3 py-3 align-top">{row.storeName}</td>
                          <td className="px-3 py-3 align-top">
                            <div>{row.courierName}</div>
                            <div className="mt-0.5 max-w-56 break-all font-mono text-xs text-muted-foreground">{row.consignmentId}</div>
                          </td>
                          <td className="px-3 py-3 text-right align-top font-medium">৳ {Number(row.codAmount).toFixed(2)}</td>
                        </tr>
                      );
                    }) : null}
                  </tbody>
                </table>
              </div>

              <div className="space-y-2 md:hidden">
                <label className="flex min-h-11 items-center gap-2 rounded-md border bg-muted/40 px-3 text-sm font-medium">
                  <input
                    ref={mobileSelectAllRef}
                    type="checkbox"
                    aria-label="Select all orders on this page"
                    checked={allVisibleSelected}
                    onChange={toggleVisible}
                    disabled={visibleRows.length === 0 || loading}
                  />
                  Select all {visibleRows.length ? `${visibleRows.length} orders on this page` : 'orders on this page'}
                </label>
                {loading ? (
                  <div className="rounded-md border px-3 py-8 text-center text-sm text-muted-foreground"><LoaderCircle className="mx-auto mb-2 size-5 animate-spin" />Loading orders…</div>
                ) : null}
                {!loading && visibleRows.length === 0 ? (
                  <div className="rounded-md border px-3 py-8 text-center text-sm text-muted-foreground">{searchError || 'No eligible ready-to-dispatch orders found.'}</div>
                ) : null}
                {!loading ? visibleRows.map((row) => {
                  const checked = selection.includes(row.id);
                  return (
                    <article key={row.id} className={`rounded-md border p-3 ${checked ? 'border-primary/40 bg-primary/5' : 'bg-background'}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold">{row.code}</div>
                          <div className="mt-0.5 text-xs text-muted-foreground">{formatDate(row.createdAt)} · {row.itemCount} item{row.itemCount === 1 ? '' : 's'}</div>
                        </div>
                        <input
                          type="checkbox"
                          aria-label={`Select order ${row.code}`}
                          checked={checked}
                          onChange={() => toggleOrder(row)}
                        />
                      </div>
                      <div className="mt-2 text-sm">{row.customerName}<span className="ml-1 text-xs text-muted-foreground">{row.customerPhone || 'No phone'}</span></div>
                      <div className="mt-1 text-xs text-muted-foreground">Store · {row.storeName}</div>
                      <div className="mt-1 text-xs">{row.courierName}<div className="break-all font-mono text-muted-foreground">{row.consignmentId}</div></div>
                      <div className="mt-2 flex items-center justify-between border-t pt-2 text-sm"><span className="text-muted-foreground">COD</span><strong>৳ {Number(row.codAmount).toFixed(2)}</strong></div>
                    </article>
                  );
                }) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm" aria-live="polite">
                  <span className="font-semibold">{selection.length}</span> selected
                  <span className="text-muted-foreground"> · no selection limit</span>
                  {result ? <span className="ml-2 text-muted-foreground">{result.total} eligible total</span> : null}
                </div>
                <div className="flex items-center gap-2">
                  <span className="mr-1 text-xs text-muted-foreground">Page {result?.page ?? page} of {result?.totalPages ?? 1}</span>
                  <Button type="button" variant="outline" size="sm" disabled={loading || page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>
                    <ChevronLeft className="size-4" /> Previous
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={loading || !result || page >= result.totalPages} onClick={() => setPage((current) => current + 1)}>
                    Next <ChevronRight className="size-4" />
                  </Button>
                </div>
              </div>

              <DialogFooter>
                <Button type="button" variant="outline" onClick={closeDialog}>Cancel</Button>
                <Button type="button" disabled={selection.length === 0 || loading} onClick={continueToPreview}>
                  <Check className="size-4" /> Continue with {selection.length} order{selection.length === 1 ? '' : 's'}
                </Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader className="no-print">
                <DialogTitle>Courier label preview</DialogTitle>
                <DialogDescription>
                  {selection.length} order{selection.length === 1 ? '' : 's'} selected · {previewRows.length}/
                  {selection.length} loaded ({loadedBatches}/{totalBatches} data batches) ·{' '}
                  {preparation.processed}/{preparation.total} labels prepared
                  {preparation.ready && allRowsLoaded ? ' · ready to print' : '…'}
                </DialogDescription>
                <div
                  className="mt-1 h-2 w-full overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                  aria-label="Print job progress"
                  aria-valuemin={0}
                  aria-valuemax={selection.length}
                  aria-valuenow={allRowsLoaded ? preparation.processed : previewRows.length}
                  data-testid="bulk-progress"
                >
                  <div
                    className={`h-full rounded-full transition-all ${allRowsLoaded ? 'bg-primary' : 'bg-primary/50'}`}
                    style={{
                      width: `${
                        selection.length === 0
                          ? 0
                          : Math.round(
                              ((allRowsLoaded ? preparation.processed : previewRows.length) / (selection.length * 2)) * 100 +
                                (allRowsLoaded ? 50 : 0),
                            )
                      }%`,
                    }}
                  />
                </div>
              </DialogHeader>
              <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 p-3">
                <Button type="button" variant="outline" onClick={backToSelection}>
                  <ChevronLeft className="size-4" /> Back to selection
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    Labels print in selection order, one exactly-sized page each.
                  </span>
                  <Button type="button" disabled={!canPrint || loadingRows} onClick={() => void print()} data-testid="print-bulk-labels">
                    {printing ? <LoaderCircle className="size-4 animate-spin" /> : <Printer className="size-4" />}
                    Print {preparation.labels.length > 0 ? `${preparation.labels.length} label` : 'labels'}
                    {preparation.labels.length === 1 ? '' : 's'}
                  </Button>
                </div>
              </div>
              {loadFailures.length > 0 ? (
                <div
                  className="no-print rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
                  role="alert"
                  data-testid="bulk-load-failures"
                >
                  <p className="font-medium">
                    {loadFailures.length} of {selection.length} orders could not be loaded — nothing is printed
                    until every selected order is present.
                  </p>
                  <ul className="mt-1 max-h-32 list-disc overflow-auto pl-5">
                    {loadFailures.slice(0, 20).map((failure) => (
                      <li key={failure.id}>
                        {codeById.current[failure.id] ?? failure.id}: {failure.reason}
                      </li>
                    ))}
                    {loadFailures.length > 20 ? <li>…and {loadFailures.length - 20} more</li> : null}
                  </ul>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button type="button" size="sm" variant="outline" disabled={loadingRows} onClick={() => void retryFailedLoads()}>
                      {loadingRows ? <LoaderCircle className="size-4 animate-spin" /> : null} Retry failed orders
                    </Button>
                    <Button type="button" size="sm" variant="outline" disabled={loadingRows} onClick={excludeFailedLoads}>
                      Exclude them and keep the rest
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={backToSelection}>
                      Back to selection
                    </Button>
                  </div>
                </div>
              ) : null}
              {preparation.errors.length > 0 ? (
                <div
                  className="no-print rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
                  role="alert"
                  data-testid="bulk-preparation-errors"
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
                    <Button type="button" size="sm" variant="ghost" onClick={backToSelection}>
                      Back to selection
                    </Button>
                  </div>
                </div>
              ) : null}
              {preparation.warnings.length > 0 ? (
                <div className="no-print rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-700">
                  <p className="font-medium">{preparation.warnings.length} label{preparation.warnings.length === 1 ? '' : 's'} need attention:</p>
                  <ul className="mt-1 list-disc pl-5">
                    {preparation.warnings.slice(0, 5).map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                </div>
              ) : null}
              <div className="courier-print-sheet flex flex-wrap justify-center gap-4 overflow-auto rounded-md bg-muted/40 p-4">
                {preparation.labels.length > 0 ? (
                  <CourierLabelSheet
                    labels={preparation.labels.slice(0, previewLimit)}
                    settings={settings}
                  />
                ) : null}
                {!preparation.ready ? (
                  <div className="no-print min-w-60 rounded-md border bg-background p-6 text-center text-sm text-muted-foreground">
                    <LoaderCircle className="mx-auto mb-2 size-5 animate-spin" />
                    {previewRows.length < selection.length || previewRows.length === 0
                      ? `Loading selected orders ${loadedOrders}/${selection.length}…`
                      : `Preparing labels ${preparation.processed}/${preparation.total}…`}
                  </div>
                ) : null}
                {preparation.labels.length > previewLimit ? (
                  <div className="no-print w-full rounded-md border bg-background p-3 text-center text-sm text-muted-foreground">
                    Showing {previewLimit} of {preparation.labels.length} labels · all of them are included when printing.
                    {previewLimit < Math.min(MAX_PREVIEW_LABEL_LIMIT, preparation.labels.length) ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="ml-2"
                        onClick={() => setPreviewLimit(Math.min(previewLimit + 6, MAX_PREVIEW_LABEL_LIMIT, preparation.labels.length))}
                      >
                        Show more
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
