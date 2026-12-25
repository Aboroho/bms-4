import { describe, expect, it } from 'vitest';
import { suggestReadyParcelAllocation, validateReadyParcelAllocation, virtualRackQuantities, type ReadyParcelAllocation, type ReadyParcelRackStock } from '@/features/inventory/shared';

const stock: ReadyParcelRackStock[] = [
  { rackId: 'rack-1', rackNumber: 1, stockItemId: 'item-a', quantity: 5, version: 2 },
  { rackId: 'rack-2', rackNumber: 2, stockItemId: 'item-a', quantity: 3, version: 1 },
  { rackId: 'rack-3', rackNumber: 3, stockItemId: 'item-a', quantity: 8, version: 4 },
];

function allocation(quantity: number, rackId: string, rackNumber: number, expectedRackQuantity: number): ReadyParcelAllocation {
  const row = {
    rackId,
    rackNumber,
    quantity,
    expectedRackQuantity,
    expectedStockVersion: stock.find((rack) => rack.rackId === rackId)!.version,
  };
  return {
    policyVersion: 'lowest-quantity-v1',
    variants: [{
      stockItemId: 'item-a', requested: quantity, planned: quantity, shortfall: 0,
      pendingIn: 0, pendingOut: 0, blockedByPending: false,
      allocations: [row],
    }],
    lines: [{ lineId: 'line-a', stockItemId: 'item-a', requiredQuantity: quantity, shortfall: 0, allocations: [row] }],
  };
}

describe('Ready Parcel virtual rack stock', () => {
  it('subtracts packaged parcels from physical rack quantities without going negative', () => {
    const held = allocation(4, 'rack-1', 1, 5);
    expect(virtualRackQuantities(stock, [held])).toEqual(new Map([
      ['rack-1:item-a', 1],
      ['rack-2:item-a', 3],
      ['rack-3:item-a', 8],
    ]));
    const impossible = allocation(9, 'rack-1', 1, 5);
    expect(virtualRackQuantities(stock, [impossible]).get('rack-1:item-a')).toBe(0);
  });

  it('reuses the shared lowest-current-quantity policy and splits repeated variants over lines', () => {
    const plan = suggestReadyParcelAllocation({
      lines: [
        { lineId: 'line-1', stockItemId: 'item-a', quantity: 2 },
        { lineId: 'line-2', stockItemId: 'item-a', quantity: 3 },
      ],
      rackStocks: stock,
      packagedAllocations: [],
      pendingByStockItem: new Map(),
    });
    expect(plan.variants[0]).toMatchObject({ requested: 5, planned: 5, shortfall: 0 });
    expect(plan.variants[0]?.allocations.map((row) => [row.rackNumber, row.quantity])).toEqual([[2, 3], [1, 2]]);
    expect(plan.lines.map((line) => line.allocations.map((row) => [row.rackNumber, row.quantity]))).toEqual([
      [[2, 2]],
      [[2, 1], [1, 2]],
    ]);
  });

  it('blocks a variant with pending rack movements and reports a full shortfall', () => {
    const plan = suggestReadyParcelAllocation({
      lines: [{ lineId: 'line-a', stockItemId: 'item-a', quantity: 2 }],
      rackStocks: stock,
      packagedAllocations: [],
      pendingByStockItem: new Map([['item-a', { pendingIn: 1, pendingOut: 0 }]]),
    });
    expect(plan.variants[0]).toMatchObject({ blockedByPending: true, shortfall: 2, planned: 0, pendingIn: 1 });
    expect(plan.lines[0]?.allocations).toEqual([]);
  });

  /*
   * The policy now reports machine-readable issue codes instead of finished
   * sentences, so the interface can render a plain message with a product name
   * and SKU rather than a stock-item ID. The conditions being detected are
   * unchanged — these assertions pin the same two situations as before.
   */
  it('rejects stale frozen picks instead of silently recalculating them', () => {
    const frozen = allocation(2, 'rack-2', 2, 3);
    const changedStock = stock.map((row) => row.rackId === 'rack-2' ? { ...row, quantity: 2, version: 2 } : row);
    const issues = validateReadyParcelAllocation({
      allocation: frozen,
      lines: [{ lineId: 'line-a', stockItemId: 'item-a', quantity: 2 }],
      rackStocks: changedStock,
      packagedAllocations: [],
      pendingByStockItem: new Map(),
    });
    expect(issues).toContainEqual({ code: 'ALLOCATION_RACK_STOCK_CHANGED', stockItemId: 'item-a', rackNumber: 2 });
  });

  it('rejects conflicts with another packaged parcel using the same rack stock', () => {
    const first = allocation(3, 'rack-2', 2, 3);
    const second = allocation(1, 'rack-2', 2, 3);
    const issues = validateReadyParcelAllocation({
      allocation: second,
      lines: [{ lineId: 'line-a', stockItemId: 'item-a', quantity: 1 }],
      rackStocks: stock,
      packagedAllocations: [first],
      pendingByStockItem: new Map(),
    });
    expect(issues.some((issue) => issue.code === 'ALLOCATION_INSUFFICIENT_UNRESERVED')).toBe(true);
  });

  it('reports pending rack work as its own code, separately for in and out', () => {
    const frozen = allocation(2, 'rack-2', 2, 3);
    const issues = validateReadyParcelAllocation({
      allocation: frozen,
      lines: [{ lineId: 'line-a', stockItemId: 'item-a', quantity: 2 }],
      rackStocks: stock,
      packagedAllocations: [],
      pendingByStockItem: new Map([['item-a', { pendingIn: 2, pendingOut: 0 }]]),
    });
    expect(issues).toContainEqual({ code: 'ALLOCATION_PENDING_RACK_IN', stockItemId: 'item-a' });

    const outIssues = validateReadyParcelAllocation({
      allocation: frozen,
      lines: [{ lineId: 'line-a', stockItemId: 'item-a', quantity: 2 }],
      rackStocks: stock,
      packagedAllocations: [],
      pendingByStockItem: new Map([['item-a', { pendingIn: 0, pendingOut: 3 }]]),
    });
    expect(outIssues).toContainEqual({ code: 'ALLOCATION_PENDING_RACK_OUT', stockItemId: 'item-a' });
  });
});
