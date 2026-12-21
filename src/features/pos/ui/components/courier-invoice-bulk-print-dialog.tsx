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

type StoreOption = { id: string; name: string };
type SearchResponse = Awaited<ReturnType<typeof searchCourierInvoiceOrdersAction>>;
type SearchData = Extract<SearchResponse, { ok: true }>['data'];

const BATCH_SIZE = 25;
/** Data batches loaded at once. Results are stored by index, so order holds. */
const LOAD_CONCURRENCY = 3;
const MAX_SELECTED = 500;
/** The interactive preview is capped; the print document gets every label. */
const PREVIEW_LABEL_LIMIT = 6;
const MAX_PREVIEW_LABEL_LIMIT = 24;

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
    return [...new Set(candidates.filter((id): id is string => typeof id === 'string'))].slice(0, MAX_SELECTED);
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
  const searchRequest = React.useRef(0);
  const batchRequest = React.useRef(0);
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
  const selectedVisible = visibleRows.filter((row) => selection.includes(row.id)).length;
  const allVisibleSelected = visibleRows.length > 0 && selectedVisible === visibleRows.length;
  /*
   * One preparation pass for the whole job: pages, item fitting, barcode
   * artwork and overflow warnings. It is chunked so a 500-label batch stays
   * responsive, and `ready` is derived from completed work — never a delay.
   */
  const preparation = useCourierLabelPreparation(previewRows, settings);
  const allRowsLoaded = previewRows.length > 0 && previewRows.length === selection.length;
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
    if (current.length >= MAX_SELECTED) {
      toast.error(`Select up to ${MAX_SELECTED} orders per print job.`);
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
    const additions = visibleRows.filter((row) => !current.includes(row.id));
    const availableSlots = Math.max(0, MAX_SELECTED - current.length);
    if (additions.length > availableSlots) toast.error(`Selection is limited to ${MAX_SELECTED} orders.`);
    const next = [...current, ...additions.slice(0, availableSlots).map((row) => row.id)];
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
    setPreviewLimit(PREVIEW_LABEL_LIMIT);
  }, []);

  const continueToPreview = React.useCallback(async () => {
    if (selection.length === 0) return;
    const requestId = ++batchRequest.current;
    setPreviewRows([]);
    setLoadedOrders(0);
    setLoadedBatches(0);
    setPreviewLimit(PREVIEW_LABEL_LIMIT);
    setPreviewing(true);
    setSelectionNotice('');

    const batches: string[][] = [];
    for (let offset = 0; offset < selection.length; offset += BATCH_SIZE) {
      batches.push(selection.slice(offset, offset + BATCH_SIZE));
    }
    setTotalBatches(batches.length);

    // Bounded concurrency: independent batches load in parallel, results are
    // placed back by batch index so the printed order is the selected order.
    const results: CourierInvoicePrintRow[][] = new Array(batches.length);
    let cursor = 0;
    let failure: string | null = null;

    const worker = async () => {
      while (failure === null) {
        const index = cursor;
        cursor += 1;
        if (index >= batches.length) return;
        try {
          const response = await loadCourierInvoicePrintBatchAction({ orderIds: batches[index]! });
          if (batchRequest.current !== requestId) return;
          if (!response.ok) {
            failure = response.error || 'One or more selected orders could not be loaded.';
            return;
          }
          results[index] = response.data;
          setLoadedBatches((current) => current + 1);
          setLoadedOrders((current) => current + response.data.length);
        } catch {
          failure = 'Could not load the selected courier labels. Please try again.';
          return;
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(LOAD_CONCURRENCY, batches.length) }, () => worker()),
    );
    if (batchRequest.current !== requestId) return;
    if (failure !== null) {
      // Never show or print a partial batch.
      setPreviewRows([]);
      setLoadedOrders(0);
      setPreviewing(false);
      setSelectionNotice(failure);
      toast.error(failure);
      return;
    }
    setPreviewRows(results.flat());
  }, [selection]);

  const backToSelection = React.useCallback(() => {
    batchRequest.current++;
    setPreviewing(false);
    setPreviewRows([]);
    setLoadedOrders(0);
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
                  <span className="text-muted-foreground"> (max {MAX_SELECTED})</span>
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
                  {selection.length} selected · {loadedOrders} loaded ({loadedBatches}/
                  {totalBatches} data batches) · {preparation.processed}/{preparation.total} labels
                  prepared{preparation.ready ? ' · ready to print' : '…'}
                </DialogDescription>
              </DialogHeader>
              <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 p-3">
                <Button type="button" variant="outline" onClick={backToSelection}>
                  <ChevronLeft className="size-4" /> Back to selection
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    Labels print in selection order, one exactly-sized page each.
                  </span>
                  <Button type="button" disabled={!canPrint} onClick={() => void print()} data-testid="print-bulk-labels">
                    {printing ? <LoaderCircle className="size-4 animate-spin" /> : <Printer className="size-4" />}
                    Print {preparation.labels.length > 0 ? `${preparation.labels.length} label` : 'labels'}
                    {preparation.labels.length === 1 ? '' : 's'}
                  </Button>
                </div>
              </div>
              {preparation.errors.length > 0 ? (
                <div className="no-print rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                  <p className="font-medium">Resolve these labels before printing:</p>
                  <ul className="mt-1 list-disc pl-5">
                    {preparation.errors.slice(0, 5).map((error) => <li key={error}>{error}</li>)}
                  </ul>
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
