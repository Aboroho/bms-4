'use client';

import * as React from 'react';
import { Printer, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { formatMoney } from '@/lib/money';
import { searchPriceTagVariantsAction, type PriceTagVariantRow } from '@/features/pos/server/actions';
import type { PriceTagDocumentSettings } from '@/features/pos/schemas/printing-settings.schema';
import {
  labelSheetLabelsPerPage,
  paginateLabelSheet,
  printPageCss,
} from '@/features/pos/domain/print-documents';
import {
  PriceTagSheetPages,
  expandPriceTagLabels,
  type PriceTagLabelData,
} from '@/features/pos/ui/components/print-documents/price-tag-document';
import { printDocument } from '@/features/pos/ui/components/printing/print-document';

type SelectedTag = {
  stockItemId: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  barcode: string;
  effectivePrice: string;
  quantity: number;
};

/** Preview cap: the print document always contains every label. */
const PREVIEW_LABEL_LIMIT = 24;

export function PriceTagsClient({ settings }: { settings: PriceTagDocumentSettings }) {
  const [q, setQ] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [rows, setRows] = React.useState<PriceTagVariantRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageCount, setPageCount] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [selected, setSelected] = React.useState<SelectedTag[]>([]);
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [printing, setPrinting] = React.useState(false);

  const load = React.useCallback(async (query: string, nextPage: number) => {
    setLoading(true);
    const res = await searchPriceTagVariantsAction({ q: query, page: nextPage });
    setLoading(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setRows(res.data.rows);
    setPage(res.data.page);
    setPageCount(res.data.pageCount);
    setTotal(res.data.total);
  }, []);

  React.useEffect(() => {
    void load('', 1);
  }, [load]);

  const onSearch = (e: React.FormEvent) => {
    e.preventDefault();
    void load(q, 1);
  };

  const addRow = (row: PriceTagVariantRow) => {
    if (!row.barcode) {
      toast.error(`"${row.sku}" has no barcode yet. Run the barcode backfill first.`);
      return;
    }
    setSelected((prev) => {
      if (prev.some((p) => p.stockItemId === row.stockItemId)) {
        toast.message(`${row.sku} is already in the print list.`);
        return prev;
      }
      return [...prev, {
        stockItemId: row.stockItemId,
        sku: row.sku,
        productTitle: row.productTitle,
        variantLabel: row.variantLabel,
        barcode: row.barcode as string,
        effectivePrice: row.effectivePrice,
        quantity: 1,
      }];
    });
  };

  const remove = (stockItemId: string) => setSelected((prev) => prev.filter((p) => p.stockItemId !== stockItemId));
  const setQty = (stockItemId: string, quantity: number) => {
    const next = Number.isFinite(quantity) ? Math.max(1, Math.min(500, Math.floor(quantity))) : 1;
    setSelected((prev) => prev.map((p) => (p.stockItemId === stockItemId ? { ...p, quantity: next } : p)));
  };

  const totalLabels = selected.reduce((sum, item) => sum + item.quantity, 0);

  // The same expanded label list feeds the preview and the print document.
  const printLabels: PriceTagLabelData[] = React.useMemo(
    () => expandPriceTagLabels(selected.map((item) => ({
      id: item.stockItemId,
      stockItemId: item.stockItemId,
      productTitle: item.productTitle,
      variantLabel: item.variantLabel,
      sku: item.sku,
      barcode: item.barcode,
      price: item.effectivePrice,
      quantity: item.quantity,
    }))),
    [selected],
  );

  const print = React.useCallback(async () => {
    if (printLabels.length === 0) {
      toast.error('Select at least one variant to print.');
      return;
    }
    const missing = printLabels.find((label) => !label.barcode);
    if (missing) {
      toast.error(`Missing barcode for ${missing.sku}.`);
      return;
    }
    setPrinting(true);
    try {
      await printDocument({
        node: <PriceTagSheetPages labels={printLabels} settings={settings} />,
        title: `Price tags (${printLabels.length})`,
        pageCss: printPageCss('price-tag', settings),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open the print document.');
    } finally {
      setPrinting(false);
    }
  }, [printLabels, settings]);

  return (
    <div className="space-y-5">
      {/* min-w-0 keeps the cards at the container width on narrow screens so
          the wide results table scrolls inside its own wrapper instead of
          stretching the page horizontally. */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">Select variants</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={onSearch} className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by product name, SKU, or barcode" className="pl-9" />
              </div>
              <Button type="submit" variant="secondary" loading={loading}>Search</Button>
            </form>

            <div className="text-xs text-muted-foreground">{total} sellable variant(s)</div>

            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead>Product / variant</TableHead>
                    <TableHead>SKU</TableHead>
                    <TableHead>Barcode</TableHead>
                    <TableHead className="text-right">Price</TableHead>
                    <TableHead className="w-[90px]" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={5} className="py-8 text-center text-sm text-muted-foreground">
                        {loading ? 'Loading…' : 'No variants found.'}
                      </TableCell>
                    </TableRow>
                  ) : rows.map((row) => {
                    const already = selected.some((s) => s.stockItemId === row.stockItemId);
                    return (
                      <TableRow key={row.stockItemId}>
                        <TableCell>
                          <div className="min-w-0">
                            <p className="truncate font-medium">{row.productTitle}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              {row.variantLabel && row.variantLabel !== 'Default' ? row.variantLabel : 'Default'}
                              {!row.isActive || row.productStatus !== 'ACTIVE' ? ' · inactive/archived' : ''}
                            </p>
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs">{row.sku}</TableCell>
                        <TableCell className="font-mono text-xs">{row.barcode ?? <span className="text-muted-foreground">Missing</span>}</TableCell>
                        <TableCell className="text-right tabular-nums">{formatMoney(row.effectivePrice)}</TableCell>
                        <TableCell className="text-right">
                          <Button type="button" size="sm" variant={already ? 'secondary' : 'outline'} onClick={() => addRow(row)} disabled={!row.barcode}>
                            {already ? 'Added' : 'Add'}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            <div className="flex items-center justify-between gap-2">
              <Button type="button" variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => void load(q, page - 1)}>Previous</Button>
              <span className="text-xs text-muted-foreground">Page {page} of {pageCount}</span>
              <Button type="button" variant="outline" size="sm" disabled={page >= pageCount || loading} onClick={() => void load(q, page + 1)}>Next</Button>
            </div>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          {/* Stacks above `sm` so the Clear all / Preview / Print group gets a
              full row instead of squeezing the title block sideways. */}
          <CardHeader className="flex-col items-start justify-between gap-2 space-y-0 sm:flex-row sm:items-center">
            <div>
              <CardTitle className="text-base">Print list</CardTitle>
              <p className="mt-1 text-xs text-muted-foreground">{selected.length} variant(s) · {totalLabels} label(s) total</p>
            </div>
            <div className="flex items-center gap-2">
              {/* Clears the whole print list (selection state only — search
                  results and the underlying variants are untouched); Preview
                  and Print disable themselves on the now-empty list. */}
              <Button type="button" variant="outline" size="sm" onClick={() => setSelected([])} disabled={selected.length === 0}>
                Clear all
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => setPreviewOpen(true)} disabled={selected.length === 0}>Preview</Button>
              <Button type="button" size="sm" onClick={() => void print()} loading={printing} disabled={selected.length === 0}><Printer className="size-4" /> Print</Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {selected.length === 0 ? (
              <EmptyState icon={Printer} title="No labels selected" description="Add variants from the left to build a print batch." />
            ) : (
              <div className="space-y-2">
                {selected.map((item) => (
                  <div key={item.stockItemId} className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{item.productTitle}{item.variantLabel && item.variantLabel !== 'Default' ? ` · ${item.variantLabel}` : ''}</p>
                      <p className="truncate font-mono text-xs text-muted-foreground">{item.sku} · {item.barcode}</p>
                      <p className="text-xs text-muted-foreground">{formatMoney(item.effectivePrice)}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="text-xs text-muted-foreground" htmlFor={`qty-${item.stockItemId}`}>Labels</label>
                      <Input
                        id={`qty-${item.stockItemId}`}
                        type="number"
                        min={1}
                        max={500}
                        value={item.quantity}
                        onChange={(e) => setQty(item.stockItemId, Number(e.target.value))}
                        className="h-9 w-20 tabular-nums"
                      />
                      <Button type="button" size="icon-sm" variant="ghost" onClick={() => remove(item.stockItemId)} aria-label={`Remove ${item.sku}`}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {selected.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/20 px-3 py-2 text-sm">
                <span className="text-muted-foreground">Total labels to print</span>
                <span className="font-semibold tabular-nums">{totalLabels}</span>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-hidden p-0">
          <DialogHeader className="border-b px-5 py-4">
            <div className="flex items-center justify-between gap-3 pr-8">
              <div>
                <DialogTitle>Price tag preview</DialogTitle>
                <p className="mt-1 text-xs text-muted-foreground">{totalLabels} label(s) · {settings.labelWidthMm}×{settings.labelHeightMm} mm</p>
              </div>
              <Button type="button" size="sm" onClick={() => void print()} loading={printing}><Printer className="size-4" /> Print</Button>
            </div>
          </DialogHeader>
          <div className="overflow-auto bg-muted/20 p-4">
            <div className="mx-auto w-fit origin-top scale-[0.9] sm:scale-100">
              <PriceTagSheetPages
                labels={printLabels.slice(0, PREVIEW_LABEL_LIMIT)}
                settings={settings}
                preview
              />
            </div>
            {printLabels.length > PREVIEW_LABEL_LIMIT ? (
              <p className="mt-3 text-center text-xs text-muted-foreground">
                Showing {PREVIEW_LABEL_LIMIT} of {printLabels.length} labels · all labels print on{' '}
                {paginateLabelSheet(printLabels, settings).length} page
                {paginateLabelSheet(printLabels, settings).length === 1 ? '' : 's'} of{' '}
                {labelSheetLabelsPerPage(settings)} label{labelSheetLabelsPerPage(settings) === 1 ? '' : 's'} each.
              </p>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
