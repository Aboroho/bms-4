import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

/*
 * The line-selection hook owns variant identity editing. These tests drive
 * `changeLineVariant` directly with scan/cart-shaped lines (product id known,
 * NO stored attribute selection): the selection must be derived from the
 * loaded product detail, the change must rewrite BOTH synchronized
 * representations (`lines` and `picked`), availability must reset to unknown
 * for the new stock item, and a duplicate target must merge quantities.
 */

const { detailAction, scopesAction, product } = vi.hoisted(() => ({
  detailAction: vi.fn(),
  scopesAction: vi.fn(async () => ({ ok: true, data: {} })),
  product: {
    id: 'prod-1',
    title: 'Canvas Shoe',
    baseSku: 'SHOE',
    imageUrl: 'https://img/base.jpg',
    categoryName: 'Shoes',
    brandName: null,
    priceRange: null,
    attributes: [],
    axes: [
      {
        attributeId: 'color',
        name: 'Color',
        values: [
          { id: 'black', value: 'Black', imageUrl: null },
          { id: 'red', value: 'Red', imageUrl: null },
          { id: 'blue', value: 'Blue', imageUrl: null },
        ],
      },
      {
        attributeId: 'size',
        name: 'Size',
        values: [
          { id: '38', value: '38', imageUrl: null },
          { id: '40', value: '40', imageUrl: null },
          { id: '42', value: '42', imageUrl: null },
        ],
      },
    ],
    variants: [
      { id: 'black-38', stockItemId: 'item-black-38', sku: 'SHOE-BLK-38', label: 'Black / 38', sellingPrice: '1000.00', discountPrice: null, unitPrice: '1000.00', imageUrl: 'https://img/black.jpg', isActive: true, attributeValueIds: ['black', '38'] },
      { id: 'red-38', stockItemId: 'item-red-38', sku: 'SHOE-RED-38', label: 'Red / 38', sellingPrice: '1200.00', discountPrice: null, unitPrice: '1200.00', imageUrl: 'https://img/red.jpg', isActive: true, attributeValueIds: ['red', '38'] },
      { id: 'blue-42', stockItemId: 'item-blue-42', sku: 'SHOE-BLU-42', label: 'Blue / 42', sellingPrice: '1300.00', discountPrice: null, unitPrice: '1300.00', imageUrl: null, isActive: true, attributeValueIds: ['blue', '42'] },
    ],
  },
}));

vi.mock('@/features/orders/server/picker.actions', () => ({
  orderPickerStockScopesAction: (...args: unknown[]) => (scopesAction as (...a: unknown[]) => unknown)(...args),
  orderProductDetailAction: (...args: unknown[]) => (detailAction as (...a: unknown[]) => unknown)(...args),
}));

import { useOrderLineSelection } from '@/features/orders/ui/hooks/use-order-line-selection';
import type { OrderDraftLine } from '@/features/orders/ui/components/order-line-table';

/** A line exactly as handleScanAdd builds one: no chips, no stored selection. */
function scannedLine(overrides: Partial<OrderDraftLine> = {}): OrderDraftLine {
  return {
    key: 'black-38',
    stockItemId: 'item-black-38',
    sku: 'SHOE-BLK-38',
    title: 'Canvas Shoe',
    variantLabel: 'Black / 38',
    imageUrl: 'https://img/black.jpg',
    chips: [],
    productId: 'prod-1',
    attributeSelection: null,
    available: 10,
    listPrice: '1000.00',
    quantity: '2',
    unitPrice: '1000.00',
    discountType: 'FIXED',
    discountValue: '',
    ...overrides,
  };
}

beforeEach(() => {
  detailAction.mockReset();
  detailAction.mockImplementation(async () => ({ ok: true, data: product }));
  scopesAction.mockReset();
  scopesAction.mockImplementation(async () => ({ ok: true, data: {} }));
});

function renderSelection(lines: OrderDraftLine[]) {
  return renderHook(() =>
    useOrderLineSelection({ initialLines: lines, inStore: false, storeId: 'store-1', setErrors: vi.fn() }),
  );
}

