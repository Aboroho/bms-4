/**
 * Row reconciliation — computes the exact operations that move a worksheet
 * from its current content to the desired rows produced by the generator.
 *
 * Ownership is decided EXCLUSIVELY by the hidden key column: a row is ours
 * when its key cell parses to a key whose source record is the record being
 * synced. Rows without a parseable key of this record are never updated,
 * moved, or deleted — manual rows stay manual. When an unowned row carries a
 * matching-column value that this record would also write, the plan reports
 * a conflict instead of guessing (the caller refuses to apply a plan with
 * conflicts).
 *
 * Position model: inserts are planned in "final sequence" space — the grid
 * rows from `dataStartRow` down to the last non-empty row (empty rows
 * included) with orphaned rows removed and new rows woven in. An insert with
 * sequence index `s` lands on grid row `dataStartRow + s` once all deletes
 * have run; the executor applies value updates first (pre-operation row
 * numbers), then deletes in descending order, then inserts in ascending
 * sequence order (adjusting each startIndex by the inserts already applied).
 * A retry recomputes everything from a fresh read, which keeps partial
 * failures idempotent.
 *
 * Pure and client-safe.
 */

import { MAX_GENERATED_ROWS_PER_OPERATION } from './limits';
import { parseRowKey } from './row-identity';
import type { GeneratedRow } from './row-generator';
import type { CellValue } from '@/features/integrations/domain/service-contracts';
import { stringify } from './expression/evaluate';

export type WorksheetSnapshotRow = {
  /** 1-based spreadsheet row number. */
  rowNumber: number;
  /** Dense cells indexed by 0-based column index; null = empty. */
  cells: (CellValue | null)[];
};

export type RowCellUpdate = { columnIndex: number; value: CellValue };

export type ReconcilePlanInsert = {
  key: string;
  templateId: string;
  templateLabel: string;
  /** Final-layout row index (0 = first data row) where the row must land. */
  sequenceIndex: number;
  /** Full cell set to write once the row exists, including the key cell. */
  cells: RowCellUpdate[];
};

export type ReconcilePlanUpdate = {
  key: string;
  /** Pre-operation spreadsheet row number (values are written first). */
  rowNumber: number;
  /** Only the columns whose value actually changes. */
  cells: RowCellUpdate[];
};

export type ReconcilePlanDelete = {
  key: string;
  /**
   * Pre-operation spreadsheet row number. Deletes run AFTER value updates
   * and BEFORE inserts, in descending row order, so these numbers stay
   * valid for every delete without recomputation.
   */
  rowNumber: number;
};

export type ReconcileConflict = {
  rowNumber: number;
  kind: 'duplicate-owned-key' | 'unowned-matching-value';
  message: string;
};

export type WorksheetReconcilePlan = {
  inserts: ReconcilePlanInsert[];
  updates: ReconcilePlanUpdate[];
  deletes: ReconcilePlanDelete[];
  conflicts: ReconcileConflict[];
  /** Owned rows already correct — evidence for idempotent retries. */
  unchangedOwnedRows: number;
};

export type ReconcileResult =
  | { ok: true; plan: WorksheetReconcilePlan }
  | { ok: false; error: string };

export type ReconcileInput = {
  /** The record's stable identity (as embedded in generated keys). */
  sourceRecordId: string;
  desiredRows: GeneratedRow[];
  snapshotRows: WorksheetSnapshotRow[];
  keyColumnIndex: number;
  matchingColumnIndex: number;
};

function cellsEqual(a: CellValue | null, b: CellValue | null): boolean {
  const left = a === '' ? null : a;
  const right = b === '' ? null : b;
  if (left === null && right === null) return true;
  if (left === null || right === null) return false;
  if (typeof left === 'number' && typeof right === 'number') return left === right;
  if (typeof left === 'boolean' && typeof right === 'boolean') return left === right;
  return String(left) === String(right);
}

