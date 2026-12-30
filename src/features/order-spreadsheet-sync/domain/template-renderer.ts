import { getSpreadsheetField } from './field-registry';
import { parseTemplate } from './template-parser';
import type { CellValue } from '@/features/integrations/domain/service-contracts';

/**
 * Renders a validated template against a prepared order snapshot.
 *
 * - A template that is exactly one field token preserves the native value
 *   (numbers stay numbers, empty stays null).
 * - Anything else renders a string: literal text is copied verbatim (line
 *   breaks included), fields are stringified (money with two decimals),
 *   missing values render empty. Strings are returned literally — formula
 *   safety comes from writing with RAW semantics, never from mangling here.
 */

export type OrderSnapshotValues = Readonly<Record<string, CellValue>>;

function stringifyField(path: string, value: CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return getSpreadsheetField(path)?.valueType === 'money' ? value.toFixed(2) : String(value);
  }
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value);
}

export function renderTemplate(template: string, values: OrderSnapshotValues): CellValue {
  const parsed = parseTemplate(template);
  if (!parsed.ok) {
    throw new Error(`Invalid spreadsheet template: ${parsed.errors.join(' ')}`);
  }
  const fieldSegments = parsed.segments.filter((s) => s.type === 'field');
  const hasLiteralText = parsed.segments.some((s) => s.type === 'text' && s.value !== '');
  if (fieldSegments.length === 1 && !hasLiteralText) {
    const path = fieldSegments[0]!.path;
    return values[path] ?? null;
  }
  let rendered = '';
  for (const segment of parsed.segments) {
    if (segment.type === 'text') rendered += segment.value;
    else rendered += stringifyField(segment.path, values[segment.path] ?? null);
  }
  return rendered;
}
