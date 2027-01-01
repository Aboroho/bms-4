'use client';

import * as React from 'react';
import { ArrowDown, ArrowUp, Layers, ListTree, Loader2, Plus, Repeat2, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  ORDERS_ITEM_FIELDS,
  ORDERS_ITEMS_ALIAS,
  ORDERS_ITEMS_COLLECTION_PATH,
  ORDERS_SPREADSHEET_ADAPTER,
  MAX_ROW_TEMPLATES,
  newTemplateId,
  validateWorksheetConfig,
  templateFieldToken,
  type WorksheetRowGeneration,
  type WorksheetRowTemplate,
} from '../../shared';
import { MappingEditor, type MappingEditorColumn, type MappingFieldGroup } from './mapping-editor';

/**
 * Friendly row-generation controls (§4/§8): four modes over one canonical
 * template list the engine executes. RECORD (null) keeps the legacy
 * one-row-per-order editor untouched; every other mode edits templates with
 * the same mapping editor, plus per-item fields and the function catalogue.
 */

const MODE_OPTIONS = [
  { value: 'RECORD', label: 'One row per order', hint: 'The current behavior: every order becomes exactly one row; item details collapse into per-column lists.', icon: Layers },
  { value: 'ITEMS', label: 'One row per item', hint: 'Each order line item becomes its own row; order fields repeat on every row.', icon: ListTree },
  { value: 'UNITS', label: 'One row per unit', hint: 'Each unit expands to its own row — a quantity of 3 becomes 3 rows.', icon: Repeat2 },
  { value: 'CUSTOM', label: 'Custom row groups', hint: 'Combine templates: a summary row, one row per item, unit rows — all in one worksheet.', icon: ListTree },
] as const;

function itemFieldGroups(): MappingFieldGroup[] {
  return [
    {
      category: `Order items (per ${ORDERS_ITEMS_ALIAS})`,
      fields: ORDERS_ITEM_FIELDS,
    },
  ];
}

function defaultMappings(matchingColumnIndex: number, sourceIsCollection: boolean): WorksheetRowTemplate['mappings'] {
  const mappings = [{ columnIndex: matchingColumnIndex, template: templateFieldToken('order.code') }];
  if (sourceIsCollection) {
    mappings.push({ columnIndex: matchingColumnIndex + 1, template: templateFieldToken('item.name') });
    mappings.push({ columnIndex: matchingColumnIndex + 2, template: templateFieldToken('item.quantity') });
  }
  return mappings;
}

function modeDefaults(mode: string, matchingColumnIndex: number): WorksheetRowTemplate[] | null {
  if (mode === 'RECORD') return null;
  if (mode === 'ITEMS') {
    return [
      {
        id: newTemplateId(),
        label: 'One row per item',
        source: { kind: 'collection', path: ORDERS_ITEMS_COLLECTION_PATH },
        unitExpression: null,
        mappings: defaultMappings(matchingColumnIndex, true),
      },
    ];
  }
  if (mode === 'UNITS') {
    return [
      {
        id: newTemplateId(),
        label: 'One row per unit',
        source: { kind: 'collection', path: ORDERS_ITEMS_COLLECTION_PATH },
        unitExpression: templateFieldToken('item.quantity'),
        mappings: [
          { columnIndex: matchingColumnIndex, template: templateFieldToken('order.code') },
          { columnIndex: matchingColumnIndex + 1, template: templateFieldToken('item.sku') },
        ],
      },
    ];
  }
  return [
    {
      id: newTemplateId(),
      label: 'Summary row (one per order)',
      source: { kind: 'record' },
      unitExpression: null,
      mappings: defaultMappings(matchingColumnIndex, false),
    },
    {
      id: newTemplateId(),
      label: 'One row per item',
      source: { kind: 'collection', path: ORDERS_ITEMS_COLLECTION_PATH },
      unitExpression: null,
      mappings: defaultMappings(matchingColumnIndex, true),
    },
  ];
}

