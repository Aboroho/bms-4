import { planRackPick } from '@/features/inventory/domain/policies/rack.policy';
import type { ReadyParcelAllocationIssue } from '@/features/inventory/domain/ready-parcel-messages';

export type ReadyParcelLineInput = {
  lineId: string;
  stockItemId: string;
  quantity: number;
};

export type ReadyParcelRackStock = {
  rackId: string;
  rackNumber: number;
  stockItemId: string;
  quantity: number;
  version: number;
};

export type FrozenRackAllocation = {
  rackId: string;
  rackNumber: number;
  quantity: number;
  /** Physical quantity/version at the time this exact rack pick was frozen. */
  expectedRackQuantity: number;
  expectedStockVersion: number;
};

export type ReadyParcelVariantSuggestion = {
  stockItemId: string;
  requested: number;
  planned: number;
  shortfall: number;
  pendingIn: number;
  pendingOut: number;
  blockedByPending: boolean;
  allocations: FrozenRackAllocation[];
};

export type ReadyParcelLineSuggestion = {
  lineId: string;
  stockItemId: string;
  requiredQuantity: number;
  shortfall: number;
  allocations: FrozenRackAllocation[];
};

/** Stored verbatim when a parcel is first marked packaged; never recomputed implicitly. */
export type ReadyParcelAllocation = {
  policyVersion: 'lowest-quantity-v1';
  variants: ReadyParcelVariantSuggestion[];
  lines: ReadyParcelLineSuggestion[];
};

export type RackPendingSnapshot = { pendingIn: number; pendingOut: number };

export function rackStockKey(rackId: string, stockItemId: string): string {
  return `${rackId}:${stockItemId}`;
}

/**
 * Returns the currently pickable rack amount after subtracting all allocations
 * held by packaged parcels. Values clamp at zero so stale batches can be shown
 * with a conflict instead of suggesting negative stock.
 */
export function virtualRackQuantities(
  rackStocks: ReadyParcelRackStock[],
  packagedAllocations: ReadyParcelAllocation[],
): Map<string, number> {
  const reserved = new Map<string, number>();
  for (const allocation of packagedAllocations) {
    for (const variant of allocation.variants) {
      for (const rack of variant.allocations) {
        const key = rackStockKey(rack.rackId, variant.stockItemId);
        reserved.set(key, (reserved.get(key) ?? 0) + rack.quantity);
      }
    }
  }
  return new Map(rackStocks.map((stock) => [
    rackStockKey(stock.rackId, stock.stockItemId),
    Math.max(0, stock.quantity - (reserved.get(rackStockKey(stock.rackId, stock.stockItemId)) ?? 0)),
  ]));
}

/**
 * Uses the shared lowest-current-quantity rack policy, with virtual quantities
 * (not the original RackStock amounts) as candidates. Allocation is spread back
 * across line snapshots in their stable order when a basket repeats a variant.
 */
