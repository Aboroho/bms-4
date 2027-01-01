import { describe, expect, it } from 'vitest';

import { generateWorksheetRows, type GeneratedRow } from '@/features/spreadsheet-automation/domain/row-generator';
import { generatedRowKey, parseRowKey } from '@/features/spreadsheet-automation/domain/row-identity';
import { reconcileWorksheetRows, type WorksheetSnapshotRow } from '@/features/spreadsheet-automation/domain/reconcile';
import type {
  SpreadsheetModuleAdapter,
  SpreadsheetModuleContext,
} from '@/features/spreadsheet-automation/domain/adapter';
import { validateWorksheetConfig, type WorksheetPlanConfig, type WorksheetRowTemplate } from '@/features/spreadsheet-automation/domain/worksheet-config';

const orderAdapter: SpreadsheetModuleAdapter = {
  moduleId: 'orders',
  moduleName: 'Orders',
  matchingFieldPath: 'order.code',
  fields: [
    {
      path: 'order.code',
      label: 'Order code',
      category: 'Order',
      description: 'The order number.',
      valueType: 'text',
      example: 'ORD-50',
      canBeMatchingKey: true,
    },
    {
      path: 'customer.name',
      label: 'Customer',
      category: 'Customer',
      description: 'Who ordered.',
      valueType: 'text',
      example: 'Ayesha',
    },
    {
      path: 'financial.collectable',
      label: 'Collectable',
      category: 'Financials',
      description: 'Amount to collect.',
      valueType: 'money',
      example: '1250',
    },
  ],
  collections: [
    {
      path: 'order.items',
      label: 'Items',
      description: 'The order lines.',
      alias: 'item',
      itemFields: [
        { path: 'item.sku', label: 'SKU', category: 'Item', description: 'Product code.', valueType: 'text', example: 'TS-02' },
        { path: 'item.quantity', label: 'Quantity', category: 'Item', description: 'Units ordered.', valueType: 'number', example: '3' },
        { path: 'item.name', label: 'Name', category: 'Item', description: 'Product name.', valueType: 'text', example: 'T-shirt' },
      ],
    },
  ],
};

const context: SpreadsheetModuleContext = {
  sourceRecordId: 'ord-50',
  record: { 'order.code': 'ORD-50', 'customer.name': 'Ayesha', 'financial.collectable': 1250 },
  collections: {
    'order.items': [
      { __id: 'li-1', sku: 'TS-02', quantity: 3, name: 'T-shirt M' },
      { __id: 'li-2', sku: 'TS-01', quantity: 1, name: 'Cap' },
    ],
  },
};

function template(overrides: Partial<WorksheetRowTemplate> & { id: string }): WorksheetRowTemplate {
  return { label: overrides.id, source: { kind: 'record' }, unitExpression: null, mappings: [], ...overrides };
}

function config(templates: WorksheetRowTemplate[]): WorksheetPlanConfig {
  return {
    worksheetId: 1002,
    worksheetTitle: 'Dispatch',
    headerRow: 1,
    dataStartRow: 2,
    matchingColumnIndex: 0,
    keyColumnIndex: 5,
    rowGeneration: { mode: templates.length === 1 ? 'CUSTOM' : 'CUSTOM', templates },
  };
}

const recordRowTemplate = template({
  id: 't1',
  mappings: [
    { columnIndex: 0, template: '{{order.code}}' },
    { columnIndex: 1, template: '{{customer.name}}' },
    { columnIndex: 2, template: '{{financial.collectable}}' },
  ],
});

const itemRowTemplate = template({
  id: 't2',
  source: { kind: 'collection', path: 'order.items' },
  mappings: [
    { columnIndex: 0, template: '{{order.code}}' },
    { columnIndex: 1, template: '{{item.sku}}' },
    { columnIndex: 2, template: '{{item.quantity}}' },
  ],
});

const unitRowTemplate = template({
  id: 't3',
  source: { kind: 'collection', path: 'order.items' },
  unitExpression: '{{item.quantity}}',
  mappings: [
    { columnIndex: 0, template: '{{order.code}}' },
    { columnIndex: 1, template: '{{item.sku}}' },
    { columnIndex: 3, template: '{{unit.index}}' },
  ],
});

