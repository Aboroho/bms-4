/**
 * Worksheet row-generation configuration — the pure data model shared by the
 * editor, the persistence layer, the preview, and the worker.
 *
 * A worksheet config declares HOW rows are generated:
 * - RECORD  — one row per source record (the legacy one-row-per-order model).
 * - ITEMS   — one row per entry of one collection.
 * - UNITS   — one row per quantity unit of one collection entry.
 * - CUSTOM  — an ordered list of row templates, each with its own source
 *             (the record or a collection), optional per-unit repetition, and
 *             column mappings. Several templates may target the same
 *             collection: an item can produce a main row, a detail row, and
 *             unit rows.
 *
 * Modes other than CUSTOM are canonical sugar over the template list; the
 * engine always executes the template list, so preview and sync share one
 * code path. Pure and client-safe.
 */

import { MAX_COLUMN_INDEX, MAX_MAPPINGS_PER_WORKSHEET, columnIndexToLetter } from './column-policy';
import { MAX_ROW_TEMPLATES } from './limits';
import type { SpreadsheetModuleAdapter } from './adapter';
import { validateCellTemplate, type TemplateScope, type ValidationIssue } from './expression/validate';
import { singleVariablePath } from './cell-template';
import { templateScopeForAdapter } from './adapter';

export type SpreadsheetColumnMapping = {
  /** 0-based spreadsheet column index (0 = A). */
  columnIndex: number;
  template: string;
};

export type RowTemplateSource =
  | { kind: 'record' }
  | { kind: 'collection'; path: string };

export type WorksheetRowTemplate = {
  /**
   * Stable identity component (never regenerated on edit) — part of every
   * generated row's key, so renaming or reordering templates does not orphan
   * existing spreadsheet rows.
   */
  id: string;
  label: string;
  source: RowTemplateSource;
  /**
   * When set: the template generates one row per unit of this expression's
   * value (e.g. `item.quantity`), up to the engine's per-item bound.
   */
  unitExpression?: string | null;
  mappings: SpreadsheetColumnMapping[];
};

export type WorksheetRowGeneration = {
  mode: 'RECORD' | 'ITEMS' | 'UNITS' | 'CUSTOM';
  templates: WorksheetRowTemplate[];
};

/**
 * Everything the engine needs to generate rows for ONE worksheet. Built by
 * the integration layer from persisted destination data (legacy destinations
 * become a canonical RECORD config — see `legacyRowGeneration`).
 */
export type WorksheetPlanConfig = {
  worksheetId: number;
  worksheetTitle: string;
  headerRow: number;
  dataStartRow: number;
  matchingColumnIndex: number;
  /** Reserved hidden key column (0-based). Required for engine-mode sync. */
  keyColumnIndex: number | null;
  rowGeneration: WorksheetRowGeneration;
};

const TEMPLATE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;

export function newTemplateId(): string {
  // Stable once created and unique within one worksheet configuration; the
  // full generated-row key also carries the source record id.
  const random = Math.random().toString(36).slice(2, 8);
  return `t${Date.now().toString(36)}${random}`;
}

/** Canonical engine config for a legacy (pre-engine) destination. */
export function legacyRowGeneration(mappings: SpreadsheetColumnMapping[]): WorksheetRowGeneration {
  return {
    mode: 'RECORD',
    templates: [
      {
        id: 'tLegacy',
        label: 'One row per order',
        source: { kind: 'record' },
        unitExpression: null,
        mappings: [...mappings],
      },
    ],
  };
}

function validateTemplateMappings(
  template: WorksheetRowTemplate,
  adapter: SpreadsheetModuleAdapter,
  issues: ValidationIssue[],
): void {
  // A collection-sourced template binds its collection's alias for the whole
  // row — {{item.sku}} is valid without an explicit {{#each}} there.
  const base = templateScopeForAdapter(adapter);
  const boundAliases: Record<string, string> = {};
  const sourcePath = template.source.kind === 'collection' ? template.source.path : null;
  if (sourcePath) {
    const collection = adapter.collections.find((c) => c.path === sourcePath);
    if (collection) boundAliases[collection.alias] = collection.path;
  }
  // Unit templates also expose the per-unit counter scope (`unit.index`,
  // `unit.first`, `unit.last`) the generator binds while repeating.
  if (template.unitExpression != null && template.unitExpression.trim() !== '') {
    boundAliases.unit = '__repeat__';
  }
  const scope: TemplateScope = {
    rootFields: base.rootFields,
    collections: base.collections,
    aliases: base.aliases,
    boundAliases,
  };
  const seen = new Set<number>();
  if (template.mappings.length === 0) {
    issues.push({ message: `Template "${template.label}" has no column mappings.` });
  }
  if (template.mappings.length > MAX_MAPPINGS_PER_WORKSHEET) {
    issues.push({ message: `Template "${template.label}" maps too many columns (maximum ${MAX_MAPPINGS_PER_WORKSHEET}).` });
  }
  for (const mapping of template.mappings) {
    const letter = columnIndexToLetter(mapping.columnIndex);
    if (!Number.isInteger(mapping.columnIndex) || mapping.columnIndex < 0 || mapping.columnIndex > MAX_COLUMN_INDEX) {
      issues.push({ message: `Template "${template.label}": column ${letter} has an invalid position.` });
      continue;
    }
    if (seen.has(mapping.columnIndex)) {
      issues.push({ message: `Template "${template.label}": column ${letter} is mapped more than once.` });
    }
    seen.add(mapping.columnIndex);
    if (typeof mapping.template !== 'string' || mapping.template.trim() === '') {
      issues.push({ message: `Template "${template.label}": column ${letter} has no mapping. Clear it or map it.` });
      continue;
    }
    for (const issue of validateCellTemplate(mapping.template, scope)) {
      issues.push({ message: `Template "${template.label}", column ${letter}: ${issue.message}` });
    }
  }
}

