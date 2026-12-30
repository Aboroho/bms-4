import type { CellValue } from '@/features/integrations/domain/service-contracts';
import { sortMappings, type SpreadsheetColumnMapping } from '../../domain/mapping-policy';
import {
  duplicateOrderCodeConflict,
  orderCodeCollisionConflict,
  syncedRowMissingConflict,
  unownedOrderCodeConflict,
  type ClassifiedSyncError,
} from '../../domain/sync-policy';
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
  const previousCode = input.lastSyncedCode;
  const conflict = (error: ClassifiedSyncError): RowLocation => ({ action: 'conflict', error });

  // The order code changed since the last successful sync. Ownership rules:
  // the new code must not exist anywhere, and the previous row must be
  // unambiguous — otherwise another order's row could be overwritten.
  if (previousCode && previousCode !== input.currentCode) {
    const previousMatches = rowsFor(previousCode);
    if (previousMatches.length > 1) return conflict(duplicateOrderCodeConflict(previousCode));
    if (currentMatches.length > 0) return conflict(orderCodeCollisionConflict(input.currentCode));
    if (previousMatches.length === 1) return { action: 'update', row: previousMatches[0]! };
    // The row we previously synced is gone: never adopt or append over
    // unknown sheet contents — park for a human to restore the row.
    return conflict(syncedRowMissingConflict(previousCode));
  }

  if (currentMatches.length > 1) return conflict(duplicateOrderCodeConflict(input.currentCode));
  if (currentMatches.length === 1) {
    // Adopt the row only when this order previously synced this exact code.
    if (previousCode === input.currentCode) return { action: 'update', row: currentMatches[0]! };
    return conflict(unownedOrderCodeConflict(input.currentCode));
  }

  // Absent from the sheet.
  if (previousCode === input.currentCode) {
    // We synced this code before but the row has disappeared.
    return conflict(syncedRowMissingConflict(input.currentCode));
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
