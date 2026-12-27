import { describe, expect, it } from 'vitest';
import {
  buildOrderEditorLines,
  type OrderEditorLineSource,
} from '@/features/orders/application/queries/order-editor-lines';

/**
 * The Edit-items window's editable collection, built from persisted order
 * lines. Cancelled lines are history, not editable lines: they are excluded
 * BEFORE same-stock rows merge, so a cancelled row's quantity can never be
 * folded into an active line. The source collection (the order's history)
 * is left untouched.
 */

const line = (overrides: Partial<OrderEditorLineSource> = {}): OrderEditorLineSource => ({
  id: 'line-1',
  stockItemId: 'item-1',
  sku: 'SKU-1',
  productTitle: 'Widget',
  variantLabel: null,
  imageUrl: null,
  quantity: 1,
  status: 'PENDING',
  unitPrice: { toString: () => '100.00' },
  listPrice: { toString: () => '120.00' },
  discountType: null,
  discountValue: null,
  attributesSnapshot: [],
  stockItem: null,
  ...overrides,
});

describe('buildOrderEditorLines', () => {
  it('keeps active lines editable', () => {
    const lines = buildOrderEditorLines([
      line({ id: 'a', stockItemId: 'item-1' }),
      line({ id: 'b', stockItemId: 'item-2', sku: 'SKU-2', quantity: 3 }),
    ]);
    expect(lines).toHaveLength(2);
    expect(lines.map((entry) => [entry.stockItemId, entry.quantity])).toEqual([
      ['item-1', 1],
      ['item-2', 3],
    ]);
  });

  it('excludes cancelled lines entirely', () => {
    const lines = buildOrderEditorLines([
      line({ id: 'a', stockItemId: 'item-1' }),
      line({ id: 'b', stockItemId: 'item-2', status: 'CANCELLED', quantity: 4 }),
    ]);
    expect(lines.map((entry) => entry.stockItemId)).toEqual(['item-1']);
  });

  it('never merges a cancelled quantity into the active line for the same stock item', () => {
    const lines = buildOrderEditorLines([
      line({ id: 'old', stockItemId: 'item-1', status: 'CANCELLED', quantity: 5 }),
      line({ id: 'new', stockItemId: 'item-1', quantity: 2 }),
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ id: 'new', quantity: 2 });
    // Order of rows must not matter: active first, cancelled after.
    const reversed = buildOrderEditorLines([
      line({ id: 'new', stockItemId: 'item-1', quantity: 2 }),
      line({ id: 'old', stockItemId: 'item-1', status: 'CANCELLED', quantity: 5 }),
    ]);
    expect(reversed).toHaveLength(1);
    expect(reversed[0]).toMatchObject({ id: 'new', quantity: 2 });
  });

  it('still merges two ACTIVE lines for the same stock item (quantities and fixed discounts summed)', () => {
    const lines = buildOrderEditorLines([
      line({ id: 'a', stockItemId: 'item-1', quantity: 2, discountType: 'FIXED', discountValue: { toString: () => '10.00' } }),
      line({ id: 'b', stockItemId: 'item-1', quantity: 3, status: 'CONFIRMED', discountType: 'FIXED', discountValue: { toString: () => '5.50' } }),
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ id: 'a', quantity: 5, discountValue: '15.50' });
  });

  it('returns an empty collection when every line is cancelled (editor then blocks saving an empty order)', () => {
    expect(buildOrderEditorLines([line({ status: 'CANCELLED' }), line({ id: 'x', stockItemId: 'i2', status: 'CANCELLED' })])).toEqual([]);
    expect(buildOrderEditorLines([])).toEqual([]);
  });

  it('leaves the source history collection untouched', () => {
    const source = [
      line({ id: 'a', stockItemId: 'item-1', quantity: 2 }),
      line({ id: 'b', stockItemId: 'item-1', status: 'CANCELLED', quantity: 7 }),
    ];
    const snapshot = source.map((entry) => ({ ...entry }));
    buildOrderEditorLines(source);
    expect(source).toEqual(snapshot);
    expect(source).toHaveLength(2);
  });

  it('carries catalogue identity, structured selection and snapshot chips onto the editable line', () => {
    const [editorLine] = buildOrderEditorLines([
      line({
        stockItem: {
          productId: 'product-9',
          variant: { attributes: [{ attributeId: 'colour', attributeValueId: 'black' }] },
        },
        attributesSnapshot: ['Black', 42, 'Large'],
      }),
    ]);
    expect(editorLine).toMatchObject({
      productId: 'product-9',
      attributeSelection: { colour: 'black' },
      attributeValues: ['Black', 'Large'],
      unitPrice: '100.00',
      listPrice: '120.00',
    });
  });
});