export function suggestReadyParcelAllocation(input: {
  lines: ReadyParcelLineInput[];
  rackStocks: ReadyParcelRackStock[];
  packagedAllocations: ReadyParcelAllocation[];
  pendingByStockItem: Map<string, RackPendingSnapshot>;
}): ReadyParcelAllocation {
  const virtual = virtualRackQuantities(input.rackStocks, input.packagedAllocations);
  const stockByKey = new Map(input.rackStocks.map((stock) => [rackStockKey(stock.rackId, stock.stockItemId), stock]));
  const grouped = new Map<string, ReadyParcelLineInput[]>();
  for (const line of input.lines) {
    const group = grouped.get(line.stockItemId) ?? [];
    group.push(line);
    grouped.set(line.stockItemId, group);
  }

  const variants: ReadyParcelVariantSuggestion[] = [];
  const lines: ReadyParcelLineSuggestion[] = [];
  for (const [stockItemId, itemLines] of grouped) {
    const requested = itemLines.reduce((sum, line) => sum + line.quantity, 0);
    const pending = input.pendingByStockItem.get(stockItemId) ?? { pendingIn: 0, pendingOut: 0 };
    const blockedByPending = pending.pendingIn > 0 || pending.pendingOut > 0;
    const candidates = blockedByPending ? [] : input.rackStocks
      .filter((stock) => stock.stockItemId === stockItemId)
      .map((stock) => ({
        rackId: stock.rackId,
        rackNumber: stock.rackNumber,
        quantity: virtual.get(rackStockKey(stock.rackId, stockItemId)) ?? 0,
        version: stock.version,
      }));
    const plan = blockedByPending
      ? { requested, planned: 0, shortfall: requested, rows: [] }
      : planRackPick(requested, candidates);
    const allocations: FrozenRackAllocation[] = plan.rows.map((row) => {
      const current = stockByKey.get(rackStockKey(row.rackId, stockItemId));
      return {
        rackId: row.rackId,
        rackNumber: row.rackNumber,
        quantity: row.quantityToPick,
        expectedRackQuantity: current?.quantity ?? 0,
        expectedStockVersion: current?.version ?? 0,
      };
    });
    variants.push({
      stockItemId,
      requested,
      planned: plan.planned,
      shortfall: plan.shortfall,
      pendingIn: pending.pendingIn,
      pendingOut: pending.pendingOut,
      blockedByPending,
      allocations,
    });

    let rackIndex = 0;
    let rackRemaining = allocations[0]?.quantity ?? 0;
    for (const line of itemLines) {
      let lineRemaining = line.quantity;
      const lineAllocations: FrozenRackAllocation[] = [];
      while (lineRemaining > 0 && rackIndex < allocations.length) {
        const rack = allocations[rackIndex]!;
        const take = Math.min(lineRemaining, rackRemaining);
        if (take > 0) lineAllocations.push({ ...rack, quantity: take });
        lineRemaining -= take;
        rackRemaining -= take;
        if (rackRemaining === 0) {
          rackIndex += 1;
          rackRemaining = allocations[rackIndex]?.quantity ?? 0;
        }
      }
      lines.push({
        lineId: line.lineId,
        stockItemId,
        requiredQuantity: line.quantity,
        shortfall: lineRemaining,
        allocations: lineAllocations,
      });
    }
  }

  return { policyVersion: 'lowest-quantity-v1', variants, lines };
}

/**
 * Validate a persisted pick without substituting a fresh suggestion.
 *
 * Returns machine-readable issues rather than sentences: the wording staff see
 * is produced by `ready-parcel-messages.ts`, which resolves stock-item IDs to a
 * product name and SKU. Every condition below is unchanged — only the shape of
 * the report is.
 */
