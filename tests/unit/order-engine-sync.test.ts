import { describe, expect, it } from 'vitest';

import {
  syncDestinationWithEngine,
  parseEngineRowGeneration,
  type EngineDestinationRuntimeConfig,
} from '@/features/order-spreadsheet-sync/application/services/engine-sync';
import type { OrderSnapshotAggregate } from '@/features/order-spreadsheet-sync/application/services/order-snapshot';
import type {
  CellValue,
  SpreadsheetBatchMutation,
  SpreadsheetRangeResult,
  SpreadsheetRowDeletion,
  SpreadsheetRowInsertion,
  SpreadsheetService,
} from '@/features/integrations/domain/service-contracts';

/**
 * The engine-managed destination sync against an in-memory spreadsheet:
 * desired rows are generated from the order snapshot, reconciled by the
 * hidden key column, and applied as batched provider calls — inserts land
 * between blocks, deletes only remove provably owned rows, and crashed runs
 * (insert-without-populate, values-without-key) recover idempotently.
 */

function parseRange(range: string): { title: string; col: number; row: number } {
  const match = /'(.+)'!([A-Z]+)(\d+):([A-Z]+)/.exec(range);
  if (!match) throw new Error(`Unparseable range: ${range}`);
  const letters = match[2]!;
  let col = 0;
  for (const ch of letters) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { title: match[1]!.replace(/''/g, "'"), col: col - 1, row: Number(match[3]) };
}

type RecordedOp = { op: string; detail?: unknown };

class FakeSheet implements SpreadsheetService {
  ops: RecordedOp[] = [];
  grids = new Map<string, CellValue[][]>();
  /** When set, reads AFTER the first insertRows observe a sheet shifted up one row (layout drift). */
  simulateLayoutDrift = false;
  private driftArmed = false;

  constructor(
    private titleBySheetId: Map<number, string>,
    seedRows: CellValue[][] = [],
    private title = 'Dispatch',
  ) {
    this.grids.set(title, seedRows.map((row) => [...row]));
  }

  grid(): CellValue[][] {
    return this.grids.get(this.title)!;
  }

  private rows(title: string): CellValue[][] {
    let grid = this.grids.get(title);
    if (!grid) {
      grid = [];
      this.grids.set(title, grid);
    }
    return grid;
  }

  async readRanges(request: { spreadsheetId: string; ranges: string[] }): Promise<SpreadsheetRangeResult[]> {
    this.ops.push({ op: 'readRanges' });
    const out: SpreadsheetRangeResult[] = [];
    for (const range of request.ranges) {
      const { title, col, row } = parseRange(range);
      const grid = this.rows(title);
      const values: CellValue[][] = [];
      for (let r = row - 1; r < grid.length; r += 1) values.push([grid[r]?.[col] ?? null]);
      // Simulated concurrent writer: after our insert landed, another writer
      // removed a row above the data, shifting the sheet up.
      if (this.driftArmed) values.shift();
      out.push({ range, values });
    }
    return out;
  }

  async readRange(request: { spreadsheetId: string; range: string }): Promise<SpreadsheetRangeResult> {
    const [first] = await this.readRanges({ spreadsheetId: request.spreadsheetId, ranges: [request.range] });
    return first!;
  }

  async applyBatchMutations(request: { spreadsheetId: string; mutations: SpreadsheetBatchMutation[] }): Promise<void> {
    this.ops.push({ op: 'applyBatchMutations', detail: request.mutations.map((m) => m.type) });
    for (const mutation of request.mutations) {
      if (mutation.type === 'updateRow') {
        const grid = this.rows(mutation.worksheetTitle);
        const target = mutation.row - 1;
        while (grid.length <= target) grid.push([]);
        for (const cell of mutation.cells) grid[target]![cell.columnIndex] = cell.value;
        const dense = Math.max(...mutation.cells.map((cell) => cell.columnIndex));
        for (let i = 0; i <= dense; i += 1) {
          if (grid[target]![i] === undefined) grid[target]![i] = null;
        }
      } else {
        const grid = this.rows(mutation.worksheetTitle);
        grid.push([...mutation.values]);
      }
    }
  }

  async insertRows(request: { spreadsheetId: string; insertions: SpreadsheetRowInsertion[] }): Promise<void> {
    this.ops.push({ op: 'insertRows', detail: [...request.insertions] });
    if (this.simulateLayoutDrift) this.driftArmed = true;
    for (const insertion of request.insertions) {
      const title = this.titleBySheetId.get(insertion.worksheetId);
      if (!title) throw new Error(`Unknown worksheet ${insertion.worksheetId}`);
      const grid = this.rows(title);
      grid.splice(insertion.startRowIndex, 0, ...Array.from({ length: insertion.rowCount }, () => []));
    }
  }

