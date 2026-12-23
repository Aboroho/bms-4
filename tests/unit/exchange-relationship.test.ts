import { describe, expect, it } from 'vitest';

import {
  effectiveUnitSellingPrice,
  relationshipItemFromHistoricalLine,
  type HistoricalExchangeLine,
} from '@/features/orders/domain/exchange-relationship';

/**
 * The Exchange relationship section's item math. Every row is built from a
 * historical order-line snapshot: the effective unit selling price includes
 * line discounts, order-level discounts are never allocated onto an exchange
 * item, and a partially selected quantity is priced from the historical unit
 * price — never shown as the whole-line total.
 */

const line = (overrides: Partial<HistoricalExchangeLine> = {}): HistoricalExchangeLine => ({
  id: 'line-1',
  sku: 'SHOE-RED-42',
  productTitle: 'Canvas Shoe',
  variantLabel: 'Red · 42',
  imageUrl: 'https://example.test/shoe.jpg',
  quantity: 3,
  status: 'DELIVERED',
  // A line-level discount: 3 × 1000 list, 300 off the line → 2700 total.
  unitPrice: '1000.00',
  lineTotal: '2700.00',
  ...overrides,
});

describe('effectiveUnitSellingPrice', () => {
  it('divides the line total by its quantity, so line discounts are included', () => {
    expect(effectiveUnitSellingPrice(line()).toFixed(2)).toBe('900.00');
  });

  it('falls back to the snapshot unit price only for a zero-quantity line', () => {
    expect(effectiveUnitSellingPrice({ quantity: 0, unitPrice: '500.00', lineTotal: '0.00' }).toFixed(2)).toBe('500.00');
  });
});

describe('relationshipItemFromHistoricalLine', () => {
  it('keeps the whole-line historical total when the full line is displayed', () => {
    const item = relationshipItemFromHistoricalLine(line(), 3, null, 'row-1');
    expect(item.unitPrice).toBe('900.00');
    expect(item.quantity).toBe(3);
    expect(item.lineTotal).toBe('2700.00');
  });

  it('prices a partial selection from the historical effective unit price — never the whole-line total', () => {
    // One unit of a three-unit line whose historical total is 2700: the
    // displayed total is 900, not 2700.
    const item = relationshipItemFromHistoricalLine(line(), 1, 'PROCESSING', 'row-1');
    expect(item.unitPrice).toBe('900.00');
    expect(item.quantity).toBe(1);
    expect(item.lineTotal).toBe('900.00');
  });

  it('uses decimal-safe arithmetic for awkward quantities', () => {
    // lineTotal 100.00 over 3 units → 33.333… per unit; 2 selected → 66.67.
    const item = relationshipItemFromHistoricalLine(line({ quantity: 3, unitPrice: '33.33', lineTotal: '100.00' }), 2, null, 'row-1');
    expect(item.unitPrice).toBe('33.33');
    expect(item.lineTotal).toBe('66.67');
  });

  it('carries the historical snapshot fields and the line\'s own status', () => {
    const item = relationshipItemFromHistoricalLine(line({ status: 'EXCHANGED' }), 3, 'PROCESSING', 'row-1');
    expect(item).toMatchObject({
      id: 'row-1',
      imageUrl: 'https://example.test/shoe.jpg',
      productTitle: 'Canvas Shoe',
      variantLabel: 'Red · 42',
      sku: 'SHOE-RED-42',
      status: 'EXCHANGED',
      linkStatus: 'PROCESSING',
    });
  });

  it('never takes the link lifecycle as the item status', () => {
    const item = relationshipItemFromHistoricalLine(line({ status: 'DELIVERED' }), 1, 'CANCELLED', 'row-1');
    expect(item.status).toBe('DELIVERED');
    expect(item.linkStatus).toBe('CANCELLED');
  });

  it('builds separate rows with their own quantities for multiple links to the same line', () => {
    const first = relationshipItemFromHistoricalLine(line(), 1, 'PROCESSING', 'link-1');
    const second = relationshipItemFromHistoricalLine(line(), 2, 'EXCHANGED', 'link-2');
    expect(first.id).not.toBe(second.id);
    expect(first.quantity).toBe(1);
    expect(first.lineTotal).toBe('900.00');
    expect(second.quantity).toBe(2);
    expect(second.lineTotal).toBe('1800.00');
    // Same historical line, same unit price on both rows.
    expect(first.unitPrice).toBe(second.unitPrice);
  });

  it('keeps a null image snapshot null rather than inventing one', () => {
    const item = relationshipItemFromHistoricalLine(line({ imageUrl: null }), 1, null, 'row-1');
    expect(item.imageUrl).toBeNull();
  });
});
