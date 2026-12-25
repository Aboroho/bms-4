import { describe, expect, it } from 'vitest';
import {
  firstReadyParcelMessage,
  formatItemLabel,
  readyParcelConflicts,
  readyParcelIssueMessage,
  stockItemLabelsFromLines,
  type ReadyParcelAllocationIssue,
  type ReadyParcelLabelLookup,
} from '@/features/inventory/domain/ready-parcel-messages';

/**
 * The staff-facing wording for Ready Parcel rack problems. The point of these
 * assertions is that a technical issue code becomes a short actionable
 * sentence, that a stock-item reference is resolved to a product name and SKU,
 * and that no raw database ID can reach the interface.
 */

const labels: ReadyParcelLabelLookup = new Map([
  ['si-1', { productName: 'Canvas bag', sku: 'BAG-001' }],
  ['si-2', { productName: 'Ceramic mug · Blue', sku: 'MUG-BLU' }],
]);

const CUID = /^c[a-z0-9]{20,}$/;

describe('product labels', () => {
  it('formats a product name with its SKU', () => {
    expect(formatItemLabel({ productName: 'Canvas bag', sku: 'BAG-001' })).toBe('Canvas bag (BAG-001)');
  });

  it('omits whichever half is missing rather than printing an empty bracket', () => {
    expect(formatItemLabel({ productName: 'Canvas bag', sku: '' })).toBe('Canvas bag');
    expect(formatItemLabel({ productName: '', sku: 'BAG-001' })).toBe('BAG-001');
    expect(formatItemLabel(undefined)).toBeNull();
  });

  it('builds the lookup from frozen order lines, including the variant label', () => {
    const built = stockItemLabelsFromLines([
      { stockItemId: 'si-1', productTitle: 'Canvas bag', variantLabel: null, sku: 'BAG-001' },
      { stockItemId: 'si-2', productTitle: 'Ceramic mug', variantLabel: 'Blue', sku: 'MUG-BLU' },
    ]);
    expect(built.get('si-1')).toEqual({ productName: 'Canvas bag', sku: 'BAG-001' });
    expect(built.get('si-2')).toEqual({ productName: 'Ceramic mug · Blue', sku: 'MUG-BLU' });
  });

  it('keeps the first line when a product appears twice in one order', () => {
    const built = stockItemLabelsFromLines([
      { stockItemId: 'si-1', productTitle: 'Canvas bag', variantLabel: null, sku: 'BAG-001' },
      { stockItemId: 'si-1', productTitle: 'Something else', variantLabel: null, sku: 'OTHER' },
    ]);
    expect(built.size).toBe(1);
    expect(built.get('si-1')?.productName).toBe('Canvas bag');
  });
});

describe('issue messages', () => {
  const cases: Array<[ReadyParcelAllocationIssue, RegExp]> = [
    [{ code: 'ALLOCATION_PENDING_RACK_IN', stockItemId: 'si-1' }, /^Complete the pending rack-in before packaging Canvas bag \(BAG-001\)\.$/],
    [{ code: 'ALLOCATION_PENDING_RACK_OUT', stockItemId: 'si-1' }, /^Complete the pending rack-out before packaging Canvas bag \(BAG-001\)\.$/],
    [{ code: 'ALLOCATION_PENDING_RACK_BOTH', stockItemId: 'si-1' }, /^Complete the pending rack work before packaging Canvas bag \(BAG-001\)\.$/],
    [{ code: 'ALLOCATION_RACK_STOCK_CHANGED', stockItemId: 'si-1', rackNumber: 101 }, /^Rack 101 quantity changed\. Review the allocation again\.$/],
    [{ code: 'ALLOCATION_RACK_RENUMBERED', stockItemId: 'si-1', rackNumber: 101 }, /^Rack 101 was renumbered\. Review the allocation again\.$/],
    [{ code: 'ALLOCATION_RACK_MISSING', stockItemId: 'si-1', rackNumber: 101 }, /^Rack 101 no longer holds Canvas bag \(BAG-001\)\. Review the allocation again\.$/],
    [{ code: 'ALLOCATION_INSUFFICIENT_UNRESERVED', stockItemId: 'si-1', rackNumber: 101 }, /^Not enough stock is available in Rack 101\.$/],
    [{ code: 'ALLOCATION_NOT_FULLY_COVERED', stockItemId: 'si-1' }, /^Not enough stock is available in the selected racks for Canvas bag \(BAG-001\)\.$/],
    [{ code: 'ALLOCATION_INCOMPLETE', stockItemId: 'si-1' }, /^Not enough stock is available in the selected racks for Canvas bag \(BAG-001\)\.$/],
    [{ code: 'ALLOCATION_RACK_QUANTITY_INVALID', rackNumber: 3 }, /^The saved rack selection needs to be updated\.$/],
    [{ code: 'ALLOCATION_DUPLICATE_VARIANT' }, /^The saved rack selection needs to be updated\.$/],
    [{ code: 'ALLOCATION_VARIANT_SET_MISMATCH' }, /^The saved rack selection needs to be updated\.$/],
    [{ code: 'ALLOCATION_LINE_MISMATCH', lineId: 'line-1' }, /^The saved rack selection needs to be updated\.$/],
    [{ code: 'ALLOCATION_LINE_INCOMPLETE', lineId: 'line-1' }, /^The saved rack selection needs to be updated\.$/],
    [{ code: 'ALLOCATION_LINES_MISSING' }, /^The saved rack selection needs to be updated\.$/],
    [{ code: 'ALLOCATION_LINE_RACK_MISMATCH' }, /^The saved rack selection needs to be updated\.$/],
    [{ code: 'ALLOCATION_MISSING_VARIANT', stockItemId: 'si-1' }, /^The saved rack selection needs to be updated\.$/],
    [{ code: 'ALLOCATION_UNEXPECTED_VARIANT', stockItemId: 'si-1' }, /^The saved rack selection needs to be updated\.$/],
  ];

  for (const [issue, expected] of cases) {
    it(`turns ${issue.code} into a short sentence`, () => {
      expect(readyParcelIssueMessage(issue, labels)).toMatch(expected);
    });
  }

  it('never emits a stock-item ID, a line ID or a cuid', () => {
    for (const [issue] of cases) {
      const message = readyParcelIssueMessage(issue, labels);
      expect(message).not.toContain('si-1');
      expect(message).not.toContain('si-2');
      expect(message).not.toContain('line-1');
      expect(message).not.toMatch(CUID);
      expect(message).not.toContain('stockItemId');
    }
  });

  it('degrades to a sensible sentence when the product cannot be resolved', () => {
    expect(readyParcelIssueMessage({ code: 'ALLOCATION_PENDING_RACK_IN', stockItemId: 'unknown' }, labels))
      .toBe('Complete the pending rack-in before packaging this product.');
    expect(readyParcelIssueMessage({ code: 'ALLOCATION_INSUFFICIENT_UNRESERVED', stockItemId: 'unknown' }, labels))
      .toBe('Not enough stock is available in the selected racks.');
  });

  it('uses the variant label when the product has one', () => {
    expect(readyParcelIssueMessage({ code: 'ALLOCATION_PENDING_RACK_OUT', stockItemId: 'si-2' }, labels))
      .toBe('Complete the pending rack-out before packaging Ceramic mug · Blue (MUG-BLU).');
  });
});