  async deleteRows(request: { spreadsheetId: string; deletions: SpreadsheetRowDeletion[] }): Promise<void> {
    this.ops.push({ op: 'deleteRows', detail: [...request.deletions] });
    for (const deletion of request.deletions) {
      const title = this.titleBySheetId.get(deletion.worksheetId);
      if (!title) throw new Error(`Unknown worksheet ${deletion.worksheetId}`);
      this.rows(title).splice(deletion.rowIndex, deletion.rowCount);
    }
  }

  async listWorksheets() {
    return [];
  }
  async getSpreadsheetMetadata() {
    return { spreadsheetId: 'sheet-1', title: 'WB', worksheets: [] };
  }
  async listSpreadsheets() {
    return { spreadsheets: [], nextPageToken: null, incomplete: false };
  }
  async createSpreadsheet(): Promise<never> {
    throw new Error('not implemented');
  }
  async writeRange(): Promise<void> {}
  async appendRows(): Promise<void> {}
  async clearRange(): Promise<void> {}
  async exportSpreadsheet(): Promise<never> {
    throw new Error('not implemented');
  }
}

function line(overrides: Partial<{
  id: string;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
  status: string;
}> = {}) {
  return {
    id: 'line-1',
    productTitle: 'Leather Bag',
    variantLabel: null,
    sku: 'BAG-001',
    quantity: 2,
    unitPrice: '1500.00',
    lineTotal: '3000.00',
    status: 'PENDING',
    productCostSnapshot: '600.00',
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function orderWith(lines: ReturnType<typeof line>[]) {
  return {
    id: 'order-1',
    code: 'ORD-1001',
    channel: 'WEBSITE',
    orderDate: new Date('2026-01-01T00:00:00.000Z'),
    holdUntil: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    dispatchedAt: null,
    status: 'PENDING',
    courierStatus: 'NOT_BOOKED',
    settlementStatus: 'UNSETTLED',
    version: 1,
    cancelReason: null,
    internalNote: null,
    courierNote: null,
    customerName: 'Rahim',
    customerPhone: '01712345678',
    customerAltPhone: null,
    deliveryAddress: '12/A Road',
    deliveryDistrict: 'Dhaka',
    deliveryUpazila: null,
    deliveryNote: null,
    grossAmount: '3860.00',
    lineDiscountTotal: '0.00',
    orderDiscountAmount: null,
    deliveryCharge: '60.00',
    storeId: 'store-1',
    store: { name: 'Main', code: 'MAIN' },
    collectable: null,
    consignment: null,
    labels: [],
    lines,
    collections: [],
    charges: [],
    refunds: [],
    exchangeLinks: [],
  } as unknown as OrderSnapshotAggregate;
}

const order = orderWith([
  line(),
  line({ id: 'line-2', productTitle: 'Canvas Tote', sku: 'TOTE-001', quantity: 1, unitPrice: '800.00', lineTotal: '800.00' }),
]);

const CONFIG: EngineDestinationRuntimeConfig = {
  worksheetId: 42,
  worksheetTitle: 'Dispatch',
  headerRow: 1,
  dataStartRow: 2,
  matchingColumnIndex: 0,
  keyColumnIndex: 5,
  rowGeneration: {
    mode: 'ITEMS',
    templates: [
      {
        id: 'tItems',
        label: 'One row per item',
        source: { kind: 'collection', path: 'order.items' },
        unitExpression: null,
        mappings: [
          { columnIndex: 0, template: '{{order.code}}' },
          { columnIndex: 1, template: '{{item.sku}}' },
          { columnIndex: 2, template: '{{item.quantity}}' },
        ],
      },
    ],
  },
};

const KEY1 = 'bms1|order-1|tItems|i:line-1';
const KEY2 = 'bms1|order-1|tItems|i:line-2';

function opKinds(fake: FakeSheet): string[] {
  return fake.ops.map((entry) => entry.op);
}

describe('engine destination sync', () => {
  it('plans nothing when the sheet already matches (idempotent retry)', async () => {
    const fake = new FakeSheet(new Map([[42, 'Dispatch']]), [
      ['Code', 'SKU', 'Qty', null, null, 'Key'],
      ['ORD-1001', 'BAG-001', 2, null, null, KEY1],
      ['ORD-1001', 'TOTE-001', 1, null, null, KEY2],
    ]);
    const outcome = await syncDestinationWithEngine({ service: fake, spreadsheetId: 'sheet-1', destination: CONFIG, aggregate: order });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.insertedRows).toBe(0);
      expect(outcome.updatedRows).toBe(0);
      expect(outcome.deletedRows).toBe(0);
      expect(outcome.unchangedRows).toBe(2);
    }
    expect(opKinds(fake)).toEqual(['readRanges']);
  });

  it('inserts a new item row between the order block and the next order block', async () => {
    const thirdItem = orderWith([
      line(),
      line({ id: 'line-2', productTitle: 'Canvas Tote', sku: 'TOTE-001', quantity: 1, unitPrice: '800.00', lineTotal: '800.00' }),
      line({ id: 'line-3', productTitle: 'Hoodie', sku: 'HOOD-9', quantity: 4, unitPrice: '900.00', lineTotal: '3600.00' }),
    ]);
    const fake = new FakeSheet(new Map([[42, 'Dispatch']]), [
      ['Code', 'SKU', 'Qty', null, null, 'Key'],
      ['ORD-1001', 'BAG-001', 2, null, null, KEY1],
      ['ORD-1001', 'TOTE-001', 1, null, null, KEY2],
      ['ORD-1002', 'OTHER-1', 1, null, null, 'bms1|order-2|tItems|i:li-9'],
    ]);
    const outcome = await syncDestinationWithEngine({ service: fake, spreadsheetId: 'sheet-1', destination: CONFIG, aggregate: thirdItem });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.insertedRows).toBe(1);
      expect(outcome.operation).toBe('APPEND');
    }
    // One insert at grid index 3 (0-based) = sheet row 4 — right below our
    // block, above the next order's row.
    const insertOp = fake.ops.find((entry) => entry.op === 'insertRows')!;
    expect(insertOp.detail).toEqual([{ worksheetId: 42, startRowIndex: 3, rowCount: 1 }]);
    expect(fake.grid()).toHaveLength(5);
    expect(fake.grid()[3]).toEqual(['ORD-1001', 'HOOD-9', 4, null, null, 'bms1|order-1|tItems|i:line-3']);
    // The next order's row moved down and is untouched.
    expect(fake.grid()[4]).toEqual(['ORD-1002', 'OTHER-1', 1, null, null, 'bms1|order-2|tItems|i:li-9']);
    expect(fake.ops.filter((entry) => entry.op === 'deleteRows')).toHaveLength(0);
  });

  it('updates only changed cells of owned rows', async () => {
    const changed = orderWith([line({ sku: 'BAG-001-NEW' }), line({ id: 'line-2', productTitle: 'Canvas Tote', sku: 'TOTE-001', quantity: 1, unitPrice: '800.00', lineTotal: '800.00' })]);
    const fake = new FakeSheet(new Map([[42, 'Dispatch']]), [
      ['Code', 'SKU', 'Qty', null, null, 'Key'],
      ['ORD-1001', 'BAG-001', 2, null, null, KEY1],
      ['ORD-1001', 'TOTE-001', 1, null, null, KEY2],
    ]);
    const outcome = await syncDestinationWithEngine({ service: fake, spreadsheetId: 'sheet-1', destination: CONFIG, aggregate: changed });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.updatedRows).toBe(1);
    const apply = fake.ops.filter((entry) => entry.op === 'applyBatchMutations');
    expect(apply).toHaveLength(1);
    const mutations = apply[0]!.detail as string[];
    expect(mutations).toEqual(['updateRow']);
    expect(fake.grid()[1]![1]).toBe('BAG-001-NEW');
  });

  it('deletes only provably owned rows when items are removed', async () => {
    const removed = orderWith([line()]);
    const fake = new FakeSheet(new Map([[42, 'Dispatch']]), [
      ['Code', 'SKU', 'Qty', null, null, 'Key'],
      ['ORD-1001', 'BAG-001', 2, null, null, KEY1],
      ['ORD-1001', 'TOTE-001', 1, null, null, KEY2],
      ['ORD-1002', 'OTHER-1', 1, null, null, 'bms1|order-2|tItems|i:li-9'],
    ]);
    const outcome = await syncDestinationWithEngine({ service: fake, spreadsheetId: 'sheet-1', destination: CONFIG, aggregate: removed });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.deletedRows).toBe(1);
      expect(outcome.operation).toBe('APPEND');
    }
    const deleteOp = fake.ops.find((entry) => entry.op === 'deleteRows')!;
    // Descending deletes with pre-operation row numbers: sheet row 3 = index 2.
    expect(deleteOp.detail).toEqual([{ worksheetId: 42, rowIndex: 2, rowCount: 1 }]);
    expect(fake.grid()).toHaveLength(3);
    expect(fake.grid()[2]).toEqual(['ORD-1002', 'OTHER-1', 1, null, null, 'bms1|order-2|tItems|i:li-9']);
  });

  it('reports a conflict and writes nothing for an unowned row showing our matching value', async () => {
    const fake = new FakeSheet(new Map([[42, 'Dispatch']]), [
      ['Code', 'SKU', 'Qty', null, null, 'Key'],
      ['ORD-1001', 'BAG-001', 2], // manual row, no key
    ]);
    const outcome = await syncDestinationWithEngine({ service: fake, spreadsheetId: 'sheet-1', destination: CONFIG, aggregate: order });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.kind).toBe('CONFLICT');
      expect(outcome.error.code).toBe('UNOWNED_MATCHING_ROW');
    }
    expect(opKinds(fake)).toEqual(['readRanges']);
    expect(fake.grid()).toEqual([['Code', 'SKU', 'Qty', null, null, 'Key'], ['ORD-1001', 'BAG-001', 2]]);
  });

  it('recovers a crashed run: rows inserted but never populated are filled, not duplicated', async () => {
    // After the crash: row 2 fully written and keyed, rows 3 and 4 are the
    // inserted blanks (the populate batch never ran).
    const fake = new FakeSheet(new Map([[42, 'Dispatch']]), [
      ['Code', 'SKU', 'Qty', null, null, 'Key'],
      ['ORD-1001', 'BAG-001', 2, null, null, KEY1],
      [],
      [],
    ]);
    const outcome = await syncDestinationWithEngine({ service: fake, spreadsheetId: 'sheet-1', destination: CONFIG, aggregate: order });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      // Both missing rows adopted the existing blank grid rows.
      expect(outcome.insertedRows).toBe(0);
      expect(outcome.operation).toBe('UPDATE');
    }
    expect(opKinds(fake)).not.toContain('insertRows');
    expect(fake.grid()).toEqual([
      ['Code', 'SKU', 'Qty', null, null, 'Key'],
      ['ORD-1001', 'BAG-001', 2, null, null, KEY1],
      ['ORD-1001', 'TOTE-001', 1, null, null, KEY2],
      [],
    ]);
  });
  it('reports a conflict when content matches but the key is missing (ambiguous ownership)', async () => {
    // Content that equals our desired rows but carries no key cannot be
    // proven ours (a manual copy, or a key cell someone cleared). BMS must
    // not adopt it silently.
    const fake = new FakeSheet(new Map([[42, 'Dispatch']]), [
      ['Code', 'SKU', 'Qty', null, null, 'Key'],
      ['ORD-1001', 'BAG-001', 2, null, null, null],
      ['ORD-1001', 'TOTE-001', 1, null, null, null],
    ]);
    const outcome = await syncDestinationWithEngine({ service: fake, spreadsheetId: 'sheet-1', destination: CONFIG, aggregate: order });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.kind).toBe('CONFLICT');
      expect(outcome.error.code).toBe('UNOWNED_MATCHING_ROW');
    }
    expect(opKinds(fake)).toEqual(['readRanges']);
    expect(fake.grid()[1]).toEqual(['ORD-1001', 'BAG-001', 2, null, null, null]);
  });

  it('fails retryably instead of double-inserting when the sheet moved under us', async () => {
    const fake = new FakeSheet(new Map([[42, 'Dispatch']]), [
      ['Code', 'SKU', 'Qty', null, null, 'Key'],
      ['ORD-1001', 'BAG-001', 2, null, null, KEY1],
      ['ORD-1001', 'TOTE-001', 1, null, null, KEY2],
      ['ORD-1002', 'OTHER-1', 1, null, null, 'bms1|order-2|tItems|i:li-9'],
    ]);
    fake.simulateLayoutDrift = true;
    const thirdItem = orderWith([
      line(),
      line({ id: 'line-2', productTitle: 'Canvas Tote', sku: 'TOTE-001', quantity: 1, unitPrice: '800.00', lineTotal: '800.00' }),
      line({ id: 'line-3', productTitle: 'Hoodie', sku: 'HOOD-9', quantity: 4, unitPrice: '900.00', lineTotal: '3600.00' }),
    ]);
    const outcome = await syncDestinationWithEngine({ service: fake, spreadsheetId: 'sheet-1', destination: CONFIG, aggregate: thirdItem });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.kind).toBe('RETRYABLE');
      expect(outcome.error.code).toBe('ENGINE_LAYOUT_DRIFT');
    }
    // The insert happened once — never twice.
    expect(fake.ops.filter((entry) => entry.op === 'insertRows')).toHaveLength(1);
    expect(fake.grid()).toHaveLength(5);
  });

  it('validates the configuration before any provider write', async () => {
    const broken: EngineDestinationRuntimeConfig = {
      ...CONFIG,
      matchingColumnIndex: 3, // nothing mapped there
    };
    const fake = new FakeSheet(new Map([[42, 'Dispatch']]));
    const outcome = await syncDestinationWithEngine({ service: fake, spreadsheetId: 'sheet-1', destination: broken, aggregate: order });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.kind).toBe('PERMANENT');
      expect(outcome.error.code).toBe('INVALID_ROW_CONFIG');
      expect(outcome.error.message).toMatch(/matching column/);
    }
    expect(fake.ops).toHaveLength(0);
  });

  it('rejects a generated configuration that would exceed the row budget', async () => {
    const huge = orderWith([
      line({ id: 'line-1', productTitle: 'Bulk A', sku: 'BULK-A', quantity: 999999, unitPrice: '1.00', lineTotal: '999999.00' }),
      line({ id: 'line-2', productTitle: 'Bulk B', sku: 'BULK-B', quantity: 999999, unitPrice: '1.00', lineTotal: '999999.00' }),
      line({ id: 'line-3', productTitle: 'Bulk C', sku: 'BULK-C', quantity: 999999, unitPrice: '1.00', lineTotal: '999999.00' }),
    ]);
    const unitConfig: EngineDestinationRuntimeConfig = {
      ...CONFIG,
      rowGeneration: {
        mode: 'UNITS',
        templates: [
          {
            id: 'tUnits',
            label: 'Per unit',
            source: { kind: 'collection', path: 'order.items' },
            unitExpression: '{{item.quantity}}',
            mappings: [
              { columnIndex: 0, template: '{{order.code}}' },
              { columnIndex: 1, template: '{{item.sku}}' },
            ],
          },
        ],
      },
    };
    const fake = new FakeSheet(new Map([[42, 'Dispatch']]));
    const outcome = await syncDestinationWithEngine({ service: fake, spreadsheetId: 'sheet-1', destination: unitConfig, aggregate: huge });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.kind).toBe('PERMANENT');
      expect(outcome.error.code).toBe('GENERATION_FAILED');
    }
    expect(fake.ops).toHaveLength(0);
  });
});