/**
 * Validates a full worksheet plan configuration against the adapter. Returns
 * human-readable issues (empty = valid). The matching column must map to
 * exactly the adapter's matching field in EVERY template, because the visible
 * matching value is what ties a generated group to its source record.
 */
export function validateWorksheetConfig(
  config: WorksheetPlanConfig,
  adapter: SpreadsheetModuleAdapter,
): string[] {
  const issues: ValidationIssue[] = [];
  const { rowGeneration } = config;

  if (!Number.isInteger(config.dataStartRow) || config.dataStartRow < 1 || config.dataStartRow > 1_000_000) {
    issues.push({ message: 'Enter a valid first data row.' });
  }
  if (!Number.isInteger(config.headerRow) || config.headerRow < 0 || config.headerRow > 1_000_000) {
    issues.push({ message: 'Enter a valid header row (0 when the worksheet has no header row).' });
  } else if (config.headerRow > 0 && config.dataStartRow <= config.headerRow) {
    issues.push({ message: 'The first data row must be below the header row so headers are never overwritten.' });
  }
  if (!Number.isInteger(config.matchingColumnIndex) || config.matchingColumnIndex < 0 || config.matchingColumnIndex > MAX_COLUMN_INDEX) {
    issues.push({ message: 'Choose a matching column for this worksheet.' });
  }

  if (!Array.isArray(rowGeneration.templates) || rowGeneration.templates.length === 0) {
    issues.push({ message: 'Add at least one row template.' });
    return issues.map((issue) => issue.message);
  }
  if (rowGeneration.templates.length > MAX_ROW_TEMPLATES) {
    issues.push({ message: `A worksheet can have at most ${MAX_ROW_TEMPLATES} row templates.` });
  }

  const seenIds = new Set<string>();
  for (const template of rowGeneration.templates) {
    if (!TEMPLATE_ID_PATTERN.test(template.id)) {
      issues.push({ message: `Template "${template.label}" has an invalid identity; re-add the template.` });
    }
    if (seenIds.has(template.id)) {
      issues.push({ message: `Two row templates share the identity "${template.id}". Re-add one of them.` });
    }
    seenIds.add(template.id);
    if (typeof template.label !== 'string' || template.label.trim() === '' || template.label.length > 80) {
      issues.push({ message: 'Every row template needs a short name.' });
    }
    if (template.source.kind === 'collection') {
      const sourcePath = template.source.path;
      if (!adapter.collections.some((collection) => collection.path === sourcePath)) {
        issues.push({ message: `Template "${template.label}" uses "${sourcePath}", which this module does not offer.` });
      }
      if (template.unitExpression != null && typeof template.unitExpression === 'string' && template.unitExpression.trim() !== '') {
        const collection = adapter.collections.find((c) => c.path === sourcePath);
        if (collection) {
          const base = templateScopeForAdapter(adapter);
          const itemScope: TemplateScope = {
            rootFields: base.rootFields,
            collections: base.collections,
            aliases: base.aliases,
            // The row's own context binds the collection alias.
            boundAliases: { [collection.alias]: collection.path },
          };
          for (const issue of validateCellTemplate(template.unitExpression, itemScope)) {
            issues.push({ message: `Template "${template.label}" repeat quantity: ${issue.message}` });
          }
        }
      }
    } else if (template.source.kind !== 'record') {
      issues.push({ message: `Template "${template.label}" has an unknown source.` });
    }
    if (template.unitExpression != null && template.unitExpression.trim() !== '' && template.source.kind !== 'collection') {
      issues.push({ message: `Template "${template.label}" repeats by quantity but is not backed by a list.` });
    }
  }

  for (const template of rowGeneration.templates) {
    validateTemplateMappings(template, adapter, issues);
    const matching = template.mappings.find((m) => m.columnIndex === config.matchingColumnIndex);
    if (!matching) {
      issues.push({
        message: `Template "${template.label}" must map the matching column (${columnIndexToLetter(config.matchingColumnIndex)}).`,
      });
    } else if (singleVariablePath(matching.template) !== adapter.matchingFieldPath) {
      issues.push({
        message: `Template "${template.label}", matching column must contain exactly {{${adapter.matchingFieldPath}}}.`,
      });
    }
  }

  return issues.map((issue) => issue.message);
}

/** Normalizes any mode into the canonical template list the engine executes. */
export function canonicalTemplates(rowGeneration: WorksheetRowGeneration): WorksheetRowTemplate[] {
  return rowGeneration.templates;
}
