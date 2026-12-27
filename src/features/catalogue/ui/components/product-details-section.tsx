'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { Loader2, Plus, Ruler, Settings2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { FormField } from '@/components/shared/form-field';
import {
  deleteCategoryAttributeAction,
  deleteCategorySizeGuideAction,
  getCategoryAttributeFieldsAction,
  listCategoryAttributeDefinitionsAction,
  setCategoryAttributeActiveAction,
  upsertCategoryAttributeAction,
  upsertCategorySizeGuideAction,
} from '@/features/catalogue/server/actions';
import {
  APPAREL_SIZE_GUIDE_PRESET,
  FOOTWEAR_SIZE_GUIDE_PRESET,
  emptySizeGuideChart,
  type SizeGuideChart,
} from '@/features/catalogue/domain/size-guide';

/**
 * "Product attributes, specifications and size guide" building blocks.
 *
 * Kept deliberately separate concepts:
 * - Product attributes: reusable, CATEGORY-scoped definitions (Material,
 *   Closure, Sole type, …) rendered here as structured fields. They are
 *   filterable data, distinct from variant attributes (which define
 *   purchasable variants) and from free-form specifications.
 * - Size guide: an informational chart. The category can own a reusable
 *   guide; a product may override it. Purchasable sizes stay variant
 *   attributes — this chart never affects stock.
 */

export type CategoryAttributeFieldDTO = {
  id: string;
  name: string;
  inputType: 'TEXT' | 'SELECT';
  isFilterable: boolean;
  options: Array<{ id: string; value: string }>;
};

export type CategorySizeGuideDTO = {
  title: string | null;
  notes: string | null;
  chart: SizeGuideChart;
} | null;

export type SizeGuideOverride = { title?: string | null; notes?: string | null; chart: SizeGuideChart } | null;

/* -------------------------------------------------------------------------- */
/* Size chart editor                                                           */
/* -------------------------------------------------------------------------- */

