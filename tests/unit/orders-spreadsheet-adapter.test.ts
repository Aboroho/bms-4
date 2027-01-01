import { describe, expect, it } from 'vitest';

import { ORDERS_SPREADSHEET_ADAPTER, ORDERS_ITEM_FIELDS } from '@/features/order-spreadsheet-sync/domain/orders-adapter';
import { ORDER_SPREADSHEET_FIELDS } from '@/features/order-spreadsheet-sync/domain/field-registry';
import { templateScopeForAdapter, toEvaluationContext } from '@/features/spreadsheet-automation/domain/adapter';
import { validateCellTemplate, type TemplateScope } from '@/features/spreadsheet-automation/domain/expression/validate';
import { renderCellTemplate } from '@/features/spreadsheet-automation/domain/cell-template';
import { generateWorksheetRows } from '@/features/spreadsheet-automation/domain/row-generator';
import { validateWorksheetConfig } from '@/features/spreadsheet-automation/domain/worksheet-config';
import { buildOrderEngineContext } from '@/features/order-spreadsheet-sync/application/services/order-engine-context';
import type { OrderSnapshotAggregate } from '@/features/order-spreadsheet-sync/application/services/order-snapshot';

/**
 * The Orders module adapter contract: the engine sees exactly the allow-listed
 * fields, the legacy aggregated items.* fields keep working, and the addressable
 * order.items collection exposes line items with stable identities — all
 * without leaking ids into templates.
 */

const scope: TemplateScope = templateScopeForAdapter(ORDERS_SPREADSHEET_ADAPTER);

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
    variantLabel: 'Brown / Large' as string | null,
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

const twoLineOrder = orderWith([
  line(),
  line({ id: 'line-2', productTitle: 'Canvas Tote', variantLabel: 'Black / One Size', sku: 'TOTE-001', quantity: 1, unitPrice: '800.00', lineTotal: '800.00', status: 'DISPATCHED' }),
]);

describe('orders spreadsheet adapter: metadata', () => {
  it('exposes the full legacy field registry as top-level fields', () => {
    expect(ORDERS_SPREADSHEET_ADAPTER.moduleId).toBe('orders');
    expect(ORDERS_SPREADSHEET_ADAPTER.matchingFieldPath).toBe('order.code');
    expect(ORDERS_SPREADSHEET_ADAPTER.fields).toBe(ORDER_SPREADSHEET_FIELDS);
    // Legacy aggregated item fields remain available for existing worksheets.
    for (const path of ['items.names', 'items.skus', 'items.quantities', 'items.summary', 'items.count', 'items.totalQuantity']) {
      expect(ORDERS_SPREADSHEET_ADAPTER.fields.some((field) => field.path === path), path).toBe(true);
    }
  });

  it('offers the addressable order.items collection with alias-convention paths', () => {
    const collection = ORDERS_SPREADSHEET_ADAPTER.collections[0]!;
    expect(collection.path).toBe('order.items');
    expect(collection.alias).toBe('item');
    for (const field of ORDERS_ITEM_FIELDS) {
      expect(field.path.startsWith('item.'), field.path).toBe(true);
      expect(field.path.split('.')).not.toContain('id');
    }
    const paths = ORDERS_ITEM_FIELDS.map((field) => field.path);
    expect(paths).toEqual([
      'item.name',
      'item.variant',
      'item.sku',
      'item.quantity',
      'item.unitPrice',
      'item.lineTotal',
      'item.status',
    ]);
  });

  it('never exposes internal database ids as template fields', () => {
    const scopePaths = [...scope.rootFields];
    expect(scopePaths).not.toContain('order.id');
    expect(scopePaths.every((path) => !path.endsWith('.id'))).toBe(true);
  });
});

describe('orders spreadsheet adapter: language scope', () => {
  const ok = (template: string) => expect(validateCellTemplate(template, scope).map((i) => i.message)).toEqual([]);
  const issues = (template: string) => validateCellTemplate(template, scope).map((i) => i.message).join(' ');

  it('accepts legacy root fields', () => {
    ok('{{order.code}}');
    ok('{{financial.collectable}} {{items.summary}}');
    ok('{{items.names}}');
  });

  it('accepts item fields inside an each loop', () => {
    ok('{{#each order.items as item}}{{item.sku}}{{/each}}');
    ok('{{#each order.items as item}}{{item.name}} ({{item.variant}}){{/each}}');
    ok('{{#each order.items as item}}{{unit.index}}{{/repeat}}{{/each}}'.replace('{{unit.index}}{{/repeat}}', '{{#repeat item.quantity as unit separator=", "}}[{{unit.index}}]{{/repeat}}'));
  });

  it('rejects bare item fields and unknown item fields with located messages', () => {
    expect(issues('{{item.sku}}')).toMatch(/wrap it in/);
    expect(issues('{{#each order.items as item}}{{item.nope}}{{/each}}')).toMatch(/"item\.nope" is not a field of "item"/);
    expect(issues('{{order.items}}')).toMatch(/is a list — iterate it with/);
  });
});

