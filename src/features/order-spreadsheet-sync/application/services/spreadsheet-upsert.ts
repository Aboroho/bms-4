import type { CellValue } from '@/features/integrations/domain/service-contracts';
import { sortMappings, type SpreadsheetColumnMapping } from '../../domain/mapping-policy';
import { duplicateOrderCodeConflict, type ClassifiedSyncError } from '../../domain/sync-policy';
import { renderTemplate, type OrderSnapshotValues } from '../../domain/template-renderer';

/**
 * Row location + mutation planning for one destination. Pure: the worker
 * feeds it the matching-column values it read from Google and the stored
 * last-synced state, and gets back either an append, a narrow update, or a
 * duplicate-key conflict. Row numbers are hints re-verified against the
 * order code on every sync — never trusted across runs.
 */

export type RowLocation =
  | { action: 'append' }
  | { action: 'update'; row: number }
  | { action: 'conflict'; error: ClassifiedSyncError };

function normalizedCell(cell: CellValue | undefined): string {
  return cell === null || cell === undefined ? '' : String(cell).trim();
}

export function locateOrderRow(input: {
  /** Matching-column values starting at dataStartRow (one cell per row). */
  matchingColumnValues: CellValue[][];
  dataStartRow: number;
  currentCode: string;
  /** Last successfully synchronized code for this destination+order, if any. */
  lastSyncedCode: string | null;
}): RowLocation {
  const rowsFor = (code: string): number[] => {
    const rows: number[] = [];
    input.matchingColumnValues.forEach((row, index) => {
      if (normalizedCell(row[0]) === code) rows.push(input.dataStartRow + index);
    });
    return rows;
  };

  const currentMatches = rowsFor(input.currentCode);
  const codeChanged = Boolean(input.lastSyncedCode) && input.lastSyncedCode !== input.currentCode;

  if (codeChanged) {
    const previousMatches = rowsFor(input.lastSyncedCode!);
    if (previousMatches.length === 1) return { action: 'update', row: previousMatches[0]! };
    if (previousMatches.length > 1) {
      return { action: 'conflict', error: duplicateOrderCodeConflict(input.lastSyncedCode!) };
    }
    // Previous code is gone: fall through to the current-code search so a
    // retry after a partial failure still finds (or appends) correctly.
  }

  if (currentMatches.length === 1) return { action: 'update', row: currentMatches[0]! };
  if (currentMatches.length > 1) {
    return { action: 'conflict', error: duplicateOrderCodeConflict(input.currentCode) };
  }
  return { action: 'append' };
}

/** Renders one mapped cell per mapping, in column order. */
export function buildMappedCells(
  mappings: SpreadsheetColumnMapping[],
  values: OrderSnapshotValues,
): Array<{ columnIndex: number; value: CellValue }> {
  return sortMappings(mappings).map((mapping) => ({
    columnIndex: mapping.columnIndex,
    value: renderTemplate(mapping.template, values),
  }));
}

/** Builds the append row spanning min..max mapped columns ([] gaps stay empty). */
export function buildAppendRow(
  mappings: SpreadsheetColumnMapping[],
  values: OrderSnapshotValues,
): { startColumnIndex: number; values: CellValue[] } {
  const cells = buildMappedCells(mappings, values);
  const start = cells[0]!.columnIndex;
  const end = cells[cells.length - 1]!.columnIndex;
  const row: CellValue[] = Array.from({ length: end - start + 1 }, () => '');
  for (const cell of cells) row[cell.columnIndex - start] = cell.value;
  return { startColumnIndex: start, values: row };
}
