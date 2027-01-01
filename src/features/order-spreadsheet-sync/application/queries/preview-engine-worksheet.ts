'use server-only';

import type { CellValue } from '@/features/integrations/domain/service-contracts';
import { prisma } from '@/lib/db';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { requireStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import type { SpreadsheetService } from '@/features/integrations/domain/service-contracts';
import { columnIndexToLetter } from '@/features/spreadsheet-automation/domain/column-policy';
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
import { generateWorksheetRows } from '@/features/spreadsheet-automation/domain/row-generator';
import { buildOrderEngineContext } from '../services/order-engine-context';
import { readWorksheetColumns } from '../services/engine-sync';
import { loadOrderAggregate, type OrderSnapshotAggregate } from '../services/order-snapshot';
import { ORDERS_SPREADSHEET_ADAPTER } from '../../domain/orders-adapter';
import type { SpreadsheetCommandDeps } from '../commands/save-destination';

/**
 * Deterministic read-only preview for one draft engine worksheet: the SAME
 * generator, reconciler, and reader the background sync uses, run against a
 * sample order and the LIVE sheet (reads only, never writes). The UI renders
 * the returned rows spreadsheet-like with update / insert / delete / retain
 * annotations and the insertion point.
 */

export type EnginePreviewCell = {
  columnIndex: number;
  letter: string;
  value: CellValue;
  isKey: boolean;
  isMatching: boolean;
  multiline: boolean;
};

export type EnginePreviewRowKind = 'unchanged' | 'update' | 'delete' | 'insert' | 'other' | 'empty';

export type EnginePreviewRow = {
  /** 1-based spreadsheet row number this row occupies in the preview. */
  rowNumber: number;
  kind: EnginePreviewRowKind;
  templateLabel: string | null;
  cells: EnginePreviewCell[];
};

export type EnginePreviewSample = { orderId: string; code: string };

export type EnginePreviewResult = {
  spreadsheetTitle: string;
  worksheetTitle: string;
  columns: Array<{ columnIndex: number; letter: string }>;
  headerCells: EnginePreviewCell[] | null;
  rows: EnginePreviewRow[];
  /** 1-based sheet row where the first new row would be inserted. */
  insertionPointRow: number | null;
  summary: {
    inserts: number;
    updates: number;
    deletes: number;
    unchanged: number;
    conflicts: number;
  };
  warnings: string[];
  conflictMessages: string[];
  samples: EnginePreviewSample[];
  sampleCode: string;
};

const SAMPLE_COUNT = 5;

function isBlankRow(row: WorksheetSnapshotRow, columns: number[]): boolean {
  return columns.every((column) => {
    const cell = row.cells[column] ?? null;
    return cell === null || cell === '';
  });
}

function buildCells(
  values: (CellValue | null)[],
  columns: number[],
  keyColumnIndex: number,
  matchingColumnIndex: number,
): EnginePreviewCell[] {
  return columns.map((column) => {
    const value = values[column] ?? null;
    return {
      columnIndex: column,
      letter: columnIndexToLetter(column),
      value,
      isKey: column === keyColumnIndex,
      isMatching: column === matchingColumnIndex,
      multiline: typeof value === 'string' && value.includes('\n'),
    };
  });
}

export async function previewEngineWorksheet(
  user: SessionUser,
  input: {
    storeId: string;
    connectionId: string;
    spreadsheetId: string;
    worksheetId: number;
    headerRow: number;
    dataStartRow: number;
    matchingColumnIndex: number;
    keyColumnIndex: number;
    rowGeneration: WorksheetRowGeneration;
    sampleOrderId?: string | null;
  },
  deps: SpreadsheetCommandDeps = {},
): Promise<EnginePreviewResult> {
  requireStorePermission(user, input.storeId, 'orders.spreadsheet.manage');

  const planConfig: WorksheetPlanConfig = {
    worksheetId: input.worksheetId,
    worksheetTitle: '',
    headerRow: input.headerRow,
    dataStartRow: input.dataStartRow,
    matchingColumnIndex: input.matchingColumnIndex,
    keyColumnIndex: input.keyColumnIndex,
    rowGeneration: input.rowGeneration,
  };
  const issues = validateWorksheetConfig(planConfig, ORDERS_SPREADSHEET_ADAPTER);
  if (issues.length > 0) {
    throw new ValidationError(issues.join(' '));
  }

  const samples = await prisma.order.findMany({
    where: { storeId: input.storeId },
    orderBy: { createdAt: 'desc' },
    take: SAMPLE_COUNT,
    select: { id: true, code: true },
  });
  if (samples.length === 0) {
    throw new ValidationError('Create an order first — the preview needs a real order to show how rows will look.');
  }
  const sampleId = input.sampleOrderId && samples.some((s) => s.id === input.sampleOrderId) ? input.sampleOrderId : samples[0]!.id;
  const aggregate: OrderSnapshotAggregate | null = await loadOrderAggregate(prisma, sampleId);
  if (!aggregate) throw new NotFoundError('Order');

  const generated = generateWorksheetRows(planConfig, buildOrderEngineContext(aggregate), ORDERS_SPREADSHEET_ADAPTER);
  if (!generated.ok) throw new ValidationError(generated.error);
  const desiredRows = generated.rows;

  const service: SpreadsheetService =
    deps.service ??
    (await (async () => {
      const { getSpreadsheetService } = await import('@/features/integrations/server');
      return getSpreadsheetService(user, { connectionId: input.connectionId, storeId: input.storeId });
    })());
  const metadata = await service.getSpreadsheetMetadata(input.spreadsheetId);
  const worksheet = metadata.worksheets.find((w) => w.sheetId === input.worksheetId);
  if (!worksheet) {
    throw new ValidationError('That worksheet no longer exists in the selected workbook. Choose the worksheets again.');
  }

  const involvedColumns = [...new Set(desiredRows.flatMap((row) => row.cells.map((cell) => cell.columnIndex)))].sort(
    (a, b) => a - b,
  );
  const readColumns = [...new Set([...involvedColumns, input.keyColumnIndex])].sort((a, b) => a - b);
  const allColumns = [...new Set([...readColumns, input.matchingColumnIndex])].sort((a, b) => a - b);
  const maxColumn = allColumns[allColumns.length - 1] ?? 0;
  const columns = allColumns.map((column) => ({ columnIndex: column, letter: columnIndexToLetter(column) }));

  const snapshotRows = await readWorksheetColumns(service, {
    spreadsheetId: input.spreadsheetId,
    worksheetTitle: worksheet.title,
    columns: readColumns,
    dataStartRow: input.dataStartRow,
  });

  // Header row content (read-only, shown as the frozen header of the preview).
  let headerCells: EnginePreviewCell[] | null = null;
  if (input.headerRow > 0) {
    const header = await service.readRange({
      spreadsheetId: input.spreadsheetId,
      range: `'${worksheet.title.replace(/'/g, "''")}'!${columnIndexToLetter(0)}${input.headerRow}:${columnIndexToLetter(maxColumn)}${input.headerRow}`,
    });
    const values = header.values[0] ?? [];
    const dense: (CellValue | null)[] = new Array(maxColumn + 1).fill(null);
    values.forEach((value, index) => {
      dense[index] = value ?? null;
    });
    headerCells = buildCells(dense, allColumns, input.keyColumnIndex, input.matchingColumnIndex);
  }

  // Reconcile span: trailing blanks are display-only and never planned over.
  const reconcileSpan = [...snapshotRows];
  while (reconcileSpan.length > 0 && isBlankRow(reconcileSpan[reconcileSpan.length - 1]!, readColumns)) {
    reconcileSpan.pop();
  }
  const desiredKeys = new Set(desiredRows.map((row) => row.key));
  const reconcileResult = reconcileWorksheetRows({
    sourceRecordId: aggregate.id,
    desiredRows,
    snapshotRows: reconcileSpan,
    keyColumnIndex: input.keyColumnIndex,
    matchingColumnIndex: input.matchingColumnIndex,
  });
  const plan = reconcileResult.ok
    ? reconcileResult.plan
    : { inserts: [], updates: [], deletes: [], conflicts: [], unchangedOwnedRows: 0 };

  const conflictMessages = plan.conflicts.map((conflict) => conflict.message);
  const updateRowsByNumber = new Map(plan.updates.map((update) => [update.rowNumber, update]));

  // Display model: live rows in order (orphans shown as deletes), with
  // planned inserts woven in at their final positions.
  const desiredRowByKey = new Map(desiredRows.map((row) => [row.key, row]));
  const orphanRowNumbers = new Set(plan.deletes.map((deletion) => deletion.rowNumber));
  const rows: EnginePreviewRow[] = [];
  const insertsBySequence = new Map<number, typeof plan.inserts[number][]>();
  for (const insert of plan.inserts) {
    insertsBySequence.set(insert.sequenceIndex, [...(insertsBySequence.get(insert.sequenceIndex) ?? []), insert]);
  }

  let sequenceIndex = 0;
  let nextRowNumber = input.dataStartRow;
  const emitInsertsAt = (target: number) => {
    for (const insert of insertsBySequence.get(target) ?? []) {
      const values: (CellValue | null)[] = new Array(maxColumn + 1).fill(null);
      for (const cell of insert.cells) values[cell.columnIndex] = cell.value;
      rows.push({
        rowNumber: nextRowNumber,
        kind: 'insert',
        templateLabel: insert.templateLabel,
        cells: buildCells(values, allColumns, input.keyColumnIndex, input.matchingColumnIndex),
      });
      nextRowNumber += 1;
    }
  };

  for (const snapshotRow of reconcileSpan) {
    emitInsertsAt(sequenceIndex);
    const keyCell = snapshotRow.cells[input.keyColumnIndex] ?? null;
    const parsed = parseRowKey(keyCell);
    const kind: EnginePreviewRowKind = orphanRowNumbers.has(snapshotRow.rowNumber)
      ? 'delete'
      : updateRowsByNumber.has(snapshotRow.rowNumber)
        ? 'update'
        : parsed && desiredKeys.has(typeof keyCell === 'string' ? keyCell : '')
          ? 'unchanged'
          : isBlankRow(snapshotRow, readColumns)
            ? 'empty'
            : 'other';
    const desired = parsed && typeof keyCell === 'string' ? desiredRowByKey.get(keyCell) : undefined;
    rows.push({
      rowNumber: snapshotRow.rowNumber,
      kind,
      templateLabel: desired?.templateLabel ?? null,
      cells: buildCells(snapshotRow.cells, allColumns, input.keyColumnIndex, input.matchingColumnIndex),
    });
    nextRowNumber = Math.max(nextRowNumber, snapshotRow.rowNumber + 1);
    if (!orphanRowNumbers.has(snapshotRow.rowNumber)) sequenceIndex += 1;
  }
  emitInsertsAt(sequenceIndex);
  while ((insertsBySequence.get(sequenceIndex)?.length ?? 0) > 0) {
    sequenceIndex += 1;
    emitInsertsAt(sequenceIndex);
  }

  const firstInsert = plan.inserts.length > 0
    ? [...plan.inserts].sort((a, b) => a.sequenceIndex - b.sequenceIndex)[0]!
    : null;

  return {
    spreadsheetTitle: metadata.title,
    worksheetTitle: worksheet.title,
    columns,
    headerCells,
    rows,
    insertionPointRow: firstInsert ? input.dataStartRow + firstInsert.sequenceIndex : null,
    summary: {
      inserts: plan.inserts.length,
      updates: plan.updates.length,
      deletes: plan.deletes.length,
      unchanged: plan.unchangedOwnedRows,
      conflicts: plan.conflicts.length,
    },
    warnings: generated.warnings,
    conflictMessages,
    samples: samples.map((sample) => ({ orderId: sample.id, code: sample.code })),
    sampleCode: aggregate.code,
  };
}
