'use server-only';

import type { Prisma } from '@prisma/client';
import type {
  CellValue,
  SpreadsheetBatchMutation,
  SpreadsheetRowDeletion,
  SpreadsheetRowInsertion,
  SpreadsheetService,
} from '@/features/integrations/domain/service-contracts';
import {
  generateWorksheetRows,
  type GeneratedRow,
} from '@/features/spreadsheet-automation/domain/row-generator';
import {
  reconcileWorksheetRows,
  type WorksheetSnapshotRow,
} from '@/features/spreadsheet-automation/domain/reconcile';
import { parseRowKey } from '@/features/spreadsheet-automation/domain/row-identity';
import {
  validateWorksheetConfig,
  type WorksheetPlanConfig,
  type WorksheetRowGeneration,
} from '@/features/spreadsheet-automation/domain/worksheet-config';
import { buildOrderEngineContext } from './order-engine-context';
import type { OrderSnapshotAggregate } from './order-snapshot';
import {
  duplicateOwnedKeyConflict,
  engineConfigInvalid,
  engineGenerationFailed,
  unownedMatchingRowConflict,
  type ClassifiedSyncError,
} from '../../domain/sync-policy';
import { ORDERS_SPREADSHEET_ADAPTER } from '../../domain/orders-adapter';

/**
 * The engine-managed destination sync: generates the desired rows for one
 * worksheet from the authoritative order snapshot, reconciles them against
 * the live sheet by the hidden key column, and applies the plan as a small
 * number of batched provider calls:
 *
 *   1. claim pass — rows this run can PROVE are its own unfinished work
 *      (content-equal unkeyed rows, or blank rows exactly where a planned
 *      insert would land) get their key written first
 *   2. values batch — updates to owned rows at pre-operation row numbers
 *   3. ONE structural deleteDimension batch (descending, provably owned only)
 *   4. ONE structural insertDimension batch (ascending plan positions)
 *   5. values batch populating the inserted rows after a key-column verify
 *
 * Idempotency: every coordinate is recomputed from a fresh read on retry.
 * The claim passes make a crash between insert and populate recover without
 * duplicates: the retry finds the blank rows where its plan wants to insert
 * and fills them instead of inserting again. A verify step refuses to
 * populate a position whose key cell is not empty; if the sheet moved under
 * us, the destination fails RETRYABLE (ENGINE_LAYOUT_DRIFT) and the next run
 * re-plans — never a second insert at the same spot.
 *
 * Concurrency: the worker holds a worksheet-level coordination lock for the
 * duration (all BMS writers serialize per worksheet), so interleaved BMS
 * syncs cannot both insert at the same position.
 *
 * The server-only module context is built from the same snapshot the legacy
 * path uses; this module performs no business-rule decisions of its own.
 */

export type EngineDestinationRuntimeConfig = {
  worksheetId: number;
  worksheetTitle: string;
  headerRow: number;
  dataStartRow: number;
  matchingColumnIndex: number;
  keyColumnIndex: number;
  rowGeneration: WorksheetRowGeneration;
};

export type EngineSyncOutcome =
  | {
      ok: true;
      operation: 'APPEND' | 'UPDATE';
      insertedRows: number;
      updatedRows: number;
      deletedRows: number;
      unchangedRows: number;
      warnings: string[];
    }
  | { ok: false; kind: 'PERMANENT' | 'CONFLICT' | 'RETRYABLE'; error: ClassifiedSyncError };

/**
 * Parses the persisted row-generation configuration. Returns null for null /
 * non-object JSON (legacy destinations) and for malformed shapes, so a
 * hand-edited database row can never execute a half-valid configuration.
 */