describe('orders spreadsheet adapter: engine context', () => {
  const context = buildOrderEngineContext(twoLineOrder);

  it('carries the order id only as the source record identity', () => {
    expect(context.sourceRecordId).toBe('order-1');
    expect(Object.keys(context.record)).not.toContain('order.id');
    expect(context.record['order.code']).toBe('ORD-1001');
  });

  it('maps line items to addressable entries keyed by local names with stable ids', () => {
    const items = context.collections['order.items']!;
    expect(items.map((item) => item.__id)).toEqual(['line-1', 'line-2']);
    expect(items[0]).toMatchObject({ sku: 'BAG-001', quantity: 2, name: 'Leather Bag', variant: 'Brown / Large' });
    expect(items[0]!.unitPrice).toBe(1500);
    expect(items[0]!.lineTotal).toBe(3000);
    expect(items[0]!.status).toBe('Pending');
    expect(items[1]!.status).toBe('Dispatched');
  });

  it('renders item rows from the real snapshot builder values', () => {
    const rendered = renderCellTemplate(
      '{{#each order.items as item}}{{item.name}} ({{item.variant}}) ×{{item.quantity}}\n{{/each}}',
      toEvaluationContext(context),
    );
    expect(rendered).toBe('Leather Bag (Brown / Large) ×2\nCanvas Tote (Black / One Size) ×1');
  });

  it('renders a line with no variant as an empty variant', () => {
    const single = buildOrderEngineContext(orderWith([line({ variantLabel: null })]));
    const rendered = renderCellTemplate(
      '{{#each order.items as item}}{{item.sku}} — variant: {{item.variant}}{{/each}}',
      toEvaluationContext(single),
    );
    expect(rendered).toBe('BAG-001 — variant: ');
  });
});

describe('orders spreadsheet adapter: worksheet generation', () => {
  const context = buildOrderEngineContext(twoLineOrder);

  const itemConfig = {
    worksheetId: 10,
    worksheetTitle: 'Dispatch',
    headerRow: 1,
    dataStartRow: 2,
    matchingColumnIndex: 0,
    keyColumnIndex: 5,
    rowGeneration: {
      mode: 'ITEMS' as const,
      templates: [
        {
          id: 'tItems',
          label: 'One row per item',
          source: { kind: 'collection' as const, path: 'order.items' },
          unitExpression: null,
          mappings: [
            { columnIndex: 0, template: '{{order.code}}' },
            { columnIndex: 1, template: '{{item.sku}}' },
            { columnIndex: 2, template: '{{item.quantity}}' },
            { columnIndex: 3, template: '{{item.status}}' },
          ],
        },
      ],
    },
  };

  it('validates an item-row worksheet against the Orders adapter', () => {
    expect(validateWorksheetConfig(itemConfig, ORDERS_SPREADSHEET_ADAPTER)).toEqual([]);
  });

  it('generates one row per line item with order fields repeated and stable keys', () => {
    const result = generateWorksheetRows(itemConfig, context, ORDERS_SPREADSHEET_ADAPTER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]!.key).toBe('bms1|order-1|tItems|i:line-1');
    expect(result.rows[0]!.cells.map((cell) => cell.value)).toEqual(['ORD-1001', 'BAG-001', 2, 'Pending']);
    expect(result.rows[1]!.cells.map((cell) => cell.value)).toEqual(['ORD-1001', 'TOTE-001', 1, 'Dispatched']);
  });

  it('generates one row per unit with unit context', () => {
    const unitConfig = {
      ...itemConfig,
      rowGeneration: {
        mode: 'UNITS' as const,
        templates: [
          {
            id: 'tUnits',
            label: 'One row per unit',
            source: { kind: 'collection' as const, path: 'order.items' },
            unitExpression: '{{item.quantity}}',
            mappings: [
              { columnIndex: 0, template: '{{order.code}}' },
              { columnIndex: 1, template: '{{item.sku}}' },
              { columnIndex: 2, template: '{{unit.index}}/{{item.quantity}}' },
            ],
          },
        ],
      },
    };
    const result = generateWorksheetRows(unitConfig, context, ORDERS_SPREADSHEET_ADAPTER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]!.cells.find((cell) => cell.columnIndex === 2)!.value).toBe('1/2');
    expect(result.rows[2]!.cells.find((cell) => cell.columnIndex === 2)!.value).toBe('1/1');
    expect(result.rows.map((row) => row.scope)).toEqual([
      { kind: 'unit', itemId: 'line-1', unitIndex: 0 },
      { kind: 'unit', itemId: 'line-1', unitIndex: 1 },
      { kind: 'unit', itemId: 'line-2', unitIndex: 0 },
    ]);
  });

  it('keeps the legacy one-row-per-order worksheet valid and byte-identical', () => {
    const legacyConfig = {
      worksheetId: 10,
      worksheetTitle: 'Orders',
      headerRow: 1,
      dataStartRow: 2,
      matchingColumnIndex: 0,
      keyColumnIndex: null,
      rowGeneration: {
        mode: 'RECORD' as const,
        templates: [
          {
            id: 'tLegacy',
            label: 'One row per order',
            source: { kind: 'record' as const },
            unitExpression: null,
            mappings: [
              { columnIndex: 0, template: '{{order.code}}' },
              { columnIndex: 1, template: '{{items.names}}' },
              { columnIndex: 2, template: '{{items.quantities}}' },
            ],
          },
        ],
      },
    };
    expect(validateWorksheetConfig(legacyConfig, ORDERS_SPREADSHEET_ADAPTER)).toEqual([]);
    const result = generateWorksheetRows(legacyConfig, context, ORDERS_SPREADSHEET_ADAPTER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]!.cells.find((cell) => cell.columnIndex === 1)!.value).toBe('Leather Bag\nCanvas Tote');
    expect(result.rows[0]!.cells.find((cell) => cell.columnIndex === 2)!.value).toBe('2\n1');
  });
});
