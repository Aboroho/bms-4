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
import { renderEan13Svg } from '@/lib/ean13-svg';
import { searchPriceTagVariantsAction, type PriceTagVariantRow } from '@/features/pos/server/actions';
import type { PriceTagSettings } from '@/features/pos/schemas/price-tag-settings.schema';

type SelectedTag = {
  stockItemId: string;
  sku: string;
  productTitle: string;
  variantLabel: string | null;
  barcode: string;
  effectivePrice: string;
  quantity: number;
};

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function buildPriceTagPrintHtml(items: SelectedTag[], settings: PriceTagSettings) {
  const labels: string[] = [];
  for (const item of items) {
    for (let i = 0; i < item.quantity; i += 1) {
      const innerMm = Math.max(10, settings.labelWidthMm - settings.marginXmm * 2);
      // Render barcode SVG at a pixel width suited to the label.
      const pxWidth = Math.max(100, Math.floor((innerMm / 25.4) * 96));
      const pxHeight = Math.max(18, Math.floor((settings.barcodeHeightMm / 25.4) * 96));
      let svg = '';
      try {
        svg = renderEan13Svg(item.barcode, {
          width: pxWidth,
          totalHeight: pxHeight,
          displayValue: true,
          fontSize: Math.max(6, Math.round(settings.barcodeNumberFontSizePt * 1.333)),
          marginX: 0,
          marginY: 0,
        });
      } catch {
        svg = `<div style="font-size:8pt;color:#900">Invalid barcode</div>`;
      }
      labels.push(`
        <div class="label">
          <div class="sku">${escapeHtml(item.sku)}</div>
          <div class="price">${escapeHtml(formatMoney(item.effectivePrice))}</div>
          <div class="barcode">${svg}</div>
        </div>`);
    }
  }

  const isRoll = settings.layoutMode === 'roll';
  const perRow = isRoll ? 1 : Math.max(1, settings.labelsPerRow);
  const pageWidth = isRoll ? settings.labelWidthMm : settings.pageWidthMm;
  const pageHeight = isRoll ? settings.labelHeightMm : settings.pageHeightMm;
  const pageSize = isRoll ? `${settings.labelWidthMm}mm ${settings.labelHeightMm}mm` : `${pageWidth}mm ${pageHeight}mm`;

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Price tags</title>
  <style>
    @page { size: ${pageSize}; margin: 0; }
    html, body { margin: 0; padding: 0; background: #fff; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    * { box-sizing: border-box; }
    body { font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; }
    .sheet {
      width: ${pageWidth}mm;
      min-height: ${isRoll ? 'auto' : `${pageHeight}mm`};
      padding: ${isRoll ? '0' : `${settings.marginYmm}mm ${settings.marginXmm}mm`};
      display: grid;
      grid-template-columns: repeat(${perRow}, ${settings.labelWidthMm}mm);
      grid-auto-rows: ${settings.labelHeightMm}mm;
      gap: ${settings.labelGapMm}mm;
      align-content: start;
      justify-content: start;
    }
    .label {
      width: ${settings.labelWidthMm}mm;
      height: ${settings.labelHeightMm}mm;
      padding: ${settings.marginYmm}mm ${settings.marginXmm}mm;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      text-align: center;
      background: #fff;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .sku {
      width: 100%;
      font-size: ${settings.skuFontSizePt}pt;
      line-height: 1.1;
      font-weight: 700;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .price {
      width: 100%;
      font-size: ${settings.priceFontSizePt}pt;
      line-height: 1.1;
      font-weight: 700;
    }
    .barcode { width: 100%; display: flex; justify-content: center; align-items: flex-end; overflow: hidden; }
    .barcode svg { display: block; max-width: 100%; height: auto; }
    @media screen {
      body { background: #f3f4f6; padding: 16px; }
      .sheet { background: #fff; margin: 0 auto 16px; box-shadow: 0 1px 3px rgba(0,0,0,.15); }
      .label { outline: 1px dashed #d4d4d8; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    ${labels.join('\n')}
  </div>
</body>
</html>`;
}

export function PriceTagsClient({ settings }: { settings: PriceTagSettings }) {
  const [q, setQ] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [rows, setRows] = React.useState<PriceTagVariantRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageCount, setPageCount] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const [selected, setSelected] = React.useState<SelectedTag[]>([]);
  const [previewOpen, setPreviewOpen] = React.useState(false);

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

  const openPrintWindow = () => {
    if (selected.length === 0) {
      toast.error('Select at least one variant to print.');
      return;
    }
    const missing = selected.find((s) => !s.barcode);
    if (missing) {
      toast.error(`Missing barcode for ${missing.sku}.`);
      return;
    }
    const html = buildPriceTagPrintHtml(selected, settings);
    const win = window.open('', '_blank');
    if (!win) {
      toast.error('The print window was blocked. Allow popups for this site and try again.');
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    // Wait for layout/SVG before print.
    window.setTimeout(() => {
      try { win.print(); } catch { /* user can print manually */ }
    }, 400);
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
        <Card>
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

        <Card>
          <CardHeader className="flex-row items-center justify-between gap-2 space-y-0">
            <div>
              <CardTitle className="text-base">Print list</CardTitle>
              <p className="mt-1 text-xs text-muted-foreground">{selected.length} variant(s) · {totalLabels} label(s) total</p>
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setPreviewOpen(true)} disabled={selected.length === 0}>Preview</Button>
              <Button type="button" size="sm" onClick={openPrintWindow} disabled={selected.length === 0}><Printer className="size-4" /> Print</Button>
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
              <Button type="button" size="sm" onClick={openPrintWindow}><Printer className="size-4" /> Print</Button>
            </div>
          </DialogHeader>
          <div className="overflow-auto bg-muted/20 p-4">
            <div
              className="mx-auto bg-white p-2 shadow-sm"
              style={{
                width: settings.layoutMode === 'roll' ? `${settings.labelWidthMm}mm` : `${settings.pageWidthMm}mm`,
                minHeight: settings.layoutMode === 'roll' ? undefined : `${settings.pageHeightMm}mm`,
                display: 'grid',
                gridTemplateColumns: `repeat(${settings.layoutMode === 'roll' ? 1 : Math.max(1, settings.labelsPerRow)}, ${settings.labelWidthMm}mm)`,
                gridAutoRows: `${settings.labelHeightMm}mm`,
                gap: `${settings.labelGapMm}mm`,
                alignContent: 'start',
              }}
            >
              {selected.flatMap((item) => Array.from({ length: item.quantity }, (_, i) => {
                const pxWidth = Math.max(100, Math.floor(((Math.max(10, settings.labelWidthMm - settings.marginXmm * 2)) / 25.4) * 96));
                const pxHeight = Math.max(18, Math.floor((settings.barcodeHeightMm / 25.4) * 96));
                let svg = '';
                try {
                  svg = renderEan13Svg(item.barcode, { width: pxWidth, totalHeight: pxHeight, displayValue: true, fontSize: Math.max(6, Math.round(settings.barcodeNumberFontSizePt * 1.333)), marginX: 0, marginY: 0 });
                } catch { svg = ''; }
                return (
                  <div
                    key={`${item.stockItemId}-${i}`}
                    style={{
                      width: `${settings.labelWidthMm}mm`,
                      height: `${settings.labelHeightMm}mm`,
                      padding: `${settings.marginYmm}mm ${settings.marginXmm}mm`,
                      overflow: 'hidden',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      textAlign: 'center',
                      background: '#fff',
                      outline: '1px dashed #d4d4d8',
                      boxSizing: 'border-box',
                    }}
                  >
                    <div style={{ width: '100%', fontSize: `${settings.skuFontSizePt}pt`, lineHeight: 1.1, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.sku}</div>
                    <div style={{ width: '100%', fontSize: `${settings.priceFontSizePt}pt`, lineHeight: 1.1, fontWeight: 700 }}>{formatMoney(item.effectivePrice)}</div>
                    <div style={{ width: '100%', display: 'flex', justifyContent: 'center', alignItems: 'flex-end', overflow: 'hidden' }} dangerouslySetInnerHTML={{ __html: svg }} />
                  </div>
                );
              }))}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
