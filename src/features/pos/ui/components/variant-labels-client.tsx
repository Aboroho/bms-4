'use client';

import * as React from 'react';
import { ArrowDown, ArrowUp, Printer, Search, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { searchVariantLabelVariantsAction } from '@/features/pos/server/actions';
import {
  addVariantToSelection,
  buildVariantLabelPrintList,
  collectVariantLabelProblems,
  staleVariantLabelAttributeIds,
  variantLabelRow1,
  type VariantLabelVariant,
} from '@/features/pos/domain/variant-labels';
import type { VariantLabelDocumentSettings } from '@/features/pos/schemas/printing-settings.schema';
import { labelSheetLabelsPerPage, paginateLabelSheet, printPageCss } from '@/features/pos/domain/print-documents';
import { TextRowSheetPages, expandTextRowLabels } from '@/features/pos/ui/components/print-documents/text-rows-document';
import { printDocument } from '@/features/pos/ui/components/printing/print-document';

/** Preview cap: the print document always contains every label. */
const PREVIEW_LABEL_LIMIT = 24;
const MAX_QUANTITY = 500;

/**
 * Variant label printer.
 *
 * Workflow: configure Row 1 (base SKU + ordered attributes) and the optional
 * Rows 2 and 3 (one attribute each), then search variants, review with
 * quantities, preview and print.
 * Row contents are built from each variant's ACTUAL attribute values; a
 * variant that is missing a value for a configured attribute blocks printing
 * with a named error, and configuration that outlives a deleted attribute is
 * dropped with a warning instead of mislabelling.
 */
export function VariantLabelsClient({
  settings,
  attributes,
}: {
  settings: VariantLabelDocumentSettings;
  attributes: { id: string; name: string }[];
}) {
  const [row1AttributeIds, setRow1AttributeIds] = React.useState<string[]>([]);
  const [row2AttributeId, setRow2AttributeId] = React.useState<string>('');
  const [row3AttributeId, setRow3AttributeId] = React.useState<string>('');
  const [q, setQ] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [rows, setRows] = React.useState<VariantLabelVariant[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageCount, setPageCount] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [selected, setSelected] = React.useState<(VariantLabelVariant & { quantity: number })[]>([]);
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [printing, setPrinting] = React.useState(false);

  const attributeNames = React.useMemo(() => new Map(attributes.map((attribute) => [attribute.id, attribute.name])), [attributes]);
  const availableIds = React.useMemo(() => attributes.map((attribute) => attribute.id), [attributes]);

  // Stale configuration can never mislabel: ids that no longer resolve to an
  // active attribute definition are dropped (with a warning) before anything
  // is composed or printed.
  const staleRow1Ids = React.useMemo(() => staleVariantLabelAttributeIds(row1AttributeIds, availableIds), [row1AttributeIds, availableIds]);
  const staleOptionalRow = (id: string) => id !== '' && !availableIds.includes(id);
  const row2Stale = staleOptionalRow(row2AttributeId);
  const row3Stale = staleOptionalRow(row3AttributeId);
  const hasStaleConfig = staleRow1Ids.length > 0 || row2Stale || row3Stale;
  const effectiveRow1Ids = React.useMemo(() => row1AttributeIds.filter((id) => !staleRow1Ids.includes(id)), [row1AttributeIds, staleRow1Ids]);
  const effectiveRow2Id = row2Stale ? '' : row2AttributeId;
  const effectiveRow3Id = row3Stale ? '' : row3AttributeId;

  const load = React.useCallback(async (query: string, nextPage: number) => {
    setLoading(true);
    const res = await searchVariantLabelVariantsAction({ q: query, page: nextPage });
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

  const addRow1Attribute = (id: string) => {
    if (!id) return;
    setRow1AttributeIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const moveRow1Attribute = (id: string, direction: -1 | 1) => {
    setRow1AttributeIds((prev) => {
      const index = prev.indexOf(id);
      const next = index + direction;
      if (index < 0 || next < 0 || next >= prev.length) return prev;
      const copy = [...prev];
      [copy[index], copy[next]] = [copy[next], copy[index]];
      return copy;
    });
  };

  const addVariant = (row: VariantLabelVariant) => {
    setSelected((prev) => {
      const next = addVariantToSelection(prev, { ...row, quantity: 1 });
      if (next === prev) {
        toast.message(`${row.variantSku} is already in the print list.`);
        return prev;
      }
      return next;
    });
  };

  const setQuantity = (stockItemId: string, quantity: number) => {
    const safe = Number.isFinite(quantity) ? Math.max(1, Math.min(MAX_QUANTITY, Math.floor(quantity))) : 1;
    setSelected((prev) => prev.map((entry) => (entry.stockItemId === stockItemId ? { ...entry, quantity: safe } : entry)));
  };

  const removeVariant = (stockItemId: string) => setSelected((prev) => prev.filter((entry) => entry.stockItemId !== stockItemId));

  const totalLabels = selected.reduce((sum, entry) => sum + entry.quantity, 0);

  const validate = (): string[] => {
    // Row 1 with no extra attributes is valid: it prints just the base SKU.
    // Rows 2 and 3 are each optional — an unconfigured row prints nothing and
    // takes no space — but every CONFIGURED attribute must actually have a
    // value on every selected variant.
    return collectVariantLabelProblems(selected, effectiveRow1Ids, effectiveRow2Id || null, effectiveRow3Id || null, attributeNames);
  };

  const printLabels = React.useMemo(
    () =>
      expandTextRowLabels(
        buildVariantLabelPrintList(selected, effectiveRow1Ids, effectiveRow2Id || null, effectiveRow3Id || null, {
          row12Mm: settings.rowSpacing12Mm,
          row23Mm: settings.rowSpacing23Mm,
        }),
      ),
    [selected, effectiveRow1Ids, effectiveRow2Id, effectiveRow3Id, settings.rowSpacing12Mm, settings.rowSpacing23Mm],
  );

  const print = async () => {
    if (selected.length === 0) {
      toast.error('Select at least one variant to print.');
      return;
    }
    const problems = validate();
    if (problems.length > 0) {
      toast.error(problems.slice(0, 3).join(' '), { description: problems.length > 3 ? `+${problems.length - 3} more problem(s).` : undefined });
      return;
    }
    setPrinting(true);
    try {
      await printDocument({
        node: <TextRowSheetPages document="variant-label" labels={printLabels} settings={settings} rowFormats={[settings.row1, settings.row2, settings.row3]} />,
        title: `Variant labels (${printLabels.length})`,
        pageCss: printPageCss('variant-label', settings),
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not open the print document.');
    } finally {
      setPrinting(false);
    }
  };

  const row1Preview = variantLabelRow1('BASE-SKU', effectiveRow1Ids.map((id) => attributeNames.get(id) ?? ''));

  return (
    <div className="space-y-5">
      {hasStaleConfig ? (
        <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm" role="status" aria-live="polite">
          {staleRow1Ids.length + (row2Stale ? 1 : 0)} configured attribute(s) no longer exist or are inactive. They were removed from the
          label layout — check the configuration before printing.
        </div>
      ) : null}

      {/*
        Workspace layout (§ variant labels):
        1. Label rows — a full-width configuration section on its own row.
        2. Below it, a two-column workspace of EQUAL, VIEWPORT-BOUNDED height
           on desktop (`xl:h-[38rem]`): the variant search on the left, review
           + inline preview on the right. Every scrolling region inside gets
           `min-h-0` plus `overflow-y-auto` with `overscroll-contain`, so the
           two panels scroll independently and never stretch each other, the
           page, or the surrounding layout.
        3. Mobile: the cards stack full-width and the scroll regions keep a
           bounded `max-h-80` so the fixed-height behavior stays practical.
      */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Label rows</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 xl:grid xl:grid-cols-3 xl:gap-6 xl:space-y-0">
            <div className="space-y-2">
              <p className="text-sm font-medium">Row 1 — base SKU + attributes</p>
              <p className="text-xs text-muted-foreground">
                Always starts with the product&apos;s base SKU, followed by the attribute values below in order, single-space separated.
              </p>
              <select
                aria-label="Add attribute to row 1"
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                value=""
                onChange={(event) => addRow1Attribute(event.target.value)}
              >
                <option value="">Add attribute…</option>
                {attributes.filter((attribute) => !effectiveRow1Ids.includes(attribute.id)).map((attribute) => (
                  <option key={attribute.id} value={attribute.id}>{attribute.name}</option>
                ))}
              </select>
              {effectiveRow1Ids.length === 0 ? (
                <p className="rounded-md border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">No attributes — Row 1 prints just the base SKU.</p>
              ) : (
                <ul className="space-y-1" aria-label="Row 1 attributes in print order">
                  {effectiveRow1Ids.map((id, index) => (
                    <li key={id} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                      <span className="min-w-0 truncate">{index + 1}. {attributeNames.get(id) ?? id}</span>
                      <span className="flex shrink-0 items-center gap-1">
                        <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move ${attributeNames.get(id)} up`} onClick={() => moveRow1Attribute(id, -1)} disabled={index === 0}>
                          <ArrowUp className="size-4" />
                        </Button>
                        <Button type="button" size="icon-sm" variant="ghost" aria-label={`Move ${attributeNames.get(id)} down`} onClick={() => moveRow1Attribute(id, 1)} disabled={index === effectiveRow1Ids.length - 1}>
                          <ArrowDown className="size-4" />
                        </Button>
                        <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove ${attributeNames.get(id)} from row 1`} onClick={() => setRow1AttributeIds((prev) => prev.filter((entry) => entry !== id))}>
                          <X className="size-4" />
                        </Button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-2 border-t pt-4 xl:border-t-0">
              <p className="text-sm font-medium">Row 2 — one attribute value (optional)</p>
              <p className="text-xs text-muted-foreground">Exactly one attribute value, chosen independently of Row 1. It may repeat another row&apos;s attribute. Leave it empty to skip this row.</p>
              <select
                aria-label="Row 2 attribute"
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={effectiveRow2Id}
                onChange={(event) => setRow2AttributeId(event.target.value)}
              >
                <option value="">Choose attribute…</option>
                {attributes.map((attribute) => (
                  <option key={attribute.id} value={attribute.id}>{attribute.name}</option>
                ))}
              </select>
            </div>

            <div className="space-y-2 border-t pt-4 xl:border-t-0">
              <p className="text-sm font-medium">Row 3 — one attribute value (optional)</p>
              <p className="text-xs text-muted-foreground">A second optional attribute line, chosen independently of Rows 1 and 2. Leave it empty to skip this row; it prints directly below the last configured row.</p>
              <select
                aria-label="Row 3 attribute"
                className="h-10 w-full rounded-md border bg-background px-3 text-sm"
                value={effectiveRow3Id}
                onChange={(event) => setRow3AttributeId(event.target.value)}
              >
                <option value="">Choose attribute…</option>
                {attributes.map((attribute) => (
                  <option key={attribute.id} value={attribute.id}>{attribute.name}</option>
                ))}
              </select>
            </div>

            <p className="rounded-md border bg-muted/20 px-3 py-2 text-xs text-muted-foreground xl:col-span-3">
              Example: <span className="font-mono">{row1Preview || 'BASE-SKU'}</span> on Row 1, with the Row 2 and Row 3
              attribute values underneath — an empty row is skipped and the rows below close up.
            </p>
          </CardContent>
      </Card>

      <div className="grid gap-5 xl:h-[38rem] xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] xl:items-stretch">
        {/* Left column — variant search. Header, search form and pagination stay
            fixed; only the results table scrolls. */}
        <Card className="min-h-0 min-w-0">
          <CardHeader className="shrink-0">
            <CardTitle className="text-base">Select variants</CardTitle>
          </CardHeader>
          <CardContent className="flex min-h-0 flex-1 flex-col gap-4">
            <form onSubmit={onSearch} className="flex shrink-0 flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by product, base SKU, variant SKU, or attribute value" className="pl-9" />
              </div>
              <Button type="submit" variant="secondary" loading={loading}>Search</Button>
            </form>

            <div className="shrink-0 text-xs text-muted-foreground">{total} sellable variant(s)</div>

            <div className="max-h-80 min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-lg border xl:max-h-none" data-testid="variant-search-scroll">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/40 hover:bg-muted/40">
                    <TableHead>Product / attributes</TableHead>
                    <TableHead>Base SKU</TableHead>
                    <TableHead>Variant SKU</TableHead>
                    <TableHead className="w-[90px]" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">
                        {loading ? 'Loading…' : 'No variants found.'}
                      </TableCell>
                    </TableRow>
                  ) : rows.map((row) => {
                    const already = selected.some((entry) => entry.stockItemId === row.stockItemId);
                    return (
                      <TableRow key={row.stockItemId}>
                        <TableCell>
                          <div className="min-w-0">
                            <p className="truncate font-medium">{row.productTitle}</p>
                            <p className="truncate text-xs text-muted-foreground">
                              {row.attributeValues.length > 0
                                ? row.attributeValues.map((entry) => `${entry.attributeName}: ${entry.value}`).join(' · ')
                                : 'No attribute values'}
                            </p>
                          </div>
                        </TableCell>
                        <TableCell className="font-mono text-xs">{row.baseSku}</TableCell>
                        <TableCell className="font-mono text-xs text-muted-foreground">{row.variantSku}</TableCell>
                        <TableCell className="text-right">
                          <Button type="button" size="sm" variant={already ? 'secondary' : 'outline'} onClick={() => addVariant(row)}>
                            {already ? 'Added' : 'Add'}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <p className="shrink-0 text-xs text-muted-foreground">Variant SKUs only help you find variants — they are never printed.</p>

            <div className="flex shrink-0 items-center justify-between gap-2">
              <Button type="button" variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => void load(q, page - 1)}>Previous</Button>
              <span className="text-xs text-muted-foreground">Page {page} of {pageCount}</span>
              <Button type="button" variant="outline" size="sm" disabled={page >= pageCount || loading} onClick={() => void load(q, page + 1)}>Next</Button>
            </div>
          </CardContent>
        </Card>

      {/* Right column — review and print, with the label preview in a dedicated
          pane beside the selected list (same generator + renderer as printing,
          scaled to the pane and independently scrollable). The enlarged
          Preview dialog remains available for close inspection. */}
      <Card className="min-h-0 min-w-0">
        <CardHeader className="shrink-0 flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <div>
            <CardTitle className="text-base">Review and print</CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">{selected.length} variant(s) · {totalLabels} label(s) total</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setSelected((prev) => prev.map((entry) => ({ ...entry, quantity: 1 })))}
              disabled={selected.length === 0}
            >
              Reset quantities
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setSelected([])} disabled={selected.length === 0}>Clear all</Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setPreviewOpen(true)} disabled={selected.length === 0}>Preview</Button>
            <Button type="button" size="sm" onClick={() => void print()} loading={printing} disabled={selected.length === 0}><Printer className="size-4" /> Print</Button>
          </div>
        </CardHeader>
        <CardContent className="grid min-h-0 flex-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] lg:grid-rows-[minmax(0,1fr)]">
          {/* Selected list — scrolls on its own. */}
          <div className="min-h-0 max-h-80 overflow-y-auto overscroll-contain lg:max-h-none lg:pr-1" data-testid="variant-review-scroll">
          {selected.length === 0 ? (
            <EmptyState icon={Printer} title="No variants selected" description="Add variants from the search to build a print batch." />
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-1">
              {selected.map((entry) => {
                const label = buildVariantLabelPrintList(
                  [entry],
                  effectiveRow1Ids,
                  effectiveRow2Id || null,
                  effectiveRow3Id || null,
                  { row12Mm: settings.rowSpacing12Mm, row23Mm: settings.rowSpacing23Mm },
                )[0];
                const missing = collectVariantLabelProblems([entry], effectiveRow1Ids, effectiveRow2Id || null, effectiveRow3Id || null, attributeNames);
                return (
                  <div key={entry.stockItemId} className="rounded-lg border p-3" data-testid="variant-label-review-row">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{entry.productTitle}</p>
                        <p className="truncate font-mono text-xs text-muted-foreground">{entry.variantSku}</p>
                      </div>
                      <Button type="button" size="icon-sm" variant="ghost" onClick={() => removeVariant(entry.stockItemId)} aria-label={`Remove ${entry.variantSku}`}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                    <div className="mt-2 space-y-0.5 text-xs">
                      {(label?.rows ?? [entry.baseSku]).map((text, index) => (
                        <p key={index} className="truncate font-mono">{text}</p>
                      ))}
                      {!effectiveRow2Id && !effectiveRow3Id ? (
                        <p className="text-muted-foreground">Rows 2 and 3 are not configured — printing Row 1 only.</p>
                      ) : null}
                    </div>
                    {missing.length > 0 ? (
                      <p className="mt-2 rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-xs text-warning">{missing[0]}</p>
                    ) : null}
                    <div className="mt-2 flex items-center gap-2">
                      <label className="text-xs text-muted-foreground" htmlFor={`qty-${entry.stockItemId}`}>Copies</label>
                      <Input
                        id={`qty-${entry.stockItemId}`}
                        type="number"
                        min={1}
                        max={MAX_QUANTITY}
                        value={entry.quantity}
                        onChange={(e) => setQuantity(entry.stockItemId, Number(e.target.value))}
                        className="h-8 w-20 tabular-nums"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          </div>

          {/* Inline preview — the SAME TextRowSheetPages document the print
              engine renders, fed by the same expanded printLabels (current row
              configuration, selected variants, quantities and settings), capped
              at the same PREVIEW_LABEL_LIMIT. `zoom` scales the mm-sized sheet
              into the pane without leaving dead layout space; the pane scrolls
              independently in both directions. */}
          <div className="min-h-0 max-h-80 overflow-auto overscroll-contain rounded-lg border bg-muted/20 p-3 lg:max-h-none" data-testid="variant-inline-preview">
            {validate().length > 0 ? (
              <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">
                {validate().slice(0, 3).join(' ')} Fix the problems before printing; the preview shows the current configuration.
              </p>
            ) : null}
            {printLabels.length === 0 ? (
              <p className="mt-3 text-center text-xs text-muted-foreground">Select variants to see the sheet preview here.</p>
            ) : (
              <>
                <div className="[zoom:0.5] sm:[zoom:0.55] 2xl:[zoom:0.65]">
                  <TextRowSheetPages
                    document="variant-label"
                    labels={printLabels.slice(0, PREVIEW_LABEL_LIMIT)}
                    settings={settings}
                    rowFormats={[settings.row1, settings.row2, settings.row3]}
                    preview
                  />
                </div>
                {printLabels.length > PREVIEW_LABEL_LIMIT ? (
                  <p className="mt-3 text-center text-xs text-muted-foreground">
                    Showing {PREVIEW_LABEL_LIMIT} of {printLabels.length} labels.
                  </p>
                ) : null}
              </>
            )}
          </div>
        </CardContent>
      </Card>
      </div>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-hidden p-0">
          <DialogHeader className="border-b px-5 py-4">
            <div className="flex items-center justify-between gap-3 pr-8">
              <div>
                <DialogTitle>Variant label preview</DialogTitle>
                <p className="mt-1 text-xs text-muted-foreground">{printLabels.length} label(s) · {settings.labelWidthMm}×{settings.labelHeightMm} mm</p>
              </div>
              <Button type="button" size="sm" onClick={() => void print()} loading={printing}><Printer className="size-4" /> Print</Button>
            </div>
          </DialogHeader>
          <div className="overflow-auto bg-muted/20 p-4">
            {validate().length > 0 ? (
              <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning">
                {validate().slice(0, 3).join(' ')} Fix the problems before printing; the preview shows the current configuration.
              </p>
            ) : null}
            <div className="mx-auto mt-3 w-fit origin-top scale-[0.9] sm:scale-100">
              <TextRowSheetPages
                document="variant-label"
                labels={printLabels.slice(0, PREVIEW_LABEL_LIMIT)}
                settings={settings}
                rowFormats={[settings.row1, settings.row2, settings.row3]}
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