export function reconcileWorksheetRows(input: ReconcileInput): ReconcileResult {
  const { sourceRecordId, desiredRows, snapshotRows, keyColumnIndex, matchingColumnIndex } = input;

  if (desiredRows.length > MAX_GENERATED_ROWS_PER_OPERATION) {
    return {
      ok: false,
      error: `This sync would write more than ${MAX_GENERATED_ROWS_PER_OPERATION} rows. Reduce quantities or split the worksheet.`,
    };
  }

  const desiredByKey = new Map<string, GeneratedRow>();
  for (const row of desiredRows) {
    if (desiredByKey.has(row.key)) {
      return { ok: false, error: `Two generated rows share the identity "${row.key}". Re-save the worksheet configuration.` };
    }
    desiredByKey.set(row.key, row);
  }

  const desiredMatchingValues = new Set<string>();
  for (const row of desiredRows) {
    const value = row.cells.find((cell) => cell.columnIndex === matchingColumnIndex)?.value ?? null;
    const text = value === null ? '' : stringify(value);
    if (text !== '') desiredMatchingValues.add(text);
  }

  const conflicts: ReconcileConflict[] = [];
  const deletes: ReconcilePlanDelete[] = [];
  const updates: ReconcilePlanUpdate[] = [];
  let unchangedOwnedRows = 0;

  // Entry list = snapshot rows in order, tagged as matched / orphan / pass.
  type Entry = { rowNumber: number; key: string | null; matched: boolean; orphan: boolean };
  const entries: Entry[] = [];
  const seenOwnedKeys = new Set<string>();
  const matchedRowByKey = new Map<string, number>();

  for (const snapshotRow of snapshotRows) {
    const keyCell = snapshotRow.cells[keyColumnIndex] ?? null;
    const parsed = parseRowKey(keyCell);
    if (parsed && parsed.sourceRecordId === sourceRecordId) {
      const keyText = typeof keyCell === 'string' ? keyCell : null;
      if (keyText && desiredByKey.has(keyText)) {
        if (seenOwnedKeys.has(keyText)) {
          conflicts.push({
            rowNumber: snapshotRow.rowNumber,
            kind: 'duplicate-owned-key',
            message: `Row ${snapshotRow.rowNumber} repeats the generated identity of an earlier row. Remove one of the two rows in the spreadsheet, then sync again.`,
          });
        } else {
          seenOwnedKeys.add(keyText);
          matchedRowByKey.set(keyText, snapshotRow.rowNumber);
          entries.push({ rowNumber: snapshotRow.rowNumber, key: keyText, matched: true, orphan: false });
        }
      } else {
        // Owned by this record but no longer desired: item removed, quantity
        // decreased, or template removed. Only provably owned rows delete.
        entries.push({ rowNumber: snapshotRow.rowNumber, key: keyText, matched: false, orphan: true });
      }
      continue;
    }
    // Not ours (other record, manual, or empty): never modified. Flag the
    // ambiguous case — an unowned row that already shows one of the values
    // this record would write into the matching column.
    if (!parsed && keyCell === null && matchingColumnIndex !== keyColumnIndex) {
      const matchingCell = snapshotRow.cells[matchingColumnIndex] ?? null;
      const text = matchingCell === null ? '' : stringify(matchingCell);
      if (text !== '' && desiredMatchingValues.has(text)) {
        conflicts.push({
          rowNumber: snapshotRow.rowNumber,
          kind: 'unowned-matching-value',
          message: `Row ${snapshotRow.rowNumber} already contains "${text}" but is not managed by this automation. Move or remove that row, then sync again.`,
        });
      }
    }
    entries.push({ rowNumber: snapshotRow.rowNumber, key: null, matched: false, orphan: false });
  }

  // Final-layout indices: entry positions after orphaned rows are removed.
  const finalIndexOfEntry = new Map<number, number>();
  let running = 0;
  entries.forEach((entry, index) => {
    if (!entry.orphan) {
      finalIndexOfEntry.set(index, running);
      running += 1;
    }
  });
  const finalSequenceLength = running;

  // Walk desired rows in order, tracking where the previous desired row
  // landed, so new rows insert directly below their predecessor.
  let lastFinalIndex: number | null = null;
  const inserts: ReconcilePlanInsert[] = [];
  const ownedRowNumbers = [...matchedRowByKey.values()].sort((a, b) => a - b);

  const entryIndexByRowNumber = new Map<number, number>();
  entries.forEach((entry, index) => {
    if (entry.matched) entryIndexByRowNumber.set(entry.rowNumber, index);
  });
  const snapshotByRowNumber = new Map(snapshotRows.map((row) => [row.rowNumber, row]));

  for (const desired of desiredRows) {
    const existingRowNumber = matchedRowByKey.get(desired.key);
    if (existingRowNumber !== undefined) {
      const entryIndex = entryIndexByRowNumber.get(existingRowNumber)!;
      lastFinalIndex = finalIndexOfEntry.get(entryIndex)!;
      const existing = snapshotByRowNumber.get(existingRowNumber)!;
      const changed: RowCellUpdate[] = [];
      for (const cell of desired.cells) {
        if (!cellsEqual(cell.value, existing.cells[cell.columnIndex] ?? null)) {
          changed.push({ columnIndex: cell.columnIndex, value: cell.value });
        }
      }
      if (changed.length > 0) {
        updates.push({ key: desired.key, rowNumber: existingRowNumber, cells: changed });
      } else {
        unchangedOwnedRows += 1;
      }
      continue;
    }

    let sequenceIndex: number;
    if (lastFinalIndex !== null) {
      sequenceIndex = lastFinalIndex + 1;
    } else if (ownedRowNumbers.length > 0) {
      // Missing rows at the start of this record's block: land them right
      // above the record's first existing managed row.
      const firstOwnedRowNumber = ownedRowNumbers[0]!;
      const entryIndex = entryIndexByRowNumber.get(firstOwnedRowNumber)!;
      sequenceIndex = finalIndexOfEntry.get(entryIndex)!;
    } else {
      // Nothing of this record exists yet: append after all current data.
      sequenceIndex = finalSequenceLength + inserts.length;
    }
    if (sequenceIndex > finalSequenceLength + inserts.length) {
      sequenceIndex = finalSequenceLength + inserts.length;
    }
    lastFinalIndex = sequenceIndex;
    const cells: RowCellUpdate[] = desired.cells.map((cell) => ({ columnIndex: cell.columnIndex, value: cell.value }));
    if (!cells.some((cell) => cell.columnIndex === keyColumnIndex)) {
      cells.push({ columnIndex: keyColumnIndex, value: desired.key });
    }
    inserts.push({
      key: desired.key,
      templateId: desired.templateId,
      templateLabel: desired.templateLabel,
      sequenceIndex,
      cells: cells.sort((a, b) => a.columnIndex - b.columnIndex),
    });
  }

  entries.forEach((entry) => {
    if (entry.orphan && entry.key) {
      deletes.push({
        key: entry.key,
        rowNumber: entry.rowNumber,
      });
    }
  });

  return {
    ok: true,
    plan: { inserts, updates, deletes, conflicts, unchangedOwnedRows },
  };
}

/** 0-based grid index of a final-layout data-row index (row 1 = index 0). */
export function gridIndexOfDataRow(dataStartRow: number, sequenceIndex: number): number {
  return dataStartRow - 1 + sequenceIndex;
}