export function SizeGuideChartEditor({ value, onChange }: { value: SizeGuideChart; onChange: (chart: SizeGuideChart) => void }) {
  const setCell = (rowIndex: number, columnIndex: number, text: string) => {
    const rows = value.rows.map((row, r) => (r === rowIndex ? row.map((cell, c) => (c === columnIndex ? text : cell)) : row));
    onChange({ ...value, rows });
  };
  const setColumn = (columnIndex: number, text: string) => {
    onChange({ ...value, columns: value.columns.map((column, c) => (c === columnIndex ? text : column)) });
  };
  const addColumn = () => {
    if (value.columns.length >= 6) return;
    onChange({ columns: [...value.columns, ''], rows: value.rows.map((row) => [...row, '']) });
  };
  const removeColumn = (columnIndex: number) => {
    if (value.columns.length <= 1) return;
    onChange({ columns: value.columns.filter((_, c) => c !== columnIndex), rows: value.rows.map((row) => row.filter((_, c) => c !== columnIndex)) });
  };
  const addRow = () => {
    if (value.rows.length >= 40) return;
    onChange({ ...value, rows: [...value.rows, value.columns.map(() => '')] });
  };
  const removeRow = (rowIndex: number) => {
    if (value.rows.length <= 1) return;
    onChange({ ...value, rows: value.rows.filter((_, r) => r !== rowIndex) });
  };
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="w-full min-w-max border-separate border-spacing-1">
          <thead>
            <tr>
              {value.columns.map((column, columnIndex) => (
                <th key={columnIndex} className="min-w-24 align-top">
                  <div className="flex items-center gap-1">
                    <Input value={column} onChange={(event) => setColumn(columnIndex, event.target.value)} placeholder={`Column ${columnIndex + 1}`} maxLength={40} aria-label={`Column ${columnIndex + 1} header`} className="h-8 text-xs font-medium" />
                    <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove column ${columnIndex + 1}`} disabled={value.columns.length <= 1} onClick={() => removeColumn(columnIndex)}>
                      <Trash2 className="size-3" />
                    </Button>
                  </div>
                </th>
              ))}
              <th className="w-8" aria-label="Row actions" />
            </tr>
          </thead>
          <tbody>
            {value.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, columnIndex) => (
                  <td key={columnIndex}>
                    <Input value={cell} onChange={(event) => setCell(rowIndex, columnIndex, event.target.value)} maxLength={40} aria-label={`Row ${rowIndex + 1}, ${value.columns[columnIndex] || `column ${columnIndex + 1}`}`} className="h-8 text-xs" />
                  </td>
                ))}
                <td>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove row ${rowIndex + 1}`} disabled={value.rows.length <= 1} onClick={() => removeRow(rowIndex)}>
                    <Trash2 className="size-3" />
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={addRow} disabled={value.rows.length >= 40}>
          <Plus className="size-3.5" /> Add row
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={addColumn} disabled={value.columns.length >= 6}>
          <Plus className="size-3.5" /> Add column
        </Button>
      </div>
    </div>
  );
}

function ChartPreview({ chart }: { chart: SizeGuideChart }) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full min-w-max text-xs">
        <thead>
          <tr className="bg-muted/40">
            {chart.columns.map((column, index) => (
              <th key={index} className="px-2 py-1.5 text-left font-medium">{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {chart.rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="px-2 py-1.5">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Category attributes + size guide section                                    */
/* -------------------------------------------------------------------------- */

export function CategoryAttributesAndSizeGuide({
  categoryId,
  categoryName,
  values,
  onValuesChange,
  sizeGuideOverride,
  onSizeGuideOverrideChange,
  canManageAttributes,
  canManageSizeGuide,
}: {
  categoryId: string;
  categoryName: string | null;
  values: Record<string, string>;
  onValuesChange: (values: Record<string, string>) => void;
  sizeGuideOverride: SizeGuideOverride;
  onSizeGuideOverrideChange: (override: SizeGuideOverride) => void;
  canManageAttributes: boolean;
  canManageSizeGuide: boolean;
}) {
  const [loading, setLoading] = React.useState(false);
  const [fields, setFields] = React.useState<CategoryAttributeFieldDTO[]>([]);
  const [categoryGuide, setCategoryGuide] = React.useState<CategorySizeGuideDTO>(null);
  const [manageOpen, setManageOpen] = React.useState(false);
  const [guideOpen, setGuideOpen] = React.useState(false);
  const lastCategoryRef = React.useRef<string | null>(null);

  const load = React.useCallback(async (id: string) => {
    setLoading(true);
    const result = await getCategoryAttributeFieldsAction({ categoryId: id });
    setLoading(false);
    if (result.ok) {
      setFields(result.data.fields);
      setCategoryGuide(result.data.sizeGuide);
    } else {
      toast.error(result.error);
    }
  }, []);

  React.useEffect(() => {
    if (!categoryId) {
      setFields([]);
      setCategoryGuide(null);
      return;
    }
    if (lastCategoryRef.current && lastCategoryRef.current !== categoryId) {
      // Attribute values belong to the category's definitions — switching the
      // category clears them (the server prunes foreign values as well).
      onValuesChange({});
    }
    lastCategoryRef.current = categoryId;
    void load(categoryId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryId]);

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium">Category attributes</p>
            <p className="text-xs text-muted-foreground">
              Structured, filterable details defined per category (e.g. Material, Closure, Sole type). Different from the variant options above and from
              the free-form specifications below.
            </p>
          </div>
          {canManageAttributes && categoryId ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setManageOpen(true)}>
              <Settings2 className="size-3.5" /> Manage fields
            </Button>
          ) : null}
        </div>
        {!categoryId ? (
          <p className="text-xs text-muted-foreground">Choose a category first — its attribute fields appear here.</p>
        ) : loading ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" /> Loading fields…</p>
        ) : fields.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {categoryName ?? 'This category'} has no attribute fields yet.
            {canManageAttributes ? ' Use “Manage fields” to define reusable ones like Material or Closure.' : ''}
          </p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2">
            {fields.map((field) => (
              <FormField key={field.id} id={`catattr-${field.id}`} label={field.name} description={field.isFilterable ? 'Filterable attribute' : undefined}>
                {field.inputType === 'SELECT' ? (
                  <Select value={values[field.id] || 'none'} onValueChange={(value) => onValuesChange({ ...values, [field.id]: value === 'none' ? '' : value })}>
                    <SelectTrigger id={`catattr-${field.id}`}>
                      <SelectValue placeholder={`Choose ${field.name.toLowerCase()}`} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Not set</SelectItem>
                      {field.options.map((option) => (
                        <SelectItem key={option.id} value={option.value}>{option.value}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input
                    id={`catattr-${field.id}`}
                    value={values[field.id] ?? ''}
                    maxLength={200}
                    onChange={(event) => onValuesChange({ ...values, [field.id]: event.target.value })}
                    placeholder={field.name}
                  />
                )}
              </FormField>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium">Size guide</p>
            <p className="text-xs text-muted-foreground">
              Informational chart only — the sizes customers buy stay the variant options above. The category can own a reusable guide; this product may
              override it.
            </p>
          </div>
          {canManageSizeGuide && categoryId ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setGuideOpen(true)}>
              <Ruler className="size-3.5" /> Edit category guide
            </Button>
          ) : null}
        </div>

        {categoryGuide ? (
          <div className="space-y-1.5 rounded-lg border p-3">
            <p className="text-xs font-medium text-muted-foreground">
              Inherited from {categoryName ?? 'the category'}
              {categoryGuide.title ? ` · ${categoryGuide.title}` : ''}
            </p>
            <ChartPreview chart={categoryGuide.chart} />
          </div>
        ) : categoryId && !loading ? (
          <p className="text-xs text-muted-foreground">{categoryName ?? 'This category'} has no reusable size guide.</p>
        ) : null}

        <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <div>
            <p className="text-sm font-medium">Override the size guide for this product</p>
            <p className="text-xs text-muted-foreground">Replaces the category guide for this product only.</p>
          </div>
          <Switch
            checked={sizeGuideOverride !== null}
            onCheckedChange={(checked) => onSizeGuideOverrideChange(checked ? { title: null, notes: null, chart: categoryGuide?.chart ?? emptySizeGuideChart() } : null)}
            aria-label="Override the size guide for this product"
          />
        </div>
        {sizeGuideOverride ? (
          <div className="space-y-3 rounded-lg border p-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField id="sizeGuideTitle" label="Guide title (optional)">
                <Input id="sizeGuideTitle" value={sizeGuideOverride.title ?? ''} maxLength={150} onChange={(event) => onSizeGuideOverrideChange({ ...sizeGuideOverride, title: event.target.value || null })} placeholder="e.g. Footwear sizes" />
              </FormField>
              <FormField id="sizeGuideNotes" label="Notes (optional)">
                <Input id="sizeGuideNotes" value={sizeGuideOverride.notes ?? ''} maxLength={500} onChange={(event) => onSizeGuideOverrideChange({ ...sizeGuideOverride, notes: event.target.value || null })} placeholder="e.g. Measurements in cm" />
              </FormField>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => onSizeGuideOverrideChange({ ...sizeGuideOverride, title: sizeGuideOverride.title ?? 'Footwear sizes', chart: FOOTWEAR_SIZE_GUIDE_PRESET })}>
                Use footwear template (EU/UK/US/cm)
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={() => onSizeGuideOverrideChange({ ...sizeGuideOverride, title: sizeGuideOverride.title ?? 'Apparel sizes', chart: APPAREL_SIZE_GUIDE_PRESET })}>
                Use apparel template
              </Button>
            </div>
            <SizeGuideChartEditor value={sizeGuideOverride.chart} onChange={(chart) => onSizeGuideOverrideChange({ ...sizeGuideOverride, chart })} />
          </div>
        ) : null}
      </div>

      {manageOpen && categoryId ? (
        <ManageCategoryFieldsDialog
          categoryId={categoryId}
          categoryName={categoryName}
          onClose={(changed) => {
            setManageOpen(false);
            if (changed) void load(categoryId);
          }}
        />
      ) : null}
      {guideOpen && categoryId ? (
        <CategorySizeGuideDialog
          categoryId={categoryId}
          categoryName={categoryName}
          existing={categoryGuide}
          onClose={(changed) => {
            setGuideOpen(false);
            if (changed) void load(categoryId);
          }}
        />
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Manage-fields dialog (category attribute definitions)                       */
/* -------------------------------------------------------------------------- */

type DefinitionRow = {
  id: string;
  name: string;
  inputType: 'TEXT' | 'SELECT';
  isFilterable: boolean;
  isActive: boolean;
  options: Array<{ id: string; value: string }>;
  _count?: { values: number };
};

function ManageCategoryFieldsDialog({ categoryId, categoryName, onClose }: { categoryId: string; categoryName: string | null; onClose: (changed: boolean) => void }) {
  const [rows, setRows] = React.useState<DefinitionRow[] | null>(null);
  const [changed, setChanged] = React.useState(false);
  const [draft, setDraft] = React.useState<{ attributeId?: string; name: string; inputType: 'TEXT' | 'SELECT'; isFilterable: boolean; optionsText: string }>({
    name: '',
    inputType: 'TEXT',
    isFilterable: true,
    optionsText: '',
  });
  const [saving, setSaving] = React.useState(false);

  const reload = React.useCallback(async () => {
    const result = await listCategoryAttributeDefinitionsAction({ categoryId });
    if (result.ok) setRows(result.data.definitions);
    else toast.error(result.error);
  }, [categoryId]);
  React.useEffect(() => {
    void reload();
  }, [reload]);

  const save = async () => {
    setSaving(true);
    const result = await upsertCategoryAttributeAction({
      categoryId,
      attributeId: draft.attributeId ?? null,
      name: draft.name,
      inputType: draft.inputType,
      isFilterable: draft.isFilterable,
      options: draft.inputType === 'SELECT' ? draft.optionsText.split('\n').map((line) => line.trim()).filter(Boolean) : [],
    });
    setSaving(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    toast.success(draft.attributeId ? 'Field updated.' : 'Field added.');
    setDraft({ name: '', inputType: 'TEXT', isFilterable: true, optionsText: '' });
    setChanged(true);
    void reload();
  };

  return (
    <ResponsiveDialog open mobileDefaultHeight={0.8} onOpenChange={(open) => (!open ? onClose(changed) : undefined)} title={`Attribute fields — ${categoryName ?? 'category'}`} description="Reusable fields every product in this category can fill in.">
      <div className="space-y-4">
        {rows === null ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading…</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No fields yet — add the first one below.</p>
        ) : (
          <ul className="space-y-2">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                    {row.name}
                    <Badge variant="outline">{row.inputType === 'SELECT' ? `${row.options.length} options` : 'Free text'}</Badge>
                    {row.isFilterable ? <Badge variant="muted">Filterable</Badge> : null}
                    {!row.isActive ? <Badge variant="destructive">Archived</Badge> : null}
                  </p>
                </div>
                <div className="flex gap-1">
                  <Button type="button" variant="outline" size="sm" onClick={() => setDraft({ attributeId: row.id, name: row.name, inputType: row.inputType, isFilterable: row.isFilterable, optionsText: row.options.map((option) => option.value).join('\n') })}>
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={async () => {
                      const result = await setCategoryAttributeActiveAction({ attributeId: row.id, isActive: !row.isActive });
                      if (!result.ok) toast.error(result.error);
                      else {
                        setChanged(true);
                        void reload();
                      }
                    }}
                  >
                    {row.isActive ? 'Archive' : 'Restore'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Delete ${row.name}`}
                    onClick={async () => {
                      if (!window.confirm(`Delete “${row.name}” and every product value stored for it?`)) return;
                      const result = await deleteCategoryAttributeAction({ attributeId: row.id });
                      if (!result.ok) toast.error(result.error);
                      else {
                        toast.success('Field deleted.');
                        setChanged(true);
                        void reload();
                      }
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-3 rounded-lg border p-3">
          <p className="text-sm font-medium">{draft.attributeId ? 'Edit field' : 'Add a field'}</p>
          <FormField id="catfield-name" label="Name" required>
            <Input id="catfield-name" value={draft.name} maxLength={100} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="e.g. Material" />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="catfield-type" label="Type">
              <Select value={draft.inputType} onValueChange={(value) => setDraft({ ...draft, inputType: value as 'TEXT' | 'SELECT' })}>
                <SelectTrigger id="catfield-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="TEXT">Free text</SelectItem>
                  <SelectItem value="SELECT">Select from options</SelectItem>
                </SelectContent>
              </Select>
            </FormField>
            <div className="flex items-end justify-between gap-2 rounded-md border p-2">
              <p className="text-xs font-medium">Filterable on the storefront</p>
              <Switch checked={draft.isFilterable} onCheckedChange={(checked) => setDraft({ ...draft, isFilterable: checked })} aria-label="Filterable" />
            </div>
          </div>
          {draft.inputType === 'SELECT' ? (
            <FormField id="catfield-options" label="Options" description="One per line. Products choose exactly one of these.">
              <Textarea id="catfield-options" rows={4} value={draft.optionsText} onChange={(event) => setDraft({ ...draft, optionsText: event.target.value })} placeholder={'Leather\nCanvas\nSuede'} />
            </FormField>
          ) : null}
          <div className="flex gap-2">
            <Button type="button" size="sm" loading={saving} disabled={!draft.name.trim()} onClick={() => void save()}>
              {draft.attributeId ? 'Save field' : 'Add field'}
            </Button>
            {draft.attributeId ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setDraft({ name: '', inputType: 'TEXT', isFilterable: true, optionsText: '' })}>
                Cancel edit
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </ResponsiveDialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Category size guide dialog                                                  */
/* -------------------------------------------------------------------------- */

function CategorySizeGuideDialog({ categoryId, categoryName, existing, onClose }: {
  categoryId: string;
  categoryName: string | null;
  existing: CategorySizeGuideDTO;
  onClose: (changed: boolean) => void;
}) {
  const [title, setTitle] = React.useState(existing?.title ?? '');
  const [notes, setNotes] = React.useState(existing?.notes ?? '');
  const [chart, setChart] = React.useState<SizeGuideChart>(existing?.chart ?? emptySizeGuideChart());
  const [saving, setSaving] = React.useState(false);

  const save = async () => {
    setSaving(true);
    const result = await upsertCategorySizeGuideAction({ categoryId, title: title.trim() || null, notes: notes.trim() || null, chart });
    setSaving(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    toast.success('Category size guide saved.');
    onClose(true);
  };

  return (
    <ResponsiveDialog open mobileDefaultHeight={0.8} onOpenChange={(open) => (!open ? onClose(false) : undefined)} title={`Size guide — ${categoryName ?? 'category'}`} description="Reusable chart for every product in this category. Informational only; purchasable sizes stay variant options.">
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="catguide-title" label="Title (optional)">
            <Input id="catguide-title" value={title} maxLength={150} onChange={(event) => setTitle(event.target.value)} placeholder="e.g. Footwear sizes" />
          </FormField>
          <FormField id="catguide-notes" label="Notes (optional)">
            <Input id="catguide-notes" value={notes} maxLength={500} onChange={(event) => setNotes(event.target.value)} placeholder="e.g. Measure your foot and use the length column" />
          </FormField>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => { setTitle(title || 'Footwear sizes'); setChart(FOOTWEAR_SIZE_GUIDE_PRESET); }}>
            Use footwear template (EU/UK/US/cm)
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => { setTitle(title || 'Apparel sizes'); setChart(APPAREL_SIZE_GUIDE_PRESET); }}>
            Use apparel template
          </Button>
        </div>
        <SizeGuideChartEditor value={chart} onChange={setChart} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" loading={saving} onClick={() => void save()}>Save category guide</Button>
          {existing ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={async () => {
                if (!window.confirm('Remove the reusable size guide for this category? Product overrides stay.')) return;
                const result = await deleteCategorySizeGuideAction({ categoryId });
                if (!result.ok) toast.error(result.error);
                else {
                  toast.success('Category size guide removed.');
                  onClose(true);
                }
              }}
            >
              Remove guide
            </Button>
          ) : null}
        </div>
      </div>
    </ResponsiveDialog>
  );
}