describe('useOrderLineSelection.changeLineVariant', () => {
  it('derives the selection from product detail and rewrites both representations', async () => {
    const { result } = renderSelection([scannedLine()]);
    await waitFor(() => expect(result.current.detailByProduct['prod-1']).toBeTruthy());

    // Derived from the detail (the line stored none): Black / 38.
    expect(result.current.selectionForLine(result.current.lines[0]!)).toEqual({ color: 'black', size: '38' });

    let outcome: ReturnType<typeof result.current.changeLineVariant> | undefined;
    act(() => {
      outcome = result.current.changeLineVariant('black-38', 'color', 'red');
    });
    expect(outcome).toEqual({ status: 'changed', sku: 'SHOE-RED-38' });

    const [line] = result.current.lines;
    expect(line!.key).toBe('red-38');
    expect(line!.stockItemId).toBe('item-red-38');
    expect(line!.sku).toBe('SHOE-RED-38');
    expect(line!.unitPrice).toBe('1200.00');
    expect(line!.listPrice).toBe('1200.00');
    expect(line!.imageUrl).toBe('https://img/red.jpg');
    expect(line!.quantity).toBe('2');
    expect(line!.attributeSelection).toEqual({ color: 'red', size: '38' });
    // Availability for the NEW variant is unknown until the recheck lands —
    // never the previous variant's 10.
    expect(line!.available).toBeUndefined();

    const [pick] = result.current.picked;
    expect(pick!.variantId).toBe('red-38');
    expect(pick!.stockItemId).toBe('item-red-38');
    expect(pick!.quantity).toBe(2);
  });

  it('repairs dependent axes from a derived selection', async () => {
    const { result } = renderSelection([scannedLine()]);
    await waitFor(() => expect(result.current.detailByProduct['prod-1']).toBeTruthy());
    act(() => {
      result.current.changeLineVariant('black-38', 'color', 'blue');
    });
    expect(result.current.lines[0]!.key).toBe('blue-42');
    expect(result.current.lines[0]!.attributeSelection).toEqual({ color: 'blue', size: '42' });
  });

  it('merges quantities into an existing line for the resolved variant', async () => {
    const redLine = scannedLine({
      key: 'red-38',
      stockItemId: 'item-red-38',
      sku: 'SHOE-RED-38',
      variantLabel: 'Red / 38',
      imageUrl: 'https://img/red.jpg',
      unitPrice: '1200.00',
      listPrice: '1200.00',
      quantity: '5',
      discountValue: '50',
    });
    const { result } = renderSelection([scannedLine(), redLine]);
    await waitFor(() => expect(result.current.detailByProduct['prod-1']).toBeTruthy());

    let outcome: ReturnType<typeof result.current.changeLineVariant> | undefined;
    act(() => {
      outcome = result.current.changeLineVariant('black-38', 'color', 'red');
    });
    expect(outcome).toEqual({ status: 'merged', sku: 'SHOE-RED-38' });
    expect(result.current.lines).toHaveLength(1);
    expect(result.current.lines[0]!.quantity).toBe('7');
    // The surviving line keeps its own pricing and discount.
    expect(result.current.lines[0]!.unitPrice).toBe('1200.00');
    expect(result.current.lines[0]!.discountValue).toBe('50');
    expect(result.current.picked).toHaveLength(1);
    expect(result.current.picked[0]!.quantity).toBe(7);
  });

  it('refuses cleanly when detail is unavailable or the value resolves nowhere', async () => {
    const { result } = renderSelection([scannedLine()]);
    // Detail not loaded yet: unavailable, line untouched.
    expect(result.current.changeLineVariant('black-38', 'color', 'red')).toEqual({ status: 'unavailable' });
    await waitFor(() => expect(result.current.detailByProduct['prod-1']).toBeTruthy());
    act(() => {
      // A value no sellable variant carries leaves the line exactly as it was.
      const outcome = result.current.changeLineVariant('black-38', 'color', 'purple' as never);
      expect(outcome).toEqual({ status: 'invalid' });
    });
    expect(result.current.lines[0]!.key).toBe('black-38');
  });

  it('does not fetch the catalogue product detail more than once per product', async () => {
    const other = scannedLine({ key: 'red-38', stockItemId: 'item-red-38', sku: 'SHOE-RED-38', productId: 'prod-1' });
    const { result } = renderSelection([scannedLine(), other]);
    await waitFor(() => expect(result.current.detailByProduct['prod-1']).toBeTruthy());
    expect(detailAction).toHaveBeenCalledTimes(1);
    expect(detailAction).toHaveBeenCalledWith('prod-1');
  });
});
