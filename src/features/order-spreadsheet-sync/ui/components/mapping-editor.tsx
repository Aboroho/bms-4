'use client';

import * as React from 'react';
import { GripVertical, Plus, Search, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  ORDER_SPREADSHEET_FIELDS,
  SPREADSHEET_FIELD_CATEGORIES,
  SPREADSHEET_FUNCTIONS,
  columnIndexToLetter,
  templateFieldToken,
} from '../../shared';

export type MappingEditorColumn = {
  index: number; // 0-based
  header: string; // text already present in row 1 of the sheet (display only)
  template: string;
  preview: string;
  isMatching: boolean;
};

const FIELD_DRAG_TYPE = 'application/x-bms-sheet-field';

function readDragField(event: React.DragEvent): string | null {
  const path = event.dataTransfer.getData(FIELD_DRAG_TYPE);
  if (path) return path;
  const text = event.dataTransfer.getData('text/plain');
  const match = text.match(/^\{\{([a-zA-Z0-9_.]+)\}\}$/);
  return match?.[1] ?? null;
}

function appendFieldToTemplate(template: string, fieldPath: string): string {
  const token = templateFieldToken(fieldPath);
  if (!template.trim()) return token;
  return template.endsWith(' ') ? `${template}${token}` : `${template} ${token}`;
}

function insertFieldAtCursor(
  input: HTMLInputElement | null | undefined,
  template: string,
  fieldPath: string,
): { template: string; caret: number } {
  const token = templateFieldToken(fieldPath);
  const start = input?.selectionStart ?? template.length;
  const end = input?.selectionEnd ?? template.length;
  const next = `${template.slice(0, start)}${token}${template.slice(end)}`;
  return { template: next, caret: start + token.length };
}

/** A field-like chip: legacy registry entries, engine item fields, or functions. */
export type MappingFieldGroup = {
  category: string;
  fields: ReadonlyArray<{
    path: string;
    label: string;
    description: string;
    internal?: boolean;
    example?: string;
  }>;
};

/** Inserts raw text (e.g. a function call skeleton) at the caret of the focused column input. */
function insertTextAtCursor(
  input: HTMLInputElement | null | undefined,
  template: string,
  text: string,
): { template: string; caret: number } {
  const start = input?.selectionStart ?? template.length;
  const end = input?.selectionEnd ?? template.length;
  const next = `${template.slice(0, start)}${text}${template.slice(end)}`;
  return { template: next, caret: start + text.length };
}