export function validateReadyParcelAllocation(input: {
  allocation: ReadyParcelAllocation;
  lines: ReadyParcelLineInput[];
  rackStocks: ReadyParcelRackStock[];
  packagedAllocations: ReadyParcelAllocation[];
  pendingByStockItem: Map<string, RackPendingSnapshot>;
}): ReadyParcelAllocationIssue[] {
  const issues: ReadyParcelAllocationIssue[] = [];
  const seen = new Set<string>();
  const report = (issue: ReadyParcelAllocationIssue) => {
    const key = `${issue.code}:${issue.stockItemId ?? ''}:${issue.lineId ?? ''}:${issue.rackNumber ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    issues.push(issue);
  };

  const expectedLines = new Map(input.lines.map((line) => [line.lineId, line]));
  const rackByKey = new Map(input.rackStocks.map((rack) => [rackStockKey(rack.rackId, rack.stockItemId), rack]));
  const virtual = virtualRackQuantities(input.rackStocks, input.packagedAllocations);
  const variantsByStock = new Map<string, ReadyParcelVariantSuggestion>();
  const expectedByStock = new Map<string, number>();
  const groupedLines = new Map<string, ReadyParcelLineInput[]>();
  for (const line of input.lines) {
    expectedByStock.set(line.stockItemId, (expectedByStock.get(line.stockItemId) ?? 0) + line.quantity);
    const group = groupedLines.get(line.stockItemId) ?? [];
    group.push(line);
    groupedLines.set(line.stockItemId, group);
  }

  for (const variant of input.allocation.variants) {
    if (variantsByStock.has(variant.stockItemId)) report({ code: 'ALLOCATION_DUPLICATE_VARIANT', stockItemId: variant.stockItemId });
    variantsByStock.set(variant.stockItemId, variant);
  }
  if (variantsByStock.size !== expectedByStock.size) report({ code: 'ALLOCATION_VARIANT_SET_MISMATCH' });

  const allocationByStockRack = new Map<string, number>();
  for (const [stockItemId, required] of expectedByStock) {
    const variant = variantsByStock.get(stockItemId);
    if (!variant) {
      report({ code: 'ALLOCATION_MISSING_VARIANT', stockItemId });
      continue;
    }
    const pending = input.pendingByStockItem.get(stockItemId) ?? { pendingIn: 0, pendingOut: 0 };
    if (pending.pendingIn > 0 && pending.pendingOut > 0) report({ code: 'ALLOCATION_PENDING_RACK_BOTH', stockItemId });
    else if (pending.pendingIn > 0) report({ code: 'ALLOCATION_PENDING_RACK_IN', stockItemId });
    else if (pending.pendingOut > 0) report({ code: 'ALLOCATION_PENDING_RACK_OUT', stockItemId });

    if (variant.requested !== required || variant.planned !== required || variant.shortfall !== 0 || variant.blockedByPending) {
      report({ code: 'ALLOCATION_NOT_FULLY_COVERED', stockItemId });
    }
    let allocated = 0;
    const seenRacks = new Set<string>();
    for (const row of variant.allocations) {
      if (seenRacks.has(row.rackId)) report({ code: 'ALLOCATION_DUPLICATE_RACK', stockItemId, rackNumber: row.rackNumber });
      seenRacks.add(row.rackId);
      const current = rackByKey.get(rackStockKey(row.rackId, stockItemId));
      if (!current) {
        report({ code: 'ALLOCATION_RACK_MISSING', stockItemId, rackNumber: row.rackNumber });
        continue;
      }
      if (current.rackNumber !== row.rackNumber) report({ code: 'ALLOCATION_RACK_RENUMBERED', stockItemId, rackNumber: row.rackNumber });
      if (current.quantity !== row.expectedRackQuantity || current.version !== row.expectedStockVersion) {
        report({ code: 'ALLOCATION_RACK_STOCK_CHANGED', stockItemId, rackNumber: row.rackNumber });
      }
      if (row.quantity <= 0) report({ code: 'ALLOCATION_RACK_QUANTITY_INVALID', stockItemId, rackNumber: row.rackNumber });
      allocated += row.quantity;
      const key = rackStockKey(row.rackId, stockItemId);
      allocationByStockRack.set(key, (allocationByStockRack.get(key) ?? 0) + row.quantity);
    }
    if (allocated !== required) report({ code: 'ALLOCATION_INCOMPLETE', stockItemId });
  }

  for (const stockItemId of variantsByStock.keys()) {
    if (!expectedByStock.has(stockItemId)) report({ code: 'ALLOCATION_UNEXPECTED_VARIANT', stockItemId });
  }

  const lineAllocationByStockRack = new Map<string, number>();
  const seenLines = new Set<string>();
  for (const line of input.allocation.lines) {
    const expected = expectedLines.get(line.lineId);
    if (!expected || seenLines.has(line.lineId)) {
      report({ code: 'ALLOCATION_LINE_MISMATCH', lineId: line.lineId });
      continue;
    }
    seenLines.add(line.lineId);
    if (line.stockItemId !== expected.stockItemId || line.requiredQuantity !== expected.quantity || line.shortfall !== 0) {
      report({ code: 'ALLOCATION_LINE_INCOMPLETE', lineId: line.lineId });
    }
    const total = line.allocations.reduce((sum, rack) => sum + rack.quantity, 0);
    if (total !== expected.quantity) report({ code: 'ALLOCATION_LINE_INCOMPLETE', lineId: line.lineId });
    for (const rack of line.allocations) {
      const key = rackStockKey(rack.rackId, expected.stockItemId);
      lineAllocationByStockRack.set(key, (lineAllocationByStockRack.get(key) ?? 0) + rack.quantity);
    }
  }
  if (seenLines.size !== expectedLines.size) report({ code: 'ALLOCATION_LINES_MISSING' });
  for (const key of new Set([...allocationByStockRack.keys(), ...lineAllocationByStockRack.keys()])) {
    if ((allocationByStockRack.get(key) ?? 0) !== (lineAllocationByStockRack.get(key) ?? 0)) {
      report({ code: 'ALLOCATION_LINE_RACK_MISMATCH' });
      break;
    }
  }

  for (const [key, quantity] of allocationByStockRack) {
    if (quantity > (virtual.get(key) ?? 0)) {
      const [rackId, stockItemId] = key.split(':');
      const rack = input.rackStocks.find((row) => row.rackId === rackId && row.stockItemId === stockItemId);
      report({ code: 'ALLOCATION_INSUFFICIENT_UNRESERVED', stockItemId, rackNumber: rack?.rackNumber });
    }
  }
  return issues;
}

export function sumFrozenAllocations(allocations: ReadyParcelAllocation[]): Map<string, number> {
  const result = new Map<string, number>();
  for (const allocation of allocations) {
    for (const variant of allocation.variants) {
      for (const rack of variant.allocations) {
        const key = rackStockKey(rack.rackId, variant.stockItemId);
        result.set(key, (result.get(key) ?? 0) + rack.quantity);
      }
    }
  }
  return result;
}