function cellValue(row: GeneratedRow, columnIndex: number): string | number | boolean | null {
  return row.cells.find((cell) => cell.columnIndex === columnIndex)?.value ?? null;
}

describe('generated row identity', () => {
  it('builds and parses stable keys', () => {
    const key = generatedRowKey({ sourceRecordId: 'ord-50', templateId: 't2', scope: { kind: 'item', itemId: 'li-1' } });
    expect(key).toBe('bms1|ord-50|t2|i:li-1');
    expect(parseRowKey(key)).toEqual({
      sourceRecordId: 'ord-50',
      templateId: 't2',
      scope: { kind: 'item', itemId: 'li-1' },
    });
  });

  it('round-trips unit keys', () => {
    const key = generatedRowKey({ sourceRecordId: 'ord-51', templateId: 't3', scope: { kind: 'unit', itemId: 'li-7', unitIndex: 2 } });
    expect(parseRowKey(key)?.scope).toEqual({ kind: 'unit', itemId: 'li-7', unitIndex: 2 });
  });

  it('never treats arbitrary cell content as a key', () => {
    expect(parseRowKey('=SUM(A1:A2)')).toBeNull();
    expect(parseRowKey('ORD-50')).toBeNull();
    expect(parseRowKey('bms1|ord-50|t2|z:oops')).toBeNull();
    expect(parseRowKey('bms1|ord-50|t2')).toBeNull();
    expect(parseRowKey('')).toBeNull();
    expect(parseRowKey(null)).toBeNull();
    expect(parseRowKey(42)).toBeNull();
  });

  it('keys are literal-safe cells', () => {
    const key = generatedRowKey({ sourceRecordId: 'ord-50', templateId: 't1', scope: { kind: 'record' } });
    expect(key.startsWith('=')).toBe(false);
  });
});

