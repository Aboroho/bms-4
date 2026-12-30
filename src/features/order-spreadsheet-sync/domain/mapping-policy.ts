import { ORDER_CODE_FIELD_PATH } from './field-registry';
import { singleFieldPath, validateTemplate } from './template-parser';

/**
 * Column-mapping rules for one destination worksheet. Pure and shared by the
 * editor (client), the save command, and the worker (defensive re-check).
 */

export type SpreadsheetColumnMapping = {
  /** 0-based spreadsheet column index (0 = A). */
  columnIndex: number;
  template: string;
};

export type DestinationMappingConfig = {
  mappings: SpreadsheetColumnMapping[];
  /** 0-based index of the column that must contain exactly {{order.code}}. */
  matchingColumnIndex: number;
  /** 1-based header row (0 = the sheet has no header row). */
  headerRow: number;
  /** 1-based first data row. */
  dataStartRow: number;
};

export const MAX_COLUMN_INDEX = 16383; // XFD (column 16384), the widest Google Sheets column.
export const MAX_MAPPINGS_PER_WORKSHEET = 200;

export function columnIndexToLetter(index: number): string {
  let remaining = index + 1;
  let letters = '';
  while (remaining > 0) {
    const remainder = (remaining - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return letters;
}

export function columnLetterToIndex(letters: string): number {
  const normalized = letters.trim().toUpperCase();
  if (!/^[A-Z]+$/.test(normalized)) return -1;
  let value = 0;
  for (const ch of normalized) value = value * 26 + (ch.charCodeAt(0) - 64);
  return value - 1;
}

export function isMatchingTemplate(template: string): boolean {
  return singleFieldPath(template) === ORDER_CODE_FIELD_PATH;
}

/** Sorted, de-duplicated (last wins is NOT allowed — callers validate first). */
export function sortMappings(mappings: SpreadsheetColumnMapping[]): SpreadsheetColumnMapping[] {
  return [...mappings].sort((a, b) => a.columnIndex - b.columnIndex);
}

export function validateDestinationMapping(config: DestinationMappingConfig): string[] {
  const errors: string[] = [];
  const { mappings, matchingColumnIndex, headerRow, dataStartRow } = config;

  if (!Array.isArray(mappings) || mappings.length === 0) {
    errors.push('Map at least the order-code matching column before saving.');
  }
  if (Array.isArray(mappings) && mappings.length > MAX_MAPPINGS_PER_WORKSHEET) {
    errors.push(`A worksheet can map at most ${MAX_MAPPINGS_PER_WORKSHEET} columns.`);
  }
  const seen = new Set<number>();
  for (const mapping of mappings ?? []) {
    if (!Number.isInteger(mapping.columnIndex) || mapping.columnIndex < 0 || mapping.columnIndex > MAX_COLUMN_INDEX) {
      errors.push(`Column "${String(mapping.template ?? '').slice(0, 40)}" has an invalid column position.`);
      continue;
    }
    const letter = columnIndexToLetter(mapping.columnIndex);
    if (seen.has(mapping.columnIndex)) {
      errors.push(`Column ${letter} is mapped more than once.`);
    }
    seen.add(mapping.columnIndex);
    if (typeof mapping.template !== 'string' || mapping.template.trim() === '') {
      errors.push(`Column ${letter} has no template. Clear the column or give it a template.`);
      continue;
    }
    for (const issue of validateTemplate(mapping.template)) {
      errors.push(`Column ${letter}: ${issue}`);
    }
  }

  if (!Number.isInteger(matchingColumnIndex) || matchingColumnIndex < 0 || matchingColumnIndex > MAX_COLUMN_INDEX) {
    errors.push('Choose a matching column for this worksheet.');
  } else {
    const matching = (mappings ?? []).find((m) => m.columnIndex === matchingColumnIndex);
    if (!matching) {
      errors.push(`The matching column (${columnIndexToLetter(matchingColumnIndex)}) is not mapped.`);
    } else if (!isMatchingTemplate(matching.template)) {
      errors.push(
        `The matching column (${columnIndexToLetter(matchingColumnIndex)}) must contain exactly {{${ORDER_CODE_FIELD_PATH}}} and nothing else.`,
      );
    }
  }

  if (!Number.isInteger(headerRow) || headerRow < 0 || headerRow > 1_000_000) {
    errors.push('Enter a valid header row (0 when the worksheet has no header row).');
  }
  if (!Number.isInteger(dataStartRow) || dataStartRow < 1 || dataStartRow > 1_000_000) {
    errors.push('Enter a valid first data row.');
  } else if (headerRow > 0 && dataStartRow <= headerRow) {
    errors.push('The first data row must be below the header row so headers are never overwritten.');
  }
  return errors;
}