export function parseEngineRowGeneration(raw: Prisma.JsonValue | null): WorksheetRowGeneration | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;
  if (
    candidate.mode !== 'RECORD' &&
    candidate.mode !== 'ITEMS' &&
    candidate.mode !== 'UNITS' &&
    candidate.mode !== 'CUSTOM'
  ) {
    return null;
  }
  if (!Array.isArray(candidate.templates)) return null;
  const templates: WorksheetRowGeneration['templates'] = [];
  for (const entry of candidate.templates) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const template = entry as Record<string, unknown>;
    if (typeof template.id !== 'string' || typeof template.label !== 'string') return null;
    const source = template.source as Record<string, unknown> | undefined;
    if (!source || (source.kind !== 'record' && source.kind !== 'collection')) return null;
    if (source.kind === 'collection' && typeof source.path !== 'string') return null;
    if (!Array.isArray(template.mappings)) return null;
    const mappings: WorksheetRowGeneration['templates'][number]['mappings'] = [];
    for (const mapping of template.mappings) {
      if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) return null;
      const { columnIndex, template: mappingTemplate } = mapping as Record<string, unknown>;
      if (typeof columnIndex !== 'number' || typeof mappingTemplate !== 'string') return null;
      mappings.push({ columnIndex, template: mappingTemplate });
    }
    templates.push({
      id: template.id,
      label: template.label,
      source: source.kind === 'record' ? { kind: 'record' } : { kind: 'collection', path: source.path as string },
      unitExpression: typeof template.unitExpression === 'string' ? template.unitExpression : null,
      mappings,
    });
  }
  return { mode: candidate.mode, templates };
}

