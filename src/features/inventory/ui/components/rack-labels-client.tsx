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
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  listAllRackLabelRacksAction,
  searchRackLabelRacksAction,
} from '@/features/inventory/server/rack-label.actions';
import {
  mergeSelectedRacks,
  rackLabelContent,
  removeSelectedRacks,
  sortSelectedRacks,
  type RackSelectionEntry,
} from '@/features/inventory/domain/rack-labels';
import type { RackLabelDocumentSettings } from '@/features/pos/shared';
import { labelSheetLabelsPerPage, paginateLabelSheet, printPageCss } from '@/features/pos/domain/print-documents';
import { TextRowSheetPages, type TextRowLabelData } from '@/features/pos/ui/components/print-documents/text-rows-document';
import { printDocument } from '@/features/pos/ui/components/printing/print-document';

/** Preview cap: the print document always contains every label. */
const PREVIEW_LABEL_LIMIT = 24;

/**
 * Rack label printer.
 *
 * Racks come from the whole database (every store the user may view racks in),
 * the search and pagination run on the server, and "Select all" resolves the
 * ENTIRE matching set server-side — never just the loaded page. A label prints
 * exactly `RACK-<number>` once per selected rack, formatted by the shared
 * printing settings.
 */
export function RackLabelsClient({
  settings,
  stores,
}: {
  settings: RackLabelDocumentSettings;
  stores: { id: string; name: string }[];
}) {
  const [q, setQ] = React.useState('');
  const [storeId, setStoreId] = React.useState<string>('all');
  const [loading, setLoading] = React.useState(false);
  const [selectingAll, setSelectingAll] = React.useState(false);
  const [rows, setRows] = React.useState<{ id: string; number: number; storeName: string }[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageCount, setPageCount] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [selected, setSelected] = React.useState<RackSelectionEntry[]>([]);
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [printing, setPrinting] = React.useState(false);

  const load = React.useCallback(async (query: string, store: string, nextPage: number) => {
    setLoading(true);
    const res = await searchRackLabelRacksAction({ q: query, storeId: store === 'all' ? undefined : store, page: nextPage });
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
    void load('', 'all', 1);
  }, [load]);

  const onSearch = (e: React.FormEvent) => {
    e.preventDefault();
    void load(q, storeId, 1);
  };

  const isSelected = (id: string) => selected.some((entry) => entry.id === id);

  const toggleRow = (row: { id: string; number: number }) => {
    setSelected((prev) => (isSelected(row.id)
      ? removeSelectedRacks(prev, [row.id])
      : mergeSelectedRacks(prev, [row])));
  };

  const selectAllMatching = async () => {
    setSelectingAll(true);
    const res = await listAllRackLabelRacksAction({ q, storeId: storeId === 'all' ? undefined : storeId });
    setSelectingAll(false);
    if (!res.ok) {
      toast.error(res.error);
      return;
    }
    setSelected((prev) => mergeSelectedRacks(prev, res.data.racks));
    toast.success(`Selected ${res.data.racks.length} matching rack(s) across all pages.`);
  };

  const printLabels: TextRowLabelData[] = React.useMemo(
    () => sortSelectedRacks(selected).map((rack) => ({ id: rack.id, rows: [rackLabelContent(rack.number)] })),
    [selected],
  );

  const print = React.useCallback(async () => {
    if (printLabels.length === 0) {
      toast.error('Select at least one rack to print.');
      return;
    }
    setPrinting(true);
    try {
      await printDocument({
        node: <TextRowSheetPages document="rack-label" labels={printLabels} settings={settings} rowFormats={[settings.row]} />,
        title: `Rack labels (${printLabels.length})`,
        pageCss: printPageCss('rack-label', settings),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open the print document.');
    } finally {
      setPrinting(false);
    }
  }, [printLabels, settings]);

  return (
    <div className="space-y-5">
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Select racks</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <form onSubmit={onSearch} className="flex flex-col gap-2 sm:flex-row">
              <Select value={storeId} onValueChange={(next) => { setStoreId(next); void load(q, next, 1); }}>
                <SelectTrigger className="sm:w-[220px]" aria-label="Store filter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All my stores</SelectItem>
                  {stores.map((store) => (
                    <SelectItem key={store.id} value={store.id}>{store.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by rack number" className="pl-9" />
              </div>
              <Button type="submit" variant="secondary" loading={loading}>Search</Button>
            </form>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{total} rack(s) match</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void selectAllMatching()}
                loading={selectingAll}
                disabled={total === 0}
              >
                Select all {total} matching
              </Button>
            </div>

            <div className="overflow-x-auto rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead>Rack</TableHead>
                    <TableHead>Store</TableHead>
                    <TableHead className="text-right">Label</TableHead>
                    <TableHead className="w-[90px]" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                        {loading ? 'Loading…' : 'No racks found.'}
                      </TableCell>
                    </TableRow>
                  ) : rows.map((row) => {
                    const already = isSelected(row.id);
                    return (
                      <TableRow key={row.id}>
                        <TableCell className="font-medium">Rack {row.number}</TableCell>
                        <TableCell className="text-muted-foreground">{row.storeName}</TableCell>
                        <TableCell className="font-mono text-xs">{rackLabelContent(row.number)}</TableCell>
                        <TableCell className="text-right">
                          <Button type="button" size="sm" variant={already ? 'secondary' : 'outline'} onClick={() => toggleRow(row)}>
                            {already ? 'Selected' : 'Select'}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            <div className="flex items-center justify-between gap-2">
              <Button type="button" variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => void load(q, storeId, page - 1)}>Previous</Button>
              <span className="text-xs text-muted-foreground">Page {page} of {pageCount}</span>
              <Button type="button" variant="outline" size="sm" disabled={page >= pageCount || loading} onClick={() => void load(q, storeId, page + 1)}>Next</Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
            <div>
              <CardTitle className="text-base">Print list</CardTitle>
              <p className="mt-1 text-xs text-muted-foreground">
                {selected.length} rack(s) selected
                {selected.length > rows.length ? ' · spans multiple pages' : ''}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setPreviewOpen(true)} disabled={selected.length === 0}>Preview</Button>
              <Button type="button" size="sm" onClick={() => void print()} loading={printing} disabled={selected.length === 0}><Printer className="size-4" /> Print</Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-xs text-muted-foreground">
              Each label prints exactly <span className="font-mono">RACK-&lt;number&gt;</span>, once per selected rack. The selection is not
              limited to the loaded page; use Search + Select all to select the whole matching set.
            </p>
            {selected.length === 0 ? (
              <EmptyState icon={Printer} title="No racks selected" description="Select racks from the left, or use Select all to select every matching rack." />
            ) : (
              <div className="space-y-2">
                {sortSelectedRacks(selected).map((rack) => (
                  <div key={rack.id} className="flex items-center justify-between gap-2 rounded-lg border p-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">Rack {rack.number}</p>
                      <p className="truncate font-mono text-xs text-muted-foreground">{rackLabelContent(rack.number)}</p>
                    </div>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      onClick={() => setSelected((prev) => removeSelectedRacks(prev, [rack.id]))}
                      aria-label={`Remove rack ${rack.number}`}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                ))}
                <Button type="button" variant="outline" size="sm" onClick={() => setSelected([])} disabled={selected.length === 0}>
                  Clear selection
                </Button>
              </div>
            )}

            {selected.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/20 px-3 py-2 text-sm">
                <span className="text-muted-foreground">Total labels to print</span>
                <span className="font-semibold tabular-nums">{selected.length}</span>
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
                <DialogTitle>Rack label preview</DialogTitle>
                <p className="mt-1 text-xs text-muted-foreground">{printLabels.length} label(s) · {settings.labelWidthMm}×{settings.labelHeightMm} mm</p>
              </div>
              <Button type="button" size="sm" onClick={() => void print()} loading={printing}><Printer className="size-4" /> Print</Button>
            </div>
          </DialogHeader>
          <div className="overflow-auto bg-muted/20 p-4">
            <div className="mx-auto w-fit origin-top scale-[0.9] sm:scale-100">
              <TextRowSheetPages
                document="rack-label"
                labels={printLabels.slice(0, PREVIEW_LABEL_LIMIT)}
                settings={settings}
                rowFormats={[settings.row]}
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
