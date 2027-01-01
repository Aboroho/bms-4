/**
 * Row generation — turns one module context + one worksheet config into the
 * ordered desired rows for that worksheet. Pure, bounded, and deterministic:
 * the same context and config ALWAYS produce the same rows in the same
 * order, which is what makes the preview, the read-only test, and the
 * background synchronization agree by construction (one shared generator).
 *
 * Ordering: templates in configured order; within a collection template the
 * entries in context order; within a unit template the units 1..n. Root
 * fields resolve from the record in every row, so record-level mappings
 * repeat into every generated item/unit row.
 */

import { MAX_GENERATED_ROWS_PER_RECORD, MAX_ROWS_PER_ITEM } from './limits';
import { generatedRowKey, type GeneratedRowScope } from './row-identity';
import type { WorksheetPlanConfig, WorksheetRowTemplate, SpreadsheetColumnMapping } from './worksheet-config';
import { canonicalTemplates } from './worksheet-config';
import { parseCellTemplate } from './expression/template-parser';
import { Evaluator, stringify, type EvaluationContext, type LoopScope } from './expression/evaluate';
import type { CellValue } from '@/features/integrations/domain/service-contracts';
import { toEvaluationContext, type SpreadsheetModuleAdapter, type SpreadsheetModuleContext } from './adapter';

export type GeneratedRow = {
  /** Stable identity written to the hidden key column. */
  key: string;
  templateId: string;
  templateLabel: string;
  scope: GeneratedRowScope;
  /** Cells to write, ordered by column index. */
  cells: Array<{ columnIndex: number; value: CellValue }>;
};

export type GenerationResult =
  | { ok: true; rows: GeneratedRow[]; warnings: string[] }
  | { ok: false; error: string };

const ROWS_FULL_ERROR = `This worksheet would generate more than ${MAX_GENERATED_ROWS_PER_RECORD} rows for one record. Reduce quantities or split it across worksheets.`;

function sortedMappings(mappings: SpreadsheetColumnMapping[]): SpreadsheetColumnMapping[] {
  return [...mappings].sort((a, b) => a.columnIndex - b.columnIndex);
}

