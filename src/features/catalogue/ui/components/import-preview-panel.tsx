'use client';

import * as React from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { importOptionsSchema, type ImportResolution } from '@/features/catalogue/schemas/transfer.schema';

type Preview = {
  previewToken: string;
  plan: import('@/features/catalogue/domain/transfer/import-plan').ImportPlan;
  canImport: boolean;
  permissions: { canImport: boolean; canCreateCategories: boolean; canCreateBrands: boolean; canManageAttributes: boolean; canEditCosts: boolean };
  limits: { maxProducts: number; maxBytes: number };
};

/**
 * The import preview: what the workbook contains, what will happen to each
 * product, every error, warning and conflict, and the resolutions this
 * application actually supports.
 *
 * Nothing here decides anything — it renders the server's plan and sends the
 * chosen resolutions back for a fresh plan.
 */
export function ImportPreviewPanel({
  preview,
  activate,
  busy,
  canCreate,
  onActivateChange,
  onResolve,
  onCommit,
  onBack,
}: {
  preview: Preview;
  activate: boolean;
  busy: 'preview' | 'commit' | null;
  canCreate: boolean;
  onActivateChange: (value: boolean) => void;
  onResolve: (resolution: ImportResolution) => void;
  onCommit: () => void;
  onBack: () => void;
}) {
  const { plan } = preview;
  const errors = plan.issues.filter((issue) => issue.severity === 'error');
  const warnings = plan.issues.filter((issue) => issue.severity === 'warning');
  const info = plan.issues.filter((issue) => issue.severity === 'info');
  const importable = plan.products.filter((product) => product.outcome === 'IMPORT');

  return (
    <div className="space-y-4">
      {/* Summary */}
      <div className="grid gap-2 sm:grid-cols-4">
        <Tile label="Will import" value={plan.summary.toImport} tone="success" />
        <Tile label="Already here" value={plan.summary.skippedExisting} tone="muted" />
        <Tile label="Blocked" value={plan.summary.blocked} tone={plan.summary.blocked > 0 ? 'error' : 'muted'} />
        <Tile label="Warnings" value={plan.summary.warnings} tone={plan.summary.warnings > 0 ? 'warning' : 'muted'} />
      </div>

      {/* Reference records */}
      <div className="grid gap-3 sm:grid-cols-2">
        <ReferenceList
          title="Categories"
          rows={plan.categories.map((category) => ({ key: category.key, name: category.name, action: category.action, message: category.message }))}
        />
        <ReferenceList
          title="Brands"
          rows={plan.brands.map((brand) => ({ key: brand.key, name: brand.name, action: brand.action, message: brand.message }))}
        />
      </div>

      {plan.summary.categoriesToCreate > 0 || plan.summary.brandsToCreate > 0 ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-sm">
          This import will create {plan.summary.categoriesToCreate} categor{plan.summary.categoriesToCreate === 1 ? 'y' : 'ies'} and{' '}
          {plan.summary.brandsToCreate} brand{plan.summary.brandsToCreate === 1 ? '' : 's'}.{' '}
          {!preview.permissions.canCreateCategories || !preview.permissions.canCreateBrands
            ? 'You do not have permission to create some of these — those products will be blocked until you map them to existing records.'
            : ''}
        </p>
      ) : null}

      {/* Problems and their resolutions */}
      {errors.length > 0 ? (
        <IssueList
          title={`${errors.length} problem${errors.length === 1 ? '' : 's'} to resolve`}
          tone="error"
          issues={errors}
          onResolve={onResolve}
        />
      ) : null}
      {warnings.length > 0 ? <IssueList title={`${warnings.length} warning${warnings.length === 1 ? '' : 's'}`} tone="warning" issues={warnings} onResolve={onResolve} /> : null}
      {info.length > 0 ? <IssueList title="Already in this catalogue" tone="info" issues={info} onResolve={onResolve} /> : null}

      {/* Product preview */}
      <div className="rounded-lg border">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
          <p className="text-sm font-medium">Products in this workbook ({plan.products.length})</p>
          <p className="text-xs text-muted-foreground">
            {plan.summary.imagesToUpload} image{plan.summary.imagesToUpload === 1 ? '' : 's'} will be stored
            {plan.summary.imagesWithProblems > 0 ? `, ${plan.summary.imagesWithProblems} cannot be carried over` : ''}
          </p>
        </div>
        <ul className="max-h-72 divide-y overflow-y-auto text-sm">
          {plan.products.map((product) => (
            <li key={product.key} className="flex flex-wrap items-start gap-2 px-3 py-2">
              <OutcomeBadge outcome={product.outcome} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{product.title || '(no title)'}</p>
                <p className="font-mono text-xs text-muted-foreground">
                  {product.baseSku || '—'} · {product.productType || '—'} · {product.variants.length} variant
                  {product.variants.length === 1 ? '' : 's'} · {product.imageCount} image{product.imageCount === 1 ? '' : 's'} ·{' '}
                  {product.specificationCount} spec{product.specificationCount === 1 ? '' : 's'} · {product.tagCount} tag
                  {product.tagCount === 1 ? '' : 's'}
                </p>
                {product.reason ? <p className="mt-0.5 text-xs text-destructive">{product.reason}</p> : null}
              </div>
              {product.outcome === 'IMPORT' || product.outcome === 'BLOCKED' ? (
                <Button size="sm" variant="ghost" onClick={() => onResolve({ kind: 'SKIP_PRODUCT', productKey: product.key })}>
                  Skip
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      </div>

      {/* Confirm */}
      <div className="space-y-2 rounded-lg border p-3">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-0.5" checked={activate} onChange={(event) => onActivateChange(event.target.checked)} />
          <span>
            <span className="font-medium">Create the imported products as active</span>
            <span className="block text-xs text-muted-foreground">
              Off by default. Imported products are created inactive, exactly like a duplicate, so they cannot appear in orders, stock or the public
              catalogue before someone reviews them.
            </span>
          </span>
        </label>
        {!preview.permissions.canEditCosts ? (
          <p className="text-xs text-muted-foreground">
            You do not have the “Edit current cost” permission, so any costs in this workbook will be ignored — never silently applied.
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" onClick={onBack}>
          Choose another file
        </Button>
        <div className="flex items-center gap-2">
          {!canCreate ? <span className="text-xs text-destructive">You need “Create products” as well as “Import products”.</span> : null}
          <Button disabled={!preview.canImport || !canCreate || busy !== null} loading={busy === 'commit'} onClick={onCommit}>
            <CheckCircle2 className="size-4" /> Import {importable.length} product{importable.length === 1 ? '' : 's'}
          </Button>
        </div>
      </div>
      <input type="hidden" value={importOptionsSchema ? preview.previewToken : ''} readOnly />
    </div>
  );
}

function OutcomeBadge({ outcome }: { outcome: 'IMPORT' | 'SKIP_EXISTS' | 'SKIP_REQUESTED' | 'BLOCKED' }) {
  if (outcome === 'IMPORT') return <Badge className="bg-emerald-600">Import</Badge>;
  if (outcome === 'SKIP_EXISTS') return <Badge variant="secondary">Already here</Badge>;
  if (outcome === 'SKIP_REQUESTED') return <Badge variant="outline">Skipped</Badge>;
  return <Badge variant="destructive">Blocked</Badge>;
}

function Tile({ label, value, tone }: { label: string; value: number; tone: 'success' | 'muted' | 'error' | 'warning' }) {
  const toneClass =
    tone === 'success' ? 'text-emerald-600' : tone === 'error' ? 'text-destructive' : tone === 'warning' ? 'text-amber-600' : 'text-muted-foreground';
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`text-2xl font-semibold tabular-nums ${toneClass}`}>{value}</p>
    </div>
  );
}

function ReferenceList({ title, rows }: { title: string; rows: Array<{ key: string; name: string; action: string; message?: string }> }) {
  if (rows.length === 0) return null;
  return (
    <div className="rounded-lg border">
      <p className="border-b px-3 py-2 text-sm font-medium">{title}</p>
      <ul className="max-h-40 divide-y overflow-y-auto text-sm">
        {rows.map((row) => (
          <li key={row.key} className="flex flex-wrap items-center gap-2 px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate">{row.name || row.key}</span>
            <Badge variant={row.action === 'CREATE' ? 'default' : row.action === 'REUSE' || row.action === 'MAP' ? 'secondary' : 'destructive'}>
              {row.action === 'CREATE' ? 'will be created' : row.action === 'REUSE' ? 'exists — reused' : row.action === 'MAP' ? 'mapped' : 'missing'}
            </Badge>
          </li>
        ))}
      </ul>
    </div>
  );
}

function IssueList({
  title,
  tone,
  issues,
  onResolve,
}: {
  title: string;
  tone: 'error' | 'warning' | 'info';
  issues: Preview['plan']['issues'];
  onResolve: (resolution: ImportResolution) => void;
}) {
  const icon = tone === 'error' ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" /> : tone === 'warning' ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" /> : <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />;
  return (
    <div className="rounded-lg border">
      <p className="border-b px-3 py-2 text-sm font-medium">{title}</p>
      <ul className="max-h-64 divide-y overflow-y-auto text-sm">
        {issues.map((issue, index) => (
          <li key={`${issue.code}-${index}`} className="flex items-start gap-2 px-3 py-2">
            {icon}
            <div className="min-w-0 flex-1">
              <p className="text-sm">{issue.message}</p>
              {issue.productKey ? <p className="font-mono text-xs text-muted-foreground">{issue.productKey}</p> : null}
              <ResolutionControl issue={issue} onResolve={onResolve} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Renders the one resolution this issue supports, if any. */
function ResolutionControl({ issue, onResolve }: { issue: Preview['plan']['issues'][number]; onResolve: (resolution: ImportResolution) => void }) {
  const resolution = issue.resolution;
  const [choice, setChoice] = React.useState('');
  if (!resolution) return null;

  if (resolution.kind === 'RENAME_SKU') {
    return (
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <input
          className="h-8 rounded-md border px-2 font-mono text-xs"
          defaultValue={resolution.suggested ?? ''}
          aria-label="New SKU"
          onChange={(event) => setChoice(event.target.value)}
        />
        <Button
          size="sm"
          variant="secondary"
          onClick={() => onResolve({ kind: 'RENAME_SKU', productKey: resolution.targetKey, sku: (choice || resolution.suggested || '').toUpperCase() })}
        >
          Use this SKU
        </Button>
      </div>
    );
  }

  if (resolution.kind === 'REGENERATE_BARCODE') {
    const [productKey, variantKey] = resolution.targetKey.split(':');
    return (
      <Button
        className="mt-1.5"
        size="sm"
        variant="secondary"
        onClick={() => onResolve({ kind: 'REGENERATE_BARCODE', productKey, variantKey: variantKey || null })}
      >
        Generate a new barcode
      </Button>
    );
  }

  if (resolution.kind === 'SKIP_PRODUCT') {
    return (
      <Button className="mt-1.5" size="sm" variant="secondary" onClick={() => onResolve({ kind: 'SKIP_PRODUCT', productKey: resolution.targetKey })}>
        Skip this product
      </Button>
    );
  }

  const choices = resolution.choices ?? [];
  if (choices.length === 0) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2">
      <select className="h-8 rounded-md border px-2 text-xs" value={choice} onChange={(event) => setChoice(event.target.value)} aria-label={resolution.label}>
        <option value="">{resolution.label}</option>
        {choices.map((option) => (
          <option key={option.id} value={option.id}>
            {option.label}
          </option>
        ))}
      </select>
      <Button
        size="sm"
        variant="secondary"
        disabled={!choice}
        onClick={() => {
          if (resolution.kind === 'MAP_CATEGORY') onResolve({ kind: 'MAP_CATEGORY', productKey: resolution.targetKey, categoryId: choice });
          else if (resolution.kind === 'MAP_BRAND') onResolve({ kind: 'MAP_BRAND', productKey: resolution.targetKey, brandId: choice });
          else if (resolution.kind === 'MAP_ATTRIBUTE') onResolve({ kind: 'MAP_ATTRIBUTE', attributeKey: resolution.targetKey, attributeId: choice });
          else if (resolution.kind === 'MAP_ATTRIBUTE_VALUE') onResolve({ kind: 'MAP_ATTRIBUTE_VALUE', attributeValueKey: resolution.targetKey, attributeValueId: choice });
        }}
      >
        Use this one
      </Button>
    </div>
  );
}