export function MappingEditor(props: {
  columns: MappingEditorColumn[];
  onChange: (columns: MappingEditorColumn[]) => void;
  onSetMatching: (columnIndex: number) => void;
  matchingColumnIndex: number;
  disabled?: boolean;
  /**
   * Extra field groups appended after the standard ones — e.g. the per-item
   * fields of a collection-sourced row template.
   */
  extraFieldGroups?: readonly MappingFieldGroup[];
  /** Show the engine's function catalogue (insert call skeletons). */
  showFunctions?: boolean;
}) {
  const { columns, onChange, onSetMatching, matchingColumnIndex, disabled, extraFieldGroups, showFunctions } = props;
  const [query, setQuery] = React.useState('');
  const [dragOverIndex, setDragOverIndex] = React.useState<number | null>(null);
  // Mobile/touch + keyboard flow: tap a field chip, then tap a column box.
  const [pendingFieldPath, setPendingFieldPath] = React.useState<string | null>(null);
  const inputRefs = React.useRef<Map<number, HTMLInputElement>>(new Map());
  const pendingCaret = React.useRef<{ index: number; caret: number } | null>(null);

  React.useLayoutEffect(() => {
    const pending = pendingCaret.current;
    if (!pending) return;
    pendingCaret.current = null;
    const input = inputRefs.current.get(pending.index);
    if (input && document.activeElement === input) {
      input.setSelectionRange(pending.caret, pending.caret);
    }
  }, []);

  const visibleFields = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = (field: { path: string; label: string; description: string }) =>
      !needle ||
      field.label.toLowerCase().includes(needle) ||
      field.path.toLowerCase().includes(needle) ||
      field.description.toLowerCase().includes(needle);
    const groups: MappingFieldGroup[] = SPREADSHEET_FIELD_CATEGORIES.map((category) => ({
      category,
      fields: ORDER_SPREADSHEET_FIELDS.filter((field) => field.category === category && matches(field)),
    }));
    for (const group of extraFieldGroups ?? []) {
      groups.push({ category: group.category, fields: group.fields.filter(matches) });
    }
    if (showFunctions) {
      groups.push({
        category: 'Functions',
        fields: SPREADSHEET_FUNCTIONS.map((fn) => ({
          path: fn.name,
          label: fn.label,
          description: `${fn.description} Signature: ${fn.signature}. Example: {{${fn.example}}} → ${fn.exampleResult}`,
          example: fn.example,
        })).filter(matches),
      });
    }
    return groups.filter((group) => group.fields.length > 0);
  }, [query, extraFieldGroups, showFunctions]);

  const activeInputIndex = (input: HTMLInputElement): number =>
    columns.find((c) => inputRefs.current.get(c.index) === input)?.index ?? -1;

  const insertIntoColumn = React.useCallback(
    (columnIndex: number, fieldPath: string, mode: 'cursor' | 'append') => {
      const column = columns.find((c) => c.index === columnIndex);
      if (!column) return;
      const input = inputRefs.current.get(columnIndex);
      const result =
        mode === 'cursor'
          ? insertFieldAtCursor(input, column.template, fieldPath)
          : { template: appendFieldToTemplate(column.template, fieldPath), caret: -1 };
      if (result.caret >= 0) pendingCaret.current = { index: columnIndex, caret: result.caret };
      onChange(
        columns.map((c) => (c.index === columnIndex ? { ...c, template: result.template } : c)),
      );
    },
    [columns, onChange],
  );

  const updateTemplate = (columnIndex: number, template: string) =>
    onChange(columns.map((c) => (c.index === columnIndex ? { ...c, template } : c)));

  const clearColumn = (columnIndex: number) =>
    onChange(columns.map((c) => (c.index === columnIndex ? { ...c, template: '' } : c)));

  const addColumn = () => {
    const nextIndex = columns.length > 0 ? Math.max(...columns.map((c) => c.index)) + 1 : 0;
    onChange([...columns, { index: nextIndex, header: '', template: '', preview: '', isMatching: false }]);
  };

  const setInputRef = (index: number, element: HTMLInputElement | null) => {
    if (element) inputRefs.current.set(index, element);
    else inputRefs.current.delete(index);
  };

  const handleDrop = (event: React.DragEvent, columnIndex: number) => {
    event.preventDefault();
    setDragOverIndex(null);
    const fieldPath = readDragField(event);
    if (fieldPath) insertIntoColumn(columnIndex, fieldPath, 'append');
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      {/* Field library */}
      <section aria-label="Available order fields" className="min-w-0">
        <div className="relative mb-2">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search fields…"
            aria-label="Search fields"
            className="pl-8"
          />
        </div>
        {/*
          Bounded, independently scrolling library: `overscroll-contain`
          stops scroll chaining into the surrounding dialog (and the mapping
          column) when the end of the list is reached. The search input,
          selection status and help text stay outside the scroll area.
        */}
        <div className="max-h-80 min-h-0 space-y-3 overflow-y-auto overscroll-contain pr-1 lg:max-h-[28rem]" data-testid="sheet-field-library">
          {visibleFields.map((group) => (
            <div key={group.category}>
              <p className="mb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{group.category}</p>
              <div className="flex flex-wrap gap-1.5">
                {group.fields.map((field) => {
                  const isFunction = group.category === 'Functions';
                  const functionToken = `{{${field.path} }}`;
                  return (
                  <button
                    key={field.path}
                    type="button"
                    draggable={!disabled && !isFunction}
                    disabled={disabled}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(FIELD_DRAG_TYPE, field.path);
                      event.dataTransfer.setData('text/plain', templateFieldToken(field.path));
                      event.dataTransfer.effectAllowed = 'copy';
                    }}
                    onClick={() => {
                      const focused = document.activeElement;
                      const columnIndex = focused instanceof HTMLInputElement ? activeInputIndex(focused) : -1;
                      if (columnIndex >= 0) {
                        const column = columns.find((c) => c.index === columnIndex);
                        if (!column) return;
                        if (isFunction) {
                          const result = insertTextAtCursor(inputRefs.current.get(columnIndex), column.template, functionToken);
                          pendingCaret.current = { index: columnIndex, caret: result.caret - 2 };
                          onChange(
                            columns.map((c) => (c.index === columnIndex ? { ...c, template: result.template } : c)),
                          );
                        } else {
                          insertIntoColumn(columnIndex, field.path, 'cursor');
                        }
                        setPendingFieldPath(null);
                      } else {
                        setPendingFieldPath((current) => (current === field.path ? null : field.path));
                      }
                    }}
                    title={
                      isFunction
                        ? `${field.description}\nExample: ${'{{' + field.path + ' …}}'} — tap, then type the value inside.`
                        : `${field.description}${field.internal ? ' (internal field)' : ''}`
                    }
                    aria-pressed={pendingFieldPath === field.path}
                    className={cn(
                      'inline-flex cursor-grab items-center gap-1 rounded-full border border-input bg-background px-2.5 py-1 text-xs font-medium shadow-xs transition-colors hover:border-primary/50 hover:bg-accent active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-50',
                      pendingFieldPath === field.path && 'border-primary bg-primary/10',
                      isFunction && 'font-mono',
                    )}
                  >
                    {!isFunction ? <GripVertical className="size-3 text-muted-foreground" aria-hidden /> : null}
                    {field.label}
                    {field.internal ? <span className="text-[10px] text-muted-foreground">(internal)</span> : null}
                  </button>
                  );
                })}
              </div>
            </div>
          ))}
          {visibleFields.length === 0 ? (
            <p className="text-sm text-muted-foreground">No fields match “{query}”.</p>
          ) : null}
        </div>
        {pendingFieldPath ? (
          <p className="mt-2 rounded-md bg-primary/10 px-2 py-1 text-xs font-medium" role="status">
            “{ORDER_SPREADSHEET_FIELDS.find((f) => f.path === pendingFieldPath)?.label ?? pendingFieldPath}” selected — tap the column box where it should go.
          </p>
        ) : null}
        <p className="mt-2 text-xs text-muted-foreground">
          Drag a field onto a column on desktop, or tap a field then tap a column’s text box. Templates use{' '}
          <code className="rounded bg-muted px-1">{'{{order.code}}'}</code> style tokens; you can also type constants
          and line breaks.
        </p>
      </section>

      {/* Columns */}
      <section aria-label="Worksheet column mappings" className="min-w-0">
        {/*
          Same bound as the field library, so the two mapping columns scroll
          INDEPENDENTLY: a long worksheet no longer stretches the editor (and
          the shared dialog's content scroll with it). `overscroll-contain`
          prevents reaching the end of one list from chaining the scroll into
          the other panel or the dialog. The list keeps its own scroll position
          while the library is used, and every column — including the last one —
          stays reachable for drag-and-drop and tap-to-insert. "Add column"
          lives below the scroll area, always visible without scrolling.
        */}
        <div className="max-h-80 min-h-0 space-y-2 overflow-y-auto overscroll-contain pr-1 lg:max-h-[28rem]" data-testid="sheet-column-list">
        <div className="space-y-2">
          {[...columns].sort((a, b) => a.index - b.index).map((column) => {
            const letter = columnIndexToLetter(column.index);
            const isMatching = column.index === matchingColumnIndex;
            return (
              <div
                key={column.index}
                data-testid={`sheet-column-${letter}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragOverIndex(column.index);
                }}
                onDragLeave={() => setDragOverIndex((current) => (current === column.index ? null : current))}
                onDrop={(event) => handleDrop(event, column.index)}
                className={cn(
                  'rounded-lg border p-2.5 transition-colors',
                  dragOverIndex === column.index ? 'border-primary bg-primary/5' : 'border-input',
                  isMatching && 'border-primary/60 bg-primary/[0.03]',
                )}
              >
                <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="inline-flex min-w-10 items-center justify-center rounded bg-muted px-1.5 py-0.5 text-xs font-semibold">
                    {letter}
                  </span>
                  {column.header ? (
                    <span className="min-w-0 truncate text-xs text-muted-foreground" title={column.header}>
                      “{column.header}”
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground italic">no header text</span>
                  )}
                  {isMatching ? (
                    <span className="rounded-full bg-primary px-2 py-0.5 text-[10px] font-semibold text-primary-foreground">
                      Matching column — finds each order’s row
                    </span>
                  ) : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={disabled}
                      className="h-6 px-2 text-xs"
                      onClick={() => onSetMatching(column.index)}
                    >
                      Use for matching
                    </Button>
                  )}
                  <span className="ml-auto flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={disabled || !column.template}
                      aria-label={`Clear column ${letter}`}
                      className="size-7"
                      onClick={() => clearColumn(column.index)}
                    >
                      <X className="size-4" />
                    </Button>
                  </span>
                </div>
                <Input
                  ref={(element) => setInputRef(column.index, element)}
                  value={column.template}
                  disabled={disabled}
                  onChange={(event) => updateTemplate(column.index, event.target.value)}
                  onFocus={() => {
                    if (pendingFieldPath) {
                      insertIntoColumn(column.index, pendingFieldPath, 'cursor');
                      setPendingFieldPath(null);
                    }
                  }}
                  placeholder="e.g. {{order.code}} or any text"
                  aria-label={`Template for column ${letter}`}
                  className="font-mono text-xs"
                />
                <p className="mt-1 min-w-0 truncate text-xs text-muted-foreground" aria-live="polite">
                  {column.preview ? (
                    <>
                      <span className="font-medium text-foreground">Preview:</span> {column.preview}
                    </>
                  ) : (
                    <span className="italic">Preview appears when a sample order is rendered</span>
                  )}
                </p>
              </div>
            );
          })}
          {columns.length === 0 ? (
            <p className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
              No columns yet. Add a column, then drag or tap fields into it — only mapped columns are ever written.
            </p>
          ) : null}
        </div>
        </div>
        <Button type="button" variant="outline" size="sm" className="mt-2" disabled={disabled} onClick={addColumn}>
          <Plus className="size-4" /> Add column
        </Button>
      </section>
    </div>
  );
}
