/**
 * High-level cell-template entry: the one API every caller (mapping editor,
 * preview, read-only test, background worker) uses to parse, validate, and
 * render a mapped cell. Pure and client-safe.
 *
 * Rendering is the SINGLE rendering path for the whole product — the preview
 * and the background synchronization cannot disagree, because there is no
 * second implementation.
 */

import type { CellValue } from '@/features/integrations/domain/service-contracts';
import { parseCellTemplate } from './expression/template-parser';
import { Evaluator, stringify, type EvaluationContext } from './expression/evaluate';
import { validateCellTemplate, type TemplateScope, type ValidationIssue } from './expression/validate';
import { isKnownSpreadsheetFunction, SPREADSHEET_FUNCTIONS, type SpreadsheetFunctionDefinition } from './expression/functions';

export type { TemplateScope, ValidationIssue };
export { SPREADSHEET_FUNCTIONS, isKnownSpreadsheetFunction };
export type SpreadsheetFunctionCatalogEntry = SpreadsheetFunctionDefinition;

export function validateTemplateForScope(source: string, scope: TemplateScope): string[] {
  return validateCellTemplate(source, scope).map((issue) => issue.message);
}

export { validateCellTemplate } from './expression/validate';

/** Renders a validated template. Throws only on programming errors (the caller validated first). */
export function renderCellTemplate(source: string, context: EvaluationContext): CellValue {
  const parsed = parseCellTemplate(source);
  if (!parsed.ok) {
    throw new Error(`Invalid mapping template: ${parsed.issues.map((i) => i.message).join(' ')}`);
  }
  const evaluator = new Evaluator();
  const value = evaluator.evaluateBody(parsed.body, context);
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value === '') return null;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  return stringify(value);
}

/** Renders a template, converting any evaluation failure into an error message. */
export function tryRenderCellTemplate(
  source: string,
  context: EvaluationContext,
): { ok: true; value: CellValue } | { ok: false; message: string } {
  try {
    return { ok: true, value: renderCellTemplate(source, context) };
  } catch (error) {
    if (error instanceof Error) return { ok: false, message: error.message };
    return { ok: false, message: 'The mapping could not be evaluated.' };
  }
}

/**
 * True when the template is exactly one variable reference (whitespace
 * tolerated) — used to enforce "the matching column contains exactly the
 * matching field" and for the field picker's insert affordances.
 */
export function singleVariablePath(source: string): string | null {
  const parsed = parseCellTemplate(source.trim());
  if (!parsed.ok) return null;
  const meaningful = parsed.body.filter((node) => !(node.kind === 'text' && node.value.trim() === ''));
  if (meaningful.length !== 1) return null;
  const only = meaningful[0]!;
  return only.kind === 'value' && only.expr.kind === 'variable' ? only.expr.path : null;
}

/** The token the mapping editor inserts for a field path. */
export function fieldToken(path: string): string {
  return `{{${path}}}`;
}

export { stringify } from './expression/evaluate';
export { parseCellTemplate } from './expression/template-parser';
