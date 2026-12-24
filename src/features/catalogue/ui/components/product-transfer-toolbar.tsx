'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { Download, FileUp, Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { exportProductsAction, previewProductImportAction, commitProductImportAction } from '@/features/catalogue/server/actions';
import { useProductSelection } from '@/features/catalogue/ui/components/product-selection';
import { ImportPreviewPanel } from '@/features/catalogue/ui/components/import-preview-panel';
import type { ImportResolution } from '@/features/catalogue/schemas/transfer.schema';

/**
 * Product import/export controls on the Product List.
 *
 * Export offers the three scopes the requirement names — all products, the
 * selected rows, and the rows matching the current search/filter — and every
 * one of them is re-authorized on the server, including whether cost columns
 * exist in the file.
 *
 * Import is the nine-step workflow: choose a file, preview it (structure,
 * identifiers, relationships), read the errors/warnings/conflicts, resolve the
 * supported ones, confirm, import, and read a per-product result. The browser
 * parses nothing itself beyond reading the file into memory; every rule is
 * applied on the server.
 */

type Filters = {
  q?: string;
  status?: 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  productType?: 'ALL' | 'REGULAR' | 'VARIANT';
  categoryId?: string;
  brandId?: string;
};

export function ProductTransferToolbar({
  canExport,
  canImport,
  canCreate,
  totalMatching,
  filters,
}: {
  canExport: boolean;
  canImport: boolean;
  canCreate: boolean;
  totalMatching: number;
  filters: Filters;
}) {
  const selection = useProductSelection();
  const [exporting, setExporting] = React.useState<string | null>(null);
  const [importOpen, setImportOpen] = React.useState(false);

  const hasFilters = Boolean(
    filters.q || (filters.status && filters.status !== 'ALL') || (filters.productType && filters.productType !== 'ALL') || filters.categoryId || filters.brandId,
  );

  const runExport = async (scope: 'ALL' | 'SELECTED' | 'FILTERED') => {
    setExporting(scope);
    const payload =
      scope === 'SELECTED'
        ? { kind: 'SELECTED' as const, productIds: [...selection.selected], includeImages: true }
        : scope === 'FILTERED'
          ? { kind: 'FILTERED' as const, ...filters, includeImages: true }
          : { kind: 'ALL' as const, status: 'ALL' as const, includeImages: true };
    const result = await exportProductsAction(payload);
    setExporting(null);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    // Download through a Blob so the file never has to exist on the server disk.
    const bytes = Uint8Array.from(atob(result.data.contentBase64), (char) => char.charCodeAt(0));
    const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = result.data.fileName;
    link.click();
    URL.revokeObjectURL(url);
    const warnings = result.data.imageWarnings.length;
    toast.success(
      `Exported ${result.data.productCount} product${result.data.productCount === 1 ? '' : 's'}` +
        (result.data.includeCosts ? ' (cost columns included)' : ' (without cost columns)') +
        (warnings > 0 ? ` · ${warnings} image${warnings === 1 ? '' : 's'} could not be embedded` : ''),
    );
    for (const warning of result.data.imageWarnings.slice(0, 3)) toast.warning(`${warning.url}: ${warning.reason}`);
  };

  return (
    <>
      {canExport ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" loading={exporting === 'ALL'} onClick={() => void runExport('ALL')}>
            <Download className="size-4" /> Export all
          </Button>
          {selection.count > 0 ? (
            <Button size="sm" variant="secondary" loading={exporting === 'SELECTED'} onClick={() => void runExport('SELECTED')}>
              <Download className="size-4" /> Export selected ({selection.count})
            </Button>
          ) : null}
          {hasFilters ? (
            <Button size="sm" variant="outline" loading={exporting === 'FILTERED'} onClick={() => void runExport('FILTERED')}>
              <Download className="size-4" /> Export these {totalMatching}
            </Button>
          ) : null}
        </div>
      ) : null}
      {canImport ? (
        <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
          <FileUp className="size-4" /> Import
        </Button>
      ) : null}
      {canImport ? <ProductImportDialog open={importOpen} onOpenChange={setImportOpen} canCreate={canCreate} /> : null}
    </>
  );
}