function columnsForTemplate(template: WorksheetRowTemplate, headers: string[]): MappingEditorColumn[] {
  const mapped = template.mappings.map((m) => m.columnIndex);
  const count = Math.max(headers.length, ...(mapped.length > 0 ? mapped.map((m) => m + 1) : [4]));
  const byIndex = new Map(template.mappings.map((m) => [m.columnIndex, m.template]));
  return Array.from({ length: Math.max(count, 4) }, (_, index) => ({
    index,
    header: headers[index] ?? '',
    template: byIndex.get(index) ?? '',
    preview: '',
    isMatching: false,
  }));
}

export function RowGenerationEditor(props: {
  matchingColumnIndex: number;
  /** The canonical template list; null = legacy one-row-per-order. */
  rowGeneration: WorksheetRowGeneration | null;
  onChange: (next: WorksheetRowGeneration | null) => void;
  /** Live worksheet headers, shown as the "Existing header" hints. */
  headers: string[];
  disabled?: boolean;
}) {
  const { matchingColumnIndex, rowGeneration, onChange, headers, disabled } = props;
  const mode: string = rowGeneration === null ? 'RECORD' : rowGeneration.mode === 'CUSTOM' ? 'CUSTOM' : guessMode(rowGeneration.templates);
  const templates = rowGeneration?.templates ?? [];

  const setTemplates = (next: WorksheetRowTemplate[], nextMode: WorksheetRowGeneration['mode'] = 'CUSTOM') => {
    onChange({ mode: nextMode, templates: next });
  };

  const switchMode = (next: string) => {
    if (next === mode) return;
    if (next === 'RECORD') {
      onChange(null);
      return;
    }
    // ITEMS/UNITS collapse multi-template lists to their canonical shape;
    // switching to CUSTOM keeps whatever is configured.
    if (next === 'CUSTOM' && templates.length > 0) {
      onChange({ mode: 'CUSTOM', templates });
      return;
    }
    onChange({ mode: next as WorksheetRowGeneration['mode'], templates: modeDefaults(next, matchingColumnIndex)! });
  };

  const updateTemplate = (id: string, patch: Partial<WorksheetRowTemplate>) => {
    setTemplates(
      templates.map((template) => (template.id === id ? { ...template, ...patch } : template)),
    );
  };

  const moveTemplate = (id: string, direction: -1 | 1) => {
    const index = templates.findIndex((template) => template.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= templates.length) return;
    const next = [...templates];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved!);
    setTemplates(next);
  };

  return (
    <div className="space-y-3" data-testid="row-generation-editor">
      <div className="space-y-1.5">
        <Label htmlFor="row-generation-mode">Rows per order</Label>
        <Select value={mode} onValueChange={switchMode} disabled={disabled}>
          <SelectTrigger id="row-generation-mode" className="w-full sm:max-w-sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MODE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">
          {MODE_OPTIONS.find((option) => option.value === mode)?.hint}
        </p>
      </div>

      {templates.map((template, index) => {
        const sourceIsCollection = template.source.kind === 'collection';
        const issues = templateIssues(template, matchingColumnIndex);
        return (
          <div key={template.id} className="space-y-3 rounded-lg border p-3" data-testid={`row-template-${index}`}>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                value={template.label}
                onChange={(event) => updateTemplate(template.id, { label: event.target.value })}
                aria-label={`Template ${index + 1} name`}
                className="h-8 max-w-56 flex-1"
                disabled={disabled}
              />
              <div className="ml-auto flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="size-7 p-0"
                  aria-label={`Move ${template.label} up`}
                  disabled={disabled || index === 0}
                  onClick={() => moveTemplate(template.id, -1)}
                >
                  <ArrowUp className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="size-7 p-0"
                  aria-label={`Move ${template.label} down`}
                  disabled={disabled || index === templates.length - 1}
                  onClick={() => moveTemplate(template.id, 1)}
                >
                  <ArrowDown className="size-3.5" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="size-7 p-0 text-destructive"
                  aria-label={`Remove ${template.label}`}
                  disabled={disabled || templates.length === 1}
                  onClick={() => setTemplates(templates.filter((t) => t.id !== template.id))}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`template-source-${index}`}>Rows come from</Label>
                <Select
                  value={template.source.kind}
                  onValueChange={(value) => {
                    if (value === 'record') {
                      updateTemplate(template.id, { source: { kind: 'record' }, unitExpression: null });
                    } else {
                      updateTemplate(template.id, {
                        source: { kind: 'collection', path: ORDERS_ITEMS_COLLECTION_PATH },
                        mappings:
                          template.mappings.length > 1
                            ? template.mappings
                            : defaultMappings(matchingColumnIndex, true),
                      });
                    }
                  }}
                  disabled={disabled}
                >
                  <SelectTrigger id={`template-source-${index}`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="record">The order (one row)</SelectItem>
                    <SelectItem value="collection">Order items (one row per line item)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {sourceIsCollection ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`template-units-${index}`}>Quantity handling</Label>
                  <Select
                    value={template.unitExpression ? 'units' : 'items'}
                    onValueChange={(value) =>
                      updateTemplate(template.id, {
                        unitExpression: value === 'units' ? templateFieldToken('item.quantity') : null,
                      })
                    }
                    disabled={disabled}
                  >
                    <SelectTrigger id={`template-units-${index}`} className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="items">One row per item line</SelectItem>
                      <SelectItem value="units">One row per unit (split quantities)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </div>

            {sourceIsCollection && template.unitExpression ? (
              <div className="space-y-1.5">
                <Label htmlFor={`template-unit-expr-${index}`}>Units per item</Label>
                <Input
                  id={`template-unit-expr-${index}`}
                  value={template.unitExpression}
                  onChange={(event) => updateTemplate(template.id, { unitExpression: event.target.value })}
                  className="max-w-xs font-mono"
                  disabled={disabled}
                />
                <p className="text-xs text-muted-foreground">
                  How many rows this item produces — usually {templateFieldToken('item.quantity')}.
                </p>
              </div>
            ) : null}

            <MappingEditor
              columns={columnsForTemplate(template, headers)}
              onChange={(nextColumns) =>
                updateTemplate(template.id, {
                  mappings: nextColumns
                    .filter((c) => c.template.trim() !== '')
                    .map((c) => ({ columnIndex: c.index, template: c.template })),
                })
              }
              onSetMatching={(columnIndex) =>
                updateTemplate(template.id, {
                  mappings: template.mappings.some((m) => m.columnIndex === columnIndex)
                    ? template.mappings
                    : [...template.mappings, { columnIndex, template: templateFieldToken('order.code') }],
                })
              }
              matchingColumnIndex={matchingColumnIndex}
              disabled={disabled}
              extraFieldGroups={sourceIsCollection ? itemFieldGroups() : undefined}
              showFunctions
            />

            {issues.length > 0 ? (
              <ul className="space-y-0.5 text-xs text-destructive" role="alert">
                {issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}

      {rowGeneration !== null && templates.length < MAX_ROW_TEMPLATES ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          data-testid="add-row-template"
          onClick={() =>
            setTemplates([
              ...templates,
              {
                id: newTemplateId(),
                label: `Row group ${templates.length + 1}`,
                source: { kind: 'collection', path: ORDERS_ITEMS_COLLECTION_PATH },
                unitExpression: null,
                mappings: defaultMappings(matchingColumnIndex, true),
              },
            ])
          }
        >
          {templates.some((t) => t.source.kind === 'collection') ? (
            <Plus className="size-4" />
          ) : (
            <Loader2 className="hidden size-4" />
          )}
          <Plus className="size-4" aria-hidden />
          Add another row group
        </Button>
      ) : null}
    </div>
  );
}

function guessMode(templates: WorksheetRowTemplate[]): string {
  if (templates.length > 1) return 'CUSTOM';
  const single = templates[0];
  if (!single) return 'RECORD';
  if (single.source.kind === 'record') return 'RECORD';
  return single.unitExpression ? 'UNITS' : 'ITEMS';
}

/** Per-template inline validation against the Orders adapter. */
function templateIssues(template: WorksheetRowTemplate, matchingColumnIndex: number): string[] {
  const config = {
    worksheetId: 0,
    worksheetTitle: '',
    headerRow: 1,
    dataStartRow: 2,
    matchingColumnIndex,
    keyColumnIndex: matchingColumnIndex + 1,
    rowGeneration: { mode: 'CUSTOM' as const, templates: [template] },
  };
  return validateWorksheetConfig(config, ORDERS_SPREADSHEET_ADAPTER);
}
