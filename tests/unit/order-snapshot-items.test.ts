import { describe, expect, it } from 'vitest';

import { buildOrderSnapshotValues, type OrderSnapshotAggregate } from '@/features/order-spreadsheet-sync/application/services/order-snapshot';

/**
 * The spreadsheet contract for multi-line orders: ONE row per order whose
 * `items.*` cells are newline-separated lists that stay LINE-ALIGNED across
 * every item field — the first value always belongs to the first line item —
 * and keep an empty line for a line without a variant so nothing shifts.
 */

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

describe('multi-line order snapshot: one row per order, line-aligned item fields', () => {
  const twoLines = [
    line(),
    line({ id: 'line-2', productTitle: 'Canvas Tote', variantLabel: 'Black / One Size', sku: 'TOTE-001', quantity: 1, unitPrice: '800.00', lineTotal: '800.00' }),
  ];

  it('keeps the required example aligned: names, variants, quantities and unit prices in line order', () => {
    const values = buildOrderSnapshotValues(orderWith(twoLines));

    expect(values['order.code']).toBe('ORD-1001');
    expect(values['customer.name']).toBe('Rahim');
    expect(values['items.names']).toBe('Leather Bag\nCanvas Tote');
    expect(values['items.variantLabels']).toBe('Brown / Large\nBlack / One Size');
    expect(values['items.quantities']).toBe('2\n1');
    expect(values['items.unitPrices']).toBe('1500.00\n800.00');
    expect(values['items.lineTotals']).toBe('3000.00\n800.00');
    expect(values['items.statuses']).toBe('Pending\nPending');
    expect(values['items.count']).toBe(2);
    expect(values['items.totalQuantity']).toBe(3);
  });

  it('preserves a blank variant line so the remaining columns stay aligned', () => {
    const values = buildOrderSnapshotValues(orderWith(twoLines));

    const variantLines = (values['items.variantLabels'] as string).split('\n');
    const nameLines = (values['items.names'] as string).split('\n');
    expect(variantLines).toHaveLength(nameLines.length);
    // A missing variant on line 2 is an EMPTY line — never skipped.
    const mixed = buildOrderSnapshotValues(orderWith([line(), line({ id: 'line-2', productTitle: 'Canvas Tote', variantLabel: null, quantity: 1, unitPrice: '800.00', lineTotal: '800.00' })]));
    expect(mixed['items.variantLabels']).toBe('Brown / Large\n');
    expect((mixed['items.quantities'] as string).split('\n')).toEqual(['2', '1']);
    expect((mixed['items.unitPrices'] as string).split('\n')).toEqual(['1500.00', '800.00']);
  });

  it('keeps per-line statuses independent and aligned when lines differ', () => {
    const values = buildOrderSnapshotValues(orderWith([
      line({ status: 'DISPATCHED' }),
      line({ id: 'line-2', productTitle: 'Canvas Tote', variantLabel: 'Black / One Size', quantity: 1, status: 'PRE_ORDER' }),
    ]));
    expect(values['items.statuses']).toBe('Dispatched\nPre-order');
  });

  it('reflects adding, editing and removing lines in the same order snapshot (same order code)', () => {
    const added = [...twoLines, line({ id: 'line-3', productTitle: 'Belt', variantLabel: 'One Size', sku: 'BELT-1', quantity: 1, unitPrice: '300.00', lineTotal: '300.00' })];
    const valuesAfterAdd = buildOrderSnapshotValues(orderWith(added));
    expect(valuesAfterAdd['order.code']).toBe('ORD-1001');
    expect(valuesAfterAdd['items.count']).toBe(3);
    expect(valuesAfterAdd['items.names']).toBe('Leather Bag\nCanvas Tote\nBelt');
    expect(valuesAfterAdd['items.quantities']).toBe('2\n1\n1');
    expect(valuesAfterAdd['items.totalQuantity']).toBe(4);

    const valuesAfterEdit = buildOrderSnapshotValues(orderWith(added.map((l) => (l.id === 'line-2' ? { ...l, quantity: 5, lineTotal: '4000.00' } : l))));
    expect((valuesAfterEdit['items.quantities'] as string).split('\n')).toEqual(['2', '5', '1']);
    expect((valuesAfterEdit['items.lineTotals'] as string).split('\n')).toEqual(['3000.00', '4000.00', '300.00']);

    const valuesAfterRemove = buildOrderSnapshotValues(orderWith(added.filter((l) => l.id !== 'line-2')));
    expect(valuesAfterRemove['items.count']).toBe(2);
    expect(valuesAfterRemove['items.names']).toBe('Leather Bag\nBelt');
    expect((valuesAfterRemove['items.quantities'] as string).split('\n')).toEqual(['2', '1']);
  });

  it('keeps order-level money on the authoritative financial calculation, not the item lists', () => {
    const values = buildOrderSnapshotValues(orderWith(twoLines));
    // No collections/charges/refunds recorded: collectable falls back to the
    // authoritative formula gross + delivery − order-level discounts
    // (3860 + 60 − 0) — never a line-total sum (3800).
    expect(values['financial.collectable']).toBe(3920);
    expect(values['financial.grossAmount']).toBe(3860);
    expect(values['financial.deliveryCharge']).toBe(60);
  });
});
