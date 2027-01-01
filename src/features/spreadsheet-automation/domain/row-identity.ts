/**
 * Stable generated-row identity.
 *
 * Every generated spreadsheet row carries a deterministic key, stored in the
 * worksheet's reserved hidden key column. The key is the ONLY ownership
 * proof: a row is updated, moved, or deleted because its key says so — never
 * because of its current row number or because its matching column happens
 * to contain a value.
 *
 * Format (versioned, single line, never starts with `=` so it can be written
 * as a literal cell even via structural writes):
 *
 *   bms1|<sourceRecordId>|<templateId>|<scope>
 *
 *   scope = `o`                     record-level row
 *         | `i:<itemId>`            one row for a collection entry
 *         | `u:<itemId>:<n>`        one row per unit of a collection entry
 *
 * `sourceRecordId` is the module's stable record identity (for Orders the
 * order id); `templateId` is the row template's stable id. Item ids are the
 * module's stable entry identities (for Orders the order-line id) — never an
 * array index, never a row number, so keys survive edits, retries, and row
 * insertions below or above.
 *
 * Pure and client-safe.
 */

import { MAX_ROWS_PER_ITEM } from './limits';

const KEY_PREFIX = 'bms1';
const KEY_SEPARATOR = '|';

export type GeneratedRowScope =
  | { kind: 'record' }
  | { kind: 'item'; itemId: string }
  | { kind: 'unit'; itemId: string; unitIndex: number };

export function generatedRowKey(input: {
  sourceRecordId: string;
  templateId: string;
  scope: GeneratedRowScope;
}): string {
  const scopePart =
    input.scope.kind === 'record'
      ? 'o'
      : input.scope.kind === 'item'
        ? `i:${input.scope.itemId}`
        : `u:${input.scope.itemId}:${input.scope.unitIndex}`;
  return [KEY_PREFIX, input.sourceRecordId, input.templateId, scopePart].join(KEY_SEPARATOR);
}

export type ParsedRowKey = {
  sourceRecordId: string;
  templateId: string;
  scope: GeneratedRowScope;
};

/** Parses a stored key; null when the cell is not a BMS-generated-row key. */
export function parseRowKey(value: unknown): ParsedRowKey | null {
  if (typeof value !== 'string') return null;
  const parts = value.split(KEY_SEPARATOR);
  if (parts.length !== 4 || parts[0] !== KEY_PREFIX) return null;
  const [, sourceRecordId, templateId, scopePart] = parts;
  if (!sourceRecordId || !templateId || !scopePart) return null;
  if (scopePart === 'o') {
    return { sourceRecordId: sourceRecordId!, templateId: templateId!, scope: { kind: 'record' } };
  }
  const itemMatch = /^i:(.+)$/.exec(scopePart);
  if (itemMatch) {
    return { sourceRecordId: sourceRecordId!, templateId: templateId!, scope: { kind: 'item', itemId: itemMatch[1]! } };
  }
  const unitMatch = /^u:(.+):(\d+)$/.exec(scopePart);
  if (unitMatch) {
    const unitIndex = Number(unitMatch[2]);
    if (!Number.isInteger(unitIndex) || unitIndex < 0 || unitIndex >= MAX_ROWS_PER_ITEM) return null;
    return {
      sourceRecordId: sourceRecordId!,
      templateId: templateId!,
      scope: { kind: 'unit', itemId: unitMatch[1]!, unitIndex },
    };
  }
  return null;
}

/** True when the cell text is (syntactically) a BMS row key of any record. */
export function isRowKeyShape(value: unknown): boolean {
  return parseRowKey(value) !== null;
}