type Preview = Extract<Awaited<ReturnType<typeof previewProductImportAction>>, { ok: true }>['data'];
type Result = Extract<Awaited<ReturnType<typeof commitProductImportAction>>, { ok: true }>['data'];

function ProductImportDialog({ open, onOpenChange, canCreate }: { open: boolean; onOpenChange: (open: boolean) => void; canCreate: boolean }) {
  const [file, setFile] = React.useState<{ name: string; base64: string } | null>(null);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [result, setResult] = React.useState<Result | null>(null);
  const [resolutions, setResolutions] = React.useState<ImportResolution[]>([]);
  const [activate, setActivate] = React.useState(false);
  const [busy, setBusy] = React.useState<'preview' | 'commit' | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const reset = () => {
    setFile(null);
    setPreview(null);
    setResult(null);
    setResolutions([]);
    setError(null);
    setActivate(false);
  };

  const readFile = async (selected: File) => {
    setError(null);
    setPreview(null);
    setResult(null);
    if (!selected.name.toLowerCase().endsWith('.xlsx')) {
      setError('Choose an .xlsx workbook. Other spreadsheet formats are not supported.');
      return;
    }
    if (selected.size > 20 * 1024 * 1024) {
      setError('That workbook is larger than the 20 MB limit.');
      return;
    }
    const buffer = await selected.arrayBuffer();
    let binary = '';
    const bytes = new Uint8Array(buffer);
    for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
    setFile({ name: selected.name, base64: btoa(binary) });
  };

  const runPreview = async (nextResolutions: ImportResolution[], nextActivate: boolean) => {
    if (!file) return;
    setBusy('preview');
    setError(null);
    const response = await previewProductImportAction({
      fileName: file.name,
      contentBase64: file.base64,
      options: { activate: nextActivate, resolutions: nextResolutions },
    });
    setBusy(null);
    if (!response.ok) {
      setError(response.error);
      setPreview(null);
      return;
    }
    setPreview(response.data);
    setResult(null);
  };

  const runCommit = async () => {
    if (!file || !preview) return;
    setBusy('commit');
    setError(null);
    const response = await commitProductImportAction({
      fileName: file.name,
      contentBase64: file.base64,
      options: { activate, resolutions },
      previewToken: preview.previewToken,
    });
    setBusy(null);
    if (!response.ok) {
      setError(response.error);
      return;
    }
    setResult(response.data);
    setPreview(null);
    toast.success(
      `Imported ${response.data.summary.imported}, skipped ${response.data.summary.skipped}, failed ${response.data.summary.failed}.`,
    );
  };

  const addResolution = (resolution: ImportResolution) => {
    const next = [...resolutions.filter((existing) => !(existing.kind === resolution.kind && JSON.stringify(existing) === JSON.stringify(resolution))), resolution];
    setResolutions(next);
    void runPreview(next, activate);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) reset();
      }}
    >
      <DialogContent className="max-h-[92vh] max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Import products</DialogTitle>
          <DialogDescription>
            Upload a product workbook exported from this system (or one that follows the same format). Import creates products only — it never
            changes an existing product, and it never imports stock quantities, movements, orders or ecommerce site data.
          </DialogDescription>
        </DialogHeader>

        <ol className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          {['Upload', 'Validate', 'Resolve', 'Confirm', 'Result'].map((step, index) => (
            <li key={step} className="flex items-center gap-1.5">
              <Badge variant={index === 0 && !file ? 'default' : 'outline'}>{index + 1}</Badge>
              {step}
            </li>
          ))}
        </ol>

        {error ? <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm text-destructive">{error}</p> : null}

        {result ? (
          <ImportResultPanel result={result} onDone={() => onOpenChange(false)} />
        ) : (
          <>
            <div className="rounded-lg border border-dashed p-4">
              <div className="flex flex-wrap items-center gap-3">
                <label className="cursor-pointer">
                  <input
                    type="file"
                    accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    className="sr-only"
                    onChange={(event) => {
                      const selected = event.target.files?.[0];
                      if (selected) void readFile(selected);
                    }}
                  />
                  <span className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium hover:bg-accent">
                    <Upload className="size-4" /> Choose workbook
                  </span>
                </label>
                {file ? (
                  <span className="flex items-center gap-2 text-sm">
                    <span className="font-medium">{file.name}</span>
                    <button type="button" onClick={reset} aria-label="Remove file" className="text-muted-foreground hover:text-foreground">
                      <X className="size-4" />
                    </button>
                  </span>
                ) : (
                  <span className="text-sm text-muted-foreground">No file chosen yet.</span>
                )}
                {file && !preview ? (
                  <Button size="sm" loading={busy === 'preview'} onClick={() => void runPreview(resolutions, activate)}>
                    Check workbook
                  </Button>
                ) : null}
              </div>
            </div>

            {preview ? (
              <ImportPreviewPanel
                preview={preview}
                activate={activate}
                busy={busy}
                canCreate={canCreate}
                onActivateChange={(value) => {
                  setActivate(value);
                  void runPreview(resolutions, value);
                }}
                onResolve={addResolution}
                onCommit={() => void runCommit()}
                onBack={() => setPreview(null)}
              />
            ) : null}
          </>
        )}

        <DialogFooter className="gap-2">
          <p className="mr-auto text-xs text-muted-foreground">
            Products are created through the normal creation rules, one transaction each. Anything that fails leaves no partial records.
          </p>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportResultPanel({ result, onDone }: { result: Result; onDone: () => void }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-3">
        <SummaryTile label="Imported" value={result.summary.imported} tone="success" />
        <SummaryTile label="Skipped" value={result.summary.skipped} tone="muted" />
        <SummaryTile label="Failed" value={result.summary.failed} tone={result.summary.failed > 0 ? 'error' : 'muted'} />
      </div>
      <p className="text-sm text-muted-foreground">
        Created {result.createdDefinitions.categories} categor{result.createdDefinitions.categories === 1 ? 'y' : 'ies'} and{' '}
        {result.createdDefinitions.brands} brand{result.createdDefinitions.brands === 1 ? '' : 's'}; uploaded {result.uploadedImages} image
        {result.uploadedImages === 1 ? '' : 's'}.
      </p>
      {[
        { title: 'Imported', rows: result.imported },
        { title: 'Skipped', rows: result.skipped },
        { title: 'Failed', rows: result.failed },
      ]
        .filter((group) => group.rows.length > 0)
        .map((group) => (
          <div key={group.title} className="rounded-lg border">
            <p className="border-b px-3 py-2 text-sm font-medium">{group.title}</p>
            <ul className="divide-y text-sm">
              {group.rows.map((row) => (
                <li key={row.key} className="flex flex-wrap items-baseline gap-2 px-3 py-2">
                  <span className="min-w-0 flex-1 truncate font-medium">{row.title || row.key}</span>
                  <span className="font-mono text-xs text-muted-foreground">{row.baseSku || '—'}</span>
                  <span className="w-full text-xs text-muted-foreground">{row.message}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      <div className="flex justify-end">
        <Button onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}

function SummaryTile({ label, value, tone }: { label: string; value: number; tone: 'success' | 'muted' | 'error' }) {
  const toneClass = tone === 'success' ? 'text-emerald-600' : tone === 'error' ? 'text-destructive' : 'text-muted-foreground';
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`text-2xl font-semibold tabular-nums ${toneClass}`}>{value}</p>
    </div>
  );
}