describe('deduplication', () => {
  it('shows one message when several issues describe the same underlying problem', () => {
    const conflicts = readyParcelConflicts([
      { code: 'ALLOCATION_LINE_INCOMPLETE', lineId: 'line-1' },
      { code: 'ALLOCATION_LINE_INCOMPLETE', lineId: 'line-2' },
      { code: 'ALLOCATION_LINES_MISSING' },
      { code: 'ALLOCATION_VARIANT_SET_MISMATCH' },
    ], labels);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.message).toBe('The saved rack selection needs to be updated.');
  });

  it('keeps genuinely different problems apart', () => {
    const conflicts = readyParcelConflicts([
      { code: 'ALLOCATION_PENDING_RACK_IN', stockItemId: 'si-1' },
      { code: 'ALLOCATION_RACK_STOCK_CHANGED', stockItemId: 'si-1', rackNumber: 101 },
      { code: 'ALLOCATION_INSUFFICIENT_UNRESERVED', stockItemId: 'si-2', rackNumber: 7 },
    ], labels);
    expect(conflicts).toHaveLength(3);
    expect(conflicts.map((conflict) => conflict.message)).toEqual([
      'Complete the pending rack-in before packaging Canvas bag (BAG-001).',
      'Rack 101 quantity changed. Review the allocation again.',
      'Not enough stock is available in Rack 7.',
    ]);
  });

  it('returns nothing for no issues', () => {
    expect(readyParcelConflicts([], labels)).toEqual([]);
  });

  it('gives each conflict a stable key suitable for rendering as a list', () => {
    const conflicts = readyParcelConflicts([
      { code: 'ALLOCATION_PENDING_RACK_IN', stockItemId: 'si-1' },
      { code: 'ALLOCATION_PENDING_RACK_OUT', stockItemId: 'si-2' },
    ], labels);
    expect(conflicts.map((conflict) => conflict.key)).toEqual([
      'ALLOCATION_PENDING_RACK_IN:si-1:',
      'ALLOCATION_PENDING_RACK_OUT:si-2:',
    ]);
  });

  it('picks the first friendly sentence for a one-line error', () => {
    expect(firstReadyParcelMessage([
      { code: 'ALLOCATION_PENDING_RACK_IN', stockItemId: 'si-1' },
      { code: 'ALLOCATION_LINES_MISSING' },
    ], labels)).toBe('Complete the pending rack-in before packaging Canvas bag (BAG-001).');
  });

  it('falls back when there is nothing to report', () => {
    expect(firstReadyParcelMessage([], labels)).toBe('The saved rack selection needs to be updated.');
    expect(firstReadyParcelMessage([], labels, 'Nothing to report.')).toBe('Nothing to report.');
  });
});