describe('parseEngineRowGeneration', () => {
  it('parses a valid configuration', () => {
    const parsed = parseEngineRowGeneration({
      mode: 'CUSTOM',
      templates: [
        {
          id: 't1',
          label: 'Summary',
          source: { kind: 'record' },
          unitExpression: null,
          mappings: [{ columnIndex: 0, template: '{{order.code}}' }],
        },
        {
          id: 't2',
          label: 'Items',
          source: { kind: 'collection', path: 'order.items' },
          unitExpression: '{{item.quantity}}',
          mappings: [{ columnIndex: 1, template: '{{item.sku}}' }],
        },
      ],
    } as never);
    expect(parsed).not.toBeNull();
    expect(parsed!.templates).toHaveLength(2);
    expect(parsed!.templates[1]!.source).toEqual({ kind: 'collection', path: 'order.items' });
  });

  it('returns null for legacy null JSON and malformed shapes', () => {
    expect(parseEngineRowGeneration(null)).toBeNull();
    expect(parseEngineRowGeneration([] as never)).toBeNull();
    expect(parseEngineRowGeneration({ mode: 'BOGUS', templates: [] } as never)).toBeNull();
    expect(parseEngineRowGeneration({ mode: 'ITEMS' } as never)).toBeNull();
    expect(
      parseEngineRowGeneration({
        mode: 'ITEMS',
        templates: [{ id: 't1', label: 'x', source: { kind: 'record' }, mappings: [{ columnIndex: 'zero', template: 'x' }] }],
      } as never),
    ).toBeNull();
  });
});