describe('row generation modes', () => {
  it('mode A — one row per record keeps native value types', () => {
    const result = generateWorksheetRows(config([recordRowTemplate]), context, orderAdapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    const row = result.rows[0]!;
    expect(row.key).toBe('bms1|ord-50|t1|o');
    expect(cellValue(row, 0)).toBe('ORD-50');
    expect(cellValue(row, 1)).toBe('Ayesha');
    expect(cellValue(row, 2)).toBe(1250);
  });

  it('mode B — one row per item repeats order fields into every row', () => {
    const result = generateWorksheetRows(config([itemRowTemplate]), context, orderAdapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]!.key).toBe('bms1|ord-50|t2|i:li-1');
    expect(result.rows[1]!.key).toBe('bms1|ord-50|t2|i:li-2');
    for (const row of result.rows) {
      expect(cellValue(row, 0)).toBe('ORD-50');
    }
    expect(cellValue(result.rows[0]!, 1)).toBe('TS-02');
    expect(cellValue(result.rows[0]!, 2)).toBe(3);
    expect(cellValue(result.rows[1]!, 1)).toBe('TS-01');
  });

  it('mode C — one row per unit expands quantities with unit context', () => {
    const result = generateWorksheetRows(config([unitRowTemplate]), context, orderAdapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(4);
    expect(result.rows.map((row) => row.scope)).toEqual([
      { kind: 'unit', itemId: 'li-1', unitIndex: 0 },
      { kind: 'unit', itemId: 'li-1', unitIndex: 1 },
      { kind: 'unit', itemId: 'li-1', unitIndex: 2 },
      { kind: 'unit', itemId: 'li-2', unitIndex: 0 },
    ]);
    expect(cellValue(result.rows[2]!, 3)).toBe(3); // {{unit.index}} is 1-based
    expect(cellValue(result.rows[0]!, 1)).toBe('TS-02');
    expect(cellValue(result.rows[3]!, 1)).toBe('TS-01');
  });

  it('mode D — custom groups run templates in order (summary + per-item rows)', () => {
    const result = generateWorksheetRows(config([recordRowTemplate, itemRowTemplate]), context, orderAdapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows.map((row) => row.templateId)).toEqual(['t1', 't2', 't2']);
    expect(result.rows.map((row) => row.key)).toEqual([
      'bms1|ord-50|t1|o',
      'bms1|ord-50|t2|i:li-1',
      'bms1|ord-50|t2|i:li-2',
    ]);
  });

  it('is deterministic — the same context always yields the same rows', () => {
    const first = generateWorksheetRows(config([recordRowTemplate, unitRowTemplate]), context, orderAdapter);
    const second = generateWorksheetRows(config([recordRowTemplate, unitRowTemplate]), context, orderAdapter);
    expect(first).toEqual(second);
  });

  it('zero quantities generate no rows', () => {
    const zeroContext: SpreadsheetModuleContext = {
      ...context,
      collections: {
        'order.items': [
          { __id: 'li-1', sku: 'TS-02', quantity: 0, name: 'T-shirt' },
          { __id: 'li-2', sku: 'TS-01', quantity: 1, name: 'Cap' },
        ],
      },
    };
    const result = generateWorksheetRows(config([unitRowTemplate]), zeroContext, orderAdapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.scope).toEqual({ kind: 'unit', itemId: 'li-2', unitIndex: 0 });
  });

  it('absurd quantities clamp to the per-item limit with a warning', () => {
    const hugeContext: SpreadsheetModuleContext = {
      ...context,
      collections: { 'order.items': [{ __id: 'li-1', sku: 'TS-02', quantity: 9999, name: 'Bulk' }] },
    };
    const result = generateWorksheetRows(config([unitRowTemplate]), hugeContext, orderAdapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(200);
    expect(result.warnings.join(' ')).toMatch(/200-rows-per-item limit/);
  });

  it('empty collections warn instead of failing', () => {
    const result = generateWorksheetRows(config([itemRowTemplate]), { ...context, collections: {} }, orderAdapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(0);
    expect(result.warnings.join(' ')).toMatch(/empty/);
  });

  it('non-numeric quantities fail with a located message', () => {
    const badContext: SpreadsheetModuleContext = {
      ...context,
      collections: { 'order.items': [{ __id: 'li-1', sku: 'TS-02', quantity: 'three', name: 'X' }] },
    };
    const result = generateWorksheetRows(config([unitRowTemplate]), badContext, orderAdapter);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/quantity must be a number/);
  });
});

describe('worksheet config validation', () => {
  const validConfig = config([recordRowTemplate]);

  it('accepts a valid record configuration', () => {
    expect(validateWorksheetConfig(validConfig, orderAdapter)).toEqual([]);
  });

  it('accepts item and unit templates', () => {
    expect(validateWorksheetConfig(config([itemRowTemplate]), orderAdapter)).toEqual([]);
    expect(validateWorksheetConfig(config([unitRowTemplate]), orderAdapter)).toEqual([]);
  });

  it('requires the matching column to contain exactly the matching field', () => {
    const wrong = config([
      template({
        id: 't1',
        mappings: [
          { columnIndex: 0, template: '{{customer.name}}' },
        ],
      }),
    ]);
    expect(validateWorksheetConfig(wrong, orderAdapter).join(' ')).toMatch(/matching column/);
    const mixed = config([
      template({
        id: 't1',
        mappings: [
          { columnIndex: 0, template: '{{order.code}} {{customer.name}}' },
        ],
      }),
    ]);
    expect(validateWorksheetConfig(mixed, orderAdapter).join(' ')).toMatch(/exactly \{\{order.code\}\}/);
    const missing = config([
      template({
        id: 't1',
        mappings: [{ columnIndex: 1, template: '{{customer.name}}' }],
      }),
    ]);
    expect(validateWorksheetConfig(missing, orderAdapter).join(' ')).toMatch(/must map the matching column/);
  });

  it('rejects unknown fields and functions', () => {
    const unknown = config([
      template({
        id: 't1',
        mappings: [
          { columnIndex: 0, template: '{{order.code}}' },
          { columnIndex: 1, template: '{{courier.tracking}}' },
        ],
      }),
    ]);
    expect(validateWorksheetConfig(unknown, orderAdapter).join(' ')).toMatch(/courier\.tracking/);
    const badFn = config([
      template({
        id: 't1',
        mappings: [
          { columnIndex: 0, template: '{{order.code}}' },
          { columnIndex: 1, template: '{{eval something}}' },
        ],
      }),
    ]);
    expect(validateWorksheetConfig(badFn, orderAdapter).join(' ')).not.toBe('');
  });

  it('rejects item fields outside a loop context', () => {
    const outside = config([
      template({
        id: 't1',
        mappings: [
          { columnIndex: 0, template: '{{order.code}}' },
          { columnIndex: 1, template: '{{item.sku}}' },
        ],
      }),
    ]);
    expect(validateWorksheetConfig(outside, orderAdapter).join(' ')).toMatch(/each/);
  });

  it('rejects duplicate columns and empty mappings', () => {
    const duplicated = config([
      template({
        id: 't1',
        mappings: [
          { columnIndex: 0, template: '{{order.code}}' },
          { columnIndex: 1, template: '{{customer.name}}' },
          { columnIndex: 1, template: '{{order.code}}' },
        ],
      }),
    ]);
    expect(validateWorksheetConfig(duplicated, orderAdapter).join(' ')).toMatch(/more than once/);
    const empty = config([
      template({
        id: 't1',
        mappings: [
          { columnIndex: 0, template: '{{order.code}}' },
          { columnIndex: 1, template: '   ' },
        ],
      }),
    ]);
    expect(validateWorksheetConfig(empty, orderAdapter).join(' ')).toMatch(/no mapping/);
  });

  it('guards the header row and requires sane row geometry', () => {
    expect(
      validateWorksheetConfig({ ...validConfig, dataStartRow: 1, headerRow: 1 }, orderAdapter).join(' '),
    ).toMatch(/below the header row/);
    expect(
      validateWorksheetConfig({ ...validConfig, dataStartRow: 0 }, orderAdapter).join(' '),
    ).toMatch(/first data row/);
    expect(
      validateWorksheetConfig({ ...validConfig, matchingColumnIndex: -1 }, orderAdapter).join(' '),
    ).toMatch(/matching column/);
  });

  it('validates unit expressions in the collection scope', () => {
    const badUnit = config([
      template({
        id: 't3',
        source: { kind: 'collection', path: 'order.items' },
        unitExpression: '{{order.code + 1}}',
        mappings: [{ columnIndex: 0, template: '{{order.code}}' }],
      }),
    ]);
    // order.code + 1 is syntactically fine; a truly invalid one must fail.
    expect(validateWorksheetConfig(badUnit, orderAdapter)).toEqual([]);
    const worseUnit = config([
      template({
        id: 't3',
        source: { kind: 'collection', path: 'order.items' },
        unitExpression: '{{item.nope}}',
        mappings: [{ columnIndex: 0, template: '{{order.code}}' }],
      }),
    ]);
    expect(validateWorksheetConfig(worseUnit, orderAdapter).join(' ')).toMatch(/item\.nope/);
    const recordUnit = config([
      template({
        id: 't4',
        unitExpression: '{{financial.collectable}}',
        mappings: [{ columnIndex: 0, template: '{{order.code}}' }],
      }),
    ]);
    expect(validateWorksheetConfig(recordUnit, orderAdapter).join(' ')).toMatch(/not backed by a list/);
  });

  it('rejects unknown collection sources and duplicate template identities', () => {
    expect(
      validateWorksheetConfig(
        config([template({ id: 't1', source: { kind: 'collection', path: 'order.boxes' }, mappings: [{ columnIndex: 0, template: '{{order.code}}' }] })]),
        orderAdapter,
      ).join(' '),
    ).toMatch(/does not offer/);
    expect(
      validateWorksheetConfig(
        config([recordRowTemplate, { ...recordRowTemplate, label: 'Copy' }]),
        orderAdapter,
      ).join(' '),
    ).toMatch(/share the identity/);
  });
});

describe('reconciliation', () => {
  const desired = (rows: GeneratedRow[]) => rows;

  function snapshot(rowNumber: number, cells: Record<number, string | number | null>): WorksheetSnapshotRow {
    const max = Math.max(5, ...Object.keys(cells).map(Number));
    const dense: (string | number | null)[] = new Array(max + 1).fill(null);
    for (const [column, value] of Object.entries(cells)) dense[Number(column)] = value;
    return { rowNumber, cells: dense };
  }

  const freshDesired = () => {
    const result = generateWorksheetRows(config([itemRowTemplate]), context, orderAdapter);
    if (!result.ok) throw new Error(result.error);
    return result.rows;
  };

  it('plans inserts for a fresh worksheet, keys included, in order', () => {
    const result = reconcileWorksheetRows({
      sourceRecordId: 'ord-50',
      desiredRows: desired(freshDesired()),
      snapshotRows: [],
      keyColumnIndex: 5,
      matchingColumnIndex: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.updates).toHaveLength(0);
    expect(result.plan.deletes).toHaveLength(0);
    expect(result.plan.conflicts).toHaveLength(0);
    expect(result.plan.inserts.map((insert) => insert.sequenceIndex)).toEqual([0, 1]);
    expect(result.plan.inserts[0]!.cells).toContainEqual({ columnIndex: 5, value: 'bms1|ord-50|t2|i:li-1' });
    expect(result.plan.inserts[0]!.cells).toContainEqual({ columnIndex: 0, value: 'ORD-50' });
  });

  it('does nothing when the sheet already matches (idempotent retries)', () => {
    const rows = freshDesired();
    const snapshotRows: WorksheetSnapshotRow[] = rows.map((row, index) => ({
      rowNumber: index + 2,
      cells: [cellValue(row, 0), cellValue(row, 1), cellValue(row, 2), null, null, row.key],
    }));
    const result = reconcileWorksheetRows({
      sourceRecordId: 'ord-50',
      desiredRows: rows,
      snapshotRows,
      keyColumnIndex: 5,
      matchingColumnIndex: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.inserts).toHaveLength(0);
    expect(result.plan.updates).toHaveLength(0);
    expect(result.plan.deletes).toHaveLength(0);
    expect(result.plan.unchangedOwnedRows).toBe(2);
  });

  it('lands a new item row between our block and the next order block', () => {
    const base = freshDesired();
    const thirdItem = generateWorksheetRows(
      config([itemRowTemplate]),
      {
        ...context,
        collections: {
          'order.items': [
            ...context.collections['order.items']!,
            { __id: 'li-3', 'item.sku': 'TS-03', 'item.quantity': 2, 'item.name': 'Hoodie' },
          ],
        },
      },
      orderAdapter,
    );
    if (!thirdItem.ok) throw new Error(thirdItem.error);
    // Rows of the NEXT order sit right below our block — owned by ord-51.
    const snapshotRows: WorksheetSnapshotRow[] = [
      snapshot(2, { 0: 'ORD-50', 1: 'TS-02', 2: 3, 5: base[0]!.key }),
      snapshot(3, { 0: 'ORD-50', 1: 'TS-01', 2: 1, 5: base[1]!.key }),
      snapshot(4, { 0: 'ORD-51', 1: 'TS-09', 2: 4, 5: 'bms1|ord-51|t2|i:li-9' }),
    ];
    const result = reconcileWorksheetRows({
      sourceRecordId: 'ord-50',
      desiredRows: thirdItem.rows,
      snapshotRows,
      keyColumnIndex: 5,
      matchingColumnIndex: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.inserts).toHaveLength(1);
    expect(result.plan.inserts[0]!.key).toBe('bms1|ord-50|t2|i:li-3');
    expect(result.plan.inserts[0]!.sequenceIndex).toBe(2); // between ORD-50 block and ORD-51 row
    expect(result.plan.deletes).toHaveLength(0);
    expect(result.plan.conflicts).toHaveLength(0);
  });

  it('updates owned rows in place when item data changes', () => {
    const rows = freshDesired();
    const snapshotRows: WorksheetSnapshotRow[] = [
      snapshot(2, { 0: 'ORD-50', 1: 'TS-02', 2: 3, 5: rows[0]!.key }),
      snapshot(3, { 0: 'ORD-50', 1: 'TS-01-OLD', 2: 1, 5: rows[1]!.key }),
    ];
    const result = reconcileWorksheetRows({
      sourceRecordId: 'ord-50',
      desiredRows: rows,
      snapshotRows,
      keyColumnIndex: 5,
      matchingColumnIndex: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.updates).toHaveLength(1);
    expect(result.plan.updates[0]!.rowNumber).toBe(3);
    expect(result.plan.updates[0]!.cells).toEqual([{ columnIndex: 1, value: 'TS-01' }]);
  });

  it('treats empty-string cells as equal to empty desired values', () => {
    const emptyNameContext: SpreadsheetModuleContext = {
      ...context,
      record: { ...context.record, 'customer.name': '' },
    };
    const emptyResult = generateWorksheetRows(config([recordRowTemplate]), emptyNameContext, orderAdapter);
    if (!emptyResult.ok) throw new Error(emptyResult.error);
    const row = emptyResult.rows[0]!; // cells: 'ORD-50', null (from ''), 1250
    const result = reconcileWorksheetRows({
      sourceRecordId: 'ord-50',
      desiredRows: [row],
      snapshotRows: [snapshot(2, { 0: 'ORD-50', 1: '', 2: 1250, 5: row.key })],
      keyColumnIndex: 5,
      matchingColumnIndex: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.updates).toHaveLength(0);
    expect(result.plan.unchangedOwnedRows).toBe(1);
  });

  it('deletes only provably owned rows when items are removed', () => {
    const rows = freshDesired();
    const removedKey = generatedRowKey({ sourceRecordId: 'ord-50', templateId: 't2', scope: { kind: 'item', itemId: 'li-9' } });
    const snapshotRows: WorksheetSnapshotRow[] = [
      snapshot(2, { 0: 'ORD-50', 1: 'TS-02', 2: 3, 5: rows[0]!.key }),
      snapshot(3, { 0: 'ORD-50', 1: 'TS-09', 2: 1, 5: removedKey }),
      snapshot(4, { 0: 'ORD-51', 1: 'TS-09', 2: 1, 5: 'bms1|ord-51|t2|i:li-9' }),
    ];
    const result = reconcileWorksheetRows({
      sourceRecordId: 'ord-50',
      desiredRows: rows,
      snapshotRows,
      keyColumnIndex: 5,
      matchingColumnIndex: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.deletes).toHaveLength(1);
    expect(result.plan.deletes[0]!.key).toBe(removedKey);
    expect(result.plan.deletes[0]!.rowNumber).toBe(3); // ord-51 row (row 4) untouched below
  });

  it('reports a conflict instead of touching an unowned row that shows our matching value', () => {
    const rows = freshDesired();
    const snapshotRows: WorksheetSnapshotRow[] = [
      snapshot(2, { 0: 'ORD-50', 1: 'TS-02', 2: 3 }), // no key: manual row
    ];
    const result = reconcileWorksheetRows({
      sourceRecordId: 'ord-50',
      desiredRows: rows,
      snapshotRows,
      keyColumnIndex: 5,
      matchingColumnIndex: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.conflicts).toHaveLength(1);
    expect(result.plan.conflicts[0]!.kind).toBe('unowned-matching-value');
    expect(result.plan.inserts.every((insert) => insert.sequenceIndex !== 0)).toBe(true);
  });

  it('reports duplicate owned keys as a conflict', () => {
    const rows = freshDesired();
    const snapshotRows: WorksheetSnapshotRow[] = [
      snapshot(2, { 0: 'ORD-50', 1: 'TS-02', 2: 3, 5: rows[0]!.key }),
      snapshot(3, { 0: 'ORD-50', 1: 'TS-02', 2: 3, 5: rows[0]!.key }),
    ];
    const result = reconcileWorksheetRows({
      sourceRecordId: 'ord-50',
      desiredRows: rows,
      snapshotRows,
      keyColumnIndex: 5,
      matchingColumnIndex: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.conflicts).toHaveLength(1);
    expect(result.plan.conflicts[0]!.kind).toBe('duplicate-owned-key');
  });

  it('inserts missing rows above the existing block when the block start is missing', () => {
    const rows = freshDesired();
    const snapshotRows: WorksheetSnapshotRow[] = [
      snapshot(2, { 0: 'ORD-50', 1: 'TS-01', 2: 1, 5: rows[1]!.key }), // first desired row missing
    ];
    const result = reconcileWorksheetRows({
      sourceRecordId: 'ord-50',
      desiredRows: rows,
      snapshotRows,
      keyColumnIndex: 5,
      matchingColumnIndex: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.inserts).toHaveLength(1);
    expect(result.plan.inserts[0]!.sequenceIndex).toBe(0);
  });
});