export function generateWorksheetRows(
  config: WorksheetPlanConfig,
  context: SpreadsheetModuleContext,
  adapter: SpreadsheetModuleAdapter,
): GenerationResult {
  const templates = canonicalTemplates(config.rowGeneration);
  const rows: GeneratedRow[] = [];
  const warnings: string[] = [];
  const parseCache = new Map<string, ReturnType<typeof parseCellTemplate>>();
  // Collections merged into the record once; every row evaluation shares it.
  const baseRecord = toEvaluationContext(context).record;

  const parseTemplate = (template: string): ReturnType<typeof parseCellTemplate> => {
    let parsed = parseCache.get(template);
    if (!parsed) {
      parsed = parseCellTemplate(template);
      if (parsed.ok) parseCache.set(template, parsed);
    }
    return parsed;
  };

  /**
   * Renders every mapping of one row. A fresh evaluator per row keeps the
   * engine's per-render step budget intact no matter how many rows a record
   * generates (the record-level bound is MAX_GENERATED_ROWS_PER_RECORD).
   */
  const renderCells = (
    mappings: SpreadsheetColumnMapping[],
    evaluationContext: EvaluationContext,
  ): Array<{ columnIndex: number; value: CellValue }> | { error: string } => {
    const evaluator = new Evaluator();
    const cells: Array<{ columnIndex: number; value: CellValue }> = [];
    for (const mapping of sortedMappings(mappings)) {
      try {
        const parsed = parseTemplate(mapping.template);
        if (!parsed.ok) {
          return { error: parsed.issues.map((issue) => issue.message).join(' ') };
        }
        const value = evaluator.evaluateBody(parsed.body, evaluationContext);
        if (value === null || value === undefined || value === '') {
          cells.push({ columnIndex: mapping.columnIndex, value: null });
        } else if (typeof value === 'number' || typeof value === 'boolean') {
          cells.push({ columnIndex: mapping.columnIndex, value });
        } else {
          cells.push({ columnIndex: mapping.columnIndex, value: stringify(value) });
        }
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'A mapping could not be evaluated.' };
      }
    }
    return cells;
  };

  const unitCountFor = (
    template: WorksheetRowTemplate,
    evaluationContext: EvaluationContext,
  ): number | { error: string } => {
    const parsed = parseTemplate(template.unitExpression!);
    if (!parsed.ok) return { error: parsed.issues.map((issue) => issue.message).join(' ') };
    try {
      const value = new Evaluator().evaluateBody(parsed.body, evaluationContext);
      if (value === null || value === undefined || value === false || value === '' || value === 0) return 0;
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { error: `Template "${template.label}": the repeat quantity must be a number.` };
      }
      const integer = Math.floor(value);
      if (integer <= 0) return 0;
      if (integer > MAX_ROWS_PER_ITEM) {
        warnings.push(
          `"${template.label}": a quantity of ${integer} exceeds the ${MAX_ROWS_PER_ITEM}-rows-per-item limit, so only ${MAX_ROWS_PER_ITEM} rows were generated.`,
        );
        return MAX_ROWS_PER_ITEM;
      }
      return integer;
    } catch (error) {
      return { error: error instanceof Error ? error.message : `Template "${template.label}": the repeat quantity could not be evaluated.` };
    }
  };

  const recordId = context.sourceRecordId;

  for (const template of templates) {
    if (template.source.kind === 'record') {
      if (rows.length >= MAX_GENERATED_ROWS_PER_RECORD) return { ok: false, error: ROWS_FULL_ERROR };
      const cells = renderCells(template.mappings, { record: baseRecord, scopes: [] });
      if ('error' in cells) return { ok: false, error: cells.error };
      rows.push({
        key: generatedRowKey({ sourceRecordId: recordId, templateId: template.id, scope: { kind: 'record' } }),
        templateId: template.id,
        templateLabel: template.label,
        scope: { kind: 'record' },
        cells,
      });
      continue;
    }

    const sourcePath: string = template.source.kind === 'collection' ? template.source.path : '';
    const items = context.collections[sourcePath] ?? [];
    if (items.length === 0) {
      warnings.push(`"${template.label}" generated no rows because "${sourcePath}" is empty.`);
      continue;
    }
    const collection = adapter.collections.find((c) => c.path === sourcePath);
    const alias = collection?.alias ?? 'item';
    const usesUnits = template.unitExpression != null && template.unitExpression.trim() !== '';

    for (const [itemIndex, item] of items.entries()) {
      const scope: LoopScope = {
        alias,
        fields: item,
        index: itemIndex,
        first: itemIndex === 0,
        last: itemIndex === items.length - 1,
      };
      const itemContext: EvaluationContext = { record: baseRecord, scopes: [scope] };

      let unitCount = 1;
      if (usesUnits) {
        const counted = unitCountFor(template, itemContext);
        if (typeof counted !== 'number') return { ok: false, error: counted.error };
        unitCount = counted;
      }

      for (let unitIndex = 0; unitIndex < unitCount; unitIndex += 1) {
        if (rows.length >= MAX_GENERATED_ROWS_PER_RECORD) return { ok: false, error: ROWS_FULL_ERROR };
        const rowContext: EvaluationContext = usesUnits
          ? {
              record: baseRecord,
              scopes: [
                scope,
                { alias: 'unit', fields: {}, index: unitIndex, first: unitIndex === 0, last: unitIndex === unitCount - 1 },
              ],
            }
          : itemContext;
        const cells = renderCells(template.mappings, rowContext);
        if ('error' in cells) return { ok: false, error: cells.error };
        const rowScope: GeneratedRowScope = usesUnits
          ? { kind: 'unit', itemId: String(item.__id ?? ''), unitIndex }
          : { kind: 'item', itemId: String(item.__id ?? '') };
        rows.push({
          key: generatedRowKey({ sourceRecordId: recordId, templateId: template.id, scope: rowScope }),
          templateId: template.id,
          templateLabel: template.label,
          scope: rowScope,
          cells,
        });
      }
    }
  }

  return { ok: true, rows, warnings };
}