function quotedTitle(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

function columnLetterFor(zeroBasedIndex: number): string {
  let remaining = zeroBasedIndex + 1;
  let letters = '';
  while (remaining > 0) {
    const remainder = (remaining - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return letters;
}

/** True when every involved column of the row is empty (blank candidate). */
function isBlankRow(row: WorksheetSnapshotRow, columns: number[]): boolean {
  return columns.every((column) => {
    const cell = row.cells[column] ?? null;
    return cell === null || cell === '';
  });
}

const ENGINE_READ_ROW_LIMIT = 10_000;

/**
 * Reads the given columns of one worksheet from `dataStartRow` down as
 * single-column ranges (one batchGet) and returns dense snapshot rows. Rows
 * are NOT trimmed — callers decide how to treat trailing blanks. Bounded to
 * ENGINE_READ_ROW_LIMIT grid rows.
 */
export async function readWorksheetColumns(
  service: SpreadsheetService,
  input: { spreadsheetId: string; worksheetTitle: string; columns: number[]; dataStartRow: number },
): Promise<WorksheetSnapshotRow[]> {
  const { spreadsheetId, worksheetTitle, columns, dataStartRow } = input;
  const title = quotedTitle(worksheetTitle);
  const sorted = [...new Set(columns)].sort((a, b) => a - b);
  const results = await service.readRanges({
    spreadsheetId,
    ranges: sorted.map((column) => `${title}!${columnLetterFor(column)}${dataStartRow}:${columnLetterFor(column)}`),
  });
  const columnValues = results.map((result) => result.values.map((row) => row[0] ?? null));
  const maxColumn = sorted[sorted.length - 1] ?? 0;
  const spanLength = Math.min(ENGINE_READ_ROW_LIMIT, Math.max(0, ...columnValues.map((values) => values.length)));
  const rows: WorksheetSnapshotRow[] = [];
  for (let index = 0; index < spanLength; index += 1) {
    const cells: (CellValue | null)[] = new Array(maxColumn + 1).fill(null);
    sorted.forEach((column, columnIndex) => {
      cells[column] = columnValues[columnIndex]?.[index] ?? null;
    });
    rows.push({ rowNumber: dataStartRow + index, cells });
  }
  return rows;
}

export async function syncDestinationWithEngine(input: {
  service: SpreadsheetService;
  spreadsheetId: string;
  destination: EngineDestinationRuntimeConfig;
  aggregate: OrderSnapshotAggregate;
}): Promise<EngineSyncOutcome> {
  const { service, spreadsheetId, destination, aggregate } = input;
  const { worksheetId, worksheetTitle, keyColumnIndex, matchingColumnIndex, dataStartRow } = destination;
  const title = quotedTitle(worksheetTitle);

  // 1. Validate the stored configuration against the module adapter before
  //    anything touches the spreadsheet.
  const planConfig: WorksheetPlanConfig = {
    worksheetId,
    worksheetTitle,
    headerRow: destination.headerRow,
    dataStartRow,
    matchingColumnIndex,
    keyColumnIndex,
    rowGeneration: destination.rowGeneration,
  };
  const configIssues = validateWorksheetConfig(planConfig, ORDERS_SPREADSHEET_ADAPTER);
  if (configIssues.length > 0) {
    return { ok: false, kind: 'PERMANENT', error: engineConfigInvalid(configIssues.join(' ').slice(0, 480)) };
  }

  // 2. Generate the desired rows from the authoritative snapshot.
  const generated = generateWorksheetRows(planConfig, buildOrderEngineContext(aggregate), ORDERS_SPREADSHEET_ADAPTER);
  if (!generated.ok) {
    return { ok: false, kind: 'PERMANENT', error: engineGenerationFailed(generated.error.slice(0, 480)) };
  }
  const desiredRows: GeneratedRow[] = generated.rows;
  const involvedColumns = [...new Set(desiredRows.flatMap((row) => row.cells.map((cell) => cell.columnIndex)))].sort(
    (a, b) => a - b,
  );
  const readColumns = [...new Set([...involvedColumns, keyColumnIndex])].sort((a, b) => a - b);

  // 3. Read the current content of the involved columns: one narrow
  //    single-column range each, fetched with a single batchGet.
  const snapshotRows = await readWorksheetColumns(service, {
    spreadsheetId,
    worksheetTitle,
    columns: readColumns,
    dataStartRow,
  });
  // Reconciliation span: trailing fully-blank rows are ignored so the plan
  // never grows the sheet with rows below stale blanks. The RAW span is kept
  // for the claim and blank-adoption passes — a trailing blank row can be a
  // crashed run's inserted-but-unpopulated row, which must be filled in
  // place instead of inserted again.
  const reconcileSpan = [...snapshotRows];
  while (reconcileSpan.length > 0 && isBlankRow(reconcileSpan[reconcileSpan.length - 1]!, readColumns)) {
    reconcileSpan.pop();
  }

  // 4. Reconcile desired rows against the reconciliation span. Ownership is
  //    decided by the key column alone: content that matches without a key
  //    is reported as a conflict (ambiguous ownership), never adopted.
  const reconcileResult = reconcileWorksheetRows({
    sourceRecordId: aggregate.id,
    desiredRows,
    snapshotRows: reconcileSpan,
    keyColumnIndex,
    matchingColumnIndex,
  });
  if (!reconcileResult.ok) {
    return { ok: false, kind: 'PERMANENT', error: engineGenerationFailed(reconcileResult.error.slice(0, 480)) };
  }
  const plan = reconcileResult.plan;  if (plan.conflicts.length > 0) {
    const first = plan.conflicts[0]!;
    return {
      ok: false,
      kind: 'CONFLICT',
      error: first.kind === 'unowned-matching-value' ? unownedMatchingRowConflict(first.rowNumber) : duplicateOwnedKeyConflict(first.rowNumber),
    };
  }

  // 5. Blank-row claim: a planned insert whose landing position (in
  //    post-delete sequence space, computed over the RAW span minus orphaned
  //    rows) is currently an empty grid row — e.g. left there by a crashed
  //    run's insert step — is filled in place instead of inserting a
  //    duplicate row.
  const desiredKeys = new Set(desiredRows.map((row) => row.key));
  const survivors = snapshotRows.filter((row) => {
    const keyCell = row.cells[keyColumnIndex] ?? null;
    const parsed = parseRowKey(keyCell);
    return !(parsed && parsed.sourceRecordId === aggregate.id && typeof keyCell === 'string' && !desiredKeys.has(keyCell));
  });
  const convertedUpdates: Array<{ rowNumber: number; cells: Array<{ columnIndex: number; value: CellValue }> }> = [];
  const structuralInserts: typeof plan.inserts = [];
  for (const insert of plan.inserts) {
    const candidate = insert.sequenceIndex < survivors.length ? survivors[insert.sequenceIndex] : undefined;
    if (candidate && isBlankRow(candidate, readColumns)) {
      convertedUpdates.push({ rowNumber: candidate.rowNumber, cells: insert.cells });
      continue;
    }
    structuralInserts.push(insert);
  }

  // 6. Apply: values updates first (pre-operation coordinates), then
  //    structural deletes (descending), then structural inserts (ascending),
  //    then populate the inserted rows after verifying their key cells.
  const updateMutations: SpreadsheetBatchMutation[] = [...plan.updates, ...convertedUpdates].map((update) => ({
    type: 'updateRow',
    worksheetId,
    worksheetTitle,
    row: update.rowNumber,
    cells: update.cells,
  }));
  if (updateMutations.length > 0) {
    await service.applyBatchMutations({ spreadsheetId, mutations: updateMutations });
  }

  const deletions: SpreadsheetRowDeletion[] = [...plan.deletes]
    .sort((a, b) => b.rowNumber - a.rowNumber)
    .map((deletion) => ({ worksheetId, rowIndex: deletion.rowNumber - 1, rowCount: 1 }));
  if (deletions.length > 0) {
    await service.deleteRows({ spreadsheetId, deletions });
  }

  const orderedInserts = [...structuralInserts].sort((a, b) => a.sequenceIndex - b.sequenceIndex);
  const insertions: SpreadsheetRowInsertion[] = orderedInserts.map((insert, appliedCount) => ({
    worksheetId,
    startRowIndex: dataStartRow - 1 + insert.sequenceIndex - appliedCount,
    rowCount: 1,
  }));
  if (insertions.length > 0) {
    await service.insertRows({ spreadsheetId, insertions });

    // Verify the landing positions before populating: an empty key cell is
    // required. Anything else means the sheet moved under us — retryable.
    const maxSequenceIndex = orderedInserts[orderedInserts.length - 1]!.sequenceIndex;
    const verify = await service.readRange({
      spreadsheetId,
      range: `${title}!${columnLetterFor(keyColumnIndex)}${dataStartRow}:${columnLetterFor(keyColumnIndex)}${dataStartRow + maxSequenceIndex}`,
    });
    const populateMutations: SpreadsheetBatchMutation[] = [];
    for (const insert of orderedInserts) {
      const finalRow = dataStartRow + insert.sequenceIndex;
      const existingKey = verify.values[finalRow - dataStartRow]?.[0] ?? null;
      if (existingKey !== null && existingKey !== '') {
        return {
          ok: false,
          kind: 'RETRYABLE',
          error: {
            kind: 'RETRYABLE',
            code: 'ENGINE_LAYOUT_DRIFT',
            message: 'The worksheet layout changed while rows were being written; it will be re-planned on retry.',
          },
        };
      }
      populateMutations.push({ type: 'updateRow', worksheetId, worksheetTitle, row: finalRow, cells: insert.cells });
    }
    await service.applyBatchMutations({ spreadsheetId, mutations: populateMutations });
  }

  const structuralChange = insertions.length > 0 || plan.deletes.length > 0;
  return {
    ok: true,
    operation: structuralChange ? 'APPEND' : 'UPDATE',
    insertedRows: insertions.length,
    updatedRows: plan.updates.length + convertedUpdates.length,
    deletedRows: plan.deletes.length,
    unchangedRows: plan.unchangedOwnedRows,
    warnings: generated.warnings,
  };
}
